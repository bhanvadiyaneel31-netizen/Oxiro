import test from 'node:test';
import assert from 'node:assert/strict';
import { MongoMemoryServer, MongoMemoryReplSet } from 'mongodb-memory-server';
import { MongoClient, Db, ObjectId, Int32, Long, Double, Decimal128, Binary } from 'mongodb';
import * as crypto from 'crypto';
import {
  encodeIdBytes,
  canonicalizeBsonDoc,
  computeDocHash,
  computeCollectionMerkleChain,
  verifyGridFsIntegrity,
  provisionArchiveCollections,
  validateArchiveCollectionSchemas,
  assertSafeTestDatabase,
} from '../../scripts/migrate_test_to_oxiro';

/**
 * ============================================================================
 * MIGRATION RUNNER COMPONENTS & CRYPTOGRAPHIC TEST SUITE (§4.4.4 & §4.4.3)
 * ============================================================================
 * Verifies:
 * 1. Exact deterministic Merkle test vectors from §4.4.4.
 * 2. Lossless BSON type distinction proof for 1001 across Int32, Long, Double, Decimal128, String.
 * 3. GridFS referential integrity, chunk continuity, and SHA-256 verification.
 * 4. Archive collection provisioning and 5-case dry-run validation with zero persistence.
 * ============================================================================
 */

test('▶ Migration Runner Components & Cryptographic Verification Suite', async (suite) => {
  await suite.test('1. Deterministic Test Vectors & Merkle Hash Verification (§4.4.4)', async () => {
    // 1. Initial Seed
    const seed = 'OXIRO_MIGRATION_V1_INIT';
    const initHash = crypto.createHash('sha256').update(seed, 'utf8').digest('hex');
    assert.equal(initHash, '109291404436c5113bc747e74295a9ed9e953a41371226d258e189cb83521196');

    // 2. Document 1: BSON ObjectId with Array and Nested Data
    const doc1 = {
      _id: new ObjectId('6ae0b2677955748d0807cace'),
      tenantId: new ObjectId('6acf0ae45072b6864493cade'),
      wabaId: '2051657052221590',
      status: 'CONNECTED',
      tags: ['production', 'primary'],
    };
    const doc1Hash = computeDocHash(doc1);
    assert.equal(doc1Hash, '00b57209bbbec1ca0451216b92cf630abbcd3fb9250cf167fdf2bb1312cf8822');

    // Chain hash 1
    const h1 = crypto.createHash('sha256');
    h1.update(Buffer.from(initHash, 'hex'));
    h1.update(Buffer.from([0x00]));
    h1.update(encodeIdBytes(doc1._id));
    h1.update(Buffer.from([0x00]));
    h1.update(Buffer.from(doc1Hash, 'hex'));
    const chain1 = h1.digest('hex');
    assert.equal(chain1, '7c55a52d9102dd1fc9adb3d43f94343c426b6f60c0c3bc262733ce2e0b62bac3');

    // 3. Document 2: String _id with Unsorted Nested Object
    const doc2 = { _id: 'custom_str_id_001', count: 42, meta: { b: 2, a: 1 } };
    const doc2Hash = computeDocHash(doc2);
    assert.equal(doc2Hash, '3cc9ca7e356c17f89da927729a5fe202d32f05506433a0f1abda8758e4d0bb92');

    // Chain hash 2
    const h2 = crypto.createHash('sha256');
    h2.update(Buffer.from(chain1, 'hex'));
    h2.update(Buffer.from([0x00]));
    h2.update(encodeIdBytes(doc2._id));
    h2.update(Buffer.from([0x00]));
    h2.update(Buffer.from(doc2Hash, 'hex'));
    const chain2 = h2.digest('hex');
    assert.equal(chain2, 'c922da0abbf119487f6e6082cd8b2a3a9fecbf56c015d2824527bfba4838ca32');

    // 4. Document 3: Integer _id
    const doc3 = { _id: 1001, title: 'Integer ID Doc' };
    const doc3Hash = computeDocHash(doc3);
    assert.equal(doc3Hash, '8a0443705511d2d0d219acd35f16e45376ebe1d19347a665db8b6d398ac3381a');

    // Chain hash 3
    const h3 = crypto.createHash('sha256');
    h3.update(Buffer.from(chain2, 'hex'));
    h3.update(Buffer.from([0x00]));
    h3.update(encodeIdBytes(doc3._id));
    h3.update(Buffer.from([0x00]));
    h3.update(Buffer.from(doc3Hash, 'hex'));
    const chain3 = h3.digest('hex');
    assert.equal(chain3, '75e26e7094a2c4652a5fcc17fa06fbac293c02a2d6fc8378df98c34ba5aec2d6');
  });

  await suite.test('2. Lossless BSON Type Distinction Proof (Numerically Equivalent Identifier 1001)', async () => {
    const encInt32 = encodeIdBytes(new Int32(1001));
    const encLong = encodeIdBytes(new Long(1001));
    const encDouble = encodeIdBytes(new Double(1001.0));
    const encDec128 = encodeIdBytes(Decimal128.fromString('1001'));
    const encString = encodeIdBytes('1001');

    const hashInt32 = crypto.createHash('sha256').update(encInt32).digest('hex');
    const hashLong = crypto.createHash('sha256').update(encLong).digest('hex');
    const hashDouble = crypto.createHash('sha256').update(encDouble).digest('hex');
    const hashDec128 = crypto.createHash('sha256').update(encDec128).digest('hex');
    const hashString = crypto.createHash('sha256').update(encString).digest('hex');

    assert.equal(hashInt32, '9ce705d6f7cb16ec64bb6c45b3d0243131cbff4959f1b65e242fd2993fa3cf09');
    assert.equal(hashLong, 'd15018c2810e3a3e2b0f2cd0d618b2ef066f5d5ce7bcbbc40e89c5afe20bc758');
    assert.equal(hashDouble, '53c6a56c4427a4b84e8808c41162ad35c2a7653a0fafe62a2bc76a0b3796dcc4');
    assert.equal(hashDec128, '481ebc57b4713ef59d4c0bdbe3c3c50520f659912cb7f65b4fe259a33e444f05');
    assert.equal(hashString, '57b3dad7cf2220c376e6b8ab8343a9fd2a3ce24ffad1da489378fc005ad21b08');

    // Assert all 5 digests are strictly unique
    const uniqueHashes = new Set([hashInt32, hashLong, hashDouble, hashDec128, hashString]);
    assert.equal(uniqueHashes.size, 5, '5 distinct BSON types must produce 5 strictly distinct digests');
  });

  await suite.test('3. GridFS Cryptographic & Referential Integrity Audit (§4.4.3)', async () => {
    const mongod = await MongoMemoryServer.create();
    const uri = mongod.getUri();
    assertSafeTestDatabase(uri);
    const client = new MongoClient(uri);
    await client.connect();
    const db = client.db('test_gridfs');

    const fileId = new ObjectId();
    const chunkSize = 256;
    const chunk1Data = Buffer.alloc(chunkSize, 'A');
    const chunk2Data = Buffer.alloc(100, 'B');
    const fileLength = chunkSize + 100;

    // Full stream payload and SHA-256
    const fullPayload = Buffer.concat([chunk1Data, chunk2Data]);
    const expectedSha256 = crypto.createHash('sha256').update(fullPayload).digest('hex');

    // Insert valid files, chunks, asset
    await db.collection('template_media.files').insertOne({
      _id: fileId,
      length: fileLength,
      chunkSize,
      uploadDate: new Date(),
      filename: 'sample.png',
    });

    await db.collection('template_media.chunks').insertMany([
      { _id: new ObjectId(), files_id: fileId, n: 0, data: new Binary(chunk1Data) },
      { _id: new ObjectId(), files_id: fileId, n: 1, data: new Binary(chunk2Data) },
    ]);

    await db.collection('templatemediaassets').insertOne({
      _id: new ObjectId(),
      gridFsFileId: fileId,
      sha256: expectedSha256,
      storageStatus: 'STORED',
    });

    // 1. Audit valid state
    const validAudit = await verifyGridFsIntegrity(db);
    assert.equal(validAudit.valid, true);
    assert.equal(validAudit.verifiedFiles, 1);
    assert.equal(validAudit.errors.length, 0);

    // 2. Corrupt chunk sequence (break continuity)
    await db.collection('template_media.chunks').updateOne({ files_id: fileId, n: 1 }, { $set: { n: 5 } });
    const corruptSeqAudit = await verifyGridFsIntegrity(db);
    assert.equal(corruptSeqAudit.valid, false);
    assert.match(corruptSeqAudit.errors[0], /Discontinuous chunk index/);

    // Restore chunk sequence
    await db.collection('template_media.chunks').updateOne({ files_id: fileId, n: 5 }, { $set: { n: 1 } });

    // 3. Corrupt asset SHA-256
    await db.collection('templatemediaassets').updateOne({ gridFsFileId: fileId }, { $set: { sha256: 'tampered_sha256_hash' } });
    const corruptShaAudit = await verifyGridFsIntegrity(db);
    assert.equal(corruptShaAudit.valid, false);
    assert.match(corruptShaAudit.errors[0], /Cryptographic SHA-256 mismatch/);

    // 4. Orphaned file (delete asset)
    await db.collection('templatemediaassets').deleteOne({ gridFsFileId: fileId });
    const orphanAudit = await verifyGridFsIntegrity(db);
    assert.equal(orphanAudit.valid, false);
    assert.match(orphanAudit.errors[0], /Orphaned GridFS file/);

    await client.close();
    await mongod.stop();
  });

  await suite.test('4. Archive Collection Provisioning & Dry-Run Validation with Zero Persistence', async () => {
    const replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
    const uri = replSet.getUri();
    assertSafeTestDatabase(uri);
    const client = new MongoClient(uri);
    await client.connect();
    const db = client.db('oxiro');

    // Spy on db.listCollections to assert no operator filters ($in, $regex, etc.) are passed
    const originalListCollections = db.listCollections.bind(db);
    let operatorFilterDetected = false;
    let operatorFilterDetails = '';
    db.listCollections = function (filter?: any, options?: any) {
      if (filter && typeof filter === 'object') {
        const filterStr = JSON.stringify(filter);
        if (filterStr.includes('$')) {
          operatorFilterDetected = true;
          operatorFilterDetails = filterStr;
        }
      }
      return originalListCollections(filter, options);
    };

    await provisionArchiveCollections(db);
    await validateArchiveCollectionSchemas(client, db);

    // Strict assertion: zero listCollections calls may pass an operator filter
    assert.equal(
      operatorFilterDetected,
      false,
      `No listCollections call may pass an operator filter! Detected: ${operatorFilterDetails}`
    );

    // Idempotent rerun: calling provisionArchiveCollections with pre-existing empty collections must succeed
    await provisionArchiveCollections(db);

    // Negative check 1: if pre-existing archive collection is NOT empty, it must fail with clear error
    const testDoc = {
      _id: new ObjectId(),
      tenantId: new ObjectId(),
      wabaId: 'test_waba_val',
      name: 'Test Account',
      status: 'CONNECTED',
      createdAt: new Date(),
      updatedAt: new Date(),
      _archivedAt: new Date(),
      _archiveReason: 'VALIDATION_TEST',
      _migratedFromDatabase: 'test',
      _originalTenantId: new ObjectId(),
      _permanentOwnerTenantId: new ObjectId(),
    };
    await db.collection('archived_whatsappaccounts').insertOne(testDoc);
    await assert.rejects(
      async () => {
        await provisionArchiveCollections(db);
      },
      /Pre-existing archive collection 'archived_whatsappaccounts' is not empty/
    );
    await db.collection('archived_whatsappaccounts').deleteOne({ _id: testDoc._id });

    // Negative check 2: if pre-existing archive collection has invalid/unexpected schema, it must fail
    await db.collection('archived_whatsappnumbers').drop();
    await db.createCollection('archived_whatsappnumbers', {
      validator: { $jsonSchema: { bsonType: 'object', required: ['wrongField'] } },
    });
    await assert.rejects(
      async () => {
        await provisionArchiveCollections(db);
      },
      /Pre-existing archive collection 'archived_whatsappnumbers' has invalid or unexpected validator schema/
    );
    await db.collection('archived_whatsappnumbers').drop();
    await provisionArchiveCollections(db);

    // Assert zero persistent documents left
    const accCount = await db.collection('archived_whatsappaccounts').countDocuments({});
    assert.equal(accCount, 0, 'Zero persistent accounts must remain after aborted dry-run transactions');

    const numCount = await db.collection('archived_whatsappnumbers').countDocuments({});
    assert.equal(numCount, 0, 'Zero persistent numbers must remain after aborted dry-run transactions');

    await client.close();
    await replSet.stop();
  });
});
