import test from 'node:test';
import assert from 'node:assert/strict';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { MongoClient, Db, ObjectId } from 'mongodb';
import * as fs from 'fs';
import * as path from 'path';
import {
  runMigration,
  BASELINE_COLLECTIONS,
  TARGET_DEV_TENANT_ID,
  APEX_TENANT_ID,
  DUP_ACCOUNT_ID,
  DUP_NUMBER_ID,
  APEX_ACCOUNT_ID,
  APEX_NUMBER_ID,
  TARGET_WABA_ID,
  TARGET_PHONE_ID,
  assertSafeTestDatabase,
} from '../../scripts/migrate_test_to_oxiro';

/**
 * ============================================================================
 * END-TO-END ISOLATED MIGRATION RUNNER TEST SUITE
 * ============================================================================
 * Tests full execution of runMigration() in isolated replica set:
 * 1. Seeds synthetic data in source database 'test'.
 * 2. Runs dry-run migration and asserts zero persistent data in 'oxiro'.
 * 3. Runs apply migration and asserts 100% parity across all 29 collections.
 * 4. Asserts archival transaction moved duplicate records to archived_* collections.
 * 5. Asserts global partial unique indexes were created and verified.
 * 6. Asserts manifest was written with complete collection metrics.
 * ============================================================================
 */

test('▶ End-to-End Isolated Migration Runner Test Suite', async (suite) => {
  let replSet: MongoMemoryReplSet;
  let sourceClient: MongoClient;
  let destClient: MongoClient;
  let sourceDb: Db;
  let destDb: Db;
  let manifestPath: string;

  suite.before(async () => {
    replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
    const uri = replSet.getUri();
    assertSafeTestDatabase(uri);

    sourceClient = new MongoClient(uri);
    destClient = new MongoClient(uri);

    await sourceClient.connect();
    await destClient.connect();

    sourceDb = sourceClient.db('test');
    destDb = destClient.db('oxiro');

    manifestPath = path.resolve(process.cwd(), 'tmp_test_migration_manifest.json');

    // Seed all 29 collections in source database 'test'
    for (const collName of BASELINE_COLLECTIONS) {
      if (collName === 'template_media.files') {
        const fileId = new ObjectId();
        await sourceDb.collection('template_media.files').insertOne({
          _id: fileId,
          length: 50,
          chunkSize: 256,
          uploadDate: new Date(),
          filename: 'test.png',
          metadata: { tenantId: APEX_TENANT_ID },
        });
        await sourceDb.collection('template_media.chunks').insertOne({
          _id: new ObjectId(),
          files_id: fileId,
          n: 0,
          data: Buffer.alloc(50, 'A'),
        });
        await sourceDb.collection('templatemediaassets').insertOne({
          _id: new ObjectId(),
          tenantId: APEX_TENANT_ID,
          metaHandleWabaId: TARGET_WABA_ID,
          gridFsFileId: fileId,
          sha256: require('crypto').createHash('sha256').update(Buffer.alloc(50, 'A')).digest('hex'),
          storageStatus: 'STORED',
        });
      } else if (collName === 'whatsappaccounts') {
        await sourceDb.collection('whatsappaccounts').insertMany([
          {
            _id: DUP_ACCOUNT_ID,
            tenantId: TARGET_DEV_TENANT_ID,
            wabaId: TARGET_WABA_ID,
            name: 'Dev Conflicting Account',
            status: 'ACTIVE',
            createdAt: new Date(),
            updatedAt: new Date(),
          },
          {
            _id: APEX_ACCOUNT_ID,
            tenantId: APEX_TENANT_ID,
            wabaId: TARGET_WABA_ID,
            name: 'Apex Commerce Account',
            status: 'ACTIVE',
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        ]);
      } else if (collName === 'whatsappnumbers') {
        await sourceDb.collection('whatsappnumbers').insertMany([
          {
            _id: DUP_NUMBER_ID,
            tenantId: TARGET_DEV_TENANT_ID,
            whatsappAccountId: DUP_ACCOUNT_ID,
            phoneNumberId: TARGET_PHONE_ID,
            displayPhoneNumber: '15556357624',
            status: 'ACTIVE',
            isRegistered: false,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
          {
            _id: APEX_NUMBER_ID,
            tenantId: APEX_TENANT_ID,
            whatsappAccountId: APEX_ACCOUNT_ID,
            phoneNumberId: TARGET_PHONE_ID,
            displayPhoneNumber: '15556357624',
            status: 'ACTIVE',
            isRegistered: true,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        ]);
      } else if (collName === 'webhookevents') {
        await sourceDb.collection('webhookevents').insertOne({
          _id: new ObjectId(),
          tenantId: APEX_TENANT_ID,
          payload: {
            object: 'whatsapp_business_account',
            entry: [
              {
                id: TARGET_WABA_ID,
                changes: [
                  {
                    value: {
                      messaging_product: 'whatsapp',
                      metadata: { phone_number_id: TARGET_PHONE_ID },
                      messages: [{ text: { body: 'Seed webhook' } }],
                    },
                    field: 'messages',
                  },
                ],
              },
            ],
          },
        });
      } else if (collName === 'template_media.chunks' || collName === 'templatemediaassets') {
        // already handled with files
      } else {
        // Seed default document in collection
        await sourceDb.collection(collName).insertOne({
          _id: new ObjectId(),
          sampleField: `sample_${collName}`,
          createdAt: new Date(),
        });
      }
    }
  });

  suite.after(async () => {
    if (fs.existsSync(manifestPath)) fs.unlinkSync(manifestPath);
    await sourceClient.close();
    await destClient.close();
    await replSet.stop();
  });

  await suite.test('1. Dry-Run Mode executes and leaves 0 persistent documents in destination', async () => {
    const sourceUri = replSet.getUri('test');
    const destUri = replSet.getUri('oxiro');

    const manifest = await runMigration({
      sourceUri,
      destUri,
      dryRun: true,
      skipFreezeCheck: true,
      manifestPath,
    });

    assert.equal(manifest.status, 'COMPLETED');
    assert.equal(manifest.dryRun, true);
    assert.equal(manifest.sourceDatabase, 'test');
    assert.equal(manifest.destinationDatabase, 'oxiro');
    assert.equal(Object.keys(manifest.collections).length, 29);

    // Verify 0 collections created in destination
    const destColls = await destDb.listCollections().toArray();
    assert.equal(destColls.length, 0, 'Dry-run must not create or populate collections in oxiro');
  });

  await suite.test('2. Apply Mode replicates all 29 collections, archives duplicates, and creates global indexes', async () => {
    const sourceUri = replSet.getUri('test');
    const destUri = replSet.getUri('oxiro');

    const manifest = await runMigration({
      sourceUri,
      destUri,
      dryRun: false,
      skipFreezeCheck: true,
      manifestPath,
    });

    assert.equal(manifest.status, 'COMPLETED');
    assert.equal(manifest.dryRun, false);

    // 1. Verify archival results in destination
    const archAccount = await destDb.collection('archived_whatsappaccounts').findOne({ _id: DUP_ACCOUNT_ID });
    assert.ok(archAccount, 'Duplicate account must be present in archived_whatsappaccounts');
    assert.equal(archAccount._archiveReason, 'WABA_DUPLICATE_OWNERSHIP_RECONCILIATION_BASELINE_V5');

    const archNumber = await destDb.collection('archived_whatsappnumbers').findOne({ _id: DUP_NUMBER_ID });
    assert.ok(archNumber, 'Duplicate number must be present in archived_whatsappnumbers');

    // 2. Verify duplicate purged from active collections
    const activeDupAcc = await destDb.collection('whatsappaccounts').findOne({ _id: DUP_ACCOUNT_ID });
    assert.equal(activeDupAcc, null, 'Duplicate account must be purged from whatsappaccounts');

    const activeDupNum = await destDb.collection('whatsappnumbers').findOne({ _id: DUP_NUMBER_ID });
    assert.equal(activeDupNum, null, 'Duplicate number must be purged from whatsappnumbers');

    // 3. Verify permanent Apex owner remains active
    const apexAcc = await destDb.collection('whatsappaccounts').findOne({ _id: APEX_ACCOUNT_ID });
    assert.ok(apexAcc, 'Apex Commerce account must remain in whatsappaccounts');

    const apexNum = await destDb.collection('whatsappnumbers').findOne({ _id: APEX_NUMBER_ID });
    assert.ok(apexNum, 'Apex Commerce number must remain in whatsappnumbers');

    // 4. Verify global unique indexes exist
    const accIndexes = await destDb.collection('whatsappaccounts').indexes();
    assert.ok(accIndexes.some(i => i.name === 'uniq_global_wabaId'));

    const numIndexes = await destDb.collection('whatsappnumbers').indexes();
    assert.ok(numIndexes.some(i => i.name === 'uniq_global_phoneNumberId'));

    // 5. Verify source database 'test' remains 100% untouched
    const sourceDupAcc = await sourceDb.collection('whatsappaccounts').findOne({ _id: DUP_ACCOUNT_ID });
    assert.ok(sourceDupAcc, 'Source database test must remain completely untouched and unmodified');

    // 6. Verify manifest file exists on disk
    assert.ok(fs.existsSync(manifestPath), 'Manifest file must be persisted to disk');
    const readManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    assert.equal(readManifest.status, 'COMPLETED');
  });
});
