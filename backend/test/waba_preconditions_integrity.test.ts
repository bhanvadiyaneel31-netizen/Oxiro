import test from 'node:test';
import assert from 'node:assert/strict';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { MongoClient, Db, ObjectId } from 'mongodb';
import {
  executeWabaArchivalTransaction,
  provisionArchiveCollections,
  createGlobalUniqueIndexes,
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
 * WABA PRECONDITIONS & REFERENTIAL INTEGRITY TEST SUITE (§4.3.1)
 * ============================================================================
 * Verifies all 8 precondition scenarios for the atomic archival transaction:
 * - Test 1: All Preconditions Met (Clean Baseline) -> Succeeds in dry-run.
 * - Test 2: Mismatched Duplicate Account-Number Linkage -> Throws Precondition Failure.
 * - Test 3: Mismatched Apex Account-Number Linkage -> Throws Precondition Failure.
 * - Test 4: Missing Duplicate WhatsAppAccount Record -> Throws Precondition Failure.
 * - Test 5: Missing Duplicate WhatsAppNumber Record -> Throws Precondition Failure.
 * - Test 6: Missing Apex WhatsAppAccount Record -> Throws Precondition Failure.
 * - Test 7: Missing Apex WhatsAppNumber Record -> Throws Precondition Failure.
 * - Test 8: Duplicate Account references wrong WABA ID -> Throws Precondition Failure.
 * ============================================================================
 */

test('▶ WABA Preconditions & Referential Integrity Suite', async (suite) => {
  let replSet: MongoMemoryReplSet;
  let client: MongoClient;
  let db: Db;

  suite.before(async () => {
    replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
    const uri = replSet.getUri();
    assertSafeTestDatabase(uri);
    client = new MongoClient(uri);
    await client.connect();
    db = client.db('oxiro');
    await provisionArchiveCollections(db);
  });

  suite.after(async () => {
    await client.close();
    await replSet.stop();
  });

  async function seedValidBaseline() {
    try {
      await db.collection('whatsappaccounts').dropIndex('uniq_global_wabaId');
    } catch (_) {}
    try {
      await db.collection('whatsappaccounts').dropIndex('uniq_global_waba_id');
    } catch (_) {}
    try {
      await db.collection('whatsappnumbers').dropIndex('uniq_global_phoneNumberId');
    } catch (_) {}
    try {
      await db.collection('whatsappnumbers').dropIndex('uniq_global_phone_number_id');
    } catch (_) {}

    await db.collection('whatsappaccounts').deleteMany({});
    await db.collection('whatsappnumbers').deleteMany({});
    await db.collection('archived_whatsappaccounts').deleteMany({});
    await db.collection('archived_whatsappnumbers').deleteMany({});
    await db.collection('conversations').deleteMany({});
    await db.collection('messages').deleteMany({});
    await db.collection('campaigns').deleteMany({});
    await db.collection('campaignrecipients').deleteMany({});
    await db.collection('outboundidempotencyledgers').deleteMany({});
    await db.collection('templates').deleteMany({});
    await db.collection('templatemediaassets').deleteMany({});
    await db.collection('template_media.files').deleteMany({});
    await db.collection('template_media.chunks').deleteMany({});
    await db.collection('conversationnotes').deleteMany({});
    await db.collection('responses').deleteMany({});
    await db.collection('followups').deleteMany({});
    await db.collection('inboundmessageledgers').deleteMany({});
    await db.collection('webhookevents').deleteMany({});

    await db.collection('whatsappaccounts').insertMany([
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

    await db.collection('whatsappnumbers').insertMany([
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
  }

  await suite.test('Test 1: All Preconditions Met (Clean Baseline)', async () => {
    await seedValidBaseline();
    const result = await executeWabaArchivalTransaction(client, db, { dryRun: true });
    assert.equal(result.status, 'SUCCESS');
    assert.ok(result.archivedAccountId.equals(DUP_ACCOUNT_ID));
    assert.ok(result.archivedNumberId.equals(DUP_NUMBER_ID));
  });

  await suite.test('Test 2: Mismatched Duplicate Account-Number Linkage', async () => {
    await seedValidBaseline();
    const randomAccountId = new ObjectId();
    await db.collection('whatsappnumbers').updateOne(
      { _id: DUP_NUMBER_ID },
      { $set: { whatsappAccountId: randomAccountId } }
    );

    await assert.rejects(
      executeWabaArchivalTransaction(client, db, { dryRun: true }),
      /Precondition Failure: Duplicate WhatsAppNumber .* whatsappAccountId does not equal duplicate account/
    );
  });

  await suite.test('Test 3: Mismatched Apex Account-Number Linkage', async () => {
    await seedValidBaseline();
    const randomAccountId = new ObjectId();
    await db.collection('whatsappnumbers').updateOne(
      { _id: APEX_NUMBER_ID },
      { $set: { whatsappAccountId: randomAccountId } }
    );

    await assert.rejects(
      executeWabaArchivalTransaction(client, db, { dryRun: true }),
      /Precondition Failure: Apex WhatsAppNumber .* whatsappAccountId does not equal Apex account/
    );
  });

  await suite.test('Test 4: Missing Duplicate WhatsAppAccount Record', async () => {
    await seedValidBaseline();
    await db.collection('whatsappaccounts').deleteOne({ _id: DUP_ACCOUNT_ID });

    await assert.rejects(
      executeWabaArchivalTransaction(client, db, { dryRun: true }),
      /Precondition Failure: Target duplicate WhatsAppAccount .* not found/
    );
  });

  await suite.test('Test 5: Missing Duplicate WhatsAppNumber Record', async () => {
    await seedValidBaseline();
    await db.collection('whatsappnumbers').deleteOne({ _id: DUP_NUMBER_ID });

    await assert.rejects(
      executeWabaArchivalTransaction(client, db, { dryRun: true }),
      /Precondition Failure: Target duplicate WhatsAppNumber .* not found/
    );
  });

  await suite.test('Test 6: Missing Apex WhatsAppAccount Record', async () => {
    await seedValidBaseline();
    await db.collection('whatsappaccounts').deleteOne({ _id: APEX_ACCOUNT_ID });

    await assert.rejects(
      executeWabaArchivalTransaction(client, db, { dryRun: true }),
      /Precondition Failure: Apex Commerce WhatsAppAccount .* missing/
    );
  });

  await suite.test('Test 7: Missing Apex WhatsAppNumber Record', async () => {
    await seedValidBaseline();
    await db.collection('whatsappnumbers').deleteOne({ _id: APEX_NUMBER_ID });

    await assert.rejects(
      executeWabaArchivalTransaction(client, db, { dryRun: true }),
      /Precondition Failure: Apex Commerce WhatsAppNumber .* missing/
    );
  });

  await suite.test('Test 8: Duplicate Account references wrong WABA ID', async () => {
    await seedValidBaseline();
    await db.collection('whatsappaccounts').updateOne(
      { _id: DUP_ACCOUNT_ID },
      { $set: { wabaId: 'wrong_waba_id_9999' } }
    );

    await assert.rejects(
      executeWabaArchivalTransaction(client, db, { dryRun: true }),
      /Precondition Failure: Duplicate record identifiers do not match target conflict parameters/
    );
  });

  await suite.test('Test 9: Apex-style reconnect after duplicate archival and global unique index enforcement', async () => {
    // 1. Seed two tenants with the same wabaId (Dev tenant DUP_ACCOUNT_ID and Apex tenant APEX_ACCOUNT_ID)
    await seedValidBaseline();

    // Verify initial conflict: Apex reconnect check initially detects conflicting account owned by Dev
    const initialConflict = await db.collection('whatsappaccounts').findOne({
      wabaId: TARGET_WABA_ID,
      tenantId: { $ne: APEX_TENANT_ID },
    });
    assert.ok(initialConflict, 'Before archival, conflicting account must be detected');
    assert.equal(initialConflict.tenantId.toString(), TARGET_DEV_TENANT_ID.toString());

    // 2. Run the archival transaction (live apply)
    const archivalResult = await executeWabaArchivalTransaction(client, db, { dryRun: false });
    assert.equal(archivalResult.status, 'SUCCESS');

    // 3. Create the global unique indexes
    await createGlobalUniqueIndexes(db);

    // 4. Assert the owning tenant's reconnect check finds no conflicting account
    const resolvedConflict = await db.collection('whatsappaccounts').findOne({
      wabaId: TARGET_WABA_ID,
      tenantId: { $ne: APEX_TENANT_ID },
    });
    assert.equal(resolvedConflict, null, 'After archival, reconnect check must find 0 conflicting accounts');

    // Assert the owning tenant's record remains present and active
    const owningAccount = await db.collection('whatsappaccounts').findOne({
      wabaId: TARGET_WABA_ID,
      tenantId: APEX_TENANT_ID,
    });
    assert.ok(owningAccount, 'Apex Commerce account must remain active in whatsappaccounts');
    assert.equal(owningAccount._id.toString(), APEX_ACCOUNT_ID.toString());

    // 5. Assert a second insert of that wabaId fails with code 11000
    const rogueTenantId = new ObjectId();
    await assert.rejects(
      db.collection('whatsappaccounts').insertOne({
        _id: new ObjectId(),
        tenantId: rogueTenantId,
        wabaId: TARGET_WABA_ID,
        name: 'Rogue Tenant Duplicate Attempt',
        status: 'ACTIVE',
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
      (err: any) => {
        assert.equal(err.code, 11000, `Expected MongoServerError code 11000, got: ${err.code}`);
        return true;
      }
    );
  });

  await suite.test('Test 10: Malformed event containing target wabaId (nested deep) blocks archival (fail closed)', async () => {
    await seedValidBaseline();
    const rogueEventId = new ObjectId();
    await db.collection('webhookevents').insertOne({
      _id: rogueEventId,
      tenantId: TARGET_DEV_TENANT_ID,
      payload: {
        corrupted_structure: {
          deep_level_1: {
            deep_level_2: [
              { embedded_reference: TARGET_WABA_ID },
            ],
          },
        },
      },
    });

    // Even if caller attempts to acknowledge 1 unparsed webhook, presence of target identifier MUST block archival!
    await assert.rejects(
      executeWabaArchivalTransaction(client, db, { dryRun: true, acknowledgeUnparsedWebhooks: 1 } as any),
      /Integrity Failure: 1 malformed webhook event\(s\) contain target identifiers/
    );
  });

  await suite.test('Test 11: Malformed flattened event without target ids fails closed without explicit acknowledgement', async () => {
    await seedValidBaseline();
    const flattenedEventId = new ObjectId();
    await db.collection('webhookevents').insertOne({
      _id: flattenedEventId,
      tenantId: TARGET_DEV_TENANT_ID,
      payload: {
        event: 'flattened_event_no_ids',
        ping: true,
        custom_field: 'unrelated_data',
      },
    });

    // Calling without acknowledgeUnparsedWebhooks must fail and report the count (1)
    await assert.rejects(
      executeWabaArchivalTransaction(client, db, { dryRun: true }),
      /Unparsed Webhooks Detected: Found 1 unparsed\/malformed webhook event\(s\) not associated with target identifiers/
    );
  });

  await suite.test('Test 12: Malformed flattened event without target ids fails when --acknowledge-unparsed-webhooks differs from count', async () => {
    await seedValidBaseline();
    const flattenedEventId = new ObjectId();
    await db.collection('webhookevents').insertOne({
      _id: flattenedEventId,
      tenantId: TARGET_DEV_TENANT_ID,
      payload: {
        event: 'flattened_event_no_ids',
        ping: true,
      },
    });

    // Acknowledging wrong count (N = 5 when count = 1) must reject
    await assert.rejects(
      executeWabaArchivalTransaction(client, db, { dryRun: true, acknowledgeUnparsedWebhooks: 5 } as any),
      /Unparsed Webhooks Mismatch: --acknowledge-unparsed-webhooks was set to 5, but actual unparsed webhook count is 1/
    );
  });

  await suite.test('Test 13: Malformed flattened event without target ids is non-blocking with matching acknowledgement and records event IDs', async () => {
    await seedValidBaseline();
    const flattenedEventId = new ObjectId();
    await db.collection('webhookevents').insertOne({
      _id: flattenedEventId,
      tenantId: TARGET_DEV_TENANT_ID,
      payload: {
        event: 'flattened_event_no_ids',
        ping: true,
        extra: 'clean_non_target_payload',
      },
    });

    // With exact count acknowledgement (N = 1), archival succeeds and records unparsed webhook event IDs
    const result: any = await executeWabaArchivalTransaction(client, db, { dryRun: true, acknowledgeUnparsedWebhooks: 1 } as any);
    assert.equal(result.status, 'SUCCESS');
    assert.ok(result.unparsedWebhooks, 'Result must include unparsedWebhooks metadata');
    assert.equal(result.unparsedWebhooks.count, 1);
    assert.equal(result.unparsedWebhooks.eventIds.length, 1);
    assert.equal(result.unparsedWebhooks.eventIds[0].toString(), flattenedEventId.toString());
  });
});
