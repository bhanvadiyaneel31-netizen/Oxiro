import test from 'node:test';
import assert from 'node:assert/strict';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { MongoClient, Db, ObjectId, Int32 } from 'mongodb';
import {
  replicateCollection,
  computeDocHash,
  encodeIdBytes,
  computeCollectionMerkleChain,
  LEDGER_COLLECTION,
  assertSafeTestDatabase,
} from '../../scripts/migrate_test_to_oxiro';

/**
 * ============================================================================
 * MIGRATION RESUME SAFETY TEST SUITE (§4.4.5)
 * ============================================================================
 * Verifies conflict-aware resumability and immutable _id safety across 5 scenarios:
 * - Test 1: Interrupted Writes Reconciliation (50/100 pre-migrated, resumes to 100% parity).
 * - Test 2: Independent Destination Write (halts on unexplained divergence).
 * - Test 3: Missing Lineage (matching content updates lineage without corruption).
 * - Test 4: Stale Lineage with Divergence (halts immediately, automated overwrite forbidden).
 * - Test 5: Immutable _id and BSON Type Integrity (detects BSON type difference on _id, halts).
 * ============================================================================
 */

test('▶ Migration Resume Safety Suite (§4.4.5)', async (suite) => {
  let mongod: MongoMemoryServer;
  let client: MongoClient;
  let sourceDb: Db;
  let destDb: Db;

  suite.before(async () => {
    mongod = await MongoMemoryServer.create();
    const uri = mongod.getUri();
    assertSafeTestDatabase(uri);
    client = new MongoClient(uri);
    await client.connect();
    sourceDb = client.db('test');
    destDb = client.db('oxiro');
  });

  suite.after(async () => {
    await client.close();
    await mongod.stop();
  });

  suite.beforeEach(async () => {
    await sourceDb.collection('contacts').deleteMany({});
    await destDb.collection('contacts').deleteMany({});
    await destDb.collection(LEDGER_COLLECTION).deleteMany({});
  });

  await suite.test('Test 1: Interrupted Writes Reconciliation (50/100 pre-migrated)', async () => {
    const totalDocs = 100;
    const sourceDocs = [];
    for (let i = 0; i < totalDocs; i++) {
      sourceDocs.push({
        _id: new ObjectId(),
        phone: `+1555000${i.toString().padStart(4, '0')}`,
        name: `Contact ${i}`,
        index: i,
      });
    }
    await sourceDb.collection('contacts').insertMany(sourceDocs);

    // Pre-migrate first 50 documents into destination with lineage
    const oldRunId = 'mig_interrupted_run_01';
    const preDocs = sourceDocs.slice(0, 50);
    await destDb.collection('contacts').insertMany(preDocs);

    const ledgerEntries = preDocs.map(doc => ({
      _id: `contacts:${encodeIdBytes(doc._id).toString('hex')}`,
      collName: 'contacts',
      docId: doc._id,
      docIdEncoding: encodeIdBytes(doc._id).toString('utf8'),
      sourceDocHash: computeDocHash(doc),
      migrationRunId: oldRunId,
      batchIndex: 0,
      migratedAt: new Date(),
    }));
    await destDb.collection(LEDGER_COLLECTION).insertMany(ledgerEntries);

    // Resumed runner executes replication
    const resumeRunId = 'mig_resumed_run_02';
    const result = await replicateCollection(sourceDb, destDb, 'contacts', resumeRunId, { dryRun: false, batchSize: 20 });

    assert.equal(result.status, 'VERIFIED');
    assert.equal(result.destCount, 100);
    assert.equal(result.sourceCollectionHash, result.destCollectionHash);

    // Verify all 100 documents exist in destination and ledger
    const finalDestCount = await destDb.collection('contacts').countDocuments({});
    assert.equal(finalDestCount, 100);

    const finalLedgerCount = await destDb.collection(LEDGER_COLLECTION).countDocuments({ collName: 'contacts' });
    assert.equal(finalLedgerCount, 100);
  });

  await suite.test('Test 2: Independent Destination Write (Unexplained Divergence Halts)', async () => {
    const docId = new ObjectId();
    await sourceDb.collection('contacts').insertOne({
      _id: docId,
      phone: '+15551112222',
      name: 'Original Source Content',
    });

    // Destination has divergent content written independently
    await destDb.collection('contacts').insertOne({
      _id: docId,
      phone: '+15559998888',
      name: 'Rogue External Mutation',
    });

    const runId = 'mig_run_detect_divergence';
    await assert.rejects(
      replicateCollection(sourceDb, destDb, 'contacts', runId, { dryRun: false }),
      /CRITICAL MIGRATION RESUME CONFLICT: Document .* in 'contacts' has unexplained divergent content!/
    );
  });

  await suite.test('Test 3: Missing Lineage with Matching Content (Safe Lineage Repair)', async () => {
    const docId = new ObjectId();
    const doc = {
      _id: docId,
      phone: '+15553334444',
      name: 'Valid Content Without Ledger Record',
    };
    await sourceDb.collection('contacts').insertOne(doc);
    await destDb.collection('contacts').insertOne(doc); // Matching content, 0 ledger record

    const runId = 'mig_run_lineage_repair';
    const result = await replicateCollection(sourceDb, destDb, 'contacts', runId, { dryRun: false });
    assert.equal(result.status, 'VERIFIED');

    const ledgerEntry = await destDb.collection(LEDGER_COLLECTION).findOne({
      _id: `contacts:${encodeIdBytes(docId).toString('hex')}`,
    });
    assert.ok(ledgerEntry, 'Ledger entry should be populated');
    assert.equal(ledgerEntry.migrationRunId, runId);
    assert.equal(ledgerEntry.sourceDocHash, computeDocHash(doc));
  });

  await suite.test('Test 4: Stale Lineage with Content Divergence (Halts Immediately)', async () => {
    const docId = new ObjectId();
    const sourceDoc = { _id: docId, phone: '+15554445555', status: 'ACTIVE' };
    const destDoc = { _id: docId, phone: '+15554445555', status: 'INACTIVE' };

    await sourceDb.collection('contacts').insertOne(sourceDoc);
    await destDb.collection('contacts').insertOne(destDoc);

    // Stale ledger record from old run
    await destDb.collection(LEDGER_COLLECTION).insertOne({
      _id: `contacts:${encodeIdBytes(docId).toString('hex')}`,
      collName: 'contacts',
      docId: docId,
      docIdEncoding: encodeIdBytes(docId).toString('utf8'),
      sourceDocHash: 'some_old_stale_hash',
      migrationRunId: 'mig_stale_run',
      batchIndex: 0,
      migratedAt: new Date(Date.now() - 3600000),
    });

    const runId = 'mig_run_stale_check';
    await assert.rejects(
      replicateCollection(sourceDb, destDb, 'contacts', runId, { dryRun: false }),
      /HALTING RESUME. Content divergence indicates independent destination writes or write corruption./
    );
  });

  await suite.test('Test 5: Immutable _id and BSON Type Integrity (Type Difference Halts)', async () => {
    // Source has String "1001", Destination has Int32(1001)
    await sourceDb.collection('contacts').insertOne({
      _id: '1001',
      title: 'String ID Document',
    });
    await destDb.collection('contacts').insertOne({
      _id: new Int32(1001),
      title: 'Int32 ID Document',
    });

    const runId = 'mig_run_bson_type_check';
    await assert.rejects(
      replicateCollection(sourceDb, destDb, 'contacts', runId, { dryRun: false }),
      /CRITICAL MIGRATION RESUME CONFLICT: BSON type or value mismatch on _id for 1001/
    );
  });
});

