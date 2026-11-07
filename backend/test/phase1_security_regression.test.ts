import test from 'node:test';
import assert from 'node:assert';
import crypto from 'crypto';
import mongoose, { Types } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

import { Tenant } from '../src/models/Tenant';
import { WhatsAppAccount } from '../src/models/WhatsAppAccount';
import { WhatsAppNumber } from '../src/models/WhatsAppNumber';
import { Contact } from '../src/models/Contact';
import { Conversation } from '../src/models/Conversation';
import { Campaign } from '../src/models/Campaign';
import { Template } from '../src/models/Template';
import { Response as CustomerResponse } from '../src/models/Response';
import { Agent } from '../src/models/Agent';
import { User } from '../src/models/User';
import { Segment } from '../src/models/Segment';
import { FollowUp } from '../src/models/FollowUp';

import { tenantResolverService } from '../src/services/webhook/tenantResolver';
import { followUpService } from '../src/services/response/followUp.service';
import { createSegment } from '../src/controllers/segment.controller';
import { sendTextMessage } from '../src/controllers/whatsappOutbound.controller';
import { whatsappWebhookService } from '../src/services/whatsappWebhook.service';
import { whatsappWebhookProcessor } from '../src/services/webhook/whatsappWebhookProcessor';

/**
 * ============================================================================
 * PHASE 1 SECURITY REGRESSION TEST SUITE (FAILING FIRST)
 * ============================================================================
 * Tests critical security invariants before and after remediation:
 * - T1: Duplicate phoneNumberId quarantine / rejection
 * - T2: FollowUp cross-tenant foreign reference injection rejection
 * - T3: Segment x-user-id spoofing protection & auth enforcement
 * - T4: Outbound req.body.tenantId fallback removal & auth enforcement
 * - T5: Webhook GET constant-time token comparison
 * ============================================================================
 */

function assertSafeTestDatabase(uri: string): void {
  if (uri.includes('mongodb.net') || uri.includes('oxiro-cluster')) {
    throw new Error(`CRITICAL TEST SAFETY VIOLATION: Test attempted to connect to live cluster: ${uri}`);
  }
}

test('🛡️ Phase 1 Security Regression Suite', async (suite) => {
  let mongod: MongoMemoryServer | null = null;

  suite.before(async () => {
    process.env.NODE_ENV = 'test';
    delete process.env.ENFORCE_TRANSACTIONS;
    process.env.JWT_SECRET = 'test-security-jwt-secret-phase1';

    mongod = await MongoMemoryServer.create();
    const uri = mongod.getUri();
    assertSafeTestDatabase(uri);

    await mongoose.connect(uri);

    await Promise.all([
      Tenant.init(),
      WhatsAppAccount.init(),
      WhatsAppNumber.init(),
      Contact.init(),
      Conversation.init(),
      Campaign.init(),
      Template.init(),
      CustomerResponse.init(),
      Agent.init(),
      User.init(),
      Segment.init(),
      FollowUp.init(),
    ]);
  });

  suite.after(async () => {
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
    if (mongod) {
      await mongod.stop();
    }
  });

  // --------------------------------------------------------------------------
  // T1: Duplicate phoneNumberId resolution
  // --------------------------------------------------------------------------
  await suite.test('T1 Duplicate phoneNumberId: must NOT pick one when multiple tenants register the same number', async () => {
    const tenantA = await Tenant.create({
      name: 'Tenant A',
      slug: `tenant-a-${Date.now()}`,
      plan: 'ENTERPRISE',
      status: 'ACTIVE',
    });

    const tenantB = await Tenant.create({
      name: 'Tenant B',
      slug: `tenant-b-${Date.now()}`,
      plan: 'ENTERPRISE',
      status: 'ACTIVE',
    });

    const accountA = await WhatsAppAccount.create({
      tenantId: tenantA._id,
      wabaId: 'waba-a',
      name: 'WABA A',
      accessTokenEncrypted: 'mock-token-a',
    });

    const accountB = await WhatsAppAccount.create({
      tenantId: tenantB._id,
      wabaId: 'waba-b',
      name: 'WABA B',
      accessTokenEncrypted: 'mock-token-b',
    });

    const sharedPhoneNumberId = `dup-phone-${Date.now()}`;

    // Create duplicate numbers across two tenants without new unique index
    await WhatsAppNumber.create({
      tenantId: tenantA._id,
      whatsappAccountId: accountA._id,
      phoneNumberId: sharedPhoneNumberId,
      displayPhoneNumber: '+15551112222',
      verifiedName: 'Tenant A Number',
      qualityRating: 'GREEN',
      isActive: true,
    });

    await WhatsAppNumber.create({
      tenantId: tenantB._id,
      whatsappAccountId: accountB._id,
      phoneNumberId: sharedPhoneNumberId,
      displayPhoneNumber: '+15551112222',
      verifiedName: 'Tenant B Number',
      qualityRating: 'GREEN',
      isActive: true,
    });

    // Resolution MUST NOT pick one; it must return null / quarantine
    const resolved = await tenantResolverService.resolveByPhoneNumberId({
      phoneNumberId: sharedPhoneNumberId,
      displayPhoneNumber: '+15551112222',
    });

    assert.strictEqual(
      resolved,
      null,
      `Expected duplicate phoneNumberId "${sharedPhoneNumberId}" to return null/quarantine, but it resolved to tenantId: ${resolved?.tenantId}`
    );
  });

  // --------------------------------------------------------------------------
  // T2: FollowUp Cross-Tenant Foreign Reference Injection
  // --------------------------------------------------------------------------
  await suite.test('T2 FollowUp: rejects foreign conversationId, contactId, campaignId, responseId, assignedAgentId', async () => {
    const tenantA = await Tenant.create({
      name: 'Tenant A FollowUp',
      slug: `tenant-a-fu-${Date.now()}`,
      status: 'ACTIVE',
    });

    const tenantB = await Tenant.create({
      name: 'Tenant B FollowUp',
      slug: `tenant-b-fu-${Date.now()}`,
      status: 'ACTIVE',
    });

    // Tenant A resources
    const contactA = await Contact.create({
      tenantId: tenantA._id,
      phone: '+15550001111',
      name: 'Contact A',
    });

    const conversationA = await Conversation.create({
      tenantId: tenantA._id,
      whatsappNumberId: new Types.ObjectId(),
      contactId: contactA._id,
      channel: 'WHATSAPP',
      status: 'OPEN',
    });

    // Tenant B resources
    const contactB = await Contact.create({
      tenantId: tenantB._id,
      phone: '+15550002222',
      name: 'Contact B',
    });

    const conversationB = await Conversation.create({
      tenantId: tenantB._id,
      whatsappNumberId: new Types.ObjectId(),
      contactId: contactB._id,
      channel: 'WHATSAPP',
      status: 'OPEN',
    });

    const templateB = await Template.create({
      tenantId: tenantB._id,
      name: 'template_b',
      category: 'UTILITY',
      components: [{ type: 'BODY', text: 'Hello' }],
    });

    const campaignB = await Campaign.create({
      tenantId: tenantB._id,
      whatsappNumberId: new Types.ObjectId(),
      name: 'Campaign B',
      templateId: templateB._id,
      templateName: 'template_b',
    });

    const responseB = await CustomerResponse.create({
      tenantId: tenantB._id,
      contactId: contactB._id,
      conversationId: conversationB._id,
      messageId: new Types.ObjectId(),
      contactPhone: '+15550002222',
      responseText: 'Interested in product',
      receivedAt: new Date(),
      sentiment: 'POSITIVE',
      intent: 'INTERESTED',
      status: 'NEW',
    });

    const agentB = await Agent.create({
      tenantId: tenantB._id,
      name: 'Agent B',
      displayName: 'Agent B',
      email: `agentb_${Date.now()}@oxiro.com`,
      role: 'AGENT',
      status: 'ACTIVE',
    });

    // 1. Foreign conversationId rejection
    await assert.rejects(
      async () => {
        await followUpService.createFollowUp({
          tenantId: tenantA._id,
          contactId: contactA._id.toString(),
          conversationId: conversationB._id.toString(),
          title: 'Follow up with A on B conversation',
          dueAt: new Date(Date.now() + 86400000),
        });
      },
      /Conversation not found or does not belong to this tenant/
    );

    // 2. Foreign contactId rejection
    await assert.rejects(
      async () => {
        await followUpService.createFollowUp({
          tenantId: tenantA._id,
          contactId: contactB._id.toString(),
          title: 'Follow up on B contact',
          dueAt: new Date(Date.now() + 86400000),
        });
      },
      /Contact not found or does not belong to this tenant/
    );

    // 3. Foreign campaignId rejection
    await assert.rejects(
      async () => {
        await followUpService.createFollowUp({
          tenantId: tenantA._id,
          contactId: contactA._id.toString(),
          conversationId: conversationA._id.toString(),
          campaignId: campaignB._id.toString(),
          title: 'Follow up referencing B campaign',
          dueAt: new Date(Date.now() + 86400000),
        });
      },
      /Campaign not found or does not belong to this tenant/
    );

    // 4. Foreign responseId rejection
    await assert.rejects(
      async () => {
        await followUpService.createFollowUp({
          tenantId: tenantA._id,
          contactId: contactA._id.toString(),
          conversationId: conversationA._id.toString(),
          responseId: responseB._id.toString(),
          title: 'Follow up referencing B response',
          dueAt: new Date(Date.now() + 86400000),
        });
      },
      /Response not found or does not belong to this tenant/
    );

    // 5. Foreign assignedAgentId rejection
    await assert.rejects(
      async () => {
        await followUpService.createFollowUp({
          tenantId: tenantA._id,
          contactId: contactA._id.toString(),
          conversationId: conversationA._id.toString(),
          assignedAgentId: agentB._id.toString(),
          title: 'Follow up assigned to B agent',
          dueAt: new Date(Date.now() + 86400000),
        });
      },
      /Assigned agent does not exist or does not belong to this tenant/
    );
  });

  // --------------------------------------------------------------------------
  // T3: Segment Identity & x-user-id Spoofing Protection
  // --------------------------------------------------------------------------
  await suite.test('T3 Segment: spoofed x-user-id is ignored; identity comes from req.user only; unauthenticated request denied', async () => {
    const tenant = await Tenant.create({
      name: 'Segment Tenant',
      slug: `segment-tenant-${Date.now()}`,
      status: 'ACTIVE',
    });

    const realUser = await User.create({
      tenantId: tenant._id,
      email: `realuser_${Date.now()}@oxiro.com`,
      displayName: 'Real Authenticated User',
      passwordHash: 'mock-hash',
      role: 'ADMIN',
      status: 'ACTIVE',
    });

    const spoofedUserId = new Types.ObjectId().toString();

    // 1. Spoofed x-user-id in header must be ignored; createdBy must equal realUser._id
    let createdResponseData: any = null;
    let statusCode = 200;

    const reqMock: any = {
      tenantId: tenant._id,
      user: {
        id: realUser._id,
        tenantId: tenant._id,
        role: realUser.role,
        email: realUser.email,
        displayName: realUser.displayName,
      },
      headers: {
        'x-user-id': spoofedUserId, // Spoofed attacker header
      },
      body: {
        name: `Protected Segment ${Date.now()}`,
        rules: {
          conditions: [
            {
              field: 'phone',
              operator: 'exists',
            },
          ],
          combinator: 'and',
        },
      },
    };

    const resMock: any = {
      status(code: number) {
        statusCode = code;
        return this;
      },
      json(data: any) {
        createdResponseData = data;
        return this;
      },
    };

    await createSegment(reqMock, resMock);

    assert.strictEqual(statusCode, 201, 'Expected segment creation to succeed with HTTP 201');
    assert.ok(createdResponseData?.segment, 'Expected segment in response data');
    assert.strictEqual(
      createdResponseData.segment.createdBy?.toString(),
      realUser._id.toString(),
      `Expected createdBy to be authenticated user ${realUser._id}, but got spoofed header value: ${createdResponseData?.segment?.createdBy}`
    );

    // 2. Unauthenticated request without req.user must be denied
    let unauthStatusCode = 200;
    let unauthResponse: any = null;
    const unauthReq: any = {
      tenantId: tenant._id,
      user: undefined,
      headers: {
        'x-user-id': spoofedUserId,
      },
      body: {
        name: `Unauth Segment ${Date.now()}`,
        rules: { conditions: [], combinator: 'and' },
      },
    };
    const unauthRes: any = {
      status(code: number) {
        unauthStatusCode = code;
        return this;
      },
      json(data: any) {
        unauthResponse = data;
        return this;
      },
    };

    await createSegment(unauthReq, unauthRes);
    assert.strictEqual(
      unauthStatusCode,
      401,
      `Expected unauthenticated segment creation to return HTTP 401, but got ${unauthStatusCode}`
    );
  });

  // --------------------------------------------------------------------------
  // T4: Outbound req.body.tenantId Never Authoritative & Auth Enforcement
  // --------------------------------------------------------------------------
  await suite.test('T4 Outbound: body-supplied tenantId must never be authoritative; unauthenticated requests denied', async () => {
    const tenantVictim = await Tenant.create({
      name: 'Victim Tenant',
      slug: `victim-${Date.now()}`,
      status: 'ACTIVE',
    });

    let statusCode = 200;
    let responseData: any = null;

    // Unauthenticated request with body-supplied tenantId attempting outbound send
    const reqMock: any = {
      tenantId: undefined,
      user: undefined,
      headers: {},
      body: {
        tenantId: tenantVictim._id.toString(), // Attacker supplied tenantId in body
        whatsappNumberId: new Types.ObjectId().toString(),
        to: '+15559998888',
        message: 'Unauthorized outbound message',
      },
    };

    const resMock: any = {
      status(code: number) {
        statusCode = code;
        return this;
      },
      json(data: any) {
        responseData = data;
        return this;
      },
    };

    await sendTextMessage(reqMock, resMock);

    assert.strictEqual(
      statusCode,
      401,
      `Expected unauthenticated outbound send to return HTTP 401, but got ${statusCode}: ${JSON.stringify(responseData)}`
    );
  });

  // --------------------------------------------------------------------------
  // T5: Webhook GET Constant-Time Token Comparison
  // --------------------------------------------------------------------------
  await suite.test('T5 Webhook GET: valid token returns challenge; wrong token returns null; comparison is constant-time', async () => {
    const originalToken = process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN;
    const testSecretToken = 'super-secret-verify-token-12345';
    process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN = testSecretToken;

    let timingSafeEqualCalled = false;
    const originalTimingSafeEqual = crypto.timingSafeEqual;

    // Spy on crypto.timingSafeEqual
    (crypto as any).timingSafeEqual = function (...args: any[]) {
      timingSafeEqualCalled = true;
      return originalTimingSafeEqual.apply(this, args as any);
    };

    try {
      // 1. Wrong token returns null
      const failedResult = whatsappWebhookService.verifyWebhookChallenge(
        'subscribe',
        'wrong-token',
        'test-challenge-code'
      );
      assert.strictEqual(failedResult, null, 'Expected invalid token to return null');

      // 2. Valid token returns challenge
      const successResult = whatsappWebhookService.verifyWebhookChallenge(
        'subscribe',
        testSecretToken,
        'test-challenge-code'
      );
      assert.strictEqual(
        successResult,
        'test-challenge-code',
        'Expected valid token to return challenge string'
      );

      // 3. Constant-time check: crypto.timingSafeEqual MUST have been used
      assert.strictEqual(
        timingSafeEqualCalled,
        true,
        'Expected crypto.timingSafeEqual to be called during verifyWebhookChallenge for constant-time comparison'
      );
    } finally {
      process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN = originalToken;
      crypto.timingSafeEqual = originalTimingSafeEqual;
    }
  });
});
