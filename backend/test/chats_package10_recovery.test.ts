import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose, { Types } from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';

import {
  Tenant,
  User,
  Contact,
  Conversation,
  Message,
  Agent,
  WhatsAppNumber,
  WhatsAppAccount,
  Template,
  OutboundIdempotencyLedger,
  WebhookEvent,
} from '../src/models';

import { whatsappCloudApiService, WhatsAppCloudApiError } from '../src/services/whatsapp/whatsappCloudApi.service';
import { outboundIdempotencyService } from '../src/services/outbound/outboundIdempotency.service';
import { whatsappOutboundService } from '../src/services/outbound/whatsappOutbound.service';
import { sendHumanMessage, sendMediaMessage } from '../src/controllers/inbox.controller';
import { WhatsAppStatusProcessor } from '../src/services/webhook/whatsappStatusProcessor';
import { whatsappWebhookProcessor } from '../src/services/webhook/whatsappWebhookProcessor';
import { inboundLedgerService } from '../src/services/webhook/inboundLedger.service';

function mockReqRes(options: {
  user?: any;
  tenantId?: Types.ObjectId | string;
  params?: Record<string, string>;
  query?: Record<string, any>;
  body?: Record<string, any>;
  file?: any;
  headers?: Record<string, string>;
}) {
  let statusCode = 200;
  let responseBody: any = null;

  const req: any = {
    user: options.user,
    tenantId: options.tenantId,
    params: options.params || {},
    query: options.query || {},
    body: options.body || {},
    file: options.file,
    headers: options.headers || {},
  };

  const res: any = {
    status(code: number) {
      statusCode = code;
      return this;
    },
    json(data: any) {
      responseBody = data;
      if (statusCode >= 400 && statusCode !== 409) {
        console.error('DEBUG mockReqRes error:', statusCode, data);
      }
      return this;
    },
  };

  return {
    req,
    res,
    getStatusCode: () => statusCode,
    getBody: () => responseBody,
  };
}

test('▶ Chats Package 10: Conversation Reliability & Recovery Hardening Test Suite', async (suite) => {
  let replSet: MongoMemoryReplSet | null = null;
  let tenantId: Types.ObjectId;
  let user: any;
  let agent: any;
  let contact: any;
  let conversation: any;
  let waNumber: any;
  let waAccount: any;
  let statusProcessor: WhatsAppStatusProcessor;
  let template: any;

  suite.before(async () => {
    process.env.NODE_ENV = 'test';
    process.env.ENFORCE_TRANSACTIONS = 'true';
    process.env.WHATSAPP_MOCK_OUTBOUND = 'true';

    replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
    await mongoose.connect(replSet.getUri());
    inboundLedgerService.resetTopologyCache();

    await OutboundIdempotencyLedger.createIndexes();
    await Message.createIndexes();
    await WebhookEvent.createIndexes();

    tenantId = new Types.ObjectId();

    await Tenant.create({ _id: tenantId, name: 'Reliability Tenant', slug: 'rel-tenant' });

    user = await User.create({
      tenantId,
      email: 'agent_recovery@test.com',
      password: 'hashed_password_123',
      displayName: 'Agent Recovery',
      role: 'AGENT',
    });

    agent = await Agent.create({
      tenantId,
      userId: user._id,
      email: user.email,
      displayName: user.displayName,
      role: 'AGENT',
      status: 'ACTIVE',
      isOnline: true,
    });

    waAccount = await WhatsAppAccount.create({
      tenantId,
      wabaId: 'waba_recovery_10',
      name: 'Recovery WhatsApp Account',
      status: 'ACTIVE',
      accessToken: 'mock_recovery_token',
    });

    waNumber = await WhatsAppNumber.create({
      tenantId,
      whatsappAccountId: waAccount._id,
      phoneNumberId: 'phone_num_rec_10',
      displayPhoneNumber: '+1 555 999 1010',
      verifiedName: 'Recovery Verified',
      qualityRating: 'GREEN',
    });

    const now = new Date();
    contact = await Contact.create({
      tenantId,
      phone: '15559992020',
      name: 'Customer Recovery',
      conversationWindowUntil: new Date(now.getTime() + 24 * 60 * 60 * 1000),
      lastInboundAt: now,
      optedOut: false,
    });

    conversation = await Conversation.create({
      tenantId,
      contactId: contact._id,
      whatsappNumberId: waNumber._id,
      status: 'OPEN',
      unreadCount: 0,
      assignedAgentId: agent._id,
      lastMessageAt: now,
      firstInboundAt: now,
      conversationWindowUntil: new Date(now.getTime() + 24 * 60 * 60 * 1000),
    });

    template = await Template.create({
      tenantId,
      whatsappAccountId: waAccount._id,
      name: 'order_status_rec10',
      category: 'UTILITY',
      language: 'en_US',
      status: 'APPROVED',
      components: [
        {
          type: 'BODY',
          text: 'Hi {{1}}, your order {{2}} has been confirmed.',
        },
      ],
      variableCount: 2,
    });

    statusProcessor = new WhatsAppStatusProcessor();
  });

  suite.after(async () => {
    delete process.env.ENFORCE_TRANSACTIONS;
    delete process.env.WHATSAPP_MOCK_OUTBOUND;
    inboundLedgerService.resetTopologyCache();
    await mongoose.disconnect().catch(() => {});
    if (replSet) {
      await replSet.stop().catch(() => {});
    }
  });

  // ==========================================================================
  // AREA A: OUTBOUND IDEMPOTENCY, CONCURRENCY & PAYLOAD INTEGRITY (TEXT & TEMPLATE)
  // ==========================================================================

  await suite.test('1. Concurrent text sends with same idempotencyKey dispatch to Meta exactly once', async () => {
    let dispatchCallCount = 0;
    const originalSend = whatsappCloudApiService.sendTextMessage;
    whatsappCloudApiService.sendTextMessage = async (opts) => {
      dispatchCallCount++;
      return originalSend.call(whatsappCloudApiService, opts);
    };

    const sharedKey = `concurrent_text_${Date.now()}`;
    const reqRes1 = mockReqRes({
      user: { id: user._id, tenantId, email: user.email },
      tenantId,
      params: { id: String(conversation._id) },
      body: { message: 'Concurrent outbound payload', idempotencyKey: sharedKey },
    });
    const reqRes2 = mockReqRes({
      user: { id: user._id, tenantId, email: user.email },
      tenantId,
      params: { id: String(conversation._id) },
      body: { message: 'Concurrent outbound payload', idempotencyKey: sharedKey },
    });

    try {
      const [r1, r2] = await Promise.allSettled([
        sendHumanMessage(reqRes1.req, reqRes1.res),
        sendHumanMessage(reqRes2.req, reqRes2.res),
      ]);

      assert.equal(r1.status, 'fulfilled');
      assert.equal(r2.status, 'fulfilled');

      const statuses = [reqRes1.getStatusCode(), reqRes2.getStatusCode()];
      assert.ok(statuses.includes(200));

      // Provider dispatch MUST happen exactly once
      assert.equal(dispatchCallCount, 1, 'Provider sendTextMessage must be called exactly once');

      // Exactly ONE message document must exist in database
      const msgCount = await Message.countDocuments({ tenantId, idempotencyKey: sharedKey });
      assert.equal(msgCount, 1);
    } finally {
      whatsappCloudApiService.sendTextMessage = originalSend;
    }
  });

  await suite.test('2. Reusing idempotencyKey with different text payload is rejected with HTTP 409 conflict', async () => {
    let dispatchCount = 0;
    const originalSend = whatsappCloudApiService.sendTextMessage;
    whatsappCloudApiService.sendTextMessage = async (opts) => {
      dispatchCount++;
      return originalSend.call(whatsappCloudApiService, opts);
    };

    const sharedKey = `payload_mismatch_text_${Date.now()}`;

    // First request with message A
    const reqRes1 = mockReqRes({
      user: { id: user._id, tenantId, email: user.email },
      tenantId,
      params: { id: String(conversation._id) },
      body: { message: 'First intentional message', idempotencyKey: sharedKey },
    });
    await sendHumanMessage(reqRes1.req, reqRes1.res);
    assert.equal(reqRes1.getStatusCode(), 200);
    assert.equal(dispatchCount, 1);

    // Second request with DIFFERENT message payload
    const reqRes2 = mockReqRes({
      user: { id: user._id, tenantId, email: user.email },
      tenantId,
      params: { id: String(conversation._id) },
      body: { message: 'Different payload reusing key', idempotencyKey: sharedKey },
    });
    await sendHumanMessage(reqRes2.req, reqRes2.res);

    assert.equal(reqRes2.getStatusCode(), 409);
    assert.equal(reqRes2.getBody().code, 'IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD');
    assert.match(reqRes2.getBody().error, /different request payload/i);

    // Provider must NOT be contacted on conflict
    assert.equal(dispatchCount, 1, 'Provider must not be called when payload mismatch occurs');

    whatsappCloudApiService.sendTextMessage = originalSend;
  });

  await suite.test('3. Ambiguous provider outcome during text send transitions to UNCERTAIN and blocks automatic resend', async () => {
    let providerAttempts = 0;
    const originalSend = whatsappCloudApiService.sendTextMessage;
    whatsappCloudApiService.sendTextMessage = async () => {
      providerAttempts++;
      throw new WhatsAppCloudApiError('Simulated Meta timeout after socket opened', 504);
    };

    const uncertainKey = `uncertain_text_${Date.now()}`;
    const reqRes1 = mockReqRes({
      user: { id: user._id, tenantId, email: user.email },
      tenantId,
      params: { id: String(conversation._id) },
      body: { message: 'Message destined for timeout', idempotencyKey: uncertainKey },
    });

    try {
      await sendHumanMessage(reqRes1.req, reqRes1.res);
      assert.equal(reqRes1.getStatusCode(), 400);
      assert.equal(providerAttempts, 1);

      // Verify ledger transitioned to UNCERTAIN
      const ledger = await OutboundIdempotencyLedger.findOne({ tenantId, idempotencyKey: uncertainKey });
      assert.ok(ledger);
      assert.equal(ledger.status, 'UNCERTAIN');

      // Subsequent send attempt with same key must be rejected with 409 OUTBOUND_DISPATCH_UNCERTAIN
      const reqRes2 = mockReqRes({
        user: { id: user._id, tenantId, email: user.email },
        tenantId,
        params: { id: String(conversation._id) },
        body: { message: 'Message destined for timeout', idempotencyKey: uncertainKey },
      });
      await sendHumanMessage(reqRes2.req, reqRes2.res);

      assert.equal(reqRes2.getStatusCode(), 409);
      assert.equal(reqRes2.getBody().code, 'OUTBOUND_DISPATCH_UNCERTAIN');
      assert.match(reqRes2.getBody().error, /ambiguous outcome/i);

      // Provider must NEVER be blindly recalled
      assert.equal(providerAttempts, 1, 'Provider must not be called again after ambiguous timeout');
    } finally {
      whatsappCloudApiService.sendTextMessage = originalSend;
    }
  });

  // ==========================================================================
  // AREA B: MEDIA QUOTED-REPLY VALIDATION ORDERING (PACKAGE 9 FINDING)
  // ==========================================================================

  await suite.test('4. Media quoted-reply validation occurs before external upload to Meta Cloud API', async () => {
    let uploadInvoked = false;
    const originalUpload = whatsappCloudApiService.uploadMedia;
    whatsappCloudApiService.uploadMedia = async (opts) => {
      uploadInvoked = true;
      return originalUpload.call(whatsappCloudApiService, opts);
    };

    const jpegBuffer = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
    const fakeReplyId = new Types.ObjectId().toString();

    const reqRes = mockReqRes({
      user: { id: user._id, tenantId, email: user.email },
      tenantId,
      params: { id: String(conversation._id) },
      file: {
        buffer: jpegBuffer,
        mimetype: 'image/jpeg',
        originalname: 'photo.jpg',
      },
      body: {
        replyToMessageId: fakeReplyId,
        idempotencyKey: `media_reply_order_${Date.now()}`,
      },
    });

    try {
      await sendMediaMessage(reqRes.req, reqRes.res);
      assert.equal(reqRes.getStatusCode(), 400);
      assert.match(reqRes.getBody().error, /Referenced reply message not found/i);

      // Crucial invariant: uploadMedia must NEVER have been called!
      assert.equal(uploadInvoked, false, 'External Meta upload must not occur when quoted reference is invalid');
    } finally {
      whatsappCloudApiService.uploadMedia = originalUpload;
    }
  });

  // ==========================================================================
  // AREA C: WEBHOOK STATUS MONOTONIC PROGRESSION & REGRESSION GUARDS
  // ==========================================================================

  await suite.test('5. Webhook status updates strictly maintain monotonic progression (read cannot regress to delivered)', async () => {
    const providerMessageId = `wamid.status.progression.${Date.now()}`;

    // Create an initial message in READ status
    const messageDoc = await Message.create({
      tenantId,
      conversationId: conversation._id,
      contactId: contact._id,
      whatsappNumberId: waNumber._id,
      direction: 'OUTBOUND',
      type: 'TEXT',
      content: { text: 'Testing status progression' },
      provider: {
        messageId: providerMessageId,
        status: 'read',
        timestamp: new Date(),
        statusTimestamp: new Date(),
      },
    });

    // 1. Receive late 'delivered' webhook
    await statusProcessor.processMessageStatus({
      phoneNumberId: waNumber.phoneNumberId,
      displayPhoneNumber: waNumber.displayPhoneNumber,
      wabaId: waAccount.wabaId,
      messageId: providerMessageId,
      status: 'delivered',
      timestamp: String(Math.floor(Date.now() / 1000) - 30),
      rawStatus: { id: providerMessageId, status: 'delivered' },
    });

    // Status MUST remain 'read'
    const afterDelivered = await Message.findById(messageDoc._id);
    assert.equal(afterDelivered?.provider?.status, 'read', 'Status must not regress from read to delivered');

    // 2. Receive late 'sent' webhook
    await statusProcessor.processMessageStatus({
      phoneNumberId: waNumber.phoneNumberId,
      displayPhoneNumber: waNumber.displayPhoneNumber,
      wabaId: waAccount.wabaId,
      messageId: providerMessageId,
      status: 'sent',
      timestamp: String(Math.floor(Date.now() / 1000) - 60),
      rawStatus: { id: providerMessageId, status: 'sent' },
    });

    // Status MUST still remain 'read'
    const afterSent = await Message.findById(messageDoc._id);
    assert.equal(afterSent?.provider?.status, 'read', 'Status must not regress from read to sent');

    // 3. Receive late 'failed' webhook
    await statusProcessor.processMessageStatus({
      phoneNumberId: waNumber.phoneNumberId,
      displayPhoneNumber: waNumber.displayPhoneNumber,
      wabaId: waAccount.wabaId,
      messageId: providerMessageId,
      status: 'failed',
      timestamp: String(Math.floor(Date.now() / 1000) - 10),
      errors: [{ code: 131051, title: 'Simulated failure', message: 'Late failure' }],
      rawStatus: { id: providerMessageId, status: 'failed' },
    });

    // Status MUST still remain 'read' (a read message cannot become failed retroactively)
    const afterFailed = await Message.findById(messageDoc._id);
    assert.equal(afterFailed?.provider?.status, 'read', 'Late failure cannot overwrite an already read message');
  });

  await suite.test('6. Valid status transitions advance predictably (accepted -> sent -> delivered -> read)', async () => {
    const providerMessageId = `wamid.status.advancement.${Date.now()}`;

    // Create initial message in 'accepted' status
    const messageDoc = await Message.create({
      tenantId,
      conversationId: conversation._id,
      contactId: contact._id,
      whatsappNumberId: waNumber._id,
      direction: 'OUTBOUND',
      type: 'TEXT',
      content: { text: 'Testing valid advancement' },
      provider: {
        messageId: providerMessageId,
        status: 'accepted',
        timestamp: new Date(),
      },
    });

    // 1. Advance to 'sent'
    await statusProcessor.processMessageStatus({
      phoneNumberId: waNumber.phoneNumberId,
      displayPhoneNumber: waNumber.displayPhoneNumber,
      wabaId: waAccount.wabaId,
      messageId: providerMessageId,
      status: 'sent',
      timestamp: String(Math.floor(Date.now() / 1000)),
      rawStatus: { id: providerMessageId, status: 'sent' },
    });
    const afterSent = await Message.findById(messageDoc._id);
    assert.equal(afterSent?.provider?.status, 'sent');

    // 2. Advance to 'delivered'
    await statusProcessor.processMessageStatus({
      phoneNumberId: waNumber.phoneNumberId,
      displayPhoneNumber: waNumber.displayPhoneNumber,
      wabaId: waAccount.wabaId,
      messageId: providerMessageId,
      status: 'delivered',
      timestamp: String(Math.floor(Date.now() / 1000) + 1),
      rawStatus: { id: providerMessageId, status: 'delivered' },
    });
    const afterDelivered = await Message.findById(messageDoc._id);
    assert.equal(afterDelivered?.provider?.status, 'delivered');

    // 3. Advance to 'read'
    await statusProcessor.processMessageStatus({
      phoneNumberId: waNumber.phoneNumberId,
      displayPhoneNumber: waNumber.displayPhoneNumber,
      wabaId: waAccount.wabaId,
      messageId: providerMessageId,
      status: 'read',
      timestamp: String(Math.floor(Date.now() / 1000) + 2),
      rawStatus: { id: providerMessageId, status: 'read' },
    });
    const afterRead = await Message.findById(messageDoc._id);
    assert.equal(afterRead?.provider?.status, 'read');
  });

  // ==========================================================================
  // AREA C: INBOUND WEBHOOK IDEMPOTENCY & REPLAY DEDUPLICATION
  // ==========================================================================

  await suite.test('7. Inbound webhook duplicate delivery (replay) is strictly idempotent', async () => {
    const replayMessageId = `wamid.inbound.replay.${Date.now()}`;
    // Clear lastReadAt so incoming message is treated as unread
    await Conversation.findByIdAndUpdate(conversation._id, {
      $set: { lastReadAt: null, unreadCount: 0 },
    });

    const nowSec = Math.floor(Date.now() / 1000) + 10;

    // First delivery of incoming message
    await whatsappWebhookProcessor.processIncomingMessage({
      phoneNumberId: waNumber.phoneNumberId,
      displayPhoneNumber: waNumber.displayPhoneNumber,
      senderWaId: contact.phone,
      senderProfileName: 'Customer Recovery',
      messageId: replayMessageId,
      timestamp: String(nowSec),
      messageType: 'text',
      textBody: 'Hello reliability team',
      rawMessage: { text: { body: 'Hello reliability team' } },
    });

    // Exactly one message created, unreadCount incremented to 1
    const msgsAfterFirst = await Message.find({ tenantId, 'provider.messageId': replayMessageId });
    assert.equal(msgsAfterFirst.length, 1);
    const convAfterFirst = await Conversation.findById(conversation._id);
    assert.equal(convAfterFirst?.unreadCount, 1);

    // Second delivery (replay of exact same provider message)
    await whatsappWebhookProcessor.processIncomingMessage({
      phoneNumberId: waNumber.phoneNumberId,
      displayPhoneNumber: waNumber.displayPhoneNumber,
      senderWaId: contact.phone,
      senderProfileName: 'Customer Recovery',
      messageId: replayMessageId,
      timestamp: String(nowSec),
      messageType: 'text',
      textBody: 'Hello reliability team',
      rawMessage: { text: { body: 'Hello reliability team' } },
    });

    // Invariant: STILL exactly one message created, unreadCount has NOT incremented again
    const msgsAfterSecond = await Message.find({ tenantId, 'provider.messageId': replayMessageId });
    assert.equal(msgsAfterSecond.length, 1, 'Replayed webhook must not create a duplicate Message document');
    const convAfterSecond = await Conversation.findById(conversation._id);
    assert.equal(convAfterSecond?.unreadCount, 1, 'Replayed webhook must not increment unreadCount again');
  });

  // ==========================================================================
  // AREA A: TEMPLATE OUTBOUND IDEMPOTENCY, CONCURRENCY & PAYLOAD INTEGRITY
  // ==========================================================================

  await suite.test('8. Concurrent template sends with same idempotencyKey dispatch to Meta exactly once', async () => {
    let templateDispatchCount = 0;
    const originalSendTemplate = whatsappCloudApiService.sendTemplateMessage;
    whatsappCloudApiService.sendTemplateMessage = async (opts) => {
      templateDispatchCount++;
      return originalSendTemplate.call(whatsappCloudApiService, opts);
    };

    const sharedKey = `concurrent_template_${Date.now()}`;
    try {
      const [r1, r2] = await Promise.allSettled([
        whatsappOutboundService.sendTemplateMessage({
          tenantId: String(tenantId),
          whatsappNumberId: String(waNumber._id),
          to: contact.phone,
          templateId: String(template._id),
          templateName: template.name,
          language: 'en_US',
          parameters: ['Alice', 'ORD-1234'],
          idempotencyKey: sharedKey,
          source: 'HUMAN_AGENT',
          agentId: String(agent._id),
        }),
        whatsappOutboundService.sendTemplateMessage({
          tenantId: String(tenantId),
          whatsappNumberId: String(waNumber._id),
          to: contact.phone,
          templateId: String(template._id),
          templateName: template.name,
          language: 'en_US',
          parameters: ['Alice', 'ORD-1234'],
          idempotencyKey: sharedKey,
          source: 'HUMAN_AGENT',
          agentId: String(agent._id),
        }),
      ]);

      // Provider template dispatch must occur exactly once
      assert.equal(templateDispatchCount, 1, 'Provider sendTemplateMessage must be called exactly once');

      // Exactly ONE message document in database
      const count = await Message.countDocuments({ tenantId, idempotencyKey: sharedKey });
      assert.equal(count, 1);

      // At least one succeeded, and any concurrent rejection was safely fenced
      const fulfilled = [r1, r2].filter((r) => r.status === 'fulfilled');
      assert.ok(fulfilled.length >= 1, 'At least one request must succeed');
      const rejected = [r1, r2].filter((r) => r.status === 'rejected');
      if (rejected.length > 0) {
        assert.equal((rejected[0] as PromiseRejectedResult).reason?.code, 'IDEMPOTENCY_IN_PROGRESS');
      }
    } finally {
      whatsappCloudApiService.sendTemplateMessage = originalSendTemplate;
    }
  });

  await suite.test('9. Reusing idempotencyKey with different template parameters returns HTTP 409 conflict', async () => {
    let dispatchCount = 0;
    const originalSendTemplate = whatsappCloudApiService.sendTemplateMessage;
    whatsappCloudApiService.sendTemplateMessage = async (opts) => {
      dispatchCount++;
      return originalSendTemplate.call(whatsappCloudApiService, opts);
    };

    const sharedKey = `template_payload_mismatch_${Date.now()}`;

    // First call with parameters ['Alice', 'ORD-1111']
    const res1 = await whatsappOutboundService.sendTemplateMessage({
      tenantId: String(tenantId),
      whatsappNumberId: String(waNumber._id),
      to: contact.phone,
      templateId: String(template._id),
      templateName: template.name,
      language: 'en_US',
      parameters: ['Alice', 'ORD-1111'],
      idempotencyKey: sharedKey,
      source: 'HUMAN_AGENT',
      agentId: String(agent._id),
    });
    assert.equal(res1.success, true);
    assert.equal(dispatchCount, 1);

    // Second call with different parameters ['Bob', 'ORD-2222'] reusing the same key
    await assert.rejects(
      async () => {
        await whatsappOutboundService.sendTemplateMessage({
          tenantId: String(tenantId),
          whatsappNumberId: String(waNumber._id),
          to: contact.phone,
          templateId: String(template._id),
          templateName: template.name,
          language: 'en_US',
          parameters: ['Bob', 'ORD-2222'],
          idempotencyKey: sharedKey,
          source: 'HUMAN_AGENT',
          agentId: String(agent._id),
        });
      },
      (err: any) => {
        assert.equal(err.code, 'IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD');
        assert.equal(err.statusCode, 409);
        return true;
      }
    );

    // Provider must not have been contacted for the mismatched payload
    assert.equal(dispatchCount, 1, 'Provider must not be called when template parameters mismatch');

    whatsappCloudApiService.sendTemplateMessage = originalSendTemplate;
  });

  await suite.test('10. Ambiguous provider timeout during template dispatch transitions to UNCERTAIN and blocks automatic resend', async () => {
    let attempts = 0;
    const originalSendTemplate = whatsappCloudApiService.sendTemplateMessage;
    whatsappCloudApiService.sendTemplateMessage = async () => {
      attempts++;
      throw new WhatsAppCloudApiError('Simulated Meta timeout after socket opened', 504);
    };

    const uncertainKey = `template_uncertain_${Date.now()}`;

    try {
      await assert.rejects(
        async () => {
          await whatsappOutboundService.sendTemplateMessage({
            tenantId: String(tenantId),
            whatsappNumberId: String(waNumber._id),
            to: contact.phone,
            templateId: String(template._id),
            templateName: template.name,
            language: 'en_US',
            parameters: ['Alice', 'ORD-504'],
            idempotencyKey: uncertainKey,
            source: 'HUMAN_AGENT',
            agentId: String(agent._id),
          });
        }
      );

      assert.equal(attempts, 1);

      // Verify ledger transitioned to UNCERTAIN
      const ledger = await OutboundIdempotencyLedger.findOne({ tenantId, idempotencyKey: uncertainKey });
      assert.ok(ledger);
      assert.equal(ledger.status, 'UNCERTAIN');

      // Subsequent send attempt with same key must reject with 409 OUTBOUND_DISPATCH_UNCERTAIN
      await assert.rejects(
        async () => {
          await whatsappOutboundService.sendTemplateMessage({
            tenantId: String(tenantId),
            whatsappNumberId: String(waNumber._id),
            to: contact.phone,
            templateId: String(template._id),
            templateName: template.name,
            language: 'en_US',
            parameters: ['Alice', 'ORD-504'],
            idempotencyKey: uncertainKey,
            source: 'HUMAN_AGENT',
            agentId: String(agent._id),
          });
        },
        (err: any) => {
          assert.equal(err.code, 'OUTBOUND_DISPATCH_UNCERTAIN');
          assert.equal(err.statusCode, 409);
          return true;
        }
      );

      // Provider must NEVER be blindly recalled
      assert.equal(attempts, 1, 'Provider must not be called again after ambiguous timeout');
    } finally {
      whatsappCloudApiService.sendTemplateMessage = originalSendTemplate;
    }
  });

  // ==========================================================================
  // AREA C: STATUS TRANSITION RULES & FAILURE PROTECTION
  // ==========================================================================

  await suite.test('11. Legitimate provider failure before delivery transitions to failed with error details and cannot be regressed', async () => {
    const providerMessageId = `wamid.legit.fail.${Date.now()}`;

    // Create outbound message in 'sent' status
    const messageDoc = await Message.create({
      tenantId,
      conversationId: conversation._id,
      contactId: contact._id,
      whatsappNumberId: waNumber._id,
      direction: 'OUTBOUND',
      type: 'TEXT',
      content: { text: 'Testing legitimate failure' },
      provider: {
        messageId: providerMessageId,
        status: 'sent',
        timestamp: new Date(),
      },
    });

    // Deliver legitimate failure webhook
    await statusProcessor.processMessageStatus({
      phoneNumberId: waNumber.phoneNumberId,
      displayPhoneNumber: waNumber.displayPhoneNumber,
      wabaId: waAccount.wabaId,
      messageId: providerMessageId,
      status: 'failed',
      timestamp: String(Math.floor(Date.now() / 1000)),
      errors: [{ code: 131026, title: 'Receiver offline', message: 'Message could not be delivered because phone is offline' }],
      rawStatus: { id: providerMessageId, status: 'failed' },
    });

    const failedMsg = await Message.findById(messageDoc._id);
    assert.equal(failedMsg?.provider?.status, 'failed');
    assert.equal(failedMsg?.provider?.error?.code, 131026);

    // Late 'delivered' webhook arrives after terminal failure
    await statusProcessor.processMessageStatus({
      phoneNumberId: waNumber.phoneNumberId,
      displayPhoneNumber: waNumber.displayPhoneNumber,
      wabaId: waAccount.wabaId,
      messageId: providerMessageId,
      status: 'delivered',
      timestamp: String(Math.floor(Date.now() / 1000) + 5),
      rawStatus: { id: providerMessageId, status: 'delivered' },
    });

    // Invariant: Status remains 'failed' (terminal failure cannot be regressed by non-failed statuses)
    const afterLateDelivered = await Message.findById(messageDoc._id);
    assert.equal(afterLateDelivered?.provider?.status, 'failed');
  });

  await suite.test('12. Duplicate status webhook receipt is ignored idempotently without side effects', async () => {
    const providerMessageId = `wamid.status.dup.${Date.now()}`;

    // Create outbound message in 'delivered' status
    const messageDoc = await Message.create({
      tenantId,
      conversationId: conversation._id,
      contactId: contact._id,
      whatsappNumberId: waNumber._id,
      direction: 'OUTBOUND',
      type: 'TEXT',
      content: { text: 'Testing duplicate status' },
      provider: {
        messageId: providerMessageId,
        status: 'delivered',
        timestamp: new Date(),
      },
    });

    // Replay 'delivered' status webhook
    await statusProcessor.processMessageStatus({
      phoneNumberId: waNumber.phoneNumberId,
      displayPhoneNumber: waNumber.displayPhoneNumber,
      wabaId: waAccount.wabaId,
      messageId: providerMessageId,
      status: 'delivered',
      timestamp: String(Math.floor(Date.now() / 1000)),
      rawStatus: { id: providerMessageId, status: 'delivered' },
    });

    const msg = await Message.findById(messageDoc._id);
    assert.equal(msg?.provider?.status, 'delivered');
  });
});
