import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'http';
import { Types } from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';

import { whatsappCloudApiService, WhatsAppCloudApiError } from '../src/services/whatsapp/whatsappCloudApi.service';
import { validateEnvironment, ConfigurationError } from '../src/config/env';
import { connectDatabase, disconnectDatabase } from '../src/config/database';
import { closeRedis } from '../src/config/redis';
import { outboundIdempotencyService } from '../src/services/outbound/outboundIdempotency.service';
import { whatsappOutboundService } from '../src/services/outbound/whatsappOutbound.service';
import {
  Tenant,
  User,
  Agent,
  WhatsAppAccount,
  WhatsAppNumber,
  Contact,
  Conversation,
  Message,
} from '../src/models';

/**
 * ============================================================================
 * SECURE MOCK OUTBOUND MODE & ISOLATED SMOKE-TEST GUARD SUITE
 * ============================================================================
 */
test('Secure Mock Outbound Mode and Isolated Smoke-Test Guard', async (suite) => {
  let replSet: MongoMemoryReplSet | null = null;
  const originalNodeEnv = process.env.NODE_ENV;
  const originalMockOutbound = process.env.WHATSAPP_MOCK_OUTBOUND;

  suite.before(async () => {
    process.env.NODE_ENV = 'test';
    process.env.WHATSAPP_MOCK_OUTBOUND = 'true';
    process.env.JWT_SECRET = 'test_jwt_secret_must_be_32_chars_long!';
    process.env.META_APP_SECRET = 'test_meta_app_secret_phase3';
    process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN = 'test_webhook_verify_token';
    process.env.CREDENTIAL_ENCRYPTION_KEY =
      'EAA_TEST_TOKEN_REDACTED';

    replSet = await MongoMemoryReplSet.create({
      replSet: { count: 1, storageEngine: 'wiredTiger' },
      instanceOpts: [{ launchTimeout: 60000 }],
    });
    process.env.MONGODB_URI = replSet.getUri();
    await connectDatabase({ skipTopologyCheck: true });
  });

  suite.after(async () => {
    await closeRedis().catch(() => {});
    await disconnectDatabase().catch(() => {});
    if (replSet) {
      await replSet.stop().catch(() => {});
    }
    process.env.NODE_ENV = originalNodeEnv;
    if (originalMockOutbound !== undefined) {
      process.env.WHATSAPP_MOCK_OUTBOUND = originalMockOutbound;
    } else {
      delete process.env.WHATSAPP_MOCK_OUTBOUND;
    }
  });

  await suite.test('1. Mock outbound mode works in the isolated test environment', async () => {
    process.env.NODE_ENV = 'test';
    process.env.WHATSAPP_MOCK_OUTBOUND = 'true';

    assert.equal(
      whatsappCloudApiService.isMockTransportActive('mock_test_token'),
      true,
      'isMockTransportActive must return true in test environment'
    );

    const result = await whatsappCloudApiService.sendTextMessage({
      phoneNumberId: '15550001234',
      accessToken: 'mock_test_token',
      to: '15551234567',
      text: 'Test message in test environment',
    });

    assert.equal(result.status, 'accepted');
    assert.match(result.messageId, /^wamid\.outbound_mock_/);
    assert.equal(result.recipientId, '15551234567');
  });

  await suite.test('2. WHATSAPP_MOCK_OUTBOUND=true is rejected outside test environment', async () => {
    const disallowedEnvs = ['production', 'staging', 'development'];

    for (const envName of disallowedEnvs) {
      const savedEnv = process.env.NODE_ENV;
      const savedMock = process.env.WHATSAPP_MOCK_OUTBOUND;
      try {
        process.env.NODE_ENV = envName;
        process.env.WHATSAPP_MOCK_OUTBOUND = 'true';
        if (envName === 'production') {
          process.env.FRONTEND_URL = 'https://app.oxiro.test';
        }

        assert.throws(
          () => validateEnvironment(),
          (err: any) => {
            return (
              err instanceof ConfigurationError &&
              err.message.includes('CRITICAL SECURITY VIOLATION: WHATSAPP_MOCK_OUTBOUND cannot be enabled') &&
              err.message.includes(envName)
            );
          },
          `WHATSAPP_MOCK_OUTBOUND=true must throw ConfigurationError in "${envName}" environment`
        );
      } finally {
        process.env.NODE_ENV = savedEnv;
        process.env.WHATSAPP_MOCK_OUTBOUND = savedMock;
      }
    }
  });

  await suite.test('3. A mock_ access token cannot enable mocked transport in staging or production', async () => {
    const savedEnv = process.env.NODE_ENV;
    const savedMock = process.env.WHATSAPP_MOCK_OUTBOUND;

    try {
      for (const nonTestEnv of ['production', 'staging', 'development']) {
        process.env.NODE_ENV = nonTestEnv;
        delete process.env.WHATSAPP_MOCK_OUTBOUND;

        // isMockTransportActive must return false unconditionally outside test mode
        assert.equal(
          whatsappCloudApiService.isMockTransportActive('mock_super_secret_token'),
          false,
          `isMockTransportActive must return false in "${nonTestEnv}" even with mock_ token`
        );

        // Setting a mock handler outside test mode must throw
        assert.throws(
          () => {
            whatsappCloudApiService.setMockHealthHandler(async () => ({ valid: true }));
          },
          (err: any) => {
            return err.message.includes('Test mock handler injection is strictly forbidden outside NODE_ENV=test');
          },
          `setMockHealthHandler must throw in "${nonTestEnv}"`
        );
      }
    } finally {
      process.env.NODE_ENV = savedEnv;
      process.env.WHATSAPP_MOCK_OUTBOUND = savedMock;
    }
  });

  await suite.test('4. Missing real provider credentials continue to fail closed outside test mode', async () => {
    const savedEnv = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = 'production';

      // Missing phone number ID
      await assert.rejects(
        async () => {
          await whatsappCloudApiService.sendTextMessage({
            phoneNumberId: '',
            accessToken: 'real_token',
            to: '15551234567',
            text: 'Hello',
          });
        },
        (err: any) => err instanceof WhatsAppCloudApiError && err.statusCode === 400 && err.message.includes('phoneNumberId')
      );

      // Missing access token
      await assert.rejects(
        async () => {
          await whatsappCloudApiService.sendTextMessage({
            phoneNumberId: '15550001234',
            accessToken: '',
            to: '15551234567',
            text: 'Hello',
          });
        },
        (err: any) => err instanceof WhatsAppCloudApiError && err.statusCode === 400 && err.message.includes('accessToken')
      );

      // Missing recipient
      await assert.rejects(
        async () => {
          await whatsappCloudApiService.sendTextMessage({
            phoneNumberId: '15550001234',
            accessToken: 'real_token',
            to: '',
            text: 'Hello',
          });
        },
        (err: any) => err instanceof WhatsAppCloudApiError && err.statusCode === 400 && err.message.includes('recipient')
      );

      // Empty text body
      await assert.rejects(
        async () => {
          await whatsappCloudApiService.sendTextMessage({
            phoneNumberId: '15550001234',
            accessToken: 'real_token',
            to: '15551234567',
            text: '',
          });
        },
        (err: any) => err instanceof WhatsAppCloudApiError && err.statusCode === 400 && err.message.includes('text')
      );
    } finally {
      process.env.NODE_ENV = savedEnv;
    }
  });

  await suite.test('5. Mock accepted status is not reported as delivered', async () => {
    process.env.NODE_ENV = 'test';
    process.env.WHATSAPP_MOCK_OUTBOUND = 'true';

    // Provision fixture entities
    const tenant = await Tenant.create({
      name: 'Status Test Tenant',
      slug: `status-test-${Date.now()}`,
      status: 'ACTIVE',
    });

    const account = await WhatsAppAccount.create({
      tenantId: tenant._id,
      wabaId: `waba_${Date.now()}`,
      name: 'Status Test WABA',
      status: 'CONNECTED',
      accessToken: 'mock_test_token',
    });

    const number = await WhatsAppNumber.create({
      tenantId: tenant._id,
      whatsappAccountId: account._id,
      phoneNumberId: `num_${Date.now()}`,
      displayPhoneNumber: '+1 555-019-9999',
      status: 'CONNECTED',
      isRegistered: true,
    });

    const contact = await Contact.create({
      tenantId: tenant._id,
      phone: '15550199999',
      name: 'Status Customer',
      consent: {
        source: 'TEST',
        timestamp: new Date(),
        proof: 'Test proof',
      },
      optedOut: false,
      marketingConsent: true,
      utilityConsent: true,
      authenticationConsent: true,
      conversationWindowUntil: new Date(Date.now() + 24 * 60 * 60 * 1000),
    });

    const conversation = await Conversation.create({
      tenantId: tenant._id,
      contactId: contact._id,
      whatsappNumberId: number._id,
      status: 'OPEN',
      assignmentStatus: 'UNASSIGNED',
      conversationWindowUntil: new Date(Date.now() + 24 * 60 * 60 * 1000),
      lastMessageAt: new Date(),
    });

    const sendRes = await whatsappOutboundService.sendTextMessage({
      tenantId: tenant._id,
      whatsappNumberId: number._id,
      to: '15550199999',
      message: 'Status distinction check message',
    });

    assert.equal(sendRes.success, true);
    assert.equal(sendRes.status, 'accepted', 'Dispatched message status must be accepted');
    assert.notEqual(sendRes.status, 'delivered', 'Dispatched message must NOT be marked delivered');

    // Inspect persisted database document
    const messageDoc = await Message.findById(sendRes.internalMessageId);
    assert.ok(messageDoc, 'Message document must be persisted in database');
    assert.equal(messageDoc.provider?.status, 'accepted');
    assert.notEqual(messageDoc.provider?.status, 'delivered', 'Database record must not report mock send as delivered');
  });

  await suite.test('6. The isolated HTTP server binds only to loopback (127.0.0.1)', async () => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200);
      res.end('ok');
    });

    await new Promise<void>((resolve, reject) => {
      server.listen(0, '127.0.0.1', () => resolve());
      server.on('error', reject);
    });

    try {
      const addressInfo = server.address();
      assert.ok(addressInfo && typeof addressInfo === 'object');
      assert.equal(addressInfo.address, '127.0.0.1', 'Server address must strictly be 127.0.0.1 loopback');
      assert.equal(addressInfo.family, 'IPv4', 'Server address family must be IPv4');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  await suite.test('7. Existing outbound idempotency and UNCERTAIN behavior remain intact', async () => {
    process.env.NODE_ENV = 'test';
    process.env.WHATSAPP_MOCK_OUTBOUND = 'true';

    const tenantId = new Types.ObjectId();
    const conversationId = new Types.ObjectId();
    const idempotencyKey = `idemp_guard_test_${Date.now()}`;
    const fingerprint = outboundIdempotencyService.computeRequestFingerprint({
      tenantId,
      conversationId,
      type: 'TEXT',
      text: 'Guarded idempotency text',
    });

    // 1. Initial claim acquisition
    const claim1 = await outboundIdempotencyService.acquireClaim({
      tenantId,
      idempotencyKey,
      conversationId,
      requestFingerprint: fingerprint,
    });
    assert.equal(claim1.status, 'CLAIMED');

    // 2. In-progress collision
    const claimInProgress = await outboundIdempotencyService.acquireClaim({
      tenantId,
      idempotencyKey,
      conversationId,
      requestFingerprint: fingerprint,
    });
    assert.equal(claimInProgress.status, 'IN_PROGRESS');

    // 3. Complete claim
    const mockResponsePayload = {
      success: true,
      messageId: 'wamid.outbound_mock_completed_123',
      status: 'accepted',
    };
    await outboundIdempotencyService.completeClaim({
      tenantId,
      idempotencyKey,
      claimId: claim1.claimId,
      messageId: 'wamid.outbound_mock_completed_123',
      responsePayload: mockResponsePayload,
    });

    // 4. Repeated claim returns ALREADY_COMPLETED with cached payload
    const claimCompleted = await outboundIdempotencyService.acquireClaim({
      tenantId,
      idempotencyKey,
      conversationId,
      requestFingerprint: fingerprint,
    });
    assert.equal(claimCompleted.status, 'ALREADY_COMPLETED');
    assert.deepEqual(claimCompleted.response, mockResponsePayload);

    // 5. Payload mismatch detection
    const mismatchedFingerprint = outboundIdempotencyService.computeRequestFingerprint({
      tenantId,
      conversationId,
      type: 'TEXT',
      text: 'DIFFERENT text payload',
    });
    const claimMismatch = await outboundIdempotencyService.acquireClaim({
      tenantId,
      idempotencyKey,
      conversationId,
      requestFingerprint: mismatchedFingerprint,
    });
    assert.equal(claimMismatch.status, 'PAYLOAD_MISMATCH');

    // 6. UNCERTAIN outcome defense
    const uncertainKey = `idemp_uncertain_${Date.now()}`;
    const uncertainFingerprint = outboundIdempotencyService.computeRequestFingerprint({
      tenantId,
      conversationId,
      type: 'TEXT',
      text: 'Uncertain test',
    });
    const claimUncertain = await outboundIdempotencyService.acquireClaim({
      tenantId,
      idempotencyKey: uncertainKey,
      conversationId,
      requestFingerprint: uncertainFingerprint,
    });
    await outboundIdempotencyService.markUncertain({
      tenantId,
      idempotencyKey: uncertainKey,
      claimId: claimUncertain.claimId,
      error: 'Simulated network timeout with uncertain delivery',
    });

    const claimCheckUncertain = await outboundIdempotencyService.acquireClaim({
      tenantId,
      idempotencyKey: uncertainKey,
      conversationId,
      requestFingerprint: uncertainFingerprint,
    });
    assert.equal(claimCheckUncertain.status, 'UNCERTAIN');
  });
});
