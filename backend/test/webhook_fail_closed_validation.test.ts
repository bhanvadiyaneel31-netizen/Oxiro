import test from 'node:test';
import assert from 'node:assert/strict';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { MongoClient, Db, ObjectId } from 'mongodb';
import {
  buildMalformedWebhookQuery,
  deepScanPayloadForTargets,
  auditWabaArchivalPreconditions,
  assertSafeTestDatabase,
  TARGET_WABA_ID,
  TARGET_PHONE_ID,
  DUP_ACCOUNT_ID,
  DUP_NUMBER_ID,
  APEX_ACCOUNT_ID,
  APEX_NUMBER_ID,
} from '../../scripts/migrate_test_to_oxiro';

/**
 * ============================================================================
 * WEBHOOK FAIL-CLOSED & DEPENDENCY QUERY TEST SUITE (§2.5)
 * ============================================================================
 * Asserts query selectivity and fail-closed safety across all 18 Meta Cloud API
 * webhook fixtures defined in the authoritative resolution plan:
 *
 * - Fixtures 1-6: Target-associated valid webhooks (must block archival via dependency queries).
 * - Fixtures 7-12, 14, 15, 17, 18: Malformed webhooks under Dev Tenant (must fail closed via buildMalformedWebhookQuery).
 * - Fixture 13: Malformed unassigned webhook (tenantId: null) (must fail closed).
 * - Fixture 16: Clean unrelated unassigned webhook (must NOT block archival).
 * ============================================================================
 */

test('▶ Webhook Fail-Closed & Dependency Query Specification Suite', async (suite) => {
  let mongod: MongoMemoryServer;
  let client: MongoClient;
  let db: Db;

  const devTenantId = new ObjectId('6ac0e3055b071063bc54509b');
  const apexTenantId = new ObjectId('6acf0ae45072b6864493cade');
  const targetWabaId = '2051657052221590';
  const targetPhoneId = '1303957239475438';

  suite.before(async () => {
    mongod = await MongoMemoryServer.create();
    const uri = mongod.getUri();
    assertSafeTestDatabase(uri);
    client = new MongoClient(uri);
    await client.connect();
    db = client.db('test_webhook_validation');
  });

  suite.after(async () => {
    await client.close();
    await mongod.stop();
  });

  suite.beforeEach(async () => {
    await db.collection('webhookevents').deleteMany({});
  });

  await suite.test('Fixtures 1-6: Valid target-associated webhooks match dependency queries and block archival', async () => {
    const validFixtures = [
      // Fixture 1: Standard Inbound Message
      {
        _id: new ObjectId(),
        tenantId: devTenantId,
        payload: {
          object: 'whatsapp_business_account',
          entry: [
            {
              id: targetWabaId,
              changes: [
                {
                  value: {
                    messaging_product: 'whatsapp',
                    metadata: { display_phone_number: '15556357624', phone_number_id: targetPhoneId },
                    messages: [{ from: '15551234567', id: 'wamid.HBgL...', text: { body: 'Hello' } }],
                  },
                  field: 'messages',
                },
              ],
            },
          ],
        },
      },
      // Fixture 2: Delivery Status Receipt
      {
        _id: new ObjectId(),
        tenantId: devTenantId,
        payload: {
          object: 'whatsapp_business_account',
          entry: [
            {
              id: targetWabaId,
              changes: [
                {
                  value: {
                    messaging_product: 'whatsapp',
                    metadata: { display_phone_number: '15556357624', phone_number_id: targetPhoneId },
                    statuses: [{ id: 'wamid.HBgL...', status: 'delivered', recipient_id: '15551234567' }],
                  },
                  field: 'messages',
                },
              ],
            },
          ],
        },
      },
      // Fixture 3: Multi-Entry Batch
      {
        _id: new ObjectId(),
        tenantId: devTenantId,
        payload: {
          object: 'whatsapp_business_account',
          entry: [
            {
              id: targetWabaId,
              changes: [
                {
                  value: {
                    messaging_product: 'whatsapp',
                    metadata: { phone_number_id: targetPhoneId },
                    messages: [{ text: { body: 'Batch 1' } }],
                  },
                  field: 'messages',
                },
              ],
            },
            {
              id: '1111222233334444',
              changes: [
                {
                  value: {
                    messaging_product: 'whatsapp',
                    metadata: { phone_number_id: '999988887777' },
                    messages: [{ text: { body: 'Batch 2' } }],
                  },
                  field: 'messages',
                },
              ],
            },
          ],
        },
      },
      // Fixture 4: Multi-Change Batch
      {
        _id: new ObjectId(),
        tenantId: devTenantId,
        payload: {
          object: 'whatsapp_business_account',
          entry: [
            {
              id: targetWabaId,
              changes: [
                {
                  value: {
                    messaging_product: 'whatsapp',
                    metadata: { phone_number_id: targetPhoneId },
                    messages: [{ text: { body: 'Msg' } }],
                  },
                  field: 'messages',
                },
                {
                  value: {
                    messaging_product: 'whatsapp',
                    metadata: { phone_number_id: targetPhoneId },
                    statuses: [{ status: 'read' }],
                  },
                  field: 'messages',
                },
              ],
            },
          ],
        },
      },
      // Fixture 5: Account/Template Update Without Metadata
      {
        _id: new ObjectId(),
        tenantId: devTenantId,
        payload: {
          object: 'whatsapp_business_account',
          entry: [
            {
              id: targetWabaId,
              changes: [
                {
                  value: {
                    event: 'APPROVED',
                    message_template_id: '12345678',
                    message_template_name: 'test_tpl',
                  },
                  field: 'message_template_status_update',
                },
              ],
            },
          ],
        },
      },
      // Fixture 6: Mixed Multi-Entry Split Identifiers
      {
        _id: new ObjectId(),
        tenantId: devTenantId,
        payload: {
          object: 'whatsapp_business_account',
          entry: [
            {
              id: 'other_waba_id',
              changes: [
                {
                  value: {
                    messaging_product: 'whatsapp',
                    metadata: { phone_number_id: targetPhoneId },
                    messages: [{ text: { body: 'Split entry' } }],
                  },
                  field: 'messages',
                },
              ],
            },
          ],
        },
      },
    ];

    await db.collection('webhookevents').insertMany(validFixtures);

    // Assert dependency query 2.14.1 detects WABA matches
    const wabaCount = await db.collection('webhookevents').countDocuments({
      'payload.entry.id': targetWabaId,
      tenantId: { $ne: apexTenantId },
    });
    assert.equal(wabaCount, 5, 'Should match 5 events with target WABA');

    // Assert dependency query 2.14.2 detects Phone matches
    const phoneCount = await db.collection('webhookevents').countDocuments({
      'payload.entry.changes.value.metadata.phone_number_id': targetPhoneId,
      tenantId: { $ne: apexTenantId },
    });
    assert.equal(phoneCount, 5, 'Should match 5 events with target phone number ID');

    // Assert clean well-formed events produce 0 malformed detections
    const malformedCount = await db.collection('webhookevents').countDocuments(
      buildMalformedWebhookQuery(devTenantId)
    );
    assert.equal(malformedCount, 0, 'Clean valid fixtures must not be flagged as malformed');
  });

  await suite.test('Fixtures 7-12, 14, 15, 17, 18: Malformed webhooks under Dev Tenant fail closed', async () => {
    const malformedDevFixtures = [
      // Fixture 7a: Null entry
      { _id: new ObjectId(), tenantId: devTenantId, payload: { object: 'whatsapp_business_account', entry: null } },
      // Fixture 7b: Entry array containing null
      { _id: new ObjectId(), tenantId: devTenantId, payload: { object: 'whatsapp_business_account', entry: [null] } },
      // Fixture 8: Non-array changes at index 0
      { _id: new ObjectId(), tenantId: devTenantId, payload: { entry: [{ id: targetWabaId, changes: 'invalid_string' }] } },
      // Fixture 9: Malformed second entry in multi-entry batch
      {
        _id: new ObjectId(),
        tenantId: devTenantId,
        payload: {
          entry: [
            { id: targetWabaId, changes: [{ value: { metadata: { phone_number_id: '123' } } }] },
            { id: targetWabaId, changes: null },
          ],
        },
      },
      // Fixture 10: Malformed change object at later position
      {
        _id: new ObjectId(),
        tenantId: devTenantId,
        payload: {
          entry: [
            {
              id: targetWabaId,
              changes: [
                { value: { metadata: { phone_number_id: '123' } } },
                null,
              ],
            },
          ],
        },
      },
      // Fixture 11: Malformed metadata (primitive instead of object)
      {
        _id: new ObjectId(),
        tenantId: devTenantId,
        payload: {
          entry: [
            {
              id: targetWabaId,
              changes: [{ field: 'messages', value: { metadata: 'not-an-object' } }],
            },
          ],
        },
      },
      // Fixture 12: Arrays containing mixed primitives and nulls
      {
        _id: new ObjectId(),
        tenantId: devTenantId,
        payload: {
          entry: [
            {
              id: targetWabaId,
              changes: [null, { field: 'messages', value: null }],
            },
          ],
        },
      },
      // Fixture 14: Malformed third entry in array
      {
        _id: new ObjectId(),
        tenantId: devTenantId,
        payload: {
          entry: [
            { id: targetWabaId, changes: [{ value: { metadata: { phone_number_id: '123' } } }] },
            { id: targetWabaId, changes: [{ value: { metadata: { phone_number_id: '456' } } }] },
            42, // Non-object entry
          ],
        },
      },
      // Fixture 15: Deeply nested corrupted metadata type (array phone_number_id)
      {
        _id: new ObjectId(),
        tenantId: devTenantId,
        payload: {
          entry: [
            {
              id: targetWabaId,
              changes: [
                { value: { metadata: { phone_number_id: ['1303957239475438'] } } },
              ],
            },
          ],
        },
      },
      // Fixture 17: Missing or non-string entry.id
      {
        _id: new ObjectId(),
        tenantId: devTenantId,
        payload: {
          entry: [
            { changes: [{ value: { metadata: { phone_number_id: '123' } } }] }, // missing id
          ],
        },
      },
      // Fixture 18: Malformed messages field (string instead of array)
      {
        _id: new ObjectId(),
        tenantId: devTenantId,
        payload: {
          entry: [
            {
              id: targetWabaId,
              changes: [
                { value: { metadata: { phone_number_id: '123' }, messages: 'invalid_messages_string' } },
              ],
            },
          ],
        },
      },
    ];

    await db.collection('webhookevents').insertMany(malformedDevFixtures);

    const malformedCount = await db.collection('webhookevents').countDocuments(
      buildMalformedWebhookQuery(devTenantId)
    );
    assert.equal(malformedCount, malformedDevFixtures.length, 'All malformed Dev fixtures must be caught by query');
  });

  await suite.test('Fixture 13: Corrupted unassigned event (tenantId: null) fails closed', async () => {
    const unassignedMalformed = {
      _id: new ObjectId(),
      tenantId: null,
      payload: {
        object: 'whatsapp_business_account',
        entry: 'not-an-array',
      },
    };
    await db.collection('webhookevents').insertOne(unassignedMalformed);

    const malformedCount = await db.collection('webhookevents').countDocuments(
      buildMalformedWebhookQuery(devTenantId)
    );
    assert.equal(malformedCount, 1, 'Corrupted unassigned event must be caught by malformed query');
  });

  await suite.test('Fixture 16: Clean unrelated quarantined event does NOT block archival', async () => {
    const unrelatedQuarantined = {
      _id: new ObjectId(),
      tenantId: null,
      payload: {
        object: 'whatsapp_business_account',
        entry: [
          {
            id: '999988887777',
            changes: [
              {
                value: {
                  messaging_product: 'whatsapp',
                  metadata: { phone_number_id: '888877776666' },
                  messages: [{ text: { body: 'Clean' } }],
                },
                field: 'messages',
              },
            ],
          },
        ],
      },
    };
    await db.collection('webhookevents').insertOne(unrelatedQuarantined);

    // Target dependency query
    const targetCount = await db.collection('webhookevents').countDocuments({
      $and: [
        { $or: [{ tenantId: null }, { tenantId: { $exists: false } }] },
        {
          $or: [
            { 'payload.entry.id': targetWabaId },
            { 'payload.entry.changes.value.metadata.phone_number_id': targetPhoneId },
          ],
        },
      ],
    });
    assert.equal(targetCount, 0, 'Unrelated quarantined event must NOT match target WABA/Phone');

    // Malformed query
    const malformedCount = await db.collection('webhookevents').countDocuments(
      buildMalformedWebhookQuery(devTenantId)
    );
    assert.equal(malformedCount, 0, 'Clean unrelated quarantined event must NOT be flagged as malformed');
  });

  await suite.test('deepScanPayloadForTargets recursively detects target identifiers across all keys and values', async () => {
    const targets = [TARGET_WABA_ID, TARGET_PHONE_ID, DUP_ACCOUNT_ID.toHexString(), DUP_NUMBER_ID.toHexString()];

    // Hit on string value
    assert.equal(deepScanPayloadForTargets({ a: { b: `prefix_${TARGET_WABA_ID}_suffix` } }, targets).hit, true);
    // Hit on key
    assert.equal(deepScanPayloadForTargets({ [TARGET_PHONE_ID]: 'some_value' }, targets).hit, true);
    // Hit on ObjectId hex
    assert.equal(deepScanPayloadForTargets({ nested: [DUP_ACCOUNT_ID] }, targets).hit, true);
    // Hit on dev number
    assert.equal(deepScanPayloadForTargets({ deep: { items: [{ num: DUP_NUMBER_ID.toHexString() }] } }, targets).hit, true);
    // No hit on clean unrelated payload
    assert.equal(deepScanPayloadForTargets({ event: 'ping', status: 'delivered', id: 'unrelated_999' }, targets).hit, false);
    // No hit on empty / null / primitives
    assert.equal(deepScanPayloadForTargets(null, targets).hit, false);
    assert.equal(deepScanPayloadForTargets(42, targets).hit, false);
    assert.equal(deepScanPayloadForTargets('random string without target ids', targets).hit, false);
  });

  await suite.test('auditWabaArchivalPreconditions enforces --acknowledge-unparsed-webhooks with exact count', async () => {
    // Seed prerequisite accounts & numbers for auditWabaArchivalPreconditions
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
    await db.collection('webhookevents').deleteMany({});

    await db.collection('whatsappaccounts').insertMany([
      { _id: DUP_ACCOUNT_ID, tenantId: devTenantId, wabaId: TARGET_WABA_ID, name: 'Dev Duplicate' },
      { _id: APEX_ACCOUNT_ID, tenantId: apexTenantId, wabaId: TARGET_WABA_ID, name: 'Apex Primary' },
    ]);
    await db.collection('whatsappnumbers').insertMany([
      { _id: DUP_NUMBER_ID, tenantId: devTenantId, phoneNumberId: TARGET_PHONE_ID, whatsappAccountId: DUP_ACCOUNT_ID },
      { _id: APEX_NUMBER_ID, tenantId: apexTenantId, phoneNumberId: TARGET_PHONE_ID, whatsappAccountId: APEX_ACCOUNT_ID },
    ]);

    // Insert 2 flattened malformed events without target IDs
    const ev1 = new ObjectId();
    const ev2 = new ObjectId();
    await db.collection('webhookevents').insertMany([
      { _id: ev1, tenantId: devTenantId, payload: { event: 'flattened_1' } },
      { _id: ev2, tenantId: null, payload: { event: 'flattened_2', custom_attr: 'foo' } },
    ]);

    // 1. Unacknowledged fails with exact count 2
    await assert.rejects(
      auditWabaArchivalPreconditions(db, { devTenantId, apexTenantId }),
      /Unparsed Webhooks Detected: Found 2 unparsed\/malformed webhook event\(s\)/
    );

    // 2. Wrong N (e.g. N = 1 or N = 3) fails
    await assert.rejects(
      auditWabaArchivalPreconditions(db, { devTenantId, apexTenantId, acknowledgeUnparsedWebhooks: 1 }),
      /Unparsed Webhooks Mismatch: --acknowledge-unparsed-webhooks was set to 1, but actual unparsed webhook count is 2/
    );
    await assert.rejects(
      auditWabaArchivalPreconditions(db, { devTenantId, apexTenantId, acknowledgeUnparsedWebhooks: 3 }),
      /Unparsed Webhooks Mismatch: --acknowledge-unparsed-webhooks was set to 3, but actual unparsed webhook count is 2/
    );

    // 3. Exact N = 2 succeeds and returns event IDs
    const result = await auditWabaArchivalPreconditions(db, { devTenantId, apexTenantId, acknowledgeUnparsedWebhooks: 2 });
    assert.equal(result.unparsedWebhooks.count, 2);
    assert.equal(result.unparsedWebhooks.eventIds.length, 2);
    const ids = result.unparsedWebhooks.eventIds.map(id => id.toString());
    assert.ok(ids.includes(ev1.toString()));
    assert.ok(ids.includes(ev2.toString()));

    // 4. If a 3rd event with deeply nested target wabaId is inserted, it BLOCKS even with acknowledgement
    await db.collection('webhookevents').insertOne({
      _id: new ObjectId(),
      tenantId: devTenantId,
      payload: { deep: { level: { waba: TARGET_WABA_ID } } },
    });
    await assert.rejects(
      auditWabaArchivalPreconditions(db, { devTenantId, apexTenantId, acknowledgeUnparsedWebhooks: 3 }),
      /Integrity Failure: 1 malformed webhook event\(s\) contain target identifiers/
    );
  });
});
