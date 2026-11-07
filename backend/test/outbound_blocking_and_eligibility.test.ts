import test from 'node:test';
import assert from 'node:assert/strict';
import { Types } from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';

import {
  whatsappCloudApiService,
  WhatsAppCloudApiError,
} from '../src/services/whatsapp/whatsappCloudApi.service';
import { connectDatabase, disconnectDatabase } from '../src/config/database';
import { closeRedis, getRedisClient } from '../src/config/redis';
import {
  whatsappOutboundService,
  OutboundEligibilityError,
} from '../src/services/outbound/whatsappOutbound.service';
import { outboundRateLimiterService } from '../src/services/limiter/outboundRateLimiter.service';
import {
  Tenant,
  User,
  Agent,
  WhatsAppAccount,
  WhatsAppNumber,
  Contact,
  Conversation,
  Template,
} from '../src/models';

/**
 * ============================================================================
 * PHASE 6: OUTBOUND MESSAGE BLOCKING & ELIGIBILITY REGRESSION TEST SUITE
 * ============================================================================
 * Covers 10 mandatory verification scenarios:
 * 1. Approved marketing template with frequency cap exceeded
 * 2. Approved utility template (not blocked by marketing frequency cap)
 * 3. Authentication template (not blocked by marketing frequency cap)
 * 4. Human-agent text message (not blocked by marketing frequency cap in 24h window)
 * 5. Human-agent template message (correct category enforcement)
 * 6. Contact with marketing opt-out (blocks marketing, permits utility)
 * 7. Contact with phone-number-specific opt-out
 * 8. Open vs. closed service windows (freeform text vs. approved template)
 * 9. Internal eligibility rejection without a Meta API call (callCount invariant)
 * 10. Meta error response when API is called (Error 131005 handling & quota rollback)
 * ============================================================================
 */
test('Outbound Message Blocking and Compliance Regression Suite', async (suite) => {
  let replSet: MongoMemoryReplSet | null = null;
  const originalNodeEnv = process.env.NODE_ENV;
  const originalMockOutbound = process.env.WHATSAPP_MOCK_OUTBOUND;

  let tenantId: Types.ObjectId;
  let whatsappAccountId: Types.ObjectId;
  let whatsappNumberId: Types.ObjectId;
  let agentId: Types.ObjectId;
  const phoneNumberId = '1303957239475438';
  const recipientPhone = '919426722427';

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

    // Seed baseline tenant, user, agent, WABA account, and WhatsApp number
    tenantId = new Types.ObjectId();
    await Tenant.create({
      _id: tenantId,
      name: 'Test Tenant Corp',
      slug: `tenant-${Date.now()}`,
      status: 'ACTIVE',
    });

    const user = await User.create({
      tenantId,
      displayName: 'Agent Smith',
      email: `agent-${Date.now()}@example.com`,
      passwordHash: 'argon2_dummy_hash_for_testing',
      role: 'AGENT',
    });

    const agent = await Agent.create({
      tenantId,
      userId: user._id,
      displayName: 'Agent Smith',
      email: user.email,
      routingStatus: 'ONLINE',
      activeConversationsCount: 0,
      maxWorkload: 10,
    });
    agentId = agent._id;

    const wabaAccount = await WhatsAppAccount.create({
      tenantId,
      wabaId: 'waba_test_123456',
      name: 'Primary Test WABA',
      status: 'CONNECTED',
      accessToken: 'mock_access_token_for_tests',
    });
    whatsappAccountId = wabaAccount._id;

    const numberDoc = await WhatsAppNumber.create({
      tenantId,
      whatsappAccountId: wabaAccount._id,
      phoneNumberId,
      displayPhoneNumber: '+1 555-0199',
      verifiedName: 'Test Business Account',
      qualityRating: 'GREEN',
      isActive: true,
    });
    whatsappNumberId = numberDoc._id;
  });

  suite.after(async () => {
    await closeRedis().catch(() => { });
    await disconnectDatabase().catch(() => { });
    if (replSet) {
      await replSet.stop().catch(() => { });
    }
    process.env.NODE_ENV = originalNodeEnv;
    if (originalMockOutbound !== undefined) {
      process.env.WHATSAPP_MOCK_OUTBOUND = originalMockOutbound;
    } else {
      delete process.env.WHATSAPP_MOCK_OUTBOUND;
    }
  });

  // Helper to reset Redis limiter keys for clean test state
  const resetLimiterForContact = async (contactId: Types.ObjectId) => {
    await outboundRateLimiterService.resetRateLimits(tenantId, whatsappNumberId, contactId);
  };

  // Scenario 1: Approved marketing template with frequency cap exceeded
  await suite.test('1. Approved marketing template with frequency cap exceeded', async () => {
    const contact = await Contact.create({
      tenantId,
      phone: `919426${Math.floor(100000 + Math.random() * 900000)}`,
      stage: 'CLIENT',
      optedOut: false,
    });
    await resetLimiterForContact(contact._id);

    const mktTemplate = await Template.create({
      tenantId,
      name: 'spring_marketing_promo',
      language: 'en_US',
      category: 'MARKETING',
      status: 'APPROVED',
      variableCount: 0,
      components: [{ type: 'BODY', text: 'Spring sale is now live!' }],
    });

    whatsappCloudApiService.resetCallCount();

    // 1st, 2nd, 3rd sends succeed (frequency limit is 3 per week)
    await whatsappOutboundService.sendTemplateMessage({
      tenantId,
      whatsappNumberId,
      to: contact.phone,
      templateId: mktTemplate._id,
    });
    await whatsappOutboundService.sendTemplateMessage({
      tenantId,
      whatsappNumberId,
      to: contact.phone,
      templateId: mktTemplate._id,
    });
    await whatsappOutboundService.sendTemplateMessage({
      tenantId,
      whatsappNumberId,
      to: contact.phone,
      templateId: mktTemplate._id,
    });

    const callsBeforeBlock = whatsappCloudApiService.getCallCount();
    assert.strictEqual(callsBeforeBlock, 3);

    // 4th send must be rejected internally by the frequency limiter
    await assert.rejects(
      async () => {
        await whatsappOutboundService.sendTemplateMessage({
          tenantId,
          whatsappNumberId,
          to: contact.phone,
          templateId: mktTemplate._id,
        });
      },
      (err: any) => {
        assert.ok(err instanceof OutboundEligibilityError);
        assert.strictEqual(err.rule, 'FREQUENCY_CAP_EXCEEDED');
        assert.ok(err.retryAfterSec > 0);
        return true;
      }
    );

    // Meta API must NOT have been called for the 4th blocked attempt
    assert.strictEqual(whatsappCloudApiService.getCallCount(), callsBeforeBlock);
  });

  // Scenario 2: Approved utility template (never blocked by marketing frequency cap)
  await suite.test('2. Approved utility template is NOT blocked when marketing cap is exceeded', async () => {
    const contact = await Contact.create({
      tenantId,
      phone: `919426${Math.floor(100000 + Math.random() * 900000)}`,
      stage: 'CLIENT',
      optedOut: false,
    });
    await resetLimiterForContact(contact._id);

    // Manually saturate marketing frequency cap
    const redis = getRedisClient();
    const freqKey = outboundRateLimiterService.getFrequencyKey(String(tenantId), String(contact._id), '7d');
    await redis.set(freqKey, '5', 'EX', 86400);

    const utilityTemplate = await Template.create({
      tenantId,
      name: 'order_receipt_utility',
      language: 'en_US',
      category: 'UTILITY',
      status: 'APPROVED',
      variableCount: 0,
      components: [{ type: 'BODY', text: 'Your order has been confirmed.' }],
    });

    const res = await whatsappOutboundService.sendTemplateMessage({
      tenantId,
      whatsappNumberId,
      to: contact.phone,
      templateId: utilityTemplate._id,
    });

    assert.strictEqual(res.success, true);
    assert.ok(res.messageId);
  });

  // Scenario 3: Authentication template (never blocked by marketing frequency cap)
  await suite.test('3. Authentication template is NOT blocked when marketing cap is exceeded', async () => {
    const contact = await Contact.create({
      tenantId,
      phone: `919426${Math.floor(100000 + Math.random() * 900000)}`,
      stage: 'CLIENT',
      optedOut: false,
    });
    await resetLimiterForContact(contact._id);

    // Saturate marketing frequency cap
    const redis = getRedisClient();
    const freqKey = outboundRateLimiterService.getFrequencyKey(String(tenantId), String(contact._id), '7d');
    await redis.set(freqKey, '3', 'EX', 86400);

    const authTemplate = await Template.create({
      tenantId,
      name: 'login_verification_otp',
      language: 'en_US',
      category: 'AUTHENTICATION',
      status: 'APPROVED',
      variableCount: 1,
      components: [{ type: 'BODY', text: 'Your code is {{1}}' }],
    });

    const res = await whatsappOutboundService.sendTemplateMessage({
      tenantId,
      whatsappNumberId,
      to: contact.phone,
      templateId: authTemplate._id,
      parameters: ['482910'],
    });

    assert.strictEqual(res.success, true);
    assert.ok(res.messageId);
  });

  // Scenario 4: Human-agent text message (allowed inside 24h window regardless of marketing cap)
  await suite.test('4. Human-agent text message inside 24h window is NOT blocked by marketing cap', async () => {
    const contact = await Contact.create({
      tenantId,
      phone: `919426${Math.floor(100000 + Math.random() * 900000)}`,
      stage: 'CLIENT',
      optedOut: false,
    });
    await resetLimiterForContact(contact._id);

    // Saturate marketing cap
    const redis = getRedisClient();
    const freqKey = outboundRateLimiterService.getFrequencyKey(String(tenantId), String(contact._id), '7d');
    await redis.set(freqKey, '3', 'EX', 86400);

    // Create conversation with active 24h window
    const now = new Date();
    const windowExpiry = new Date(now.getTime() + 12 * 3600 * 1000); // 12 hours remaining
    const conversation = await Conversation.create({
      tenantId,
      contactId: contact._id,
      whatsappNumberId,
      status: 'OPEN',
      serviceWindowExpiresAt: windowExpiry,
      conversationWindowUntil: windowExpiry,
    });

    const res = await whatsappOutboundService.sendTextMessage({
      tenantId,
      whatsappNumberId,
      to: contact.phone,
      message: 'Hello, I am following up on your question!',
      source: 'HUMAN_AGENT',
      agentId,
    });

    assert.strictEqual(res.success, true);
    assert.ok(res.messageId);
  });

  // Scenario 5: Human-agent template message (correct category enforcement)
  await suite.test('5. Human-agent template message correctly evaluates category', async () => {
    const contact = await Contact.create({
      tenantId,
      phone: `919426${Math.floor(100000 + Math.random() * 900000)}`,
      stage: 'CLIENT',
      optedOut: false,
    });
    await resetLimiterForContact(contact._id);

    // Marketing cap saturated
    const redis = getRedisClient();
    const freqKey = outboundRateLimiterService.getFrequencyKey(String(tenantId), String(contact._id), '7d');
    await redis.set(freqKey, '3', 'EX', 86400);

    const mktTemplate = await Template.create({
      tenantId,
      name: 'human_promo_blast',
      language: 'en_US',
      category: 'MARKETING',
      status: 'APPROVED',
      variableCount: 0,
      components: [{ type: 'BODY', text: 'Exclusive VIP offer' }],
    });

    // Human-agent sending a marketing template MUST still be subject to the marketing frequency cap
    await assert.rejects(
      async () => {
        await whatsappOutboundService.sendTemplateMessage({
          tenantId,
          whatsappNumberId,
          to: contact.phone,
          templateId: mktTemplate._id,
          source: 'HUMAN_AGENT',
          agentId,
        });
      },
      (err: any) => {
        assert.ok(err instanceof OutboundEligibilityError);
        assert.strictEqual(err.rule, 'FREQUENCY_CAP_EXCEEDED');
        return true;
      }
    );
  });

  // Scenario 6: Contact with marketing opt-out
  await suite.test('6. Contact with marketing opt-out blocks marketing template but allows utility', async () => {
    const contact = await Contact.create({
      tenantId,
      phone: `919426${Math.floor(100000 + Math.random() * 900000)}`,
      stage: 'CLIENT',
      optedOut: false,
      marketingConsent: false,
    });
    // Set explicit marketing opt-out flag
    (contact as any).marketingOptOut = true;
    await contact.save();
    await resetLimiterForContact(contact._id);

    const mktTemplate = await Template.create({
      tenantId,
      name: 'seasonal_marketing_sale',
      language: 'en_US',
      category: 'MARKETING',
      status: 'APPROVED',
      variableCount: 0,
      components: [{ type: 'BODY', text: 'Buy one get one free' }],
    });

    const utilTemplate = await Template.create({
      tenantId,
      name: 'appointment_update_utility',
      language: 'en_US',
      category: 'UTILITY',
      status: 'APPROVED',
      variableCount: 0,
      components: [{ type: 'BODY', text: 'Your appointment is confirmed' }],
    });

    // Marketing template must be rejected with CONTACT_OPTED_OUT
    await assert.rejects(
      async () => {
        await whatsappOutboundService.sendTemplateMessage({
          tenantId,
          whatsappNumberId,
          to: contact.phone,
          templateId: mktTemplate._id,
        });
      },
      (err: any) => {
        assert.ok(err instanceof OutboundEligibilityError);
        assert.strictEqual(err.rule, 'CONTACT_OPTED_OUT');
        assert.match(err.message, /marketing messages/i);
        return true;
      }
    );

    // Utility template must succeed
    const utilRes = await whatsappOutboundService.sendTemplateMessage({
      tenantId,
      whatsappNumberId,
      to: contact.phone,
      templateId: utilTemplate._id,
    });
    assert.strictEqual(utilRes.success, true);
  });

  // Scenario 7: Contact with phone-number-specific opt-out
  await suite.test('7. Contact with phone-number-specific opt-out', async () => {
    const contact = await Contact.create({
      tenantId,
      phone: `919426${Math.floor(100000 + Math.random() * 900000)}`,
      stage: 'CLIENT',
      optedOut: false,
    });
    // Record opt-out for this specific whatsappNumberId
    (contact as any).optedOutPhoneNumbers = [String(whatsappNumberId)];
    await contact.save();
    await resetLimiterForContact(contact._id);

    const template = await Template.create({
      tenantId,
      name: 'number_scoped_template',
      language: 'en_US',
      category: 'UTILITY',
      status: 'APPROVED',
      variableCount: 0,
      components: [{ type: 'BODY', text: 'Number scoped notice' }],
    });

    await assert.rejects(
      async () => {
        await whatsappOutboundService.sendTemplateMessage({
          tenantId,
          whatsappNumberId,
          to: contact.phone,
          templateId: template._id,
        });
      },
      (err: any) => {
        assert.ok(err instanceof OutboundEligibilityError);
        assert.strictEqual(err.rule, 'CONTACT_OPTED_OUT');
        assert.match(err.message, /specific WhatsApp number/i);
        return true;
      }
    );
  });

  // Scenario 8: Open vs closed service windows
  await suite.test('8. Open and closed service windows', async () => {
    const contact = await Contact.create({
      tenantId,
      phone: `919426${Math.floor(100000 + Math.random() * 900000)}`,
      stage: 'CLIENT',
      optedOut: false,
    });
    await resetLimiterForContact(contact._id);

    // Closed service window (expired in the past)
    const expiredTime = new Date(Date.now() - 3600 * 1000);
    const conversation = await Conversation.create({
      tenantId,
      contactId: contact._id,
      whatsappNumberId,
      status: 'OPEN',
      serviceWindowExpiresAt: expiredTime,
      conversationWindowUntil: expiredTime,
    });

    // 8a. Text message outside 24h window must be BLOCKED
    let textSendFailed = false;
    try {
      await whatsappOutboundService.sendTextMessage({
        tenantId,
        whatsappNumberId,
        to: contact.phone,
        message: 'Hello outside window',
      });
    } catch (err: any) {
      console.log('Scenario 8 caught error:', err?.name, err?.code, err?.rule, err?.message);
      textSendFailed = true;
      assert.ok(err instanceof OutboundEligibilityError);
      assert.strictEqual(err.rule, 'CONVERSATION_WINDOW_EXPIRED');
      assert.strictEqual(err.isWindowOpen, false);
    }
    assert.strictEqual(textSendFailed, true, 'Text message outside 24h window must be rejected');

    // 8b. Approved template outside 24h window must be ALLOWED
    const template = await Template.create({
      tenantId,
      name: 'reconnect_notice_utility',
      language: 'en_US',
      category: 'UTILITY',
      status: 'APPROVED',
      variableCount: 0,
      components: [{ type: 'BODY', text: 'Notice to reconnect' }],
    });

    const templateRes = await whatsappOutboundService.sendTemplateMessage({
      tenantId,
      whatsappNumberId,
      to: contact.phone,
      templateId: template._id,
    });
    assert.strictEqual(templateRes.success, true);
  });

  // Scenario 9: Internal eligibility rejection without a Meta API call
  await suite.test('9. Internal eligibility rejection does NOT call Meta API', async () => {
    const contact = await Contact.create({
      tenantId,
      phone: `919426${Math.floor(100000 + Math.random() * 900000)}`,
      stage: 'CLIENT',
      optedOut: true, // Global opt-out
    });
    await resetLimiterForContact(contact._id);

    whatsappCloudApiService.resetCallCount();

    const template = await Template.create({
      tenantId,
      name: 'opted_out_customer_template',
      language: 'en_US',
      category: 'UTILITY',
      status: 'APPROVED',
      variableCount: 0,
      components: [{ type: 'BODY', text: 'Important notice' }],
    });

    await assert.rejects(
      async () => {
        await whatsappOutboundService.sendTemplateMessage({
          tenantId,
          whatsappNumberId,
          to: contact.phone,
          templateId: template._id,
        });
      },
      (err: any) => {
        assert.ok(err instanceof OutboundEligibilityError);
        assert.strictEqual(err.rule, 'CONTACT_OPTED_OUT');
        return true;
      }
    );

    // Crucial check: Meta API must NEVER be invoked when internally rejected
    assert.strictEqual(whatsappCloudApiService.getCallCount(), 0);
  });

  // Scenario 10: Meta error response (Error 131005) rolls back frequency cap counter
  await suite.test('10. Meta error response rolls back marketing frequency cap quota', async () => {
    const contact = await Contact.create({
      tenantId,
      phone: `919426${Math.floor(100000 + Math.random() * 900000)}`,
      stage: 'CLIENT',
      optedOut: false,
    });
    await resetLimiterForContact(contact._id);

    const mktTemplate = await Template.create({
      tenantId,
      name: 'flower_bouquet_copy_6773',
      language: 'en_US',
      category: 'MARKETING',
      status: 'APPROVED',
      variableCount: 0,
      components: [{ type: 'BODY', text: 'Flower bouquet special' }],
    });

    const redis = getRedisClient();
    const freqKey = outboundRateLimiterService.getFrequencyKey(String(tenantId), String(contact._id), '7d');

    // Verify initial count is null/0
    const initialCount = await redis.get(freqKey);
    assert.strictEqual(initialCount, null);

    // Mock sendTemplateMessage on whatsappCloudApiService to throw Meta Error 131005 (Access denied)
    const originalSendTemplate = whatsappCloudApiService.sendTemplateMessage.bind(whatsappCloudApiService);
    (whatsappCloudApiService as any).sendTemplateMessage = async () => {
      throw new WhatsAppCloudApiError(
        'Meta WhatsApp Cloud API error: (#131005) Access denied',
        400,
        131005,
        'fb_trace_abc123'
      );
    };

    try {
      await assert.rejects(
        async () => {
          await whatsappOutboundService.sendTemplateMessage({
            tenantId,
            whatsappNumberId,
            to: contact.phone,
            templateId: mktTemplate._id,
          });
        },
        (err: any) => {
          assert.ok(err instanceof WhatsAppCloudApiError);
          assert.strictEqual(err.providerCode, 131005);
          return true;
        }
      );

      // CRITICAL INVARIANT: The frequency counter in Redis must be ROLLED BACK to 0 / deleted!
      const postFailureCount = await redis.get(freqKey);
      assert.ok(
        postFailureCount === null || postFailureCount === '0',
        `Failed send must NOT consume marketing frequency quota. Expected null or 0, got: ${postFailureCount}`
      );
    } finally {
      // Restore original implementation
      (whatsappCloudApiService as any).sendTemplateMessage = originalSendTemplate;
    }
  });
});
