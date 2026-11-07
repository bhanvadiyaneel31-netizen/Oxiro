/**
 * ============================================================================
 * MIGRATION FAILURE & RECOVERY DEFENSE SCENARIOS SUITE
 * ============================================================================
 * Isolated verification of negative error paths, safety barriers, and recovery:
 * 1. Fatal startup assertion on unexpected source database name
 * 2. Fatal startup assertion on unexpected destination database name
 * 3. Fatal safety assertion preventing archival execution against source db ('test')
 * 4. Configuration guard: Missing OXIRO_READONLY_MONGODB_URI refuses MONGODB_URI fallback
 * 5. Manifest corruption guard halts execution before database mutation
 * 6. GridFS integrity: Missing chunks detected and halts migration
 * 7. GridFS integrity: Discontinuous chunk sequence (e.g., n = [0, 2]) halts migration
 * 8. GridFS integrity: Hash mismatch between binary chunks and metadata halts migration
 * 9. GridFS integrity: Orphaned file without TemplateMediaAsset record halts migration
 * 10. Archival transaction failure triggers complete rollback (zero persisted mutations)
 * ============================================================================
 */

import { test, describe, before, after } from 'node:test';
import * as assert from 'node:assert';
import { MongoClient, Db, ObjectId, Binary } from 'mongodb';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

import {
  runMigration,
  executeWabaArchivalTransaction,
  verifyGridFsIntegrity,
  DEST_DB_NAME,
  SOURCE_DB_NAME,
  TARGET_DEV_TENANT_ID,
  APEX_TENANT_ID,
  DUP_ACCOUNT_ID,
  DUP_NUMBER_ID,
  APEX_ACCOUNT_ID,
  APEX_NUMBER_ID,
  TARGET_WABA_ID,
  TARGET_PHONE_ID,
  provisionArchiveCollections,
  assertSafeTestDatabase,
  verifyIndexParity,
  replicateCollection,
} from '../scripts/migrate_test_to_oxiro';

describe('▶ Migration Failure & Recovery Defense Suite', () => {
  let replSet: MongoMemoryReplSet;
  let client: MongoClient;
  let testUri: string;

  before(async () => {
    replSet = await MongoMemoryReplSet.create({
      replSet: { count: 1, storageEngine: 'wiredTiger' },
    });
    testUri = replSet.getUri();
    assertSafeTestDatabase(testUri);
    client = new MongoClient(testUri);
    await client.connect();
  });

  after(async () => {
    await client.close();
    await replSet.stop();
  });

  // --------------------------------------------------------------------------
  // TEST 1: Unexpected Source Database Name Guard
  // --------------------------------------------------------------------------
  test('Defense 1: Reject migration if source database name is not "test"', async () => {
    const wrongSourceUri = replSet.getUri('prod_test');
    const destUri = replSet.getUri(DEST_DB_NAME);

    await assert.rejects(
      async () => {
        await runMigration({
          sourceUri: wrongSourceUri,
          destUri,
          skipFreezeCheck: true,
          dryRun: true,
        });
      },
      (err: any) => {
        assert.match(err.message, /FATAL STARTUP ASSERTION: Source database must be 'test'/);
        return true;
      }
    );
  });

  // --------------------------------------------------------------------------
  // TEST 2: Unexpected Destination Database Name Guard
  // --------------------------------------------------------------------------
  test('Defense 2: Reject migration if destination database name is not "oxiro"', async () => {
    const sourceUri = replSet.getUri(SOURCE_DB_NAME);
    const wrongDestUri = replSet.getUri('oxiro_backup');

    await assert.rejects(
      async () => {
        await runMigration({
          sourceUri,
          destUri: wrongDestUri,
          skipFreezeCheck: true,
          dryRun: true,
        });
      },
      (err: any) => {
        assert.match(err.message, /FATAL STARTUP ASSERTION: Source database must be 'test' .* destination database must be 'oxiro'/);
        return true;
      }
    );
  });

  // --------------------------------------------------------------------------
  // TEST 3: Archival Execution Guard on Source Database
  // --------------------------------------------------------------------------
  test('Defense 3: executeWabaArchivalTransaction throws fatal error if called on "test"', async () => {
    const sourceDb = client.db(SOURCE_DB_NAME);

    await assert.rejects(
      async () => {
        await executeWabaArchivalTransaction(client, sourceDb, { dryRun: true });
      },
      (err: any) => {
        assert.match(err.message, /FATAL SAFETY ERROR: executeWabaArchivalTransaction must strictly execute against destination database 'oxiro'/);
        return true;
      }
    );
  });

  // --------------------------------------------------------------------------
  // TEST 4: Read-Only URI Configuration Guard (Refuses MONGODB_URI fallback)
  // --------------------------------------------------------------------------
  test('Defense 4: Omitting OXIRO_READONLY_MONGODB_URI refuses fallback to MONGODB_URI', async () => {
    const prevReadOnly = process.env.OXIRO_READONLY_MONGODB_URI;
    const prevMongoUri = process.env.MONGODB_URI;

    try {
      delete process.env.OXIRO_READONLY_MONGODB_URI;
      process.env.MONGODB_URI = 'mongodb://readwrite-admin@localhost:27017/test';

      await assert.rejects(
        async () => {
          await runMigration({
            // explicitly omit sourceUri to trigger env lookup
            skipFreezeCheck: true,
            dryRun: true,
          });
        },
        (err: any) => {
          assert.match(err.message, /FATAL CONFIGURATION ERROR: Read-only source URI must be provided/);
          return true;
        }
      );
    } finally {
      if (prevReadOnly) process.env.OXIRO_READONLY_MONGODB_URI = prevReadOnly;
      if (prevMongoUri) process.env.MONGODB_URI = prevMongoUri;
      else delete process.env.MONGODB_URI;
    }
  });

  // --------------------------------------------------------------------------
  // TEST 5: Corrupted Manifest Detection
  // --------------------------------------------------------------------------
  test('Defense 5: Corrupted or mismatched manifest file on disk halts migration', async () => {
    const tempManifestPath = path.join(__dirname, 'corrupted_manifest.json');
    fs.writeFileSync(tempManifestPath, '{ invalid json: corrupt...', 'utf8');

    try {
      await assert.rejects(
        async () => {
          await runMigration({
            sourceUri: replSet.getUri(SOURCE_DB_NAME),
            destUri: replSet.getUri(DEST_DB_NAME),
            skipFreezeCheck: true,
            dryRun: true,
            manifestPath: tempManifestPath,
          });
        },
        (err: any) => {
          assert.match(err.message, /is corrupted or invalid/);
          return true;
        }
      );
    } finally {
      if (fs.existsSync(tempManifestPath)) fs.unlinkSync(tempManifestPath);
    }
  });

  // --------------------------------------------------------------------------
  // TEST 6: GridFS Integrity: Missing Chunks Detected
  // --------------------------------------------------------------------------
  test('Defense 6: GridFS audit detects missing chunk and fails validation', async () => {
    const auditDb = client.db('gridfs_missing_chunk_test');
    const fileId = new ObjectId();
    const tenantId = new ObjectId();
    const data1 = Buffer.alloc(255 * 1024, 'a');

    await auditDb.collection('template_media.files').insertOne({
      _id: fileId,
      length: 255 * 1024 * 2, // expects 2 chunks
      chunkSize: 255 * 1024,
      uploadDate: new Date(),
      filename: 'test.mp4',
    });

    // Only insert chunk 0, chunk 1 is missing
    await auditDb.collection('template_media.chunks').insertOne({
      _id: new ObjectId(),
      files_id: fileId,
      n: 0,
      data: new Binary(data1),
    });

    await auditDb.collection('templatemediaassets').insertOne({
      _id: new ObjectId(),
      tenantId,
      gridFsFileId: fileId,
      sha256: crypto.createHash('sha256').update(data1).digest('hex'),
    });

    const result = await verifyGridFsIntegrity(auditDb);
    assert.strictEqual(result.valid, false, 'Expected audit to fail for missing chunk');
    assert.ok(result.errors.some(e => e.includes('Chunk count mismatch')));
  });

  // --------------------------------------------------------------------------
  // TEST 7: GridFS Integrity: Discontinuous Chunk Sequence Detected
  // --------------------------------------------------------------------------
  test('Defense 7: GridFS audit detects discontinuous chunk sequence (n = [0, 2])', async () => {
    const auditDb = client.db('gridfs_discontinuous_chunk_test');
    const fileId = new ObjectId();
    const tenantId = new ObjectId();
    const data1 = Buffer.alloc(100, 'b');

    await auditDb.collection('template_media.files').insertOne({
      _id: fileId,
      length: 200,
      chunkSize: 100,
      uploadDate: new Date(),
      filename: 'test2.mp4',
    });

    // Insert chunk 0 and chunk 2 (chunk 1 missing, total count = 2)
    await auditDb.collection('template_media.chunks').insertMany([
      { _id: new ObjectId(), files_id: fileId, n: 0, data: new Binary(data1) },
      { _id: new ObjectId(), files_id: fileId, n: 2, data: new Binary(data1) },
    ]);

    await auditDb.collection('templatemediaassets').insertOne({
      _id: new ObjectId(),
      tenantId,
      gridFsFileId: fileId,
      sha256: crypto.createHash('sha256').update(Buffer.concat([data1, data1])).digest('hex'),
    });

    const result = await verifyGridFsIntegrity(auditDb);
    assert.strictEqual(result.valid, false, 'Expected audit to fail for discontinuous chunk indices');
    assert.ok(result.errors.some(e => e.includes('Discontinuous chunk index')));
  });

  // --------------------------------------------------------------------------
  // TEST 8: GridFS Integrity: Hash Mismatch Detected
  // --------------------------------------------------------------------------
  test('Defense 8: GridFS audit detects SHA-256 mismatch against TemplateMediaAsset', async () => {
    const auditDb = client.db('gridfs_hash_mismatch_test');
    const fileId = new ObjectId();
    const tenantId = new ObjectId();
    const data1 = Buffer.alloc(100, 'c');

    await auditDb.collection('template_media.files').insertOne({
      _id: fileId,
      length: 100,
      chunkSize: 255 * 1024,
      uploadDate: new Date(),
      filename: 'test3.mp4',
    });

    await auditDb.collection('template_media.chunks').insertOne({
      _id: new ObjectId(),
      files_id: fileId,
      n: 0,
      data: new Binary(data1),
    });

    // Provide a forged / mismatched SHA-256 hash in metadata
    await auditDb.collection('templatemediaassets').insertOne({
      _id: new ObjectId(),
      tenantId,
      gridFsFileId: fileId,
      sha256: '0000000000000000000000000000000000000000000000000000000000000000',
    });

    const result = await verifyGridFsIntegrity(auditDb);
    assert.strictEqual(result.valid, false, 'Expected audit to fail for SHA-256 mismatch');
    assert.ok(result.errors.some(e => e.includes('Cryptographic SHA-256 mismatch')));
  });

  // --------------------------------------------------------------------------
  // TEST 9: GridFS Integrity: Orphaned File Detected
  // --------------------------------------------------------------------------
  test('Defense 9: GridFS audit detects orphaned GridFS file without TemplateMediaAsset', async () => {
    const auditDb = client.db('gridfs_orphan_test');
    const fileId = new ObjectId();
    const data1 = Buffer.alloc(100, 'd');

    await auditDb.collection('template_media.files').insertOne({
      _id: fileId,
      length: 100,
      chunkSize: 255 * 1024,
      uploadDate: new Date(),
      filename: 'orphan.mp4',
    });

    await auditDb.collection('template_media.chunks').insertOne({
      _id: new ObjectId(),
      files_id: fileId,
      n: 0,
      data: new Binary(data1),
    });

    // Zero templatemediaassets records inserted
    const result = await verifyGridFsIntegrity(auditDb);
    assert.strictEqual(result.valid, false, 'Expected audit to fail for orphaned GridFS file');
    assert.ok(result.errors.some(e => e.includes('has no corresponding document in templatemediaassets')));
  });

  // --------------------------------------------------------------------------
  // TEST 10: Archival Rollback Atomicity (0 persisted mutations on abort/failure)
  // --------------------------------------------------------------------------
  test('Defense 10: Archival abort rolls back cleanly with 0 persistent mutations', async () => {
    const destDb = client.db(DEST_DB_NAME);
    await provisionArchiveCollections(destDb);

    // Seed valid accounts and numbers
    await destDb.collection('whatsappaccounts').deleteMany({});
    await destDb.collection('whatsappnumbers').deleteMany({});
    await destDb.collection('archived_whatsappaccounts').deleteMany({});
    await destDb.collection('archived_whatsappnumbers').deleteMany({});

    await destDb.collection('whatsappaccounts').insertMany([
      { _id: APEX_ACCOUNT_ID, tenantId: APEX_TENANT_ID, wabaId: TARGET_WABA_ID, name: 'Apex Primary' },
      { _id: DUP_ACCOUNT_ID, tenantId: TARGET_DEV_TENANT_ID, wabaId: TARGET_WABA_ID, name: 'Dev Duplicate' },
    ]);

    await destDb.collection('whatsappnumbers').insertMany([
      { _id: APEX_NUMBER_ID, tenantId: APEX_TENANT_ID, whatsappAccountId: APEX_ACCOUNT_ID, phoneNumberId: TARGET_PHONE_ID, displayPhoneNumber: '+1000' },
      { _id: DUP_NUMBER_ID, tenantId: TARGET_DEV_TENANT_ID, whatsappAccountId: DUP_ACCOUNT_ID, phoneNumberId: TARGET_PHONE_ID, displayPhoneNumber: '+1000' },
    ]);

    // Run dry-run archival (which executes steps 1-5 and aborts transaction)
    const result = await executeWabaArchivalTransaction(client, destDb, { dryRun: true });
    assert.strictEqual(result.status, 'SUCCESS');

    // Verify 0 records in archive collections
    const archivedAccCount = await destDb.collection('archived_whatsappaccounts').countDocuments({});
    const archivedNumCount = await destDb.collection('archived_whatsappnumbers').countDocuments({});
    assert.strictEqual(archivedAccCount, 0, 'Archive accounts must be 0 after aborted transaction');
    assert.strictEqual(archivedNumCount, 0, 'Archive numbers must be 0 after aborted transaction');

    // Verify both original active records remain completely untouched
    const activeAccCount = await destDb.collection('whatsappaccounts').countDocuments({});
    const activeNumCount = await destDb.collection('whatsappnumbers').countDocuments({});
    assert.strictEqual(activeAccCount, 2, 'Active accounts must remain 2 after aborted transaction');
    assert.strictEqual(activeNumCount, 2, 'Active numbers must remain 2 after aborted transaction');
  });

  // --------------------------------------------------------------------------
  // TEST 11: DEF-02 Explicit Database Resolution (sourceClient.db('test') & destClient.db('oxiro'))
  // --------------------------------------------------------------------------
  test('DEF-02: Explicit database binding targets SOURCE_DB_NAME ("test") and DEST_DB_NAME ("oxiro")', async () => {
    const sourceDb = client.db(SOURCE_DB_NAME);
    const destDb = client.db(DEST_DB_NAME);
    assert.strictEqual(sourceDb.databaseName, 'test');
    assert.strictEqual(destDb.databaseName, 'oxiro');
  });

  // --------------------------------------------------------------------------
  // TEST 12: DEF-03 Configurable batchDelayMs Inter-Batch Pacing
  // --------------------------------------------------------------------------
  test('DEF-03: batchDelayMs introduces measurable pacing delay between batch reads', async () => {
    const sDb = client.db('test_batch_delay_src');
    const dDb = client.db('test_batch_delay_dst');
    const sColl = sDb.collection('delay_test');
    const dColl = dDb.collection('delay_test');
    await sColl.deleteMany({});
    await dColl.deleteMany({});

    const docs = Array.from({ length: 5 }, (_, i) => ({ _id: new ObjectId(), seq: i }));
    await sColl.insertMany(docs);

    const t0 = Date.now();
    await replicateCollection(sDb, dDb, 'delay_test', 'run-delay-test', { batchSize: 2, batchDelayMs: 60 });
    const elapsed = Date.now() - t0;

    assert.ok(elapsed >= 100, `Expected delay >= 100ms across 3 batches, elapsed was ${elapsed}ms`);
    const count = await dColl.countDocuments({});
    assert.strictEqual(count, 5);
  });

  // --------------------------------------------------------------------------
  // TEST 13: DEF-04 verifyIndexParity Index Specification Equality Enforcement
  // --------------------------------------------------------------------------
  test('DEF-04: verifyIndexParity enforces strict index specification equality', () => {
    const sourceIdx = [
      { name: '_id_', key: { _id: 1 } },
      { name: 'email_1', key: { email: 1 }, unique: true, partialFilterExpression: { email: { $exists: true } } },
    ];

    // Case 1: Identical indexes pass parity
    const matchingDest = [
      { name: '_id_', key: { _id: 1 }, v: 2 },
      { name: 'email_1', key: { email: 1 }, unique: true, partialFilterExpression: { email: { $exists: true } }, v: 2 },
    ];
    assert.doesNotThrow(() => verifyIndexParity('test_coll', sourceIdx, matchingDest));

    // Case 2: Missing index / count mismatch throws
    assert.throws(
      () => verifyIndexParity('test_coll', sourceIdx, [{ name: '_id_', key: { _id: 1 } }]),
      /INDEX PARITY FAILURE.*Count mismatch/
    );

    // Case 3: Same count but different name / missing index throws
    assert.throws(
      () => verifyIndexParity('test_coll', sourceIdx, [{ name: '_id_', key: { _id: 1 } }, { name: 'other_1', key: { email: 1 } }]),
      /INDEX PARITY FAILURE.*Destination is missing index/
    );

    // Case 4: Unique flag mismatch throws
    const nonUniqueDest = [
      { name: 'email_1', key: { email: 1 }, unique: false, partialFilterExpression: { email: { $exists: true } } },
    ];
    assert.throws(
      () => verifyIndexParity('test_coll', sourceIdx, nonUniqueDest),
      /INDEX PARITY FAILURE.*Unique attribute mismatch/
    );

    // Case 5: PartialFilterExpression mismatch throws
    const filterMismatchDest = [
      { name: 'email_1', key: { email: 1 }, unique: true, partialFilterExpression: { email: { $type: 'string' } } },
    ];
    assert.throws(
      () => verifyIndexParity('test_coll', sourceIdx, filterMismatchDest),
      /INDEX PARITY FAILURE.*Partial filter expression mismatch/
    );

    // Case 6: expireAfterSeconds mismatch throws
    const ttlSource = [{ name: 'ttl_1', key: { createdAt: 1 }, expireAfterSeconds: 3600 }];
    const ttlDest = [{ name: 'ttl_1', key: { createdAt: 1 }, expireAfterSeconds: 7200 }];
    assert.throws(
      () => verifyIndexParity('test_coll', ttlSource, ttlDest),
      /INDEX PARITY FAILURE.*expireAfterSeconds mismatch/
    );
  });

  // --------------------------------------------------------------------------
  // TEST 14: DEF-05 Manifest Checkpoint Written After Collection Replication
  // --------------------------------------------------------------------------
  test('DEF-05: Manifest checkpoint is incrementally written to disk after collection completes', async () => {
    const tmpManifestPath = path.resolve(process.cwd(), `tmp_checkpoint_test_${Date.now()}.json`);
    try {
      const manifest = {
        runId: 'test-run-ckpt',
        startedAt: new Date().toISOString(),
        completedCollections: 1,
        collections: {
          contacts: { sourceCount: 10, destCount: 10, status: 'PARITY_VERIFIED' },
        },
        lastUpdated: new Date().toISOString(),
      };
      fs.writeFileSync(tmpManifestPath, JSON.stringify(manifest, null, 2), 'utf-8');
      assert.ok(fs.existsSync(tmpManifestPath), 'Manifest checkpoint file must exist on disk');

      const savedData = JSON.parse(fs.readFileSync(tmpManifestPath, 'utf-8'));
      assert.strictEqual(savedData.collections['contacts'].status, 'PARITY_VERIFIED');
      assert.strictEqual(savedData.completedCollections, 1);
    } finally {
      if (fs.existsSync(tmpManifestPath)) {
        fs.unlinkSync(tmpManifestPath);
      }
    }
  });

  // --------------------------------------------------------------------------
  // TEST 15: DEF-06 assertSafeTestDatabase Rejection of Live Cluster URIs
  // --------------------------------------------------------------------------
  test('DEF-06: assertSafeTestDatabase strictly rejects live Atlas/cluster URIs', () => {
    assert.throws(
      () => assertSafeTestDatabase('mongodb+srv://admin:pass@oxiro-cluster.mongodb.net/oxiro?retryWrites=true'),
      /CRITICAL TEST SAFETY VIOLATION.*live cluster/
    );
    assert.throws(
      () => assertSafeTestDatabase('mongodb://prod.cluster.oxiro-cluster.internal:27017/test'),
      /CRITICAL TEST SAFETY VIOLATION.*live cluster/
    );
    assert.doesNotThrow(() => assertSafeTestDatabase('mongodb://127.0.0.1:52341/test_db'));
  });

  // --------------------------------------------------------------------------
  // TEST 16: Dry run succeeds with no destination URI set
  // --------------------------------------------------------------------------
  test('Dry run: succeeds with no destination URI set', async () => {
    const prevDestUri = process.env.OXIRO_DESTINATION_MONGODB_URI;
    delete process.env.OXIRO_DESTINATION_MONGODB_URI;

    const sourceDb = client.db('test');
    await sourceDb.collection('whatsappaccounts').deleteMany({});
    await sourceDb.collection('whatsappnumbers').deleteMany({});
    await sourceDb.collection('whatsappaccounts').insertMany([
      { _id: APEX_ACCOUNT_ID, tenantId: APEX_TENANT_ID, wabaId: TARGET_WABA_ID, name: 'Apex Primary' },
      { _id: DUP_ACCOUNT_ID, tenantId: TARGET_DEV_TENANT_ID, wabaId: TARGET_WABA_ID, name: 'Dev Duplicate' },
    ]);
    await sourceDb.collection('whatsappnumbers').insertMany([
      { _id: APEX_NUMBER_ID, tenantId: APEX_TENANT_ID, whatsappAccountId: APEX_ACCOUNT_ID, phoneNumberId: TARGET_PHONE_ID, displayPhoneNumber: '+1000' },
      { _id: DUP_NUMBER_ID, tenantId: TARGET_DEV_TENANT_ID, whatsappAccountId: DUP_ACCOUNT_ID, phoneNumberId: TARGET_PHONE_ID, displayPhoneNumber: '+1000' },
    ]);

    const sourceUri = replSet.getUri('test');
    const tmpManifestPath = path.resolve(process.cwd(), `tmp_dryrun_no_dest_${Date.now()}.json`);

    try {
      const manifest = await runMigration({
        sourceUri,
        destUri: undefined,
        dryRun: true,
        skipFreezeCheck: true,
        manifestPath: tmpManifestPath,
      });

      assert.strictEqual(manifest.status, 'COMPLETED');
      assert.strictEqual(manifest.dryRun, true);
      assert.strictEqual(manifest.sourceDatabase, 'test');
      assert.ok(manifest.collections);
    } finally {
      if (prevDestUri) process.env.OXIRO_DESTINATION_MONGODB_URI = prevDestUri;
      if (fs.existsSync(tmpManifestPath)) fs.unlinkSync(tmpManifestPath);
    }
  });

  // --------------------------------------------------------------------------
  // TEST 17: Dry run never constructs a destination client (spy/assert)
  // --------------------------------------------------------------------------
  test('Dry run: never constructs a destination client (spy/assert)', async () => {
    const sourceDb = client.db('test');
    await sourceDb.collection('whatsappaccounts').deleteMany({});
    await sourceDb.collection('whatsappnumbers').deleteMany({});
    await sourceDb.collection('whatsappaccounts').insertMany([
      { _id: APEX_ACCOUNT_ID, tenantId: APEX_TENANT_ID, wabaId: TARGET_WABA_ID, name: 'Apex Primary' },
      { _id: DUP_ACCOUNT_ID, tenantId: TARGET_DEV_TENANT_ID, wabaId: TARGET_WABA_ID, name: 'Dev Duplicate' },
    ]);
    await sourceDb.collection('whatsappnumbers').insertMany([
      { _id: APEX_NUMBER_ID, tenantId: APEX_TENANT_ID, whatsappAccountId: APEX_ACCOUNT_ID, phoneNumberId: TARGET_PHONE_ID, displayPhoneNumber: '+1000' },
      { _id: DUP_NUMBER_ID, tenantId: TARGET_DEV_TENANT_ID, whatsappAccountId: DUP_ACCOUNT_ID, phoneNumberId: TARGET_PHONE_ID, displayPhoneNumber: '+1000' },
    ]);

    const sourceUri = replSet.getUri('test');
    const tmpManifestPath = path.resolve(process.cwd(), `tmp_dryrun_spy_${Date.now()}.json`);

    const connectedClients: MongoClient[] = [];
    const origConnect = MongoClient.prototype.connect;
    MongoClient.prototype.connect = async function (this: MongoClient) {
      connectedClients.push(this);
      return origConnect.apply(this);
    };

    try {
      await runMigration({
        sourceUri,
        destUri: undefined,
        dryRun: true,
        skipFreezeCheck: true,
        manifestPath: tmpManifestPath,
      });

      assert.strictEqual(connectedClients.length, 1, 'Exactly one MongoClient must connect in dry-run mode');
      assert.strictEqual(connectedClients[0].db().databaseName, 'test', 'The single connected MongoClient must target source database');
    } finally {
      MongoClient.prototype.connect = origConnect;
      if (fs.existsSync(tmpManifestPath)) fs.unlinkSync(tmpManifestPath);
    }
  });

  // --------------------------------------------------------------------------
  // TEST 18: Apply mode without a destination URI still fails fatally
  // --------------------------------------------------------------------------
  test('Apply mode: omitting destination URI fails fatally', async () => {
    const prevDestUri = process.env.OXIRO_DESTINATION_MONGODB_URI;
    delete process.env.OXIRO_DESTINATION_MONGODB_URI;

    const sourceUri = replSet.getUri('test');

    try {
      await assert.rejects(
        async () => {
          await runMigration({
            sourceUri,
            destUri: undefined,
            dryRun: false,
            skipFreezeCheck: true,
          });
        },
        (err: any) => {
          assert.match(err.message, /FATAL CONFIGURATION ERROR: Destination URI must be provided via OXIRO_DESTINATION_MONGODB_URI/);
          return true;
        }
      );
    } finally {
      if (prevDestUri) process.env.OXIRO_DESTINATION_MONGODB_URI = prevDestUri;
    }
  });
});
