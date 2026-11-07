import test from 'node:test';
import assert from 'node:assert/strict';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { MongoClient, Db, ObjectId } from 'mongodb';
import {
  verifyGlobalIndexReadiness,
  createGlobalUniqueIndexes,
  assertSafeTestDatabase,
} from '../../scripts/migrate_test_to_oxiro';

/**
 * ============================================================================
 * GLOBAL UNIQUE INDEX VALIDATION TEST SUITE (§4.8.4)
 * ============================================================================
 * Verifies all 11 identifier test variants and global index creation:
 * - Case 1: Missing Identifier -> Flagged as anomaly
 * - Case 2: Explicit Null -> Flagged as anomaly
 * - Case 3: Empty String -> Flagged as anomaly
 * - Case 4: Whitespace Only -> Flagged as anomaly
 * - Case 5: Leading Whitespace -> Flagged as anomaly
 * - Case 6: Trailing Whitespace -> Flagged as anomaly
 * - Case 7: Array of Strings -> Flagged as anomaly via $expr
 * - Case 8: Object / Subdocument -> Flagged as anomaly
 * - Case 9: Numeric Value -> Flagged as anomaly
 * - Case 10: Boolean Value -> Flagged as anomaly
 * - Case 11: Clean Valid String -> Allowed to proceed to index build
 * - Post-Creation: Duplicate across different tenants throws MongoServerError code 11000.
 * ============================================================================
 */

test('▶ Global Unique Index Validation Suite (§4.8.4)', async (suite) => {
  let mongod: MongoMemoryServer;
  let client: MongoClient;
  let db: Db;

  const tenantA = new ObjectId();
  const tenantB = new ObjectId();
  const validWaba = '2051657052221590';
  const validPhone = '1303957239475438';

  suite.before(async () => {
    mongod = await MongoMemoryServer.create();
    const uri = mongod.getUri();
    assertSafeTestDatabase(uri);
    client = new MongoClient(uri);
    await client.connect();
    db = client.db('test_indexes');
  });

  suite.after(async () => {
    await client.close();
    await mongod.stop();
  });

  suite.beforeEach(async () => {
    await db.collection('whatsappaccounts').deleteMany({});
    await db.collection('whatsappnumbers').deleteMany({});
  });

  const anomalyCases = [
    { name: 'Case 1: Missing Identifier', doc: { tenantId: tenantA } },
    { name: 'Case 2: Explicit Null', doc: { tenantId: tenantA, wabaId: null } },
    { name: 'Case 3: Empty String', doc: { tenantId: tenantA, wabaId: '' } },
    { name: 'Case 4: Whitespace Only', doc: { tenantId: tenantA, wabaId: '   ' } },
    { name: 'Case 5: Leading Whitespace', doc: { tenantId: tenantA, wabaId: ' 2051657052221590' } },
    { name: 'Case 6: Trailing Whitespace', doc: { tenantId: tenantA, wabaId: '2051657052221590 ' } },
    { name: 'Case 7: Array of Strings', doc: { tenantId: tenantA, wabaId: ['2051657052221590'] } },
    { name: 'Case 8: Object / Subdocument', doc: { tenantId: tenantA, wabaId: { id: '2051657052221590' } } },
    { name: 'Case 9: Numeric Value', doc: { tenantId: tenantA, wabaId: 2051657052221590 } },
    { name: 'Case 10: Boolean Value', doc: { tenantId: tenantA, wabaId: true } },
  ];

  for (const anomaly of anomalyCases) {
    await suite.test(`Preflight flags anomaly: ${anomaly.name}`, async () => {
      await db.collection('whatsappaccounts').insertOne(anomaly.doc);
      await assert.rejects(
        verifyGlobalIndexReadiness(db),
        /CRITICAL INDEX BLOCKER: Found .* accounts with invalid wabaId/
      );
    });
  }

  await suite.test('Case 11: Clean Valid String builds global indexes and verifies definitions', async () => {
    await db.collection('whatsappaccounts').insertOne({
      tenantId: tenantA,
      wabaId: validWaba,
    });
    await db.collection('whatsappnumbers').insertOne({
      tenantId: tenantA,
      phoneNumberId: validPhone,
    });

    // Preflight check succeeds
    await verifyGlobalIndexReadiness(db);

    // Creates indexes
    await createGlobalUniqueIndexes(db);

    // Verify index specifications
    const accIndexes = await db.collection('whatsappaccounts').indexes();
    const wabaIdx = accIndexes.find(i => i.name === 'uniq_global_wabaId');
    assert.ok(wabaIdx, 'uniq_global_wabaId index must exist');
    assert.equal(wabaIdx.unique, true);
    assert.deepEqual(wabaIdx.partialFilterExpression, { wabaId: { $type: 'string', $gt: '' } });

    const numIndexes = await db.collection('whatsappnumbers').indexes();
    const phoneIdx = numIndexes.find(i => i.name === 'uniq_global_phoneNumberId');
    assert.ok(phoneIdx, 'uniq_global_phoneNumberId index must exist');
    assert.equal(phoneIdx.unique, true);
    assert.deepEqual(phoneIdx.partialFilterExpression, { phoneNumberId: { $type: 'string', $gt: '' } });
  });

  await suite.test('Duplicate across distinct tenants throws MongoServerError code 11000', async () => {
    // Ensure indexes exist
    await createGlobalUniqueIndexes(db);

    // Insert first doc under tenantA
    await db.collection('whatsappaccounts').insertOne({
      tenantId: tenantA,
      wabaId: validWaba,
    });
    await db.collection('whatsappnumbers').insertOne({
      tenantId: tenantA,
      phoneNumberId: validPhone,
    });

    // Attempt inserting the same validWaba under tenantB -> must throw code 11000
    await assert.rejects(
      db.collection('whatsappaccounts').insertOne({
        tenantId: tenantB,
        wabaId: validWaba,
      }),
      (err: any) => err.code === 11000
    );

    // Attempt inserting the same validPhone under tenantB -> must throw code 11000
    await assert.rejects(
      db.collection('whatsappnumbers').insertOne({
        tenantId: tenantB,
        phoneNumberId: validPhone,
      }),
      (err: any) => err.code === 11000
    );
  });
});
