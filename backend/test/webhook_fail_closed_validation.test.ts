import test from 'node:test';
import assert from 'node:assert/strict';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { MongoClient, Db, ObjectId, Binary, Long, Decimal128, Int32, Double } from 'mongodb';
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

    // (c) phoneNumberId 1303957239475438 stored as a Number inside a payload is detected
    const phoneNum = 1303957239475438;
    assert.equal(deepScanPayloadForTargets({ phone_number_id: phoneNum }, targets).hit, true);
    assert.equal(deepScanPayloadForTargets({ nested: { numField: phoneNum } }, targets).hit, true);
    assert.equal(deepScanPayloadForTargets([123, phoneNum, 456], targets).hit, true);

    // (d) Binary/Buffer payload values & fail-closed security invariants
    const rawBuffer = Buffer.from('some binary data without target');
    assert.equal(deepScanPayloadForTargets({ raw: rawBuffer }, targets).hit, false);
    const bsonBinary = new Binary(rawBuffer);
    assert.equal(deepScanPayloadForTargets({ bin: bsonBinary }, targets).hit, false);
    const targetBuffer = Buffer.from(`contains_${TARGET_PHONE_ID}_inside`);
    assert.equal(deepScanPayloadForTargets({ raw: targetBuffer }, targets).hit, true);
    assert.equal(deepScanPayloadForTargets({ bin: new Binary(targetBuffer) }, targets).hit, true);

  });

  await suite.test('Binary whose decode throws blocks with <unscannable>', async () => {
    const targets = [TARGET_WABA_ID, TARGET_PHONE_ID, DUP_ACCOUNT_ID.toHexString(), DUP_NUMBER_ID.toHexString()];
    const throwingBinary = {
      _bsontype: 'Binary',
      get buffer(): Buffer {
        throw new Error('Corrupted binary decode error');
      },
    };
    const throwRes = deepScanPayloadForTargets({ corrupted: throwingBinary }, targets);
    assert.equal(throwRes.hit, true, 'Binary whose decode throws must block');
    assert.equal(throwRes.matchedTarget, '<unscannable>');
  });

  await suite.test('Binary containing the wabaId in utf16le blocks', async () => {
    const targets = [TARGET_WABA_ID, TARGET_PHONE_ID, DUP_ACCOUNT_ID.toHexString(), DUP_NUMBER_ID.toHexString()];
    const utf16Binary = new Binary(Buffer.from(`prefix_${TARGET_WABA_ID}_suffix`, 'utf16le'));
    const utf16Res = deepScanPayloadForTargets({ data: utf16Binary }, targets);
    assert.equal(utf16Res.hit, true, 'Binary containing wabaId in utf16le must block');
    assert.equal(utf16Res.matchedTarget, TARGET_WABA_ID);
  });

  await suite.test('Binary containing it as base64 blocks', async () => {
    const targets = [TARGET_WABA_ID, TARGET_PHONE_ID, DUP_ACCOUNT_ID.toHexString(), DUP_NUMBER_ID.toHexString()];
    const b64EncodedTarget = Buffer.from(TARGET_WABA_ID, 'utf8').toString('base64');
    const base64Binary = new Binary(Buffer.from(`data:text/plain;base64,${b64EncodedTarget}`, 'utf8'));
    const base64Res = deepScanPayloadForTargets({ data: base64Binary }, targets);
    assert.equal(base64Res.hit, true, 'Binary containing wabaId as base64 must block');
    assert.equal(base64Res.matchedTarget, TARGET_WABA_ID);
  });

  await suite.test('A harmless binary with no ids does not block', async () => {
    const targets = [TARGET_WABA_ID, TARGET_PHONE_ID, DUP_ACCOUNT_ID.toHexString(), DUP_NUMBER_ID.toHexString()];
    const harmlessBinary = new Binary(Buffer.from('completely harmless binary payload with no ids whatsoever'));
    const harmlessRes = deepScanPayloadForTargets({ data: harmlessBinary }, targets);
    assert.equal(harmlessRes.hit, false, 'Harmless binary must not block');
  });

  await suite.test('deepScanPayloadForTargets returns hit:false for realistic BSON types without target ids', async () => {
    const targets = [TARGET_WABA_ID, TARGET_PHONE_ID, DUP_ACCOUNT_ID.toHexString(), DUP_NUMBER_ID.toHexString()];
    const cleanBsonEvent = {
      date: new Date('2026-05-15T12:00:00.000Z'),
      objectId: new ObjectId(),
      long: Long.fromNumber(987654321),
      decimal: Decimal128.fromString('1234.56'),
      int32: new Int32(42),
      double: new Double(3.14159),
      nullVal: null,
      undefVal: undefined,
      regex: /^webhook_event_[0-9]+$/i,
      nestedArray: [
        new ObjectId(),
        Long.fromNumber(111222333),
        [new Int32(7), new Double(99.9)],
      ],
      nestedObject: {
        timestamp: new Date('2026-06-01T08:30:00.000Z'),
        subDecimal: Decimal128.fromString('0.001'),
        subRegex: /okiro_clean/,
        subNull: null,
      },
    };
    const res = deepScanPayloadForTargets(cleanBsonEvent, targets);
    assert.equal(res.hit, false, 'Clean event with realistic BSON types must return hit: false');

    // Verify detection if BSON Long or Decimal contains target ID
    assert.equal(deepScanPayloadForTargets({ phoneLong: Long.fromString(TARGET_PHONE_ID) }, targets).hit, true);
    assert.equal(deepScanPayloadForTargets({ wabaDecimal: Decimal128.fromString(TARGET_WABA_ID) }, targets).hit, true);
  });

  await suite.test('Unknown value types must block with <unscannable>, not be skipped', async () => {
    const targets = [TARGET_WABA_ID, TARGET_PHONE_ID, DUP_ACCOUNT_ID.toHexString(), DUP_NUMBER_ID.toHexString()];
    const symRes = deepScanPayloadForTargets(Symbol('unknown_type'), targets);
    assert.equal(symRes.hit, true, 'Symbol type must block');
    assert.equal(symRes.matchedTarget, '<unscannable>');

    const fnRes = deepScanPayloadForTargets({ fn: () => {} }, targets);
    assert.equal(fnRes.hit, true, 'Function type must block');
    assert.equal(fnRes.matchedTarget, '<unscannable>');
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

  await suite.test('Precondition audit with 512 seeded flattened webhook events', async () => {
    // Reset webhookevents collection
    await db.collection('webhookevents').deleteMany({});

    // Seed 512 flattened webhook events with NO target IDs
    const docs = [];
    for (let i = 0; i < 512; i++) {
      docs.push({
        _id: new ObjectId(),
        tenantId: devTenantId,
        payload: {
          event: `flattened_unparsed_${i}`,
          details: { index: i, description: 'malformed event with no target ids' },
        },
      });
    }
    await db.collection('webhookevents').insertMany(docs);

    // (a) 512 seeded flattened webhook events with no target ids, acknowledged with N=512, passes
    const result = await auditWabaArchivalPreconditions(db, {
      devTenantId,
      apexTenantId,
      acknowledgeUnparsedWebhooks: 512,
    });
    assert.equal(result.unparsedWebhooks.count, 512);
    assert.equal(result.unparsedWebhooks.eventIds.length, 512);

    // (b) same, but one event has the target wabaId deep inside: still blocks
    const rogueId = new ObjectId();
    await db.collection('webhookevents').insertOne({
      _id: rogueId,
      tenantId: devTenantId,
      payload: {
        envelope: {
          deep_nested: {
            field: {
              waba_reference: TARGET_WABA_ID,
            },
          },
        },
      },
    });

    await assert.rejects(
      auditWabaArchivalPreconditions(db, {
        devTenantId,
        apexTenantId,
        acknowledgeUnparsedWebhooks: 513,
      }),
      /Integrity Failure: 1 malformed webhook event\(s\) contain target identifiers/
    );
  });
});
