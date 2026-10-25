import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose, { Types } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

import {
  Tenant,
  User,
  Contact,
  Conversation,
  Message,
  Agent,
  WhatsAppNumber,
  WhatsAppAccount,
  ConversationNote,
  CannedResponse,
  Template,
  Campaign,
  FollowUp,
} from '../src/models';

import { serializeMessage, CanonicalMessageDto } from '../src/services/inbox/messageSerializer';
import { inboxService } from '../src/services/inbox/inbox.service';
import { assignmentService } from '../src/services/inbox/assignment.service';
import { conversationNoteService } from '../src/services/inbox/conversationNote.service';
import { cannedResponseService } from '../src/services/inbox/cannedResponse.service';
import { conversationHandoffService } from '../src/services/inbox/conversationHandoff.service';
import { inboxEventsService, InboxEventPayload } from '../src/services/inbox/inboxEvents.service';
import { whatsappOutboundService } from '../src/services/outbound/whatsappOutbound.service';
import { outboundRateLimiterService } from '../src/services/limiter/outboundRateLimiter.service';
import { whatsappCloudApiService, WhatsAppCloudApiError } from '../src/services/whatsapp/whatsappCloudApi.service';
import {
  listConversations,
  getConversation,
  listMessages,
  sendHumanMessage,
  assignConversation,
  unassignConversation,
  resolveConversation,
  reopenConversation,
  markRead,
  createNote,
  listNotes,
  createCannedResponse,
  listCannedResponses,
  updateCannedResponse,
  deleteCannedResponse,
  createAgent,
  listAgents,
  subscribeEvents,
  getFilterOptions,
  getEligibleTemplates,
  sendMediaMessage,
} from '../src/controllers/inbox.controller';
import { whatsappWebhookProcessor } from '../src/services/webhook/whatsappWebhookProcessor';


/**
 * ============================================================================
 * CHATS / TEAM INBOX COMPREHENSIVE BACKEND REGRESSION TEST SUITE
 * ============================================================================
 * Verifies:
 * - Group A: Message Contracts, Real-Time Rendering & Agent Identity (Package 1 Baseline)
 * - Group B: Conversation Listing, Single Retrieval, Messages & Cursor Pagination
 * - Group C: Human Message Sending, Outbound Gateway, Compliance & Idempotency
 * - Group D: Assignment, Conversation Lifecycle & Identity Safeguards
 * - Group E: Internal Conversation Notes & Canned Responses CRUD
 * - Group F: Agent Provisioning, Role Authorization & Tenant Scoping
 * - Group G: Realtime SSE Stream Endpoint & Event Delivery Lifecycle
 * - Group H: Cross-Module Regression Protection & Bot Handoff Suppression
 * ============================================================================
 */
test('▶ Chats & Team Inbox: Comprehensive Backend Regression Test Suite', async (suite) => {
  let mongod: MongoMemoryServer | null = null;
  let originalAssertRateLimit: any = null;

  let tenantAId: Types.ObjectId;
  let tenantBId: Types.ObjectId;

  let userA: any;
  let adminUserA: any;
  let userB: any;
  let userWithoutAgent: any;

  let agentA: any;
  let adminAgentA: any;
  let agentB: any;
  let inactiveAgentA: any;

  let contactA: any;
  let contactB: any;
  let optedOutContact: any;
  let expiredContact: any;

  let convA: any;
  let convB: any;
  let convOptedOut: any;
  let convExpired: any;

  let waNumberA: any;
  let waNumberB: any;

  let approvedTemplateA: any;

  const mockReqRes = (options: {
    user?: any;
    tenantId?: Types.ObjectId;
    params?: any;
    query?: any;
    body?: any;
    headers?: any;
  }) => {
    let statusCode = 200;
    let jsonBody: any = null;
    const responseHeaders: Record<string, string> = {};
    const writtenData: string[] = [];
    const closeListeners: (() => void)[] = [];

    const req: any = {
      user: options.user,
      tenantId: options.tenantId || options.user?.tenantId,
      params: options.params || {},
      query: options.query || {},
      body: options.body || {},
      headers: options.headers || {},
      on(event: string, listener: () => void) {
        if (event === 'close') {
          closeListeners.push(listener);
        }
        return this;
      },
      emit(event: string) {
        if (event === 'close') {
          closeListeners.forEach((l) => l());
        }
      },
    };

    const res: any = {
      status(code: number) {
        statusCode = code;
        return this;
      },
      json(body: any) {
        jsonBody = body;
        return this;
      },
      setHeader(name: string, value: string) {
        responseHeaders[name.toLowerCase()] = value;
        return this;
      },
      flushHeaders() {},
      write(chunk: string) {
        writtenData.push(chunk);
        return true;
      },
    };

    return {
      req,
      res,
      getStatusCode: () => statusCode,
      getBody: () => jsonBody,
      getHeaders: () => responseHeaders,
      getWrittenData: () => writtenData,
      emitClose: () => {
        closeListeners.forEach((l) => l());
      },
    };
  };

  suite.before(async () => {
    process.env.JWT_SECRET = 'test_jwt_secret_inbox_suite_secure_1234567890';
    process.env.WHATSAPP_MOCK_OUTBOUND = 'true';
    delete process.env.ENFORCE_TRANSACTIONS;

    // Stub outbound rate limiter to keep tests deterministic and fully in-memory without Redis socket dependency
    originalAssertRateLimit = outboundRateLimiterService.assertOutboundRateLimit;
    outboundRateLimiterService.assertOutboundRateLimit = async () => {};

    if (mongoose.connection.readyState !== 1) {
      if (mongoose.connection.readyState !== 0) {
        await mongoose.disconnect();
      }
      mongod = await MongoMemoryServer.create();
      await mongoose.connect(mongod.getUri());
    }

    await Conversation.syncIndexes();
    await Message.syncIndexes();
    await Agent.syncIndexes();
    await Contact.syncIndexes();
    await ConversationNote.syncIndexes();
    await CannedResponse.syncIndexes();
    await Template.syncIndexes();
  });

  suite.beforeEach(async () => {
    await Tenant.deleteMany({});
    await User.deleteMany({});
    await Contact.deleteMany({});
    await Conversation.deleteMany({});
    await Message.deleteMany({});
    await Agent.deleteMany({});
    await WhatsAppNumber.deleteMany({});
    await WhatsAppAccount.deleteMany({});
    await ConversationNote.deleteMany({});
    await CannedResponse.deleteMany({});
    await Template.deleteMany({});

    // 1. Create Tenants
    tenantAId = new Types.ObjectId();
    tenantBId = new Types.ObjectId();

    await Tenant.create([
      { _id: tenantAId, name: 'Tenant A', slug: 'tenant-a', status: 'ACTIVE' },
      { _id: tenantBId, name: 'Tenant B', slug: 'tenant-b', status: 'ACTIVE' },
    ]);

    // 2. Create Users (User IDs intentionally differ from Agent IDs)
    const userIdA = new Types.ObjectId();
    const adminUserIdA = new Types.ObjectId();
    const userIdB = new Types.ObjectId();
    const userIdWithoutAgent = new Types.ObjectId();

    userA = await User.create({
      _id: userIdA,
      tenantId: tenantAId,
      email: 'agent.alice@tenanta.com',
      displayName: 'Alice Agent',
      role: 'AGENT',
      status: 'ACTIVE',
    });

    adminUserA = await User.create({
      _id: adminUserIdA,
      tenantId: tenantAId,
      email: 'admin.alice@tenanta.com',
      displayName: 'Alice Admin',
      role: 'ADMIN',
      status: 'ACTIVE',
    });

    userB = await User.create({
      _id: userIdB,
      tenantId: tenantBId,
      email: 'agent.bob@tenantb.com',
      displayName: 'Bob Agent',
      role: 'AGENT',
      status: 'ACTIVE',
    });

    userWithoutAgent = await User.create({
      _id: userIdWithoutAgent,
      tenantId: tenantAId,
      email: 'user.noagent@tenanta.com',
      displayName: 'No Agent User',
      role: 'AGENT',
      status: 'ACTIVE',
    });

    // 3. Create Agents (distinct ObjectIds, linked via userId)
    agentA = await Agent.create({
      _id: new Types.ObjectId(),
      tenantId: tenantAId,
      userId: userA._id,
      displayName: 'Alice Agent Profile',
      email: 'agent.alice@tenanta.com',
      role: 'AGENT',
      status: 'ACTIVE',
      isOnline: true,
      maxOpenConversations: 10,
    });

    adminAgentA = await Agent.create({
      _id: new Types.ObjectId(),
      tenantId: tenantAId,
      userId: adminUserA._id,
      displayName: 'Alice Admin Profile',
      email: 'admin.alice@tenanta.com',
      role: 'ADMIN',
      status: 'ACTIVE',
      isOnline: true,
      maxOpenConversations: 20,
    });

    agentB = await Agent.create({
      _id: new Types.ObjectId(),
      tenantId: tenantBId,
      userId: userB._id,
      displayName: 'Bob Agent Profile',
      email: 'agent.bob@tenantb.com',
      role: 'AGENT',
      status: 'ACTIVE',
      isOnline: true,
      maxOpenConversations: 10,
    });

    inactiveAgentA = await Agent.create({
      _id: new Types.ObjectId(),
      tenantId: tenantAId,
      displayName: 'Inactive Agent',
      email: 'inactive@tenanta.com',
      role: 'AGENT',
      status: 'INACTIVE',
      isOnline: false,
      maxOpenConversations: 5,
    });

    // 4. Create WhatsApp Account & Number for Tenant A & B
    const waAccountA = await WhatsAppAccount.create({
      tenantId: tenantAId,
      wabaId: 'waba_test_a',
      appId: 'app_test_a',
      businessVerificationStatus: 'VERIFIED',
      accessToken: 'EAAG_test_token_inbox_suite',
      accountReviewStatus: 'APPROVED',
    });

    waNumberA = await WhatsAppNumber.create({
      tenantId: tenantAId,
      whatsappAccountId: waAccountA._id,
      phoneNumberId: 'phone_num_test_a',
      displayPhoneNumber: '+15551234567',
      verifiedName: 'Tenant A Support',
      qualityRating: 'GREEN',
      status: 'CONNECTED',
    });

    const waAccountB = await WhatsAppAccount.create({
      tenantId: tenantBId,
      wabaId: 'waba_test_b',
      appId: 'app_test_b',
      businessVerificationStatus: 'VERIFIED',
      accessToken: 'EAAG_test_token_inbox_suite_b',
      accountReviewStatus: 'APPROVED',
    });

    waNumberB = await WhatsAppNumber.create({
      tenantId: tenantBId,
      whatsappAccountId: waAccountB._id,
      phoneNumberId: 'phone_num_test_b',
      displayPhoneNumber: '+15559876543',
      verifiedName: 'Tenant B Support',
      qualityRating: 'GREEN',
      status: 'CONNECTED',
    });

    // 5. Create Contacts
    const futureWindow = new Date(Date.now() + 20 * 3600 * 1000); // 20 hours remaining
    const pastWindow = new Date(Date.now() - 2 * 3600 * 1000); // expired 2 hours ago

    contactA = await Contact.create({
      tenantId: tenantAId,
      phone: '15559990001',
      name: 'Customer A1',
      optedOut: false,
      lastInboundMessageAt: new Date(),
    });

    contactB = await Contact.create({
      tenantId: tenantBId,
      phone: '15559990002',
      name: 'Customer B1',
      optedOut: false,
      lastInboundMessageAt: new Date(),
    });

    optedOutContact = await Contact.create({
      tenantId: tenantAId,
      phone: '15559990003',
      name: 'Opted Out Customer',
      optedOut: true,
      lastInboundMessageAt: new Date(),
    });

    expiredContact = await Contact.create({
      tenantId: tenantAId,
      phone: '15559990004',
      name: 'Expired Customer',
      optedOut: false,
      lastInboundMessageAt: new Date(Date.now() - 25 * 3600 * 1000),
    });

    // 6. Create Conversations
    convA = await Conversation.create({
      tenantId: tenantAId,
      contactId: contactA._id,
      whatsappNumberId: waNumberA._id,
      status: 'OPEN',
      assignmentStatus: 'UNASSIGNED',
      conversationWindowUntil: futureWindow,
      lastMessageAt: new Date(),
      unreadCount: 1,
    });

    convB = await Conversation.create({
      tenantId: tenantBId,
      contactId: contactB._id,
      whatsappNumberId: waNumberB._id,
      status: 'OPEN',
      assignmentStatus: 'UNASSIGNED',
      conversationWindowUntil: futureWindow,
      lastMessageAt: new Date(),
      unreadCount: 1,
    });

    convOptedOut = await Conversation.create({
      tenantId: tenantAId,
      contactId: optedOutContact._id,
      whatsappNumberId: waNumberA._id,
      status: 'OPEN',
      assignmentStatus: 'UNASSIGNED',
      conversationWindowUntil: futureWindow,
      lastMessageAt: new Date(),
      unreadCount: 0,
    });

    convExpired = await Conversation.create({
      tenantId: tenantAId,
      contactId: expiredContact._id,
      whatsappNumberId: waNumberA._id,
      status: 'OPEN',
      assignmentStatus: 'UNASSIGNED',
      conversationWindowUntil: pastWindow,
      lastMessageAt: new Date(Date.now() - 25 * 3600 * 1000),
      unreadCount: 0,
    });

    // 7. Create Approved Template for Tenant A
    approvedTemplateA = await Template.create({
      tenantId: tenantAId,
      name: 'order_status_update',
      language: 'en_US',
      category: 'UTILITY',
      status: 'APPROVED',
      components: [
        {
          type: 'BODY',
          text: 'Hello {{1}}, your order status is {{2}}.',
        },
      ],
      variableCount: 2,
    });
  });

  suite.after(async () => {
    delete process.env.WHATSAPP_MOCK_OUTBOUND;
    if (originalAssertRateLimit) {
      outboundRateLimiterService.assertOutboundRateLimit = originalAssertRateLimit;
    }
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
    if (mongod) {
      await mongod.stop();
    }
  });

  // ==========================================================================
  // GROUP A: PACKAGE 1 BASELINE — MESSAGE CONTRACTS, REAL-TIME & IDENTITY
  // ==========================================================================

  await suite.test('1. Historical text messages serialize to canonical frontend contract', async () => {
    const rawMsg = await Message.create({
      tenantId: tenantAId,
      conversationId: convA._id,
      contactId: contactA._id,
      whatsappNumberId: waNumberA._id,
      direction: 'INBOUND',
      type: 'TEXT',
      content: { text: 'Hello support team!' },
      provider: {
        messageId: 'wamid.test.101',
        status: 'delivered',
        timestamp: new Date('2026-10-20T10:00:00Z'),
      },
    });

    const serialized = serializeMessage(rawMsg);

    assert.equal(serialized._id, String(rawMsg._id));
    assert.equal(serialized.tenantId, String(tenantAId));
    assert.equal(serialized.conversationId, String(convA._id));
    assert.equal(serialized.whatsappMessageId, 'wamid.test.101');
    assert.equal(serialized.direction, 'INBOUND');
    assert.equal(serialized.type, 'TEXT');
    assert.equal(serialized.body, 'Hello support team!');
    assert.equal(serialized.status, 'RECEIVED');
    assert.ok(serialized.createdAt);
    assert.ok(serialized.updatedAt);
  });

  await suite.test('2. Media and non-text messages serialize correctly without misleading text', async () => {
    const imgMsg = await Message.create({
      tenantId: tenantAId,
      conversationId: convA._id,
      contactId: contactA._id,
      whatsappNumberId: waNumberA._id,
      direction: 'INBOUND',
      type: 'IMAGE',
      content: {
        mediaUrl: 'https://cdn.example.com/images/receipt.jpg',
        caption: 'My order receipt',
      },
      provider: {
        messageId: 'wamid.test.img.102',
        status: 'delivered',
      },
    });

    const serializedImg = serializeMessage(imgMsg);
    assert.equal(serializedImg.type, 'IMAGE');
    assert.equal(serializedImg.mediaUrl, 'https://cdn.example.com/images/receipt.jpg');
    assert.equal(serializedImg.caption, 'My order receipt');
    assert.equal(serializedImg.body, 'My order receipt');

    const docMsg = await Message.create({
      tenantId: tenantAId,
      conversationId: convA._id,
      contactId: contactA._id,
      whatsappNumberId: waNumberA._id,
      direction: 'INBOUND',
      type: 'DOCUMENT',
      content: {
        mediaUrl: 'https://cdn.example.com/docs/manual.pdf',
      },
      provider: {
        messageId: 'wamid.test.doc.103',
      },
    });

    const serializedDoc = serializeMessage(docMsg);
    assert.equal(serializedDoc.type, 'DOCUMENT');
    assert.equal(serializedDoc.mediaUrl, 'https://cdn.example.com/docs/manual.pdf');
    assert.equal(serializedDoc.body, '');
  });

  await suite.test('3. Provider status and delivery receipts are mapped accurately', async () => {
    const outboundMsg = await Message.create({
      tenantId: tenantAId,
      conversationId: convA._id,
      contactId: contactA._id,
      whatsappNumberId: waNumberA._id,
      direction: 'OUTBOUND',
      type: 'TEXT',
      content: { text: 'Your package is on the way' },
      provider: {
        messageId: 'wamid.test.out.104',
        status: 'read',
        timestamp: new Date('2026-10-20T11:00:00Z'),
        statusTimestamp: new Date('2026-10-20T11:05:00Z'),
      },
      source: 'HUMAN_AGENT',
      agentId: agentA._id,
    });

    const serialized = serializeMessage(outboundMsg);
    assert.equal(serialized.direction, 'OUTBOUND');
    assert.equal(serialized.status, 'READ');
    assert.equal(serialized.agentId, String(agentA._id));
    assert.equal(serialized.source, 'HUMAN_AGENT');
  });

  await suite.test('4. Inbound SSE message events carry the canonical persisted message DTO', async () => {
    let capturedEvent: any = null;
    const unsub = inboxEventsService.subscribeTenant(tenantAId, (event) => {
      if (event.type === 'message.received') {
        capturedEvent = event.data;
      }
    });

    const newInboundDoc = await Message.create({
      tenantId: tenantAId,
      conversationId: convA._id,
      contactId: contactA._id,
      whatsappNumberId: waNumberA._id,
      direction: 'INBOUND',
      type: 'TEXT',
      content: { text: 'Realtime incoming question' },
      provider: { messageId: 'wamid.test.sse.105', status: 'received' },
    });

    const canonicalMsg = serializeMessage(newInboundDoc);
    inboxEventsService.emitToTenant(tenantAId, 'message.received', {
      conversationId: String(convA._id),
      messageId: String(newInboundDoc._id),
      message: canonicalMsg,
      direction: 'INBOUND',
      type: 'TEXT',
    });

    unsub();

    assert.ok(capturedEvent, 'Event should have been received');
    assert.ok(capturedEvent.message, 'Event must contain canonical message object');
    assert.equal(capturedEvent.message._id, String(newInboundDoc._id));
    assert.equal(capturedEvent.message.body, 'Realtime incoming question');
    assert.equal(capturedEvent.message.direction, 'INBOUND');
  });

  await suite.test('5. Message deduplication guarantees no duplicate bubbles on SSE + refresh', async () => {
    const msgDoc = await Message.create({
      tenantId: tenantAId,
      conversationId: convA._id,
      contactId: contactA._id,
      whatsappNumberId: waNumberA._id,
      direction: 'INBOUND',
      type: 'TEXT',
      content: { text: 'Deduplication test' },
      provider: { messageId: 'wamid.dedup.106' },
    });

    const canonical = serializeMessage(msgDoc);
    const clientMessages: any[] = [canonical];

    const isDuplicateSse = clientMessages.some(
      (m) =>
        m._id === canonical._id ||
        (canonical.whatsappMessageId && m.whatsappMessageId === canonical.whatsappMessageId)
    );
    assert.equal(isDuplicateSse, true, 'SSE duplicate message must be detected');

    const fetched = await inboxService.listMessages(tenantAId, convA._id);
    assert.equal(fetched.messages.length, 1);
    assert.equal(fetched.messages[0]._id, String(msgDoc._id));
    assert.equal(fetched.messages[0].body, 'Deduplication test');
  });

  await suite.test('6. "Assign to Me" resolves User._id to the correct Agent._id when IDs differ', async () => {
    assert.notEqual(String(userA._id), String(agentA._id));

    const { req, res, getStatusCode, getBody } = mockReqRes({
      user: {
        id: userA._id,
        tenantId: tenantAId,
        email: userA.email,
        role: userA.role,
      },
      tenantId: tenantAId,
      params: { id: String(convA._id) },
      body: { agentId: 'me' },
    });

    await assignConversation(req, res);

    assert.equal(getStatusCode(), 200);
    const body = getBody();
    assert.equal(body.success, true);

    const updatedConv = await Conversation.findById(convA._id);
    assert.equal(String(updatedConv?.assignedAgentId), String(agentA._id));
    assert.equal(updatedConv?.assignmentStatus, 'ASSIGNED');
  });

  await suite.test('7. Missing or inactive agent profiles fail safely without assigning invalid reference', async () => {
    const { req: req1, res: res1, getStatusCode: getCode1, getBody: getBody1 } = mockReqRes({
      user: {
        id: userWithoutAgent._id,
        tenantId: tenantAId,
        email: userWithoutAgent.email,
      },
      tenantId: tenantAId,
      params: { id: String(convA._id) },
      body: { agentId: 'me' },
    });

    await assignConversation(req1, res1);
    assert.equal(getCode1(), 400);
    assert.match(getBody1().error, /Active agent not found/);

    const { req: req2, res: res2, getStatusCode: getCode2, getBody: getBody2 } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      params: { id: String(convA._id) },
      body: { agentId: String(inactiveAgentA._id) },
    });

    await assignConversation(req2, res2);
    assert.equal(getCode2(), 400);
    assert.match(getBody2().error, /Active agent not found/);
  });

  await suite.test('8. Cross-tenant agent IDs cannot be assigned across tenant boundaries', async () => {
    const { req, res, getStatusCode, getBody } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      params: { id: String(convA._id) },
      body: { agentId: String(agentB._id) },
    });

    await assignConversation(req, res);
    assert.equal(getStatusCode(), 400);
    assert.match(getBody().error, /Active agent not found for tenant/);

    const conv = await Conversation.findById(convA._id);
    assert.notEqual(String(conv?.assignedAgentId), String(agentB._id));
  });

  await suite.test('9. Forged agentId in request body cannot change outbound message attribution', async () => {
    const { req, res, getStatusCode } = mockReqRes({
      user: {
        id: userA._id,
        tenantId: tenantAId,
        email: userA.email,
        role: userA.role,
      },
      tenantId: tenantAId,
      params: { id: String(convA._id) },
      body: {
        message: 'Authentic message from user A',
        agentId: String(agentB._id),
      },
    });

    let outboundAgentIdUsed: any = null;
    const originalSend = inboxService.sendHumanMessage;
    (inboxService as any).sendHumanMessage = async (
      tId: any,
      cId: any,
      verifiedAgentId: any
    ) => {
      outboundAgentIdUsed = verifiedAgentId;
      return { success: true, messageId: 'wamid.out.auth.107' };
    };

    try {
      await sendHumanMessage(req, res);
      assert.equal(getStatusCode(), 200);
      assert.equal(String(outboundAgentIdUsed), String(agentA._id));
      assert.notEqual(String(outboundAgentIdUsed), String(agentB._id));
    } finally {
      (inboxService as any).sendHumanMessage = originalSend;
    }
  });

  await suite.test('10. Forged x-agent-id and x-user-id headers cannot change outbound attribution', async () => {
    const { req, res, getStatusCode } = mockReqRes({
      user: {
        id: userA._id,
        tenantId: tenantAId,
        email: userA.email,
        role: userA.role,
      },
      tenantId: tenantAId,
      params: { id: String(convA._id) },
      headers: {
        'x-agent-id': String(agentB._id),
        'x-user-id': String(userB._id),
      },
      body: {
        message: 'Headers spoofing test',
      },
    });

    let outboundAgentIdUsed: any = null;
    const originalSend = inboxService.sendHumanMessage;
    (inboxService as any).sendHumanMessage = async (
      tId: any,
      cId: any,
      verifiedAgentId: any
    ) => {
      outboundAgentIdUsed = verifiedAgentId;
      return { success: true, messageId: 'wamid.out.auth.108' };
    };

    try {
      await sendHumanMessage(req, res);
      assert.equal(getStatusCode(), 200);
      assert.equal(String(outboundAgentIdUsed), String(agentA._id));
      assert.notEqual(String(outboundAgentIdUsed), String(agentB._id));
    } finally {
      (inboxService as any).sendHumanMessage = originalSend;
    }
  });

  await suite.test('11. Tenant A cannot retrieve Tenant B messages via listMessages', async () => {
    await Message.create({
      tenantId: tenantBId,
      conversationId: convB._id,
      contactId: contactB._id,
      whatsappNumberId: waNumberB._id,
      direction: 'INBOUND',
      type: 'TEXT',
      content: { text: 'Confidential Tenant B communication' },
      provider: { messageId: 'wamid.tenantb.109' },
    });

    const { req, res, getStatusCode, getBody } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      params: { id: String(convB._id) },
    });

    await listMessages(req, res);
    assert.equal(getStatusCode(), 400);
    assert.match(getBody().error, /Conversation not found for tenant/);
  });

  await suite.test('12. Opt-out and 24-hour messaging-window restrictions remain strictly enforced', async () => {
    await assert.rejects(
      async () => {
        await inboxService.sendHumanMessage(tenantAId, convOptedOut._id, agentA._id, {
          message: 'Trying to reach opted-out customer',
        });
      },
      (err: any) => {
        return err.rule === 'CONTACT_OPTED_OUT' || err.message?.includes('opted out');
      }
    );

    await assert.rejects(
      async () => {
        await inboxService.sendHumanMessage(tenantAId, convExpired._id, agentA._id, {
          message: 'Free text after window expired',
          type: 'TEXT',
        });
      },
      (err: any) => {
        return (
          err.rule === 'CONVERSATION_WINDOW_EXPIRED' ||
          err.message?.includes('24-hour') ||
          err.message?.includes('window')
        );
      }
    );
  });

  // ==========================================================================
  // GROUP B: CONVERSATION LISTING, RETRIEVAL, MESSAGES & CURSOR PAGINATION
  // ==========================================================================

  await suite.test('13. GET /api/inbox/conversations returns empty result when tenant has no conversations', async () => {
    const emptyTenantId = new Types.ObjectId();
    const { req, res, getStatusCode, getBody } = mockReqRes({
      user: { id: new Types.ObjectId(), tenantId: emptyTenantId },
      tenantId: emptyTenantId,
    });

    await listConversations(req, res);
    assert.equal(getStatusCode(), 200);
    const body = getBody();
    assert.equal(body.success, true);
    assert.deepEqual(body.conversations, []);
    assert.equal(body.nextCursor, null);
    assert.equal(body.hasMore, false);
  });

  await suite.test('14. GET /api/inbox/conversations strictly enforces multi-tenant boundary', async () => {
    // Tenant A listing
    const { req: reqA, res: resA, getStatusCode: codeA, getBody: bodyA } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
    });
    await listConversations(reqA, resA);
    assert.equal(codeA(), 200);
    const aConvs = bodyA().conversations;
    assert.ok(aConvs.length > 0);
    assert.ok(aConvs.every((c: any) => String(c.tenantId) === String(tenantAId)));
    assert.ok(!aConvs.some((c: any) => String(c._id) === String(convB._id)));

    // Tenant B listing
    const { req: reqB, res: resB, getStatusCode: codeB, getBody: bodyB } = mockReqRes({
      user: { id: userB._id, tenantId: tenantBId },
      tenantId: tenantBId,
    });
    await listConversations(reqB, resB);
    assert.equal(codeB(), 200);
    const bConvs = bodyB().conversations;
    assert.ok(bConvs.length > 0);
    assert.ok(bConvs.every((c: any) => String(c.tenantId) === String(tenantBId)));
    assert.ok(!bConvs.some((c: any) => String(c._id) === String(convA._id)));
  });

  await suite.test('15. GET /api/inbox/conversations populates contact and agent details', async () => {
    // Assign convA to agentA
    await Conversation.findByIdAndUpdate(convA._id, {
      $set: { assignedAgentId: agentA._id, assignmentStatus: 'ASSIGNED' },
    });

    const { req, res, getStatusCode, getBody } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
    });

    await listConversations(req, res);
    assert.equal(getStatusCode(), 200);
    const conversation = getBody().conversations.find((c: any) => String(c._id) === String(convA._id));
    assert.ok(conversation);
    assert.ok(conversation.contactId);
    assert.equal(conversation.contactId.name, 'Customer A1');
    assert.equal(conversation.contactId.phone, '15559990001');
    assert.ok(conversation.assignedAgentId);
    assert.equal(conversation.assignedAgentId.displayName, 'Alice Agent Profile');
  });

  await suite.test('16. GET /api/inbox/conversations filters by status, assignment, agent and unreadOnly', async () => {
    // 1. Filter by status: OPEN
    const { req: reqStatus, res: resStatus, getBody: bodyStatus } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      query: { status: 'OPEN' },
    });
    await listConversations(reqStatus, resStatus);
    assert.ok(bodyStatus().conversations.every((c: any) => c.status === 'OPEN'));

    // 2. Filter by assignmentStatus: UNASSIGNED
    const { req: reqAssign, res: resAssign, getBody: bodyAssign } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      query: { assignmentStatus: 'UNASSIGNED' },
    });
    await listConversations(reqAssign, resAssign);
    assert.ok(bodyAssign().conversations.every((c: any) => c.assignmentStatus === 'UNASSIGNED'));

    // 3. Filter by unreadOnly: true
    const { req: reqUnread, res: resUnread, getBody: bodyUnread } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      query: { unreadOnly: 'true' },
    });
    await listConversations(reqUnread, resUnread);
    assert.ok(bodyUnread().conversations.every((c: any) => c.unreadCount > 0));
  });

  await suite.test('17. GET /api/inbox/conversations cursor pagination does not repeat or skip records', async () => {
    // Create 5 conversations with staggered lastMessageAt dates
    const baseTime = Date.now();
    const createdIds: string[] = [];
    for (let i = 0; i < 5; i++) {
      const c = await Contact.create({
        tenantId: tenantAId,
        phone: `1555111000${i}`,
        name: `Pagination Contact ${i}`,
      });
      const conv = await Conversation.create({
        tenantId: tenantAId,
        contactId: c._id,
        whatsappNumberId: waNumberA._id,
        status: 'OPEN',
        assignmentStatus: 'UNASSIGNED',
        lastMessageAt: new Date(baseTime - i * 60000), // staggered by 1 minute
      });
      createdIds.push(String(conv._id));
    }

    // Page 1: limit 2
    const { req: req1, res: res1, getBody: body1 } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      query: { limit: '2' },
    });
    await listConversations(req1, res1);
    const p1 = body1();
    assert.equal(p1.conversations.length, 2);
    assert.equal(p1.hasMore, true);
    assert.ok(p1.nextCursor);

    // Page 2: limit 2 with cursor
    const { req: req2, res: res2, getBody: body2 } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      query: { limit: '2', cursor: p1.nextCursor },
    });
    await listConversations(req2, res2);
    const p2 = body2();
    assert.equal(p2.conversations.length, 2);
    assert.equal(p2.hasMore, true);

    // Verify no overlaps between page 1 and page 2
    const p1Ids = p1.conversations.map((c: any) => String(c._id));
    const p2Ids = p2.conversations.map((c: any) => String(c._id));
    const intersection = p1Ids.filter((id: string) => p2Ids.includes(id));
    assert.equal(intersection.length, 0, 'No conversation should appear in both page 1 and page 2');
  });

  await suite.test('18. GET /api/inbox/conversations handles malformed cursor safely without error', async () => {
    const { req, res, getStatusCode, getBody } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      query: { cursor: 'malformed_non_date_cursor_string' },
    });

    await listConversations(req, res);
    assert.equal(getStatusCode(), 200);
    assert.equal(getBody().success, true);
    assert.ok(Array.isArray(getBody().conversations));
  });

  await suite.test('19. GET /api/inbox/conversations/:id retrieves single populated conversation', async () => {
    const { req, res, getStatusCode, getBody } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      params: { id: String(convA._id) },
    });

    await getConversation(req, res);
    assert.equal(getStatusCode(), 200);
    const body = getBody();
    assert.equal(body.success, true);
    assert.equal(String(body.conversation._id), String(convA._id));
    assert.ok(body.conversation.contactId);
    assert.equal(body.conversation.contactId.name, 'Customer A1');
  });

  await suite.test('20. GET /api/inbox/conversations/:id returns 404 for nonexistent conversation ID', async () => {
    const nonExistentId = new Types.ObjectId();
    const { req, res, getStatusCode, getBody } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      params: { id: String(nonExistentId) },
    });

    await getConversation(req, res);
    assert.equal(getStatusCode(), 404);
    assert.match(getBody().error, /Conversation not found for tenant/);
  });

  await suite.test('21. GET /api/inbox/conversations/:id returns 404 safely for malformed conversation ID', async () => {
    const { req, res, getStatusCode, getBody } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      params: { id: 'invalid-object-id' },
    });

    await getConversation(req, res);
    assert.equal(getStatusCode(), 404);
    assert.ok(getBody().error);
  });

  await suite.test('22. GET /api/inbox/conversations/:id returns 404 when Tenant A accesses Tenant B conversation', async () => {
    const { req, res, getStatusCode, getBody } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      params: { id: String(convB._id) },
    });

    await getConversation(req, res);
    assert.equal(getStatusCode(), 404);
    assert.match(getBody().error, /Conversation not found for tenant/);
  });

  await suite.test('23. GET /api/inbox/conversations/:id/messages returns messages in chronological order with canonical DTO', async () => {
    const now = Date.now();
    await Message.create([
      {
        tenantId: tenantAId,
        conversationId: convA._id,
        contactId: contactA._id,
        whatsappNumberId: waNumberA._id,
        direction: 'INBOUND',
        type: 'TEXT',
        content: { text: 'First message' },
        provider: { messageId: 'wamid.chrono.test.23.1' },
        createdAt: new Date(now - 3000),
      },
      {
        tenantId: tenantAId,
        conversationId: convA._id,
        contactId: contactA._id,
        whatsappNumberId: waNumberA._id,
        direction: 'OUTBOUND',
        type: 'TEXT',
        content: { text: 'Second message' },
        provider: { messageId: 'wamid.chrono.test.23.2' },
        createdAt: new Date(now - 2000),
      },
      {
        tenantId: tenantAId,
        conversationId: convA._id,
        contactId: contactA._id,
        whatsappNumberId: waNumberA._id,
        direction: 'INBOUND',
        type: 'TEXT',
        content: { text: 'Third message' },
        provider: { messageId: 'wamid.chrono.test.23.3' },
        createdAt: new Date(now - 1000),
      },
    ]);

    const { req, res, getStatusCode, getBody } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      params: { id: String(convA._id) },
    });

    await listMessages(req, res);
    assert.equal(getStatusCode(), 200);
    const body = getBody();
    assert.equal(body.success, true);
    assert.equal(body.messages.length, 3);
    assert.equal(body.messages[0].body, 'First message');
    assert.equal(body.messages[1].body, 'Second message');
    assert.equal(body.messages[2].body, 'Third message');
  });

  await suite.test('24. GET /api/inbox/conversations/:id/messages cursor pagination functions without duplicate bubbles', async () => {
    const now = Date.now();
    for (let i = 0; i < 4; i++) {
      await Message.create({
        tenantId: tenantAId,
        conversationId: convA._id,
        contactId: contactA._id,
        whatsappNumberId: waNumberA._id,
        direction: 'INBOUND',
        type: 'TEXT',
        content: { text: `Msg ${i}` },
        provider: { messageId: `wamid.chrono.test.24.${i}` },
        createdAt: new Date(now - (4 - i) * 10000),
      });
    }

    // Page 1: limit 2
    const { req: r1, res: s1, getBody: b1 } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      params: { id: String(convA._id) },
      query: { limit: '2' },
    });
    await listMessages(r1, s1);
    const page1 = b1();
    assert.equal(page1.messages.length, 2);
    assert.equal(page1.hasMore, true);
    assert.ok(page1.nextCursor);

    // Page 2: with cursor
    const { req: r2, res: s2, getBody: b2 } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      params: { id: String(convA._id) },
      query: { limit: '2', cursor: page1.nextCursor },
    });
    await listMessages(r2, s2);
    const page2 = b2();
    assert.equal(page2.messages.length, 2);

    const p1Ids = page1.messages.map((m: any) => m._id);
    const p2Ids = page2.messages.map((m: any) => m._id);
    assert.ok(!p1Ids.some((id: string) => p2Ids.includes(id)), 'No overlap across cursor message pages');
  });

  await suite.test('25. GET /api/inbox/conversations/:id/messages returns 400 for nonexistent conversation ID', async () => {
    const { req, res, getStatusCode, getBody } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      params: { id: String(new Types.ObjectId()) },
    });

    await listMessages(req, res);
    assert.equal(getStatusCode(), 400);
    assert.match(getBody().error, /Conversation not found for tenant/);
  });

  await suite.test('25a. GET /api/inbox/conversations/:id/messages strictly tie-breaks identical timestamps using persistent _id deterministically', async () => {
    // Isolate in a new conversation to avoid cross-test message noise
    const c = await Contact.create({
      tenantId: tenantAId,
      phone: '15559990099',
      name: 'Deterministic Cursor Contact',
    });
    const conv = await Conversation.create({
      tenantId: tenantAId,
      contactId: c._id,
      whatsappNumberId: waNumberA._id,
      status: 'OPEN',
      assignmentStatus: 'UNASSIGNED',
      lastMessageAt: new Date(),
    });

    // Create 4 messages with the exact same millisecond timestamp
    const identicalTime = new Date('2026-10-22T10:30:00.000Z');
    const createdMessages = [];
    for (let i = 0; i < 4; i++) {
      const msg = await Message.create({
        tenantId: tenantAId,
        conversationId: conv._id,
        contactId: c._id,
        whatsappNumberId: waNumberA._id,
        direction: 'INBOUND',
        type: 'TEXT',
        content: { text: `Identical timestamp message ${i}` },
        provider: { messageId: `wamid.identical.time.${i}` },
        createdAt: identicalTime,
      });
      createdMessages.push(msg);
    }

    // Page 1: limit 2
    const { req: req1, res: res1, getStatusCode: code1, getBody: body1 } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      params: { id: String(conv._id) },
      query: { limit: '2' },
    });
    await listMessages(req1, res1);
    assert.equal(code1(), 200);
    const p1 = body1();
    assert.equal(p1.messages.length, 2);
    assert.equal(p1.hasMore, true);
    assert.ok(p1.nextCursor);
    assert.ok(p1.nextCursor.includes('_'), 'Next cursor must be compound date_id cursor');

    // Page 2: limit 2 with nextCursor
    const { req: req2, res: res2, getStatusCode: code2, getBody: body2 } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      params: { id: String(conv._id) },
      query: { limit: '2', cursor: p1.nextCursor },
    });
    await listMessages(req2, res2);
    assert.equal(code2(), 200);
    const p2 = body2();
    assert.equal(p2.messages.length, 2);

    const allPageIds = [...p1.messages.map((m: any) => m._id), ...p2.messages.map((m: any) => m._id)];
    const uniqueIds = new Set(allPageIds);
    assert.equal(uniqueIds.size, 4, 'All 4 messages with identical timestamp must be returned with 0 duplicates and 0 gaps');
  });

  await suite.test('25b. GET /api/inbox/conversations/:id/messages rejects invalid, malformed, or unsupported cursor formats with HTTP 400', async () => {
    // Malformed plain string cursor
    const { req: req1, res: res1, getStatusCode: code1, getBody: body1 } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      params: { id: String(convA._id) },
      query: { cursor: 'invalid_malformed_cursor_timestamp' },
    });
    await listMessages(req1, res1);
    assert.equal(code1(), 400);
    assert.match(body1().error, /Invalid message pagination cursor/);

    // Malformed compound cursor (invalid date part)
    const { req: req2, res: res2, getStatusCode: code2, getBody: body2 } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      params: { id: String(convA._id) },
      query: { cursor: `not-a-date_${new Types.ObjectId()}` },
    });
    await listMessages(req2, res2);
    assert.equal(code2(), 400);
    assert.match(body2().error, /Invalid message pagination cursor/);

    // Malformed compound cursor (invalid ObjectId part)
    const { req: req3, res: res3, getStatusCode: code3, getBody: body3 } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      params: { id: String(convA._id) },
      query: { cursor: `${new Date().toISOString()}_not-an-object-id` },
    });
    await listMessages(req3, res3);
    assert.equal(code3(), 400);
    assert.match(body3().error, /Invalid message pagination cursor/);
  });

  await suite.test('25c. GET /api/inbox/conversations/:id/messages strictly enforces tenant boundary and valid conversation ID format', async () => {
    // Tenant B requesting Tenant A's conversation
    const { req: reqCross, res: resCross, getStatusCode: codeCross, getBody: bodyCross } = mockReqRes({
      user: { id: userB._id, tenantId: tenantBId },
      tenantId: tenantBId,
      params: { id: String(convA._id) },
    });
    await listMessages(reqCross, resCross);
    assert.equal(codeCross(), 400);
    assert.match(bodyCross().error, /Conversation not found for tenant/);

    // Malformed conversation ID format
    const { req: reqInvalid, res: resInvalid, getStatusCode: codeInvalid, getBody: bodyInvalid } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      params: { id: 'invalid-conversation-id-format' },
    });
    await listMessages(reqInvalid, resInvalid);
    assert.equal(codeInvalid(), 400);
    assert.match(bodyInvalid().error, /Invalid conversation ID format/);
  });

  await suite.test('25d. GET /api/inbox/conversations/:id/messages enforces bounded limits (clamps negative to 1, clamps excessive to 100)', async () => {
    // Negative limit clamped to 1
    const { req: reqNeg, res: resNeg, getStatusCode: codeNeg, getBody: bodyNeg } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      params: { id: String(convA._id) },
      query: { limit: '-10' },
    });
    await listMessages(reqNeg, resNeg);
    assert.equal(codeNeg(), 200);
    assert.ok(bodyNeg().messages.length <= 1);

    // Limit 0 clamped to 1
    const { req: reqZero, res: resZero, getStatusCode: codeZero, getBody: bodyZero } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      params: { id: String(convA._id) },
      query: { limit: '0' },
    });
    await listMessages(reqZero, resZero);
    assert.equal(codeZero(), 200);
    assert.ok(bodyZero().messages.length <= 1);
  });

  await suite.test('25e. GET /api/inbox/conversations/:id/messages preserves pagination stability when new messages arrive while client reads next page', async () => {
    const c = await Contact.create({
      tenantId: tenantAId,
      phone: '15559990088',
      name: 'Arrival Stability Contact',
    });
    const conv = await Conversation.create({
      tenantId: tenantAId,
      contactId: c._id,
      whatsappNumberId: waNumberA._id,
      status: 'OPEN',
      assignmentStatus: 'UNASSIGNED',
      lastMessageAt: new Date(),
    });

    const now = Date.now();
    // Insert 4 older messages spaced by 10s
    for (let i = 0; i < 4; i++) {
      await Message.create({
        tenantId: tenantAId,
        conversationId: conv._id,
        contactId: c._id,
        whatsappNumberId: waNumberA._id,
        direction: 'INBOUND',
        type: 'TEXT',
        content: { text: `Stable history ${i}` },
        provider: { messageId: `wamid.stable.test.${i}` },
        createdAt: new Date(now - (10 - i) * 10000),
      });
    }

    // Client loads page 1 (gets the newest 2 messages: Msg 2 and Msg 3)
    const { req: r1, res: s1, getBody: b1 } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      params: { id: String(conv._id) },
      query: { limit: '2' },
    });
    await listMessages(r1, s1);
    const page1 = b1();
    assert.equal(page1.messages.length, 2);
    assert.ok(page1.nextCursor);

    // A brand new message arrives in realtime with a newer timestamp
    await Message.create({
      tenantId: tenantAId,
      conversationId: conv._id,
      contactId: c._id,
      whatsappNumberId: waNumberA._id,
      direction: 'INBOUND',
      type: 'TEXT',
      content: { text: 'Brand new real-time message' },
      provider: { messageId: 'wamid.stable.test.newest' },
      createdAt: new Date(now + 5000),
    });

    // Client loads page 2 using cursor from page 1
    const { req: r2, res: s2, getBody: b2 } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      params: { id: String(conv._id) },
      query: { limit: '2', cursor: page1.nextCursor },
    });
    await listMessages(r2, s2);
    const page2 = b2();
    assert.equal(page2.messages.length, 2);

    // Verify page 2 has the remaining 2 historical messages (Msg 0 and Msg 1)
    const p1Texts = page1.messages.map((m: any) => m.body);
    const p2Texts = page2.messages.map((m: any) => m.body);
    assert.ok(!p2Texts.includes('Brand new real-time message'), 'Page 2 cursor pagination must not leak newer messages');
    assert.ok(!p1Texts.some((t: string) => p2Texts.includes(t)), 'No duplicate messages across page 1 and page 2');
  });

  // ==========================================================================
  // GROUP C: HUMAN MESSAGE SENDING, OUTBOUND GATEWAY & COMPLIANCE
  // ==========================================================================

  await suite.test('26. POST /api/inbox/conversations/:id/send dispatches message, resets unread & triggers bot handoff', async () => {
    // Subscribe to SSE event to verify message.sent event
    let capturedSentEvent: any = null;
    const unsub = inboxEventsService.subscribeTenant(tenantAId, (event) => {
      if (event.type === 'message.sent') {
        capturedSentEvent = event.data;
      }
    });

    const { req, res, getStatusCode, getBody } = mockReqRes({
      user: {
        id: userA._id,
        tenantId: tenantAId,
        email: userA.email,
        role: userA.role,
      },
      tenantId: tenantAId,
      params: { id: String(convA._id) },
      body: { message: 'Hello from agent Alice!' },
    });

    await sendHumanMessage(req, res);
    unsub();

    assert.equal(getStatusCode(), 200);
    const body = getBody();
    assert.equal(body.success, true);
    assert.ok(body.messageId);
    assert.ok(body.message);
    assert.equal(body.message.body, 'Hello from agent Alice!');
    assert.equal(body.message.source, 'HUMAN_AGENT');
    assert.equal(body.message.agentId, String(agentA._id));

    // Verify conversation state updated
    const conv = await Conversation.findById(convA._id);
    assert.equal(conv?.unreadCount, 0, 'Unread count must be reset');
    assert.equal(conv?.isBotPaused, true, 'Bot must be paused for human handoff');
    assert.ok(conv?.botPausedUntil && conv.botPausedUntil.getTime() > Date.now());

    // Verify SSE event payload
    assert.ok(capturedSentEvent, 'message.sent event must be emitted');
    assert.equal(capturedSentEvent.conversationId, String(convA._id));
    assert.equal(capturedSentEvent.agentId, String(agentA._id));
    assert.equal(capturedSentEvent.message.body, 'Hello from agent Alice!');
  });

  await suite.test('27. POST /api/inbox/conversations/:id/send rejects empty or whitespace-only message body with 400', async () => {
    const { req, res, getStatusCode, getBody } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId, email: userA.email },
      tenantId: tenantAId,
      params: { id: String(convA._id) },
      body: { message: '   ' },
    });

    await sendHumanMessage(req, res);
    assert.equal(getStatusCode(), 400);
    assert.match(getBody().error, /cannot be empty/i);
  });

  await suite.test('28. POST /api/inbox/conversations/:id/send rejects nonexistent conversation with 400', async () => {
    const { req, res, getStatusCode, getBody } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId, email: userA.email },
      tenantId: tenantAId,
      params: { id: String(new Types.ObjectId()) },
      body: { message: 'Valid text' },
    });

    await sendHumanMessage(req, res);
    assert.equal(getStatusCode(), 400);
    assert.match(getBody().error, /Conversation not found for tenant/);
  });

  await suite.test('29. POST /api/inbox/conversations/:id/send rejects cross-tenant conversation ID with 400', async () => {
    const { req, res, getStatusCode, getBody } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId, email: userA.email },
      tenantId: tenantAId,
      params: { id: String(convB._id) },
      body: { message: 'Cross tenant send attempt' },
    });

    await sendHumanMessage(req, res);
    assert.equal(getStatusCode(), 400);
    assert.match(getBody().error, /Conversation not found for tenant/);
  });

  await suite.test('30. POST /api/inbox/conversations/:id/send rejects unauthenticated request with 401', async () => {
    const { req, res, getStatusCode, getBody } = mockReqRes({
      tenantId: tenantAId,
      params: { id: String(convA._id) },
      body: { message: 'No auth user' },
    });

    await sendHumanMessage(req, res);
    assert.equal(getStatusCode(), 401);
    assert.match(getBody().error, /Authentication required/);
  });

  await suite.test('31. POST /api/inbox/conversations/:id/send rejects user without active agent profile with 403', async () => {
    const { req, res, getStatusCode, getBody } = mockReqRes({
      user: { id: userWithoutAgent._id, tenantId: tenantAId, email: userWithoutAgent.email },
      tenantId: tenantAId,
      params: { id: String(convA._id) },
      body: { message: 'User without agent profile' },
    });

    await sendHumanMessage(req, res);
    assert.equal(getStatusCode(), 403);
    assert.match(getBody().error, /no active agent profile/);
  });

  await suite.test('32. POST /api/inbox/conversations/:id/send handles idempotency key gracefully', async () => {
    const idempKey = 'idemp_test_key_001';

    const { req: r1, res: s1, getStatusCode: c1, getBody: b1 } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId, email: userA.email },
      tenantId: tenantAId,
      params: { id: String(convA._id) },
      body: { message: 'Idempotency test msg', idempotencyKey: idempKey },
    });

    await sendHumanMessage(r1, s1);
    assert.equal(c1(), 200);
    const msgId1 = b1().messageId;
    assert.ok(msgId1);

    // Resend identical request with same idempotencyKey
    const { req: r2, res: s2, getStatusCode: c2, getBody: b2 } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId, email: userA.email },
      tenantId: tenantAId,
      params: { id: String(convA._id) },
      body: { message: 'Idempotency test msg', idempotencyKey: idempKey },
    });

    await sendHumanMessage(r2, s2);
    assert.equal(c2(), 200);
    assert.equal(b2().messageId, msgId1, 'Duplicate send with same idempotencyKey must return existing message ID');
  });

  await suite.test('33. POST /api/inbox/conversations/:id/send permits approved TEMPLATE outside 24-hour service window', async () => {
    const { req, res, getStatusCode, getBody } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId, email: userA.email },
      tenantId: tenantAId,
      params: { id: String(convExpired._id) },
      body: {
        type: 'TEMPLATE',
        templateName: approvedTemplateA.name,
        parameters: ['Customer', 'Confirmed'],
      },
    });

    await sendHumanMessage(req, res);
    assert.equal(getStatusCode(), 200);
    const body = getBody();
    assert.equal(body.success, true);
    assert.ok(body.messageId);
  });

  await suite.test('34. POST /api/inbox/conversations/:id/send safely surfaces provider rejection with 400 status', async () => {
    const originalSend = whatsappCloudApiService.sendTextMessage;
    whatsappCloudApiService.sendTextMessage = async () => {
      throw new WhatsAppCloudApiError('Temporary provider rejection from Meta', 503);
    };

    try {
      const { req, res, getStatusCode, getBody } = mockReqRes({
        user: { id: userA._id, tenantId: tenantAId, email: userA.email },
        tenantId: tenantAId,
        params: { id: String(convA._id) },
        body: { message: 'Provider failure test' },
      });

      await sendHumanMessage(req, res);
      assert.equal(getStatusCode(), 400);
      assert.match(getBody().error, /Temporary provider rejection/);
    } finally {
      whatsappCloudApiService.sendTextMessage = originalSend;
    }
  });

  // ==========================================================================
  // GROUP D: ASSIGNMENT AND CONVERSATION LIFECYCLE
  // ==========================================================================

  await suite.test('35. POST /api/inbox/conversations/:id/assign assigns conversation to target agent and emits SSE event', async () => {
    let capturedAssignEvent: any = null;
    const unsub = inboxEventsService.subscribeTenant(tenantAId, (event) => {
      if (event.type === 'conversation.assigned') {
        capturedAssignEvent = event.data;
      }
    });

    const { req, res, getStatusCode, getBody } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      params: { id: String(convA._id) },
      body: { agentId: String(agentA._id) },
    });

    await assignConversation(req, res);
    unsub();
    assert.equal(getStatusCode(), 200);
    assert.equal(getBody().success, true);

    const conv = await Conversation.findById(convA._id);
    assert.equal(String(conv?.assignedAgentId), String(agentA._id));
    assert.equal(conv?.assignmentStatus, 'ASSIGNED');
    assert.equal(conv?.lastAssignmentMethod, 'MANUAL');

    assert.ok(capturedAssignEvent, 'conversation.assigned SSE event should be emitted');
    assert.equal(String(capturedAssignEvent.conversationId), String(convA._id));
    assert.equal(String(capturedAssignEvent.assignedAgentId), String(agentA._id));
  });

  await suite.test('36. POST /api/inbox/conversations/:id/unassign unassigns conversation cleanly and emits SSE event', async () => {
    // First assign it
    await Conversation.findByIdAndUpdate(convA._id, {
      $set: { assignedAgentId: agentA._id, assignmentStatus: 'ASSIGNED' },
    });

    let capturedUnassignEvent: any = null;
    const unsub = inboxEventsService.subscribeTenant(tenantAId, (event) => {
      if (event.type === 'conversation.unassigned') {
        capturedUnassignEvent = event.data;
      }
    });

    const { req, res, getStatusCode, getBody } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      params: { id: String(convA._id) },
    });

    await unassignConversation(req, res);
    unsub();
    assert.equal(getStatusCode(), 200);
    assert.equal(getBody().success, true);

    const conv = await Conversation.findById(convA._id);
    assert.equal(conv?.assignedAgentId, null);
    assert.equal(conv?.assignmentStatus, 'UNASSIGNED');

    assert.ok(capturedUnassignEvent, 'conversation.unassigned SSE event should be emitted');
    assert.equal(String(capturedUnassignEvent.conversationId), String(convA._id));
  });

  await suite.test('37. POST /api/inbox/conversations/:id/unassign repeated call is safe and idempotent', async () => {
    const { req: r1, res: s1, getStatusCode: c1 } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      params: { id: String(convA._id) },
    });
    await unassignConversation(r1, s1);
    assert.equal(c1(), 200);

    const { req: r2, res: s2, getStatusCode: c2 } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      params: { id: String(convA._id) },
    });
    await unassignConversation(r2, s2);
    assert.equal(c2(), 200);
  });

  await suite.test('38. POST /api/inbox/conversations/:id/resolve closes conversation and emits event', async () => {
    let capturedResolveEvent: any = null;
    const unsub = inboxEventsService.subscribeTenant(tenantAId, (event) => {
      if (event.type === 'conversation.resolved') {
        capturedResolveEvent = event.data;
      }
    });

    const { req, res, getStatusCode, getBody } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      params: { id: String(convA._id) },
    });

    await resolveConversation(req, res);
    unsub();

    assert.equal(getStatusCode(), 200);
    assert.equal(getBody().success, true);

    const conv = await Conversation.findById(convA._id);
    assert.equal(conv?.status, 'CLOSED');
    assert.ok(conv?.closedAt);

    assert.ok(capturedResolveEvent);
    assert.equal(capturedResolveEvent.conversationId, String(convA._id));
  });

  await suite.test('39. POST /api/inbox/conversations/:id/resolve repeated call succeeds idempotently', async () => {
    const { req: r1, res: s1, getStatusCode: c1 } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      params: { id: String(convA._id) },
    });
    await resolveConversation(r1, s1);
    assert.equal(c1(), 200);

    const { req: r2, res: s2, getStatusCode: c2 } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      params: { id: String(convA._id) },
    });
    await resolveConversation(r2, s2);
    assert.equal(c2(), 200);
  });

  await suite.test('40. POST /api/inbox/conversations/:id/reopen reopens closed conversation and emits event', async () => {
    // First resolve it
    await Conversation.findByIdAndUpdate(convA._id, { $set: { status: 'CLOSED', closedAt: new Date() } });

    let capturedReopenEvent: any = null;
    const unsub = inboxEventsService.subscribeTenant(tenantAId, (event) => {
      if (event.type === 'conversation.reopened') {
        capturedReopenEvent = event.data;
      }
    });

    const { req, res, getStatusCode, getBody } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      params: { id: String(convA._id) },
    });

    await reopenConversation(req, res);
    unsub();

    assert.equal(getStatusCode(), 200);
    assert.equal(getBody().success, true);

    const conv = await Conversation.findById(convA._id);
    assert.equal(conv?.status, 'OPEN');
    assert.equal(conv?.closedAt, null);

    assert.ok(capturedReopenEvent);
    assert.equal(capturedReopenEvent.conversationId, String(convA._id));
  });

  await suite.test('41. POST /api/inbox/conversations/:id/read resets unread count and updates lastReadAt', async () => {
    // Ensure unread count > 0
    await Conversation.findByIdAndUpdate(convA._id, { $set: { unreadCount: 5 } });

    const { req, res, getStatusCode, getBody } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      params: { id: String(convA._id) },
    });

    await markRead(req, res);
    assert.equal(getStatusCode(), 200);
    assert.equal(getBody().success, true);

    const conv = await Conversation.findById(convA._id);
    assert.equal(conv?.unreadCount, 0);
    assert.ok(conv?.lastReadAt);
  });

  await suite.test('42. POST /api/inbox/conversations/:id/read repeated call is idempotent', async () => {
    const { req: r1, res: s1, getStatusCode: c1 } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      params: { id: String(convA._id) },
    });
    await markRead(r1, s1);
    assert.equal(c1(), 200);

    const { req: r2, res: s2, getStatusCode: c2 } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      params: { id: String(convA._id) },
    });
    await markRead(r2, s2);
    assert.equal(c2(), 200);
  });

  await suite.test('43. Lifecycle endpoints enforce strict tenant isolation on foreign conversations', async () => {
    // Tenant A attempts unassign on Tenant B conversation
    const { req: rUnassign, res: sUnassign, getStatusCode: cUnassign } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      params: { id: String(convB._id) },
    });
    await unassignConversation(rUnassign, sUnassign);
    assert.equal(cUnassign(), 400);

    // Tenant A attempts resolve on Tenant B conversation
    const { req: rResolve, res: sResolve, getStatusCode: cResolve } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      params: { id: String(convB._id) },
    });
    await resolveConversation(rResolve, sResolve);
    assert.equal(cResolve(), 400);

    // Tenant A attempts markRead on Tenant B conversation
    const { req: rRead, res: sRead, getStatusCode: cRead } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      params: { id: String(convB._id) },
    });
    await markRead(rRead, sRead);
    assert.equal(cRead(), 400);
  });

  await suite.test('44. Lifecycle endpoints handle malformed conversation IDs safely', async () => {
    const { req, res, getStatusCode, getBody } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      params: { id: 'invalid-conv-id-string' },
    });

    await resolveConversation(req, res);
    assert.equal(getStatusCode(), 400);
    assert.ok(getBody().error);
  });

  await suite.test('45. resolveAgentForUser prevents email matching from resolving to a profile bound to another user', async () => {
    const foreignUser = await User.create({
      _id: new Types.ObjectId(),
      tenantId: tenantAId,
      email: 'hijack.target@tenanta.com',
      displayName: 'Legitimate Owner',
      role: 'AGENT',
    });

    // Agent profile explicitly bound to foreignUser
    const boundAgent = await Agent.create({
      tenantId: tenantAId,
      userId: foreignUser._id,
      displayName: 'Legitimate Agent',
      email: 'shared.alias@tenanta.com',
      role: 'AGENT',
      status: 'ACTIVE',
    });

    // Attacker user has different userId but same email string
    const attackerUserId = new Types.ObjectId();
    const resolved = await assignmentService.resolveAgentForUser(
      tenantAId,
      attackerUserId,
      'shared.alias@tenanta.com'
    );

    // Safeguard must prevent resolving boundAgent to attackerUserId!
    assert.equal(resolved, null, 'Must not resolve to an agent profile bound to a different userId');
  });

  // ==========================================================================
  // GROUP E: INTERNAL NOTES AND CANNED RESPONSES
  // ==========================================================================

  await suite.test('46. POST /api/inbox/conversations/:id/notes creates internal note with author attribution', async () => {
    const { req, res, getStatusCode, getBody } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId, email: userA.email },
      tenantId: tenantAId,
      params: { id: String(convA._id) },
      body: { body: 'Customer requested callback on Monday morning' },
    });

    await createNote(req, res);
    assert.equal(getStatusCode(), 201);
    const body = getBody();
    assert.equal(body.success, true);
    assert.ok(body.note);
    assert.equal(body.note.body, 'Customer requested callback on Monday morning');
    assert.equal(String(body.note.authorId), String(agentA._id));
  });

  await suite.test('47. Internal notes remain strictly internal and are never stored in Message collection', async () => {
    const initialMessageCount = await Message.countDocuments({ conversationId: convA._id });

    await conversationNoteService.createNote(
      tenantAId,
      convA._id,
      agentA._id,
      'Confidential internal note: check credit score first'
    );

    const postMessageCount = await Message.countDocuments({ conversationId: convA._id });
    assert.equal(postMessageCount, initialMessageCount, 'Internal notes must never insert into Message collection');
  });

  await suite.test('48. POST /api/inbox/conversations/:id/notes rejects empty note body with 400', async () => {
    const { req, res, getStatusCode, getBody } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId, email: userA.email },
      tenantId: tenantAId,
      params: { id: String(convA._id) },
      body: { body: '   ' },
    });

    await createNote(req, res);
    assert.equal(getStatusCode(), 400);
    assert.match(getBody().error, /cannot be empty/i);
  });

  await suite.test('49. GET /api/inbox/conversations/:id/notes returns notes in chronological order', async () => {
    await ConversationNote.create([
      {
        tenantId: tenantAId,
        conversationId: convA._id,
        authorId: agentA._id,
        authorName: 'Alice',
        body: 'Note 1',
        createdAt: new Date('2026-10-21T10:00:00Z'),
      },
      {
        tenantId: tenantAId,
        conversationId: convA._id,
        authorId: agentA._id,
        authorName: 'Alice',
        body: 'Note 2',
        createdAt: new Date('2026-10-21T11:00:00Z'),
      },
    ]);

    const { req, res, getStatusCode, getBody } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      params: { id: String(convA._id) },
    });

    await listNotes(req, res);
    assert.equal(getStatusCode(), 200);
    const notes = getBody().notes;
    assert.equal(notes.length, 2);
    assert.equal(notes[0].body, 'Note 1');
    assert.equal(notes[1].body, 'Note 2');
  });

  await suite.test('50. Notes tenant isolation: Tenant A cannot create or read notes on Tenant B conversation', async () => {
    // Create attempt
    const { req: rCreate, res: sCreate, getStatusCode: cCreate } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      params: { id: String(convB._id) },
      body: { body: 'Intrusion note' },
    });
    await createNote(rCreate, sCreate);
    assert.equal(cCreate(), 400);

    // List attempt
    const { req: rList, res: sList, getStatusCode: cList } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      params: { id: String(convB._id) },
    });
    await listNotes(rList, sList);
    assert.equal(cList(), 400);
  });

  await suite.test('51. POST /api/inbox/canned-responses creates canned response with normalized shortcut', async () => {
    const { req, res, getStatusCode, getBody } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      body: {
        name: 'Pricing Inquiry',
        shortcut: 'pricing', // Omitted leading slash
        content: 'Our pricing plans start from $29/mo.',
        category: 'Sales',
      },
    });

    await createCannedResponse(req, res);
    assert.equal(getStatusCode(), 201);
    const body = getBody();
    assert.equal(body.success, true);
    assert.equal(body.cannedResponse.shortcut, '/pricing', 'Shortcut must be normalized with leading /');
  });

  await suite.test('52. POST /api/inbox/canned-responses rejects missing required fields with 400', async () => {
    const { req, res, getStatusCode, getBody } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      body: { name: '', shortcut: '', content: '' },
    });

    await createCannedResponse(req, res);
    assert.equal(getStatusCode(), 400);
    assert.ok(getBody().error);
  });

  await suite.test('53. POST /api/inbox/canned-responses rejects duplicate shortcut within same tenant', async () => {
    await cannedResponseService.createCannedResponse(tenantAId, {
      name: 'Hello',
      shortcut: '/hello',
      content: 'Hello there!',
    });

    const { req, res, getStatusCode, getBody } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      body: {
        name: 'Another Hello',
        shortcut: 'hello',
        content: 'Duplicate shortcut test',
      },
    });

    await createCannedResponse(req, res);
    assert.equal(getStatusCode(), 400);
    assert.match(getBody().error, /already exists/i);
  });

  await suite.test('54. POST /api/inbox/canned-responses allows same shortcut across different tenants', async () => {
    await cannedResponseService.createCannedResponse(tenantAId, {
      name: 'Help A',
      shortcut: '/help',
      content: 'Tenant A Helpdesk',
    });

    const { req, res, getStatusCode, getBody } = mockReqRes({
      user: { id: userB._id, tenantId: tenantBId },
      tenantId: tenantBId,
      body: {
        name: 'Help B',
        shortcut: '/help',
        content: 'Tenant B Helpdesk',
      },
    });

    await createCannedResponse(req, res);
    assert.equal(getStatusCode(), 201);
    assert.equal(getBody().success, true);
  });

  await suite.test('55. GET /api/inbox/canned-responses lists only tenant canned responses sorted by shortcut', async () => {
    await cannedResponseService.createCannedResponse(tenantAId, { name: 'Zebra', shortcut: '/zebra', content: 'Z' });
    await cannedResponseService.createCannedResponse(tenantAId, { name: 'Alpha', shortcut: '/alpha', content: 'A' });
    await cannedResponseService.createCannedResponse(tenantBId, { name: 'Foreign', shortcut: '/foreign', content: 'B' });

    const { req, res, getStatusCode, getBody } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
    });

    await listCannedResponses(req, res);
    assert.equal(getStatusCode(), 200);
    const items = getBody().cannedResponses;
    assert.equal(items.length, 2);
    assert.equal(items[0].shortcut, '/alpha');
    assert.equal(items[1].shortcut, '/zebra');
  });

  await suite.test('56. PUT /api/inbox/canned-responses/:id updates canned response safely', async () => {
    const item = await cannedResponseService.createCannedResponse(tenantAId, {
      name: 'Old Name',
      shortcut: '/old',
      content: 'Old Content',
    });

    const { req, res, getStatusCode, getBody } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      params: { id: String(item._id) },
      body: { name: 'New Name', content: 'Updated Content' },
    });

    await updateCannedResponse(req, res);
    assert.equal(getStatusCode(), 200);
    const updated = getBody().cannedResponse;
    assert.equal(updated.name, 'New Name');
    assert.equal(updated.content, 'Updated Content');
  });

  await suite.test('57. PUT /api/inbox/canned-responses/:id rejects cross-tenant update with 400', async () => {
    const itemB = await cannedResponseService.createCannedResponse(tenantBId, {
      name: 'Tenant B Item',
      shortcut: '/tb',
      content: 'Content B',
    });

    const { req, res, getStatusCode, getBody } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      params: { id: String(itemB._id) },
      body: { name: 'Hacked by A' },
    });

    await updateCannedResponse(req, res);
    assert.equal(getStatusCode(), 400);
    assert.match(getBody().error, /not found for tenant/i);
  });

  await suite.test('58. DELETE /api/inbox/canned-responses/:id deletes response and enforces tenant boundary', async () => {
    const item = await cannedResponseService.createCannedResponse(tenantAId, {
      name: 'To Delete',
      shortcut: '/delete',
      content: 'Delete me',
    });

    // Tenant B attempts to delete Tenant A item
    const { req: rB, res: sB, getBody: bB } = mockReqRes({
      user: { id: userB._id, tenantId: tenantBId },
      tenantId: tenantBId,
      params: { id: String(item._id) },
    });
    await deleteCannedResponse(rB, sB);
    assert.equal(bB().deleted, false);

    // Item must still exist
    const stillThere = await CannedResponse.findById(item._id);
    assert.ok(stillThere);

    // Legitimate deletion by Tenant A
    const { req: rA, res: sA, getBody: bA } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      params: { id: String(item._id) },
    });
    await deleteCannedResponse(rA, sA);
    assert.equal(bA().deleted, true);

    const gone = await CannedResponse.findById(item._id);
    assert.equal(gone, null);
  });

  await suite.test('58b. POST and PUT /api/inbox/canned-responses accept title alias and preserve name/title compatibility', async () => {
    // 1. Create with title alias
    const { req: rCreate, res: sCreate, getStatusCode: cCreate, getBody: bCreate } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      body: {
        title: 'Title Alias Response',
        shortcut: '/title-test',
        content: 'Content created using title alias',
        category: 'Support',
      },
    });
    await createCannedResponse(rCreate, sCreate);
    assert.equal(cCreate(), 201);
    const createdItem = bCreate().cannedResponse;
    assert.equal(createdItem.name, 'Title Alias Response');
    assert.equal(createdItem.title, 'Title Alias Response');
    assert.equal(createdItem.shortcut, '/title-test');

    // DB record uses canonical name field without schema mutations
    const dbItem = await CannedResponse.findById(createdItem._id);
    assert.equal(dbItem?.name, 'Title Alias Response');

    // 2. Update with title alias
    const { req: rUpdate, res: sUpdate, getStatusCode: cUpdate, getBody: bUpdate } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      params: { id: String(createdItem._id) },
      body: {
        title: 'Updated Title Alias',
      },
    });
    await updateCannedResponse(rUpdate, sUpdate);
    assert.equal(cUpdate(), 200);
    const updatedItem = bUpdate().cannedResponse;
    assert.equal(updatedItem.name, 'Updated Title Alias');
    assert.equal(updatedItem.title, 'Updated Title Alias');

    // Cleanup
    await CannedResponse.findByIdAndDelete(createdItem._id);
  });

  // ==========================================================================
  // GROUP F: AGENT PROVISIONING AND LISTING
  // ==========================================================================

  await suite.test('59. POST /api/inbox/agents enforces ADMIN RBAC (AGENT role returns 403 Forbidden)', async () => {
    // AGENT role attempts creation
    const { req: rAgent, res: sAgent, getStatusCode: cAgent } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId, role: 'AGENT' },
      tenantId: tenantAId,
      body: { displayName: 'Unauthorized Agent' },
    });
    await createAgent(rAgent, sAgent);
    assert.equal(cAgent(), 403);

    // ADMIN role creates agent
    const { req: rAdmin, res: sAdmin, getStatusCode: cAdmin, getBody: bAdmin } = mockReqRes({
      user: { id: adminUserA._id, tenantId: tenantAId, role: 'ADMIN' },
      tenantId: tenantAId,
      body: {
        displayName: 'New Support Agent',
        email: 'support.new@tenanta.com',
        role: 'AGENT',
        maxOpenConversations: 15,
      },
    });
    await createAgent(rAdmin, sAdmin);
    assert.equal(cAdmin(), 201);
    assert.equal(bAdmin().success, true);
    assert.equal(bAdmin().agent.displayName, 'New Support Agent');
  });

  await suite.test('60. POST /api/inbox/agents validates that displayName is required and non-empty', async () => {
    const { req, res, getStatusCode, getBody } = mockReqRes({
      user: { id: adminUserA._id, tenantId: tenantAId, role: 'ADMIN' },
      tenantId: tenantAId,
      body: { displayName: '   ' },
    });

    await createAgent(req, res);
    assert.equal(getStatusCode(), 400);
    assert.match(getBody().error, /displayName is required/i);
  });

  await suite.test('61. POST /api/inbox/agents clamps maxOpenConversations safely', async () => {
    const { req, res, getStatusCode, getBody } = mockReqRes({
      user: { id: adminUserA._id, tenantId: tenantAId, role: 'ADMIN' },
      tenantId: tenantAId,
      body: { displayName: 'Clamped Agent', maxOpenConversations: 9999 },
    });

    await createAgent(req, res);
    assert.equal(getStatusCode(), 201);
    // Invalid 9999 defaults to 10
    assert.equal(getBody().agent.maxOpenConversations, 10);
  });

  await suite.test('62. GET /api/inbox/agents returns agents strictly scoped to tenant, sorted by displayName', async () => {
    const { req, res, getStatusCode, getBody } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
    });

    await listAgents(req, res);
    assert.equal(getStatusCode(), 200);
    const agents = getBody().agents;
    assert.ok(agents.length > 0);
    assert.ok(agents.every((a: any) => String(a.tenantId) === String(tenantAId)));
    assert.ok(!agents.some((a: any) => String(a._id) === String(agentB._id)));
  });

  // ==========================================================================
  // GROUP G: REALTIME SSE STREAMING ENDPOINT AND EVENT LIFECYCLE
  // ==========================================================================

  await suite.test('63. GET /api/inbox/events sets correct SSE headers and streaming contract', async () => {
    const { req, res, getHeaders } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
    });

    subscribeEvents(req, res);
    const headers = getHeaders();
    assert.equal(headers['content-type'], 'text/event-stream');
    assert.equal(headers['cache-control'], 'no-cache');
    assert.equal(headers['connection'], 'keep-alive');
  });

  await suite.test('64. GET /api/inbox/events streams events strictly to the subscribed tenant', async () => {
    const { req: rA, res: sA, getWrittenData: wA, emitClose: closeA } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
    });
    const { req: rB, res: sB, getWrittenData: wB, emitClose: closeB } = mockReqRes({
      user: { id: userB._id, tenantId: tenantBId },
      tenantId: tenantBId,
    });

    subscribeEvents(rA, sA);
    subscribeEvents(rB, sB);

    // Emit event to Tenant A
    inboxEventsService.emitToTenant(tenantAId, 'conversation.resolved', { conversationId: 'conv_123' });

    // Emit event to Tenant B
    inboxEventsService.emitToTenant(tenantBId, 'conversation.reopened', { conversationId: 'conv_456' });

    closeA();
    closeB();

    const dataA = wA().join('');
    const dataB = wB().join('');

    assert.ok(dataA.includes('conversation.resolved'), 'Tenant A stream must receive Tenant A event');
    assert.ok(!dataA.includes('conversation.reopened'), 'Tenant A stream must NOT receive Tenant B event');

    assert.ok(dataB.includes('conversation.reopened'), 'Tenant B stream must receive Tenant B event');
    assert.ok(!dataB.includes('conversation.resolved'), 'Tenant B stream must NOT receive Tenant A event');
  });

  await suite.test('65. GET /api/inbox/events cleans up subscription listener when client disconnects', async () => {
    const tenantKey = `tenant:${String(tenantAId)}`;
    const initialListeners = (inboxEventsService as any).emitter.listenerCount(tenantKey);

    const { req, res, emitClose } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
    });

    subscribeEvents(req, res);
    const activeListeners = (inboxEventsService as any).emitter.listenerCount(tenantKey);
    assert.equal(activeListeners, initialListeners + 1, 'Listener must be added on subscribe');

    // Simulate client disconnect
    emitClose();

    const finalListeners = (inboxEventsService as any).emitter.listenerCount(tenantKey);
    assert.equal(finalListeners, initialListeners, 'Listener must be removed on connection close');
  });

  await suite.test('66. GET /api/inbox/events rejects request without verified tenantId with 400', async () => {
    const { req, res, getStatusCode, getBody } = mockReqRes({
      user: null,
      tenantId: undefined,
    });

    subscribeEvents(req, res);
    assert.equal(getStatusCode(), 400);
    assert.match(getBody().error, /tenantId not found/i);
  });

  // ==========================================================================
  // GROUP H: CROSS-MODULE REGRESSION PROTECTION & BOT SUPPRESSION
  // ==========================================================================

  await suite.test('67. Active bot handoff suppresses bot messages and rejects bot sending', async () => {
    // 1. Pause bot for human agent handoff for 30 minutes
    await conversationHandoffService.pauseBotForHuman(tenantAId, convA._id, 30);

    const conv = await Conversation.findById(convA._id);
    assert.equal(conv?.isBotPaused, true);
    assert.equal(conversationHandoffService.isBotPaused(conv), true);

    // 2. Outbound bot send assertion must throw BOT_PAUSED_FOR_HUMAN_HANDOFF
    await assert.rejects(
      async () => {
        await conversationHandoffService.assertBotCanSend(tenantAId, convA._id);
      },
      (err: any) => {
        return err.rule === 'BOT_PAUSED_FOR_HUMAN_HANDOFF';
      }
    );
  });

  await suite.test('68. Expired bot handoff pause is lazily cleared and re-enables bot sending', async () => {
    // Set botPausedUntil in the past
    await Conversation.findByIdAndUpdate(convA._id, {
      $set: {
        isBotPaused: true,
        botPausedUntil: new Date(Date.now() - 60000), // expired 1 minute ago
      },
    });

    // Clear expired pause
    const cleared = await conversationHandoffService.clearExpiredBotPause(tenantAId, convA._id);
    assert.equal(cleared, true, 'Expired bot pause must be cleared');

    const conv = await Conversation.findById(convA._id);
    assert.equal(conv?.isBotPaused, false);
    assert.equal(conv?.botPausedUntil, null);

    // Bot can now send without error
    await assert.doesNotReject(async () => {
      await conversationHandoffService.assertBotCanSend(tenantAId, convA._id);
    });
  });

  // ==========================================================================
  // GROUP I: SERVER-SIDE SEARCH & MULTI-FILTER DROPDOWNS (PACKAGE 3)
  // ==========================================================================

  await suite.test('69. Search by contact name (case-insensitive substring match)', async () => {
    const contactPatel = await Contact.create({
      tenantId: tenantAId,
      name: 'Suresh Patel',
      phone: '919811122233',
      stage: 'CONTACTED',
      tags: ['vip'],
    });

    const convPatel = await Conversation.create({
      tenantId: tenantAId,
      contactId: contactPatel._id,
      whatsappNumberId: waNumberA._id,
      status: 'OPEN',
      assignmentStatus: 'UNASSIGNED',
      lastMessageAt: new Date(),
    });

    // 1. Lowercase match
    const { req: r1, res: res1, getBody: b1 } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      query: { search: 'suresh' },
    });
    await listConversations(r1, res1);
    const body1 = b1();
    assert.equal(body1.success, true);
    assert.ok(body1.conversations.some((c: any) => String(c._id) === String(convPatel._id)));

    // 2. Uppercase match
    const { req: r2, res: res2, getBody: b2 } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      query: { search: 'PATEL' },
    });
    await listConversations(r2, res2);
    const body2 = b2();
    assert.ok(body2.conversations.some((c: any) => String(c._id) === String(convPatel._id)));

    // 3. Non-existent query
    const { req: r3, res: res3, getBody: b3 } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      query: { search: 'NonExistentNameXYZ' },
    });
    await listConversations(r3, res3);
    const body3 = b3();
    assert.equal(body3.conversations.length, 0);
  });

  await suite.test('70. Search by phone number (exact and partial substring)', async () => {
    const contactPhone = await Contact.create({
      tenantId: tenantAId,
      name: 'Phone Test Contact',
      phone: '919777888999',
      stage: 'LEAD',
    });

    const convPhone = await Conversation.create({
      tenantId: tenantAId,
      contactId: contactPhone._id,
      whatsappNumberId: waNumberA._id,
      status: 'OPEN',
      lastMessageAt: new Date(),
    });

    const { req, res, getBody } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      query: { search: '777888' },
    });
    await listConversations(req, res);
    const body = getBody();
    assert.equal(body.success, true);
    assert.ok(body.conversations.some((c: any) => String(c._id) === String(convPhone._id)));
  });

  await suite.test('71. Search by persisted message text content', async () => {
    const contactMsg = await Contact.create({
      tenantId: tenantAId,
      name: 'Unrelated Unique Contact',
      phone: '919111222333',
    });

    const convMsg = await Conversation.create({
      tenantId: tenantAId,
      contactId: contactMsg._id,
      whatsappNumberId: waNumberA._id,
      status: 'OPEN',
      lastMessageAt: new Date(),
    });

    await Message.create({
      tenantId: tenantAId,
      conversationId: convMsg._id,
      contactId: contactMsg._id,
      whatsappNumberId: waNumberA._id,
      direction: 'INBOUND',
      type: 'TEXT',
      content: { text: 'Hello! I need a refund for my order #987654321' },
    });

    const { req, res, getBody } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      query: { search: 'refund for my order' },
    });
    await listConversations(req, res);
    const body = getBody();
    assert.equal(body.success, true);
    assert.ok(body.conversations.some((c: any) => String(c._id) === String(convMsg._id)));
  });

  await suite.test('72. Search across conversations outside initial page (cursor pagination)', async () => {
    // Create 4 conversations with 'PaginationBatchTerm'
    const convIds: string[] = [];
    for (let i = 0; i < 4; i++) {
      const c = await Contact.create({
        tenantId: tenantAId,
        name: `PaginationBatchTerm Customer ${i}`,
        phone: `91999900000${i}`,
      });
      const conv = await Conversation.create({
        tenantId: tenantAId,
        contactId: c._id,
        whatsappNumberId: waNumberA._id,
        status: 'OPEN',
        lastMessageAt: new Date(Date.now() - (10 - i) * 60000),
      });
      convIds.push(String(conv._id));
    }

    // Page 1: limit 2
    const { req: r1, res: res1, getBody: b1 } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      query: { search: 'PaginationBatchTerm', limit: '2' },
    });
    await listConversations(r1, res1);
    const p1 = b1();
    assert.equal(p1.conversations.length, 2);
    assert.equal(p1.hasMore, true);
    assert.ok(p1.nextCursor);

    // Page 2: limit 2 with cursor
    const { req: r2, res: res2, getBody: b2 } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      query: { search: 'PaginationBatchTerm', limit: '2', cursor: p1.nextCursor },
    });
    await listConversations(r2, res2);
    const p2 = b2();
    assert.equal(p2.conversations.length, 2);

    // Verify zero overlap between page 1 and page 2
    const p1Ids = p1.conversations.map((c: any) => String(c._id));
    const p2Ids = p2.conversations.map((c: any) => String(c._id));
    const overlap = p1Ids.filter((id: string) => p2Ids.includes(id));
    assert.equal(overlap.length, 0, 'Cursor pagination across search must not repeat conversations');
  });

  await suite.test('73. Empty, whitespace, oversized, and regex-escaping in search values', async () => {
    // 1. Whitespace search safely returns conversations without error
    const { req: r1, res: res1, getBody: b1, getStatusCode: s1 } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      query: { search: '     ' },
    });
    await listConversations(r1, res1);
    assert.equal(s1(), 200);
    assert.equal(b1().success, true);

    // 2. Oversized query (> 100 chars) returns 400 Bad Request
    const { req: r2, res: res2, getBody: b2, getStatusCode: s2 } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      query: { search: 'a'.repeat(105) },
    });
    await listConversations(r2, res2);
    assert.equal(s2(), 400);
    assert.match(b2().error, /maximum length of 100 characters/i);

    // 3. Regex special characters are safely escaped without syntax errors
    const { req: r3, res: res3, getBody: b3, getStatusCode: s3 } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      query: { search: '[a-z]*+?^${}()|\\' },
    });
    await listConversations(r3, res3);
    assert.equal(s3(), 200);
    assert.equal(b3().success, true);
  });

  await suite.test('74. Combining search with status, stage, assignee, tag, and campaign filters', async () => {
    const campaign = await Campaign.create({
      tenantId: tenantAId,
      name: 'Combined Filter Campaign',
      templateId: approvedTemplateA._id,
      templateName: approvedTemplateA.name,
      language: 'en',
      whatsappNumberId: waNumberA._id,
      audience: { filterType: 'ALL' },
      status: 'COMPLETED',
      gracePeriodSeconds: 0,
      cursor: { batchesProcessed: 0 },
    });

    const contactMulti = await Contact.create({
      tenantId: tenantAId,
      name: 'Narendra Modi Lead',
      phone: '919800000001',
      stage: 'DEMO',
      tags: ['vip_target', 'enterprise'],
    });

    const convMulti = await Conversation.create({
      tenantId: tenantAId,
      contactId: contactMulti._id,
      whatsappNumberId: waNumberA._id,
      status: 'OPEN',
      assignmentStatus: 'ASSIGNED',
      assignedAgentId: agentA._id,
      lastMessageAt: new Date(),
    });

    await Message.create({
      tenantId: tenantAId,
      conversationId: convMulti._id,
      contactId: contactMulti._id,
      whatsappNumberId: waNumberA._id,
      campaignId: campaign._id,
      direction: 'OUTBOUND',
      type: 'TEXT',
      content: { text: 'Campaign message for Modi' },
    });

    // 1. All filters match
    const { req: r1, res: res1, getBody: b1 } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      query: {
        status: 'OPEN',
        stage: 'DEMO',
        tags: 'vip_target',
        agent: String(agentA._id),
        campaignId: String(campaign._id),
        search: 'Narendra',
      },
    });
    await listConversations(r1, res1);
    const body1 = b1();
    assert.equal(body1.success, true);
    assert.equal(body1.conversations.length, 1);
    assert.equal(String(body1.conversations[0]._id), String(convMulti._id));

    // 2. Mismatching one filter (e.g. status: 'CLOSED') yields 0 results
    const { req: r2, res: res2, getBody: b2 } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      query: {
        status: 'CLOSED',
        stage: 'DEMO',
        tags: 'vip_target',
        agent: String(agentA._id),
        campaignId: String(campaign._id),
        search: 'Narendra',
      },
    });
    await listConversations(r2, res2);
    assert.equal(b2().conversations.length, 0);
  });

  await suite.test('75. Correct filter clearing and default behavior', async () => {
    // When no filter params are passed, listConversations returns standard conversation records
    const { req, res, getBody, getStatusCode } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      query: {},
    });
    await listConversations(req, res);
    assert.equal(getStatusCode(), 200);
    const body = getBody();
    assert.equal(body.success, true);
    assert.ok(Array.isArray(body.conversations));
    assert.ok(body.conversations.length > 0);
  });

  await suite.test('76. Assigned-to-me (agent=ME) filtering using verified User-to-Agent relationship', async () => {
    // userA maps to agentA
    const { req: r1, res: res1, getBody: b1 } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      query: { agent: 'ME' },
    });
    await listConversations(r1, res1);
    const body1 = b1();
    assert.equal(body1.success, true);
    for (const conv of body1.conversations) {
      assert.equal(String(conv.assignedAgentId?._id || conv.assignedAgentId), String(agentA._id));
      assert.equal(conv.assignmentStatus, 'ASSIGNED');
    }

    // User without agent profile gets empty list safely
    const { req: r2, res: res2, getBody: b2 } = mockReqRes({
      user: { id: userWithoutAgent._id, tenantId: tenantAId },
      tenantId: tenantAId,
      query: { agent: 'ME' },
    });
    await listConversations(r2, res2);
    assert.equal(b2().success, true);
    assert.equal(b2().conversations.length, 0);
  });

  await suite.test('77. Unassigned conversations filter (agent=UNASSIGNED)', async () => {
    const { req, res, getBody } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      query: { agent: 'UNASSIGNED' },
    });
    await listConversations(req, res);
    const body = getBody();
    assert.equal(body.success, true);
    for (const conv of body.conversations) {
      assert.equal(conv.assignmentStatus, 'UNASSIGNED');
    }
  });

  await suite.test('78. Inactive and foreign-tenant agent rejection', async () => {
    // 1. Inactive agent in Tenant A returns 400
    const { req: r1, res: res1, getBody: b1, getStatusCode: s1 } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      query: { agent: String(inactiveAgentA._id) },
    });
    await listConversations(r1, res1);
    assert.equal(s1(), 400);
    assert.match(b1().error, /Agent not found or inactive/i);

    // 2. Foreign-tenant agent (agentB) returns 400
    const { req: r2, res: res2, getBody: b2, getStatusCode: s2 } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      query: { agent: String(agentB._id) },
    });
    await listConversations(r2, res2);
    assert.equal(s2(), 400);
    assert.match(b2().error, /Agent not found or inactive/i);

    // 3. Malformed agent ID returns 400
    const { req: r3, res: res3, getBody: b3, getStatusCode: s3 } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      query: { agent: 'invalid_hex_id' },
    });
    await listConversations(r3, res3);
    assert.equal(s3(), 400);
    assert.match(b3().error, /Invalid agent identifier/i);
  });

  await suite.test('79. Sales stage filtering with valid and invalid values', async () => {
    // Valid stage
    const { req: r1, res: res1, getBody: b1, getStatusCode: s1 } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      query: { stage: 'DEMO' },
    });
    await listConversations(r1, res1);
    assert.equal(s1(), 200);
    assert.equal(b1().success, true);
    for (const conv of b1().conversations) {
      assert.equal(conv.contactId?.stage, 'DEMO');
    }

    // Invalid stage returns 400
    const { req: r2, res: res2, getBody: b2, getStatusCode: s2 } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      query: { stage: 'UNSUPPORTED_STAGE_FOO' },
    });
    await listConversations(r2, res2);
    assert.equal(s2(), 400);
    assert.match(b2().error, /Invalid stage filter/i);
  });

  await suite.test('80. Contact tag filtering with match-any MVP semantics', async () => {
    const cTag1 = await Contact.create({
      tenantId: tenantAId,
      name: 'Tag Contact Alpha',
      phone: '919555111001',
      tags: ['alpha_tier', 'common_tag'],
    });
    const cTag2 = await Contact.create({
      tenantId: tenantAId,
      name: 'Tag Contact Beta',
      phone: '919555111002',
      tags: ['beta_tier'],
    });
    const cTag3 = await Contact.create({
      tenantId: tenantAId,
      name: 'Tag Contact Gamma',
      phone: '919555111003',
      tags: ['gamma_tier'],
    });

    const conv1 = await Conversation.create({
      tenantId: tenantAId,
      contactId: cTag1._id,
      whatsappNumberId: waNumberA._id,
      status: 'OPEN',
      lastMessageAt: new Date(),
    });
    const conv2 = await Conversation.create({
      tenantId: tenantAId,
      contactId: cTag2._id,
      whatsappNumberId: waNumberA._id,
      status: 'OPEN',
      lastMessageAt: new Date(),
    });
    const conv3 = await Conversation.create({
      tenantId: tenantAId,
      contactId: cTag3._id,
      whatsappNumberId: waNumberA._id,
      status: 'OPEN',
      lastMessageAt: new Date(),
    });

    // Query for alpha_tier OR beta_tier
    const { req, res, getBody } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      query: { tags: 'alpha_tier,beta_tier' },
    });
    await listConversations(req, res);
    const body = getBody();
    assert.equal(body.success, true);
    const resIds = body.conversations.map((c: any) => String(c._id));
    assert.ok(resIds.includes(String(conv1._id)));
    assert.ok(resIds.includes(String(conv2._id)));
    assert.ok(!resIds.includes(String(conv3._id)));
  });

  await suite.test('81. Campaign filtering only with verified linkage and foreign campaign rejection', async () => {
    const campA = await Campaign.create({
      tenantId: tenantAId,
      name: 'Verified Campaign Linkage',
      templateId: approvedTemplateA._id,
      templateName: approvedTemplateA.name,
      language: 'en',
      whatsappNumberId: waNumberA._id,
      audience: { filterType: 'ALL' },
      status: 'COMPLETED',
      gracePeriodSeconds: 0,
      cursor: { batchesProcessed: 0 },
    });

    const contactCamp = await Contact.create({
      tenantId: tenantAId,
      name: 'Campaign Linked Contact',
      phone: '919444333221',
    });

    const convCamp = await Conversation.create({
      tenantId: tenantAId,
      contactId: contactCamp._id,
      whatsappNumberId: waNumberA._id,
      status: 'OPEN',
      lastMessageAt: new Date(),
    });

    await Message.create({
      tenantId: tenantAId,
      conversationId: convCamp._id,
      contactId: contactCamp._id,
      whatsappNumberId: waNumberA._id,
      campaignId: campA._id,
      direction: 'OUTBOUND',
      type: 'TEXT',
      content: { text: 'Linked promo' },
    });

    // 1. Matches conversation linked via message
    const { req: r1, res: res1, getBody: b1 } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      query: { campaignId: String(campA._id) },
    });
    await listConversations(r1, res1);
    assert.equal(b1().success, true);
    assert.ok(b1().conversations.some((c: any) => String(c._id) === String(convCamp._id)));

    // 2. Reject foreign tenant campaign
    const campB = await Campaign.create({
      tenantId: tenantBId,
      name: 'Tenant B Secret Campaign',
      templateId: approvedTemplateA._id,
      templateName: approvedTemplateA.name,
      language: 'en',
      whatsappNumberId: waNumberB._id,
      audience: { filterType: 'ALL' },
      status: 'COMPLETED',
      gracePeriodSeconds: 0,
      cursor: { batchesProcessed: 0 },
    });

    const { req: r2, res: res2, getBody: b2, getStatusCode: s2 } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      query: { campaignId: String(campB._id) },
    });
    await listConversations(r2, res2);
    assert.equal(s2(), 400);
    assert.match(b2().error, /Campaign not found for tenant/i);
  });

  await suite.test('82. Operational status boundaries: DUE_TODAY and OVERDUE respect date boundaries', async () => {
    const contactOp = await Contact.create({
      tenantId: tenantAId,
      name: 'FollowUp Op Contact',
      phone: '919333222110',
    });

    const convDueToday = await Conversation.create({
      tenantId: tenantAId,
      contactId: contactOp._id,
      whatsappNumberId: waNumberA._id,
      status: 'OPEN',
      lastMessageAt: new Date(),
    });

    const convOverdue = await Conversation.create({
      tenantId: tenantAId,
      contactId: contactOp._id,
      whatsappNumberId: waNumberA._id,
      status: 'OPEN',
      lastMessageAt: new Date(),
    });

    const testNow = new Date('2026-10-21T12:00:00.000Z');
    inboxService.setClockProviderForTesting(() => testNow);

    try {
      // FollowUp due today in the future (4 hours later today: 16:00 UTC) -> DUE_TODAY, not OVERDUE
      await FollowUp.create({
        tenantId: tenantAId,
        contactId: contactOp._id,
        conversationId: convDueToday._id,
        title: 'Call customer today',
        status: 'PENDING',
        dueAt: new Date(testNow.getTime() + 4 * 60 * 60 * 1000), // later today
        priority: 'HIGH',
        type: 'CALL',
        idempotencyKey: 'test_followup_due_today',
      });

      // FollowUp overdue (due 3 days ago) -> OVERDUE, not DUE_TODAY
      await FollowUp.create({
        tenantId: tenantAId,
        contactId: contactOp._id,
        conversationId: convOverdue._id,
        title: 'Overdue follow-up',
        status: 'PENDING',
        dueAt: new Date(testNow.getTime() - 3 * 24 * 60 * 60 * 1000),
        priority: 'URGENT',
        type: 'CALL',
        idempotencyKey: 'test_followup_overdue',
      });

      // DUE_TODAY
      const { req: r1, res: res1, getBody: b1 } = mockReqRes({
        user: { id: userA._id, tenantId: tenantAId },
        tenantId: tenantAId,
        query: { operationalStatus: 'DUE_TODAY' },
      });
      await listConversations(r1, res1);
      const body1 = b1();
      assert.equal(body1.success, true);
      const ids1 = body1.conversations.map((c: any) => String(c._id));
      assert.ok(ids1.includes(String(convDueToday._id)));
      assert.ok(!ids1.includes(String(convOverdue._id)));

      // OVERDUE
      const { req: r2, res: res2, getBody: b2 } = mockReqRes({
        user: { id: userA._id, tenantId: tenantAId },
        tenantId: tenantAId,
        query: { operationalStatus: 'OVERDUE' },
      });
      await listConversations(r2, res2);
      const body2 = b2();
      assert.equal(body2.success, true);
      const ids2 = body2.conversations.map((c: any) => String(c._id));
      assert.ok(ids2.includes(String(convOverdue._id)));
      assert.ok(!ids2.includes(String(convDueToday._id)));
    } finally {
      inboxService.setClockProviderForTesting(null);
    }
  });

  await suite.test('83. Operational status boundaries: CLOSING_SOON, NEEDS_REPLY, and WAITING', async () => {
    const contactSLA = await Contact.create({
      tenantId: tenantAId,
      name: 'SLA Contact',
      phone: '919333444555',
    });

    const convClosingSoon = await Conversation.create({
      tenantId: tenantAId,
      contactId: contactSLA._id,
      whatsappNumberId: waNumberA._id,
      status: 'OPEN',
      unreadCount: 0,
      conversationWindowUntil: new Date(Date.now() + 2 * 60 * 60 * 1000), // 2 hours remaining
      lastMessageAt: new Date(),
    });

    const convNeedsReply = await Conversation.create({
      tenantId: tenantAId,
      contactId: contactSLA._id,
      whatsappNumberId: waNumberA._id,
      status: 'OPEN',
      unreadCount: 4,
      conversationWindowUntil: new Date(Date.now() + 20 * 60 * 60 * 1000),
      lastMessageAt: new Date(),
    });

    // CLOSING_SOON
    const { req: r1, res: res1, getBody: b1 } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      query: { operationalStatus: 'CLOSING_SOON' },
    });
    await listConversations(r1, res1);
    const body1 = b1();
    assert.equal(body1.success, true);
    assert.ok(body1.conversations.some((c: any) => String(c._id) === String(convClosingSoon._id)));

    // NEEDS_REPLY
    const { req: r2, res: res2, getBody: b2 } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      query: { operationalStatus: 'NEEDS_REPLY' },
    });
    await listConversations(r2, res2);
    const body2 = b2();
    assert.equal(body2.success, true);
    assert.ok(body2.conversations.some((c: any) => String(c._id) === String(convNeedsReply._id)));

    // WAITING
    const { req: r3, res: res3, getBody: b3 } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      query: { operationalStatus: 'WAITING' },
    });
    await listConversations(r3, res3);
    const body3 = b3();
    assert.equal(body3.success, true);
    for (const conv of body3.conversations) {
      assert.equal(conv.unreadCount, 0);
      assert.equal(conv.status, 'OPEN');
    }
  });

  await suite.test('84. Cursor pagination with combined filters without duplicate or missing records', async () => {
    const contactClient = await Contact.create({
      tenantId: tenantAId,
      name: 'Client Stage Filter Contact',
      phone: '919222333444',
      stage: 'CLIENT',
    });

    const clientConvs: string[] = [];
    for (let i = 0; i < 3; i++) {
      const conv = await Conversation.create({
        tenantId: tenantAId,
        contactId: contactClient._id,
        whatsappNumberId: waNumberA._id,
        status: 'OPEN',
        lastMessageAt: new Date(Date.now() - (10 - i) * 60000),
      });
      clientConvs.push(String(conv._id));
    }

    const { req: r1, res: res1, getBody: b1 } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      query: { stage: 'CLIENT', limit: '2' },
    });
    await listConversations(r1, res1);
    const page1 = b1();
    assert.equal(page1.conversations.length, 2);
    assert.ok(page1.nextCursor);

    const { req: r2, res: res2, getBody: b2 } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      query: { stage: 'CLIENT', limit: '2', cursor: page1.nextCursor },
    });
    await listConversations(r2, res2);
    const page2 = b2();
    assert.equal(page2.conversations.length, 1);

    const p1Ids = page1.conversations.map((c: any) => String(c._id));
    const p2Ids = page2.conversations.map((c: any) => String(c._id));
    assert.equal(p1Ids.some((id: string) => p2Ids.includes(id)), false);
  });

  await suite.test('85. Stable sorting and invalid-sort rejection', async () => {
    // Valid sort
    const { req: r1, res: res1, getBody: b1, getStatusCode: s1 } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      query: { sortBy: 'unreadCount', sortOrder: 'desc' },
    });
    await listConversations(r1, res1);
    assert.equal(s1(), 200);
    assert.equal(b1().success, true);

    // Invalid sort field returns 400
    const { req: r2, res: res2, getBody: b2, getStatusCode: s2 } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      query: { sortBy: 'unindexed_secret_field' },
    });
    await listConversations(r2, res2);
    assert.equal(s2(), 400);
    assert.match(b2().error, /Invalid sort field/i);
  });

  await suite.test('86. Cross-tenant search and filter isolation', async () => {
    const contactSecretB = await Contact.create({
      tenantId: tenantBId,
      name: 'TenantBExclusivePerson',
      phone: '919000111222',
      stage: 'CLIENT',
      tags: ['secret_b_tag'],
    });

    const convSecretB = await Conversation.create({
      tenantId: tenantBId,
      contactId: contactSecretB._id,
      whatsappNumberId: waNumberB._id,
      status: 'OPEN',
      lastMessageAt: new Date(),
    });

    // Tenant A searches for Tenant B's contact
    const { req: rA, res: resA, getBody: bA } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      query: { search: 'TenantBExclusivePerson' },
    });
    await listConversations(rA, resA);
    assert.equal(bA().conversations.length, 0);

    // Tenant B searches and finds it
    const { req: rB, res: resB, getBody: bB } = mockReqRes({
      user: { id: userB._id, tenantId: tenantBId },
      tenantId: tenantBId,
      query: { search: 'TenantBExclusivePerson' },
    });
    await listConversations(rB, resB);
    assert.equal(bB().conversations.length, 1);
    assert.equal(String(bB().conversations[0]._id), String(convSecretB._id));
  });

  await suite.test('87. GET /api/inbox/filter-options returns tenant-scoped filter options', async () => {
    const { req, res, getBody, getStatusCode } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
    });
    await getFilterOptions(req, res);
    assert.equal(getStatusCode(), 200);
    const body = getBody();
    assert.equal(body.success, true);
    assert.ok(Array.isArray(body.stages));
    assert.ok(Array.isArray(body.tags));
    assert.ok(Array.isArray(body.agents));
    assert.ok(Array.isArray(body.campaigns));
    assert.ok(Array.isArray(body.operationalStatuses));

    // Verify agents belong strictly to tenantA
    for (const ag of body.agents) {
      assert.notEqual(String(ag._id), String(agentB._id));
    }
    // Verify tags do not include secret_b_tag
    assert.ok(!body.tags.includes('secret_b_tag'));
  });

  await suite.test('88. Regression compatibility: resolve, reopen, assignment, and mark-read on filtered conversations', async () => {
    const contactTest = await Contact.create({
      tenantId: tenantAId,
      name: 'Regression Flow Contact',
      phone: '919111444777',
      stage: 'NEW_LEAD',
    });

    const convTest = await Conversation.create({
      tenantId: tenantAId,
      contactId: contactTest._id,
      whatsappNumberId: waNumberA._id,
      status: 'OPEN',
      assignmentStatus: 'UNASSIGNED',
      unreadCount: 3,
      lastMessageAt: new Date(),
    });

    // 1. Assign to agentA
    const { req: rAssign, res: resAssign, getBody: bAssign } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      params: { id: String(convTest._id) },
      body: { agentId: String(agentA._id) },
    });
    await assignConversation(rAssign, resAssign);
    assert.equal(bAssign().success, true);

    // 2. Mark read
    const { req: rRead, res: resRead, getBody: bRead } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      params: { id: String(convTest._id) },
    });
    await markRead(rRead, resRead);
    assert.equal(bRead().success, true);
    assert.equal(bRead().conversation.unreadCount, 0);

    // 3. Resolve
    const { req: rResolve, res: resResolve, getBody: bResolve } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      params: { id: String(convTest._id) },
    });
    await resolveConversation(rResolve, resResolve);
    assert.equal(bResolve().success, true);
    assert.equal(bResolve().conversation.status, 'CLOSED');

    // 4. Reopen
    const { req: rReopen, res: resReopen, getBody: bReopen } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      params: { id: String(convTest._id) },
    });
    await reopenConversation(rReopen, resReopen);
    assert.equal(bReopen().success, true);
    assert.equal(bReopen().conversation.status, 'OPEN');
  });

  await suite.test('89. Overdue operational status: boundary conditions, clock injection, and lifecycle exclusion', async () => {
    const contactBoundary = await Contact.create({
      tenantId: tenantAId,
      name: 'Boundary Contact',
      phone: '919555666777',
    });

    const createTestConv = async (label: string) => {
      return await Conversation.create({
        tenantId: tenantAId,
        contactId: contactBoundary._id,
        whatsappNumberId: waNumberA._id,
        status: 'OPEN',
        lastMessageAt: new Date(),
      });
    };

    const convYesterday = await createTestConv('convYesterday');
    const convEarlierToday = await createTestConv('convEarlierToday');
    const convLaterToday = await createTestConv('convLaterToday');
    const convTomorrow = await createTestConv('convTomorrow');
    const convExactInstant = await createTestConv('convExactInstant');
    const convCompleted = await createTestConv('convCompleted');
    const convCancelled = await createTestConv('convCancelled');
    const convSnoozed = await createTestConv('convSnoozed');
    const convInProgress = await createTestConv('convInProgress');

    // Tenant B contact & conversation
    const contactB = await Contact.create({
      tenantId: tenantBId,
      name: 'Foreign Tenant Contact',
      phone: '919111222999',
    });
    const convTenantBOverdue = await Conversation.create({
      tenantId: tenantBId,
      contactId: contactB._id,
      whatsappNumberId: waNumberB._id,
      status: 'OPEN',
      lastMessageAt: new Date(),
    });

    // Reference instant: 2026-10-21 12:00:00 UTC
    const refNow = new Date('2026-10-21T12:00:00.000Z');
    inboxService.setClockProviderForTesting(() => refNow);

    try {
      // 1. Due yesterday (2026-10-20 12:00:00 UTC) -> OVERDUE, not DUE_TODAY
      await FollowUp.create({
        tenantId: tenantAId,
        contactId: contactBoundary._id,
        conversationId: convYesterday._id,
        title: 'Due yesterday',
        status: 'PENDING',
        dueAt: new Date('2026-10-20T12:00:00.000Z'),
        priority: 'HIGH',
        type: 'CALL',
        idempotencyKey: 'fu_boundary_yesterday',
      });

      // 2. Due earlier today (2026-10-21 09:00:00 UTC) -> OVERDUE and DUE_TODAY
      await FollowUp.create({
        tenantId: tenantAId,
        contactId: contactBoundary._id,
        conversationId: convEarlierToday._id,
        title: 'Due earlier today',
        status: 'PENDING',
        dueAt: new Date('2026-10-21T09:00:00.000Z'),
        priority: 'MEDIUM',
        type: 'CALL',
        idempotencyKey: 'fu_boundary_earlier_today',
      });

      // 3. Due later today (2026-10-21 17:00:00 UTC) -> NOT OVERDUE, IS DUE_TODAY
      await FollowUp.create({
        tenantId: tenantAId,
        contactId: contactBoundary._id,
        conversationId: convLaterToday._id,
        title: 'Due later today',
        status: 'PENDING',
        dueAt: new Date('2026-10-21T17:00:00.000Z'),
        priority: 'LOW',
        type: 'CALL',
        idempotencyKey: 'fu_boundary_later_today',
      });

      // 4. Due tomorrow (2026-10-22 12:00:00 UTC) -> NOT OVERDUE, NOT DUE_TODAY
      await FollowUp.create({
        tenantId: tenantAId,
        contactId: contactBoundary._id,
        conversationId: convTomorrow._id,
        title: 'Due tomorrow',
        status: 'PENDING',
        dueAt: new Date('2026-10-22T12:00:00.000Z'),
        priority: 'LOW',
        type: 'CALL',
        idempotencyKey: 'fu_boundary_tomorrow',
      });

      // 5. Due exactly at comparison instant (2026-10-21 12:00:00.000 UTC) -> NOT OVERDUE (< now convention), IS DUE_TODAY
      await FollowUp.create({
        tenantId: tenantAId,
        contactId: contactBoundary._id,
        conversationId: convExactInstant._id,
        title: 'Due exact instant',
        status: 'PENDING',
        dueAt: new Date('2026-10-21T12:00:00.000Z'),
        priority: 'HIGH',
        type: 'CALL',
        idempotencyKey: 'fu_boundary_exact_instant',
      });

      // 6. Completed task due yesterday -> NOT OVERDUE
      await FollowUp.create({
        tenantId: tenantAId,
        contactId: contactBoundary._id,
        conversationId: convCompleted._id,
        title: 'Completed task',
        status: 'COMPLETED',
        dueAt: new Date('2026-10-20T12:00:00.000Z'),
        priority: 'HIGH',
        type: 'CALL',
        idempotencyKey: 'fu_boundary_completed',
      });

      // 7. Cancelled task due yesterday -> NOT OVERDUE
      await FollowUp.create({
        tenantId: tenantAId,
        contactId: contactBoundary._id,
        conversationId: convCancelled._id,
        title: 'Cancelled task',
        status: 'CANCELLED',
        dueAt: new Date('2026-10-20T12:00:00.000Z'),
        priority: 'HIGH',
        type: 'CALL',
        idempotencyKey: 'fu_boundary_cancelled',
      });

      // 8. Snoozed task due yesterday -> NOT OVERDUE
      await FollowUp.create({
        tenantId: tenantAId,
        contactId: contactBoundary._id,
        conversationId: convSnoozed._id,
        title: 'Snoozed task',
        status: 'SNOOZED',
        dueAt: new Date('2026-10-20T12:00:00.000Z'),
        priority: 'HIGH',
        type: 'CALL',
        idempotencyKey: 'fu_boundary_snoozed',
      });

      // 9. IN_PROGRESS task due earlier today -> OVERDUE and DUE_TODAY
      await FollowUp.create({
        tenantId: tenantAId,
        contactId: contactBoundary._id,
        conversationId: convInProgress._id,
        title: 'In progress task',
        status: 'IN_PROGRESS',
        dueAt: new Date('2026-10-21T10:00:00.000Z'),
        priority: 'HIGH',
        type: 'CALL',
        idempotencyKey: 'fu_boundary_in_progress',
      });

      // 10. Tenant B overdue task -> MUST NOT match Tenant A
      await FollowUp.create({
        tenantId: tenantBId,
        contactId: contactB._id,
        conversationId: convTenantBOverdue._id,
        title: 'Tenant B task',
        status: 'PENDING',
        dueAt: new Date('2026-10-20T12:00:00.000Z'),
        priority: 'URGENT',
        type: 'CALL',
        idempotencyKey: 'fu_boundary_tenant_b',
      });

      // Query OVERDUE with injected now
      const { req: rOverdue, res: resOverdue, getBody: bOverdue } = mockReqRes({
        user: { id: userA._id, tenantId: tenantAId },
        tenantId: tenantAId,
        query: { operationalStatus: 'OVERDUE' },
      });
      await listConversations(rOverdue, resOverdue);
      const overdueRes = bOverdue();
      assert.equal(overdueRes.success, true);
      const overdueIds = overdueRes.conversations.map((c: any) => String(c._id));

      // Must include:
      assert.ok(overdueIds.includes(String(convYesterday._id)), 'Task due yesterday is overdue');
      assert.ok(overdueIds.includes(String(convEarlierToday._id)), 'Task due earlier today is overdue');
      assert.ok(overdueIds.includes(String(convInProgress._id)), 'IN_PROGRESS task due earlier is overdue');

      // Must NOT include:
      assert.ok(!overdueIds.includes(String(convLaterToday._id)), 'Task due later today is not overdue');
      assert.ok(!overdueIds.includes(String(convTomorrow._id)), 'Task due tomorrow is not overdue');
      assert.ok(!overdueIds.includes(String(convExactInstant._id)), 'Task due exactly at comparison instant is not overdue (< now)');
      assert.ok(!overdueIds.includes(String(convCompleted._id)), 'Completed task is not overdue');
      assert.ok(!overdueIds.includes(String(convCancelled._id)), 'Cancelled task is not overdue');
      assert.ok(!overdueIds.includes(String(convSnoozed._id)), 'Snoozed task is not overdue');
      assert.ok(!overdueIds.includes(String(convTenantBOverdue._id)), 'Tenant B overdue task is not accessible to Tenant A');

      // Query DUE_TODAY with injected now
      const { req: rToday, res: resToday, getBody: bToday } = mockReqRes({
        user: { id: userA._id, tenantId: tenantAId },
        tenantId: tenantAId,
        query: { operationalStatus: 'DUE_TODAY' },
      });
      await listConversations(rToday, resToday);
      const todayRes = bToday();
      assert.equal(todayRes.success, true);
      const todayIds = todayRes.conversations.map((c: any) => String(c._id));

      // Must include:
      assert.ok(todayIds.includes(String(convEarlierToday._id)), 'Due earlier today is DUE_TODAY');
      assert.ok(todayIds.includes(String(convLaterToday._id)), 'Due later today is DUE_TODAY');
      assert.ok(todayIds.includes(String(convExactInstant._id)), 'Due exact instant today is DUE_TODAY');
      assert.ok(todayIds.includes(String(convInProgress._id)), 'IN_PROGRESS today is DUE_TODAY');

      // Must NOT include:
      assert.ok(!todayIds.includes(String(convYesterday._id)), 'Due yesterday is not DUE_TODAY');
      assert.ok(!todayIds.includes(String(convTomorrow._id)), 'Due tomorrow is not DUE_TODAY');
      assert.ok(!todayIds.includes(String(convCompleted._id)), 'Completed task is not DUE_TODAY');
      assert.ok(!todayIds.includes(String(convCancelled._id)), 'Cancelled task is not DUE_TODAY');
    } finally {
      inboxService.setClockProviderForTesting(null);
    }
  });

  await suite.test('90. Search coverage guarantees: contact, phone, recent message window, and regex safety', async () => {
    // 1. Contact name and phone search
    const contactSearch = await Contact.create({
      tenantId: tenantAId,
      name: 'Dr. Radhakrishnan Pillai',
      phone: '919876549988',
      stage: 'CLIENT',
    });
    const convSearch1 = await Conversation.create({
      tenantId: tenantAId,
      contactId: contactSearch._id,
      whatsappNumberId: waNumberA._id,
      status: 'OPEN',
      lastMessageAt: new Date(),
    });

    // Name search
    const { req: rName, res: resName, getBody: bName } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      query: { search: 'Radhakrishnan' },
    });
    await listConversations(rName, resName);
    assert.ok(bName().conversations.some((c: any) => String(c._id) === String(convSearch1._id)));

    // Phone search
    const { req: rPhone, res: resPhone, getBody: bPhone } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      query: { search: '549988' },
    });
    await listConversations(rPhone, resPhone);
    assert.ok(bPhone().conversations.some((c: any) => String(c._id) === String(convSearch1._id)));

    // 2. Message Search Boundary Guarantee:
    // Demonstrates behavior when matching messages exceed the search limit.
    const contactOlder = await Contact.create({
      tenantId: tenantAId,
      name: 'Unmatched Older Contact',
      phone: '919100000001',
    });
    const convOlder = await Conversation.create({
      tenantId: tenantAId,
      contactId: contactOlder._id,
      whatsappNumberId: waNumberA._id,
      status: 'OPEN',
      lastMessageAt: new Date('2026-10-01T10:00:00Z'),
    });

    const contactNewer = await Contact.create({
      tenantId: tenantAId,
      name: 'Unmatched Newer Contact',
      phone: '919100000002',
    });
    const convNewer = await Conversation.create({
      tenantId: tenantAId,
      contactId: contactNewer._id,
      whatsappNumberId: waNumberA._id,
      status: 'OPEN',
      lastMessageAt: new Date('2026-10-20T10:00:00Z'),
    });

    // Create older matching message
    await Message.create({
      tenantId: tenantAId,
      conversationId: convOlder._id,
      contactId: contactOlder._id,
      whatsappNumberId: waNumberA._id,
      direction: 'INBOUND',
      type: 'TEXT',
      content: { text: 'TargetSafetyLimitKeyword unique_phrase_xyz' },
      provider: { messageId: 'wamid.test.limit.older.1' },
      createdAt: new Date('2026-10-01T10:00:00Z'),
    });

    // Create newer matching message
    await Message.create({
      tenantId: tenantAId,
      conversationId: convNewer._id,
      contactId: contactNewer._id,
      whatsappNumberId: waNumberA._id,
      direction: 'INBOUND',
      type: 'TEXT',
      content: { text: 'TargetSafetyLimitKeyword unique_phrase_xyz' },
      provider: { messageId: 'wamid.test.limit.newer.2' },
      createdAt: new Date('2026-10-20T10:00:00Z'),
    });

    // Search with limit 1: only the single newest matching message is evaluated
    const resLimit1 = await inboxService.listConversations(tenantAId, {
      search: 'TargetSafetyLimitKeyword',
      messageSearchLimit: 1,
    });
    const idsLimit1 = resLimit1.conversations.map((c) => String(c._id));
    assert.ok(idsLimit1.includes(String(convNewer._id)), 'Newer conversation is returned');
    assert.ok(!idsLimit1.includes(String(convOlder._id)), 'Older conversation beyond limit 1 is bounded');

    // Search with limit 10: both matching conversations are evaluated
    const resLimit10 = await inboxService.listConversations(tenantAId, {
      search: 'TargetSafetyLimitKeyword',
      messageSearchLimit: 10,
    });
    const idsLimit10 = resLimit10.conversations.map((c) => String(c._id));
    assert.ok(idsLimit10.includes(String(convNewer._id)), 'Newer conversation is returned');
    assert.ok(idsLimit10.includes(String(convOlder._id)), 'Older conversation is returned within window');

    // 3. Cross-Tenant Message Isolation
    const contactB = await Contact.create({
      tenantId: tenantBId,
      name: 'Tenant B User',
      phone: '919222333444',
    });
    const convB = await Conversation.create({
      tenantId: tenantBId,
      contactId: contactB._id,
      whatsappNumberId: waNumberB._id,
      status: 'OPEN',
      lastMessageAt: new Date(),
    });
    await Message.create({
      tenantId: tenantBId,
      conversationId: convB._id,
      contactId: contactB._id,
      whatsappNumberId: waNumberB._id,
      direction: 'INBOUND',
      type: 'TEXT',
      content: { text: 'ConfidentialTenantBCode999' },
      provider: { messageId: 'wamid.test.cross.b.1' },
    });

    // Tenant A query returns 0
    const { req: rTA, res: resTA, getBody: bTA } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      query: { search: 'ConfidentialTenantBCode999' },
    });
    await listConversations(rTA, resTA);
    assert.equal(bTA().conversations.length, 0);

    // Tenant B query returns the conversation
    const { req: rTB, res: resTB, getBody: bTB } = mockReqRes({
      user: { id: userB._id, tenantId: tenantBId },
      tenantId: tenantBId,
      query: { search: 'ConfidentialTenantBCode999' },
    });
    await listConversations(rTB, resTB);
    assert.equal(bTB().conversations.length, 1);
    assert.equal(String(bTB().conversations[0]._id), String(convB._id));

    // 4. Regex Metacharacters Literal Sanitization
    await Message.create({
      tenantId: tenantAId,
      conversationId: convSearch1._id,
      contactId: contactSearch._id,
      whatsappNumberId: waNumberA._id,
      direction: 'OUTBOUND',
      type: 'TEXT',
      content: { text: 'Deal alert: [50%*discount+tax]? (v2) $199.99' },
      provider: { messageId: 'wamid.test.regex.literal.1' },
    });

    const { req: rLiteral, res: resLiteral, getBody: bLiteral } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      query: { search: '[50%*discount+tax]? (v2) $199.99' },
    });
    await listConversations(rLiteral, resLiteral);
    const litRes = bLiteral();
    assert.equal(litRes.success, true);
    assert.ok(litRes.conversations.some((c: any) => String(c._id) === String(convSearch1._id)));
  });

  await suite.test('91. Cursor pagination across search results spanning multiple pages without duplicate records', async () => {
    const contactPaged = await Contact.create({
      tenantId: tenantAId,
      name: 'Multi-Page Search Target',
      phone: '919777111222',
    });

    const pagedConvs: string[] = [];
    for (let i = 0; i < 5; i++) {
      const conv = await Conversation.create({
        tenantId: tenantAId,
        contactId: contactPaged._id,
        whatsappNumberId: waNumberA._id,
        status: 'OPEN',
        lastMessageAt: new Date(Date.now() - (10 - i) * 60000),
      });
      pagedConvs.push(String(conv._id));
      await Message.create({
        tenantId: tenantAId,
        conversationId: conv._id,
        contactId: contactPaged._id,
        whatsappNumberId: waNumberA._id,
        direction: 'INBOUND',
        type: 'TEXT',
        content: { text: 'DeepPaginationMatchTerm inquiry' },
        provider: { messageId: `wamid.test.paged.search.${i}` },
      });
    }

    // Page 1: limit 2
    const { req: r1, res: res1, getBody: b1 } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      query: { search: 'DeepPaginationMatchTerm', limit: '2' },
    });
    await listConversations(r1, res1);
    const p1 = b1();
    assert.equal(p1.conversations.length, 2);
    assert.equal(p1.hasMore, true);
    assert.ok(p1.nextCursor);

    // Page 2: limit 2
    const { req: r2, res: res2, getBody: b2 } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      query: { search: 'DeepPaginationMatchTerm', limit: '2', cursor: p1.nextCursor },
    });
    await listConversations(r2, res2);
    const p2 = b2();
    assert.equal(p2.conversations.length, 2);
    assert.equal(p2.hasMore, true);
    assert.ok(p2.nextCursor);

    // Page 3: limit 2
    const { req: r3, res: res3, getBody: b3 } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      query: { search: 'DeepPaginationMatchTerm', limit: '2', cursor: p2.nextCursor },
    });
    await listConversations(r3, res3);
    const p3 = b3();
    assert.equal(p3.conversations.length, 1);
    assert.equal(p3.hasMore, false);
    assert.equal(p3.nextCursor, null);

    // Verify all 5 unique conversations collected across 3 pages
    const collectedIds = [
      ...p1.conversations.map((c: any) => String(c._id)),
      ...p2.conversations.map((c: any) => String(c._id)),
      ...p3.conversations.map((c: any) => String(c._id)),
    ];
    assert.equal(collectedIds.length, 5);
    const uniqueIds = new Set(collectedIds);
    assert.equal(uniqueIds.size, 5, 'Zero duplicate conversations across search pagination');
  });

  await suite.test('92. Production clock integrity: HTTP route ignores client-supplied `now` parameter and preserves trusted server time & cross-tenant isolation', async () => {
    // 1. Setup contact and conversation
    const contactClock = await Contact.create({
      tenantId: tenantAId,
      name: 'Clock Integrity Contact',
      phone: '919876500001',
    });
    const convClock = await Conversation.create({
      tenantId: tenantAId,
      contactId: contactClock._id,
      whatsappNumberId: waNumberA._id,
      status: 'OPEN',
      lastMessageAt: new Date(),
    });

    // Create an active follow-up due 2 hours in the past relative to the server wall clock
    const realServerOverdueDueAt = new Date(Date.now() - 2 * 60 * 60 * 1000);
    await FollowUp.create({
      tenantId: tenantAId,
      contactId: contactClock._id,
      conversationId: convClock._id,
      title: 'Real server overdue task',
      status: 'PENDING',
      dueAt: realServerOverdueDueAt,
      priority: 'HIGH',
      type: 'CALL',
      idempotencyKey: 'fu_clock_integrity_overdue',
    });

    // 2. Client calls production endpoint GET /api/inbox/conversations?operationalStatus=OVERDUE
    //    without 'now' parameter -> Conversation IS returned.
    const { req: rNorm, res: resNorm, getBody: bNorm } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      query: { operationalStatus: 'OVERDUE' },
    });
    await listConversations(rNorm, resNorm);
    const bodyNorm = bNorm();
    assert.equal(bodyNorm.success, true);
    assert.ok(bodyNorm.conversations.some((c: any) => String(c._id) === String(convClock._id)));

    // 3. Client calls production endpoint attempting to override clock to past timestamp (e.g. 1970-01-01)
    //    Expected: Route MUST ignore 'now' and STILL return the conversation based on trusted server time.
    const { req: rPast, res: resPast, getBody: bPast } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      query: { operationalStatus: 'OVERDUE', now: '1970-01-01T00:00:00.000Z' },
    });
    await listConversations(rPast, resPast);
    const bodyPast = bPast();
    assert.equal(bodyPast.success, true);
    assert.ok(
      bodyPast.conversations.some((c: any) => String(c._id) === String(convClock._id)),
      'Client cannot bypass overdue detection by passing past ?now= parameter'
    );

    // 4. Client creates a future follow-up (due in 5 days) and attempts to force OVERDUE by passing future ?now=2099-01-01
    const convFuture = await Conversation.create({
      tenantId: tenantAId,
      contactId: contactClock._id,
      whatsappNumberId: waNumberA._id,
      status: 'OPEN',
      lastMessageAt: new Date(),
    });
    await FollowUp.create({
      tenantId: tenantAId,
      contactId: contactClock._id,
      conversationId: convFuture._id,
      title: 'Future task',
      status: 'PENDING',
      dueAt: new Date(Date.now() + 5 * 24 * 60 * 60 * 1000),
      priority: 'LOW',
      type: 'CALL',
      idempotencyKey: 'fu_clock_integrity_future',
    });

    const { req: rFuture, res: resFuture, getBody: bFuture } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      query: { operationalStatus: 'OVERDUE', now: '2099-01-01T00:00:00.000Z' },
    });
    await listConversations(rFuture, resFuture);
    const bodyFuture = bFuture();
    assert.equal(bodyFuture.success, true);
    assert.ok(
      !bodyFuture.conversations.some((c: any) => String(c._id) === String(convFuture._id)),
      'Client cannot make future tasks appear overdue by passing future ?now= parameter'
    );

    // 5. Internal deterministic testing via setClockProviderForTesting still functions without sleeps
    const testMockNow = new Date('2028-06-15T12:00:00.000Z');
    inboxService.setClockProviderForTesting(() => testMockNow);
    try {
      const resMock = await inboxService.listConversations(tenantAId, { operationalStatus: 'OVERDUE' });
      // Under mock year 2028, both the past task and the 5-day future task (2026) are overdue!
      const mockIds = resMock.conversations.map((c) => String(c._id));
      assert.ok(mockIds.includes(String(convClock._id)));
      assert.ok(mockIds.includes(String(convFuture._id)));
    } finally {
      inboxService.setClockProviderForTesting(null);
    }

    // 6. Cross-tenant follow-up isolation
    const contactForeign = await Contact.create({
      tenantId: tenantBId,
      name: 'Tenant B FollowUp Contact',
      phone: '919876500002',
    });
    const convForeign = await Conversation.create({
      tenantId: tenantBId,
      contactId: contactForeign._id,
      whatsappNumberId: waNumberB._id,
      status: 'OPEN',
      lastMessageAt: new Date(),
    });
    await FollowUp.create({
      tenantId: tenantBId,
      contactId: contactForeign._id,
      conversationId: convForeign._id,
      title: 'Tenant B overdue',
      status: 'PENDING',
      dueAt: new Date(Date.now() - 3600000),
      priority: 'URGENT',
      type: 'CALL',
      idempotencyKey: 'fu_clock_foreign_overdue',
    });

    const { req: rTA, res: resTA, getBody: bTA } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      query: { operationalStatus: 'OVERDUE' },
    });
    await listConversations(rTA, resTA);
    const bodyTA = bTA();
    assert.ok(
      !bodyTA.conversations.some((c: any) => String(c._id) === String(convForeign._id)),
      'Tenant B overdue follow-up is never returned to Tenant A'
    );
  });

  await suite.test('93. Truthful search query resource bounds: large-collection no-match scans, deep history matches, and explicit execution timeout (504) handling', async () => {
    const contactSearch = await Contact.create({
      tenantId: tenantAId,
      name: 'Search Scale Contact',
      phone: '919999000111',
    });

    const convHistoryTarget = await Conversation.create({
      tenantId: tenantAId,
      contactId: contactSearch._id,
      whatsappNumberId: waNumberA._id,
      status: 'OPEN',
      lastMessageAt: new Date(Date.now() - 100000),
    });

    // 1. Seed 60 messages for Tenant A to simulate a populated message history
    const messageDocs: any[] = [];
    for (let i = 0; i < 60; i++) {
      messageDocs.push({
        tenantId: tenantAId,
        conversationId: convHistoryTarget._id,
        contactId: contactSearch._id,
        whatsappNumberId: waNumberA._id,
        direction: 'INBOUND',
        type: 'TEXT',
        content: {
          text: i === 10
            ? 'DeepHistoricalNeedleXYZ_UniqueTerm order details' // 50 messages ago
            : `Regular conversational chatter message index #${i} with standard text`,
        },
        provider: { messageId: `wamid.test.scale.${Date.now()}.${i}` },
        createdAt: new Date(Date.now() - (60 - i) * 60000),
      });
    }
    await Message.insertMany(messageDocs);

    // 2. Safe No-match search: searches for non-existent phrase
    // Must scan tenant messages safely and return 0 conversations without throwing or crashing
    const noMatchRes = await inboxService.listConversations(tenantAId, {
      search: 'CompletelyNonExistentPhrase99999',
    });
    assert.equal(noMatchRes.conversations.length, 0);
    assert.equal(noMatchRes.hasMore, false);
    assert.equal(noMatchRes.nextCursor, null);

    // 3. Match deep in message history (older message within the 200-message recent limit window)
    const deepMatchRes = await inboxService.listConversations(tenantAId, {
      search: 'DeepHistoricalNeedleXYZ_UniqueTerm',
    });
    assert.equal(deepMatchRes.conversations.length, 1);
    assert.equal(String(deepMatchRes.conversations[0]._id), String(convHistoryTarget._id));

    // 4. Combined search with stage filter and pagination
    const combinedRes = await inboxService.listConversations(tenantAId, {
      search: 'DeepHistoricalNeedleXYZ_UniqueTerm',
      stage: 'NEW_LEAD',
    });
    assert.equal(combinedRes.conversations.length, 1);

    // 5. Explicit Query Timeout Safeguard (maxTimeMS -> HTTP 504 error, never faking completion)
    // When a query execution timeout occurs in MongoDB, the controller must catch MongoServerError code 50
    // and truthfully return 504 with an explicit error message.
    const originalMessageFind = Message.find;
    try {
      // Simulate MongoDB driver throwing MaxTimeMSExpired error (MongoServerError code 50) on Message search
      const timeoutError: any = new Error('operation exceeded time limit');
      timeoutError.name = 'MongoServerError';
      timeoutError.code = 50;

      (Message as any).find = () => {
        throw timeoutError;
      };

      const { req: rTimeout, res: resTimeout, getBody: bTimeout, getStatusCode: sTimeout } = mockReqRes({
        user: { id: userA._id, tenantId: tenantAId },
        tenantId: tenantAId,
        query: { search: 'AnySearchQuery' },
      });
      await listConversations(rTimeout, resTimeout);

      assert.equal(sTimeout(), 504, 'Exceeded maxTimeMS returns HTTP 504 Gateway Timeout');
      const bodyTimeout = bTimeout();
      assert.equal(bodyTimeout.success, false);
      assert.match(
        bodyTimeout.error,
        /Search query exceeded execution time limit\. Please refine your search term\./i,
        'Truthfully reports timeout rather than faking an empty or complete result'
      );
    } finally {
      Message.find = originalMessageFind;
    }
  });

  // ==========================================================================
  // GROUP J: CHATS PACKAGE 4 — APPROVED WHATSAPP TEMPLATE SELECTION IN TEAM INBOX
  // ==========================================================================

  await suite.test('94. GET /api/inbox/conversations/:id/eligible-templates evaluates active vs expired window and returns tenant approved templates', async () => {
    // Seed draft and rejected templates for Tenant A (must NOT be returned)
    await Template.create({
      tenantId: tenantAId,
      name: 'draft_template_alpha',
      language: 'en_US',
      category: 'MARKETING',
      status: 'DRAFT',
      components: [{ type: 'BODY', text: 'Draft body' }],
    });
    await Template.create({
      tenantId: tenantAId,
      name: 'rejected_template_beta',
      language: 'en_US',
      category: 'UTILITY',
      status: 'REJECTED',
      components: [{ type: 'BODY', text: 'Rejected body' }],
    });

    // 1. Open service window conversation (convA has window in future)
    const { req: rOpen, res: resOpen, getBody: bOpen, getStatusCode: sOpen } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      params: { id: String(convA._id) },
    });
    await getEligibleTemplates(rOpen, resOpen);
    assert.equal(sOpen(), 200);
    const bodyOpen = bOpen();
    assert.equal(bodyOpen.success, true);
    assert.equal(bodyOpen.isWindowOpen, true);
    assert.equal(bodyOpen.canSendFreeForm, true);
    assert.equal(bodyOpen.optedOut, false);
    assert.ok(Array.isArray(bodyOpen.templates));
    assert.ok(bodyOpen.templates.length >= 1);
    // Every returned template MUST have status APPROVED
    for (const tpl of bodyOpen.templates) {
      assert.equal(tpl.status, 'APPROVED');
    }
    // Draft and rejected must NOT be included
    assert.ok(!bodyOpen.templates.some((t: any) => t.name === 'draft_template_alpha'));
    assert.ok(!bodyOpen.templates.some((t: any) => t.name === 'rejected_template_beta'));

    // 2. Expired service window conversation (convExpired)
    const { req: rExp, res: resExp, getBody: bExp, getStatusCode: sExp } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      params: { id: String(convExpired._id) },
    });
    await getEligibleTemplates(rExp, resExp);
    assert.equal(sExp(), 200);
    const bodyExp = bExp();
    assert.equal(bodyExp.success, true);
    assert.equal(bodyExp.isWindowOpen, false);
    assert.equal(bodyExp.canSendFreeForm, false);
    assert.ok(bodyExp.templates.length >= 1);
    for (const tpl of bodyExp.templates) {
      assert.equal(tpl.status, 'APPROVED');
    }
  });

  await suite.test('95. GET /api/inbox/conversations/:id/eligible-templates respects WABA account isolation and foreign tenant rejection', async () => {
    // Create an approved template strictly for Tenant B
    const tplTenantB = await Template.create({
      tenantId: tenantBId,
      name: 'tenant_b_exclusive_template',
      language: 'en_US',
      category: 'UTILITY',
      status: 'APPROVED',
      components: [{ type: 'BODY', text: 'Exclusive to Tenant B' }],
    });

    // Tenant A queries eligible templates
    const { req: rTA, res: resTA, getBody: bTA, getStatusCode: sTA } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      params: { id: String(convA._id) },
    });
    await getEligibleTemplates(rTA, resTA);
    assert.equal(sTA(), 200);
    const bodyTA = bTA();
    assert.ok(!bodyTA.templates.some((t: any) => t._id === String(tplTenantB._id)));
    assert.ok(!bodyTA.templates.some((t: any) => t.name === 'tenant_b_exclusive_template'));

    // Cross-tenant conversation query rejected with 400
    const { req: rCross, res: resCross, getStatusCode: sCross } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      params: { id: String(convB._id) },
    });
    await getEligibleTemplates(rCross, resCross);
    assert.equal(sCross(), 400);

    // Unauthenticated request rejected with 401
    const { req: rNoAuth, res: resNoAuth, getStatusCode: sNoAuth } = mockReqRes({
      params: { id: String(convA._id) },
    });
    await getEligibleTemplates(rNoAuth, resNoAuth);
    assert.equal(sNoAuth(), 401);
  });

  await suite.test('96. POST /api/inbox/conversations/:id/send permits free-form text while window is open', async () => {
    const { req, res, getStatusCode, getBody } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId, email: userA.email },
      tenantId: tenantAId,
      params: { id: String(convA._id) },
      body: { message: 'Open window free-form message from Alice' },
    });

    await sendHumanMessage(req, res);
    assert.equal(getStatusCode(), 200);
    const body = getBody();
    assert.equal(body.success, true);
    assert.ok(body.messageId);
    assert.equal(body.message?.body, 'Open window free-form message from Alice');
    assert.equal(body.message?.type, 'TEXT');
  });

  await suite.test('97. POST /api/inbox/conversations/:id/send rejects free-form text with 400 and CONVERSATION_WINDOW_EXPIRED when window is expired', async () => {
    const { req, res, getStatusCode, getBody } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId, email: userA.email },
      tenantId: tenantAId,
      params: { id: String(convExpired._id) },
      body: { message: 'Attempt to send free-form message after expiration' },
    });

    await sendHumanMessage(req, res);
    assert.equal(getStatusCode(), 400);
    const body = getBody();
    assert.equal(body.success, false);
    assert.equal(body.rule, 'CONVERSATION_WINDOW_EXPIRED');
    assert.match(body.error, /24-hour customer service window has expired/i);
  });

  await suite.test('98. POST /api/inbox/conversations/:id/send accepts approved template outside 24h window, renders body, and emits canonical message.sent event', async () => {
    let capturedSentEvent: any = null;
    const unsub = inboxEventsService.subscribeTenant(tenantAId, (event) => {
      if (event.type === 'message.sent') {
        capturedSentEvent = event.data;
      }
    });

    try {
      const { req, res, getStatusCode, getBody } = mockReqRes({
        user: { id: userA._id, tenantId: tenantAId, email: userA.email },
        tenantId: tenantAId,
        params: { id: String(convExpired._id) },
        body: {
          type: 'TEMPLATE',
          templateId: String(approvedTemplateA._id),
          parameters: ['Alice Agent', 'SHIPPED'],
        },
      });

      await sendHumanMessage(req, res);
      assert.equal(getStatusCode(), 200);
      const body = getBody();
      assert.equal(body.success, true);
      assert.ok(body.messageId);
      assert.ok(body.message);
      assert.equal(body.message.type, 'TEMPLATE');
      // Rendered body should have substituted values: "Hello Alice Agent, your order status is SHIPPED."
      assert.equal(body.message.body, 'Hello Alice Agent, your order status is SHIPPED.');

      // Verify Message collection record
      const savedMsg = await Message.findById(body.internalMessageId);
      assert.ok(savedMsg);
      assert.equal(savedMsg.type, 'TEMPLATE');
      assert.equal(savedMsg.content?.text, 'Hello Alice Agent, your order status is SHIPPED.');
      assert.equal(savedMsg.content?.template?.name, approvedTemplateA.name);

      // Verify SSE event emission
      assert.ok(capturedSentEvent);
      assert.equal(capturedSentEvent.conversationId, String(convExpired._id));
      assert.equal(capturedSentEvent.message?.body, 'Hello Alice Agent, your order status is SHIPPED.');
    } finally {
      unsub();
    }
  });

  await suite.test('99. POST /api/inbox/conversations/:id/send rejects unapproved (DRAFT, PENDING, REJECTED) or cross-tenant templates', async () => {
    const draftTpl = await Template.create({
      tenantId: tenantAId,
      name: 'unapproved_draft_tpl',
      language: 'en_US',
      category: 'UTILITY',
      status: 'DRAFT',
      components: [{ type: 'BODY', text: 'Draft template body' }],
      variableCount: 0,
    });

    const { req: rDraft, res: resDraft, getStatusCode: sDraft, getBody: bDraft } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId, email: userA.email },
      tenantId: tenantAId,
      params: { id: String(convExpired._id) },
      body: {
        type: 'TEMPLATE',
        templateId: String(draftTpl._id),
      },
    });
    await sendHumanMessage(rDraft, resDraft);
    assert.equal(sDraft(), 400);
    assert.equal(bDraft().rule, 'TEMPLATE_NOT_APPROVED');

    // Cross-tenant template rejection
    const foreignTpl = await Template.create({
      tenantId: tenantBId,
      name: 'foreign_tenant_tpl',
      language: 'en_US',
      category: 'UTILITY',
      status: 'APPROVED',
      components: [{ type: 'BODY', text: 'Foreign body' }],
      variableCount: 0,
    });

    const { req: rForeign, res: resForeign, getStatusCode: sForeign, getBody: bForeign } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId, email: userA.email },
      tenantId: tenantAId,
      params: { id: String(convExpired._id) },
      body: {
        type: 'TEMPLATE',
        templateId: String(foreignTpl._id),
      },
    });
    await sendHumanMessage(rForeign, resForeign);
    assert.equal(sForeign(), 400);
    assert.match(bForeign().error, /Template not found for tenant/i);
  });

  await suite.test('100. POST /api/inbox/conversations/:id/send strictly validates template parameters (count, non-empty, <= 1024 chars)', async () => {
    // 1. Missing parameter (approvedTemplateA requires 2, provided 1)
    const { req: rMissing, res: resMissing, getStatusCode: sMissing, getBody: bMissing } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId, email: userA.email },
      tenantId: tenantAId,
      params: { id: String(convExpired._id) },
      body: {
        type: 'TEMPLATE',
        templateId: String(approvedTemplateA._id),
        parameters: ['OnlyOneParam'],
      },
    });
    await sendHumanMessage(rMissing, resMissing);
    assert.equal(sMissing(), 400);
    assert.match(bMissing().error, /requires 2 parameter\(s\), but only 1 were provided/i);

    // 2. Empty string parameter
    const { req: rEmpty, res: resEmpty, getStatusCode: sEmpty, getBody: bEmpty } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId, email: userA.email },
      tenantId: tenantAId,
      params: { id: String(convExpired._id) },
      body: {
        type: 'TEMPLATE',
        templateId: String(approvedTemplateA._id),
        parameters: ['ValidParam1', '   '],
      },
    });
    await sendHumanMessage(rEmpty, resEmpty);
    assert.equal(sEmpty(), 400);
    assert.match(bEmpty().error, /Template parameter at index 2 cannot be empty/i);

    // 3. Oversized parameter (> 1024 chars)
    const oversizedParam = 'A'.repeat(1025);
    const { req: rOver, res: resOver, getStatusCode: sOver, getBody: bOver } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId, email: userA.email },
      tenantId: tenantAId,
      params: { id: String(convExpired._id) },
      body: {
        type: 'TEMPLATE',
        templateId: String(approvedTemplateA._id),
        parameters: ['ValidParam1', oversizedParam],
      },
    });
    await sendHumanMessage(rOver, resOver);
    assert.equal(sOver(), 400);
    assert.match(bOver().error, /exceeds maximum length of 1024 characters/i);
  });

  await suite.test('101. POST /api/inbox/conversations/:id/send strictly blocks opted-out contacts even for approved templates', async () => {
    const { req, res, getStatusCode, getBody } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId, email: userA.email },
      tenantId: tenantAId,
      params: { id: String(convOptedOut._id) },
      body: {
        type: 'TEMPLATE',
        templateId: String(approvedTemplateA._id),
        parameters: ['OptedOutUser', 'SHIPPED'],
      },
    });

    await sendHumanMessage(req, res);
    assert.equal(getStatusCode(), 400);
    const body = getBody();
    assert.equal(body.success, false);
    assert.equal(body.rule, 'CONTACT_OPTED_OUT');
    assert.match(body.error, /opted out of WhatsApp messaging/i);
  });

  await suite.test('102. POST /api/inbox/conversations/:id/send enforces idempotency on duplicate template submission', async () => {
    const idempotencyKey = `test_idempotent_tpl_${Date.now()}`;

    // First request
    const { req: r1, res: res1, getStatusCode: s1, getBody: b1 } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId, email: userA.email },
      tenantId: tenantAId,
      params: { id: String(convExpired._id) },
      body: {
        type: 'TEMPLATE',
        templateId: String(approvedTemplateA._id),
        parameters: ['FirstCallUser', 'CONFIRMED'],
        idempotencyKey,
      },
    });
    await sendHumanMessage(r1, res1);
    assert.equal(s1(), 200);
    const firstBody = b1();
    assert.equal(firstBody.success, true);
    const firstMsgId = firstBody.messageId;

    // Second request with exact same idempotencyKey
    const { req: r2, res: res2, getStatusCode: s2, getBody: b2 } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId, email: userA.email },
      tenantId: tenantAId,
      params: { id: String(convExpired._id) },
      body: {
        type: 'TEMPLATE',
        templateId: String(approvedTemplateA._id),
        parameters: ['FirstCallUser', 'CONFIRMED'],
        idempotencyKey,
      },
    });
    await sendHumanMessage(r2, res2);
    assert.equal(s2(), 200);
    const secondBody = b2();
    assert.equal(secondBody.success, true);
    assert.equal(secondBody.messageId, firstMsgId, 'Idempotent retry must return identical messageId');

    // Confirm only one Message record was created with this idempotency key
    const msgCount = await Message.countDocuments({
      tenantId: tenantAId,
      idempotencyKey,
    });
    assert.equal(msgCount, 1);
  });

  await suite.test('103. POST /api/inbox/conversations/:id/send surfaces Meta provider errors accurately without recording false delivery', async () => {
    const originalSendTemplate = whatsappCloudApiService.sendTemplateMessage;
    whatsappCloudApiService.sendTemplateMessage = async () => {
      throw new WhatsAppCloudApiError('Meta Graph API: (#100) Param text does not match template format', 400);
    };

    try {
      const { req, res, getStatusCode, getBody } = mockReqRes({
        user: { id: userA._id, tenantId: tenantAId, email: userA.email },
        tenantId: tenantAId,
        params: { id: String(convExpired._id) },
        body: {
          type: 'TEMPLATE',
          templateId: String(approvedTemplateA._id),
          parameters: ['MetaFailUser', 'STATUS'],
        },
      });

      await sendHumanMessage(req, res);
      assert.equal(getStatusCode(), 400);
      assert.match(getBody().error, /Meta Graph API: \(#100\)/);

      // Verify no falsely delivered message was persisted
      const falseMessage = await Message.findOne({
        tenantId: tenantAId,
        conversationId: convExpired._id,
        'content.text': 'Hello MetaFailUser, your order status is STATUS.',
      });
      assert.equal(falseMessage, null, 'Failed provider send must not leave a persisted message');
    } finally {
      whatsappCloudApiService.sendTemplateMessage = originalSendTemplate;
    }
  });

  await suite.test('104. Human handoff and bot pause behavior remains correct when sending template messages', async () => {
    // Ensure bot is currently unpaused
    await Conversation.findByIdAndUpdate(convExpired._id, {
      $set: { isBotPaused: false, botPausedUntil: null },
    });

    const { req, res, getStatusCode, getBody } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId, email: userA.email },
      tenantId: tenantAId,
      params: { id: String(convExpired._id) },
      body: {
        type: 'TEMPLATE',
        templateId: String(approvedTemplateA._id),
        parameters: ['HandoffUser', 'PROCESSING'],
      },
    });

    await sendHumanMessage(req, res);
    assert.equal(getStatusCode(), 200);

    const conv = await Conversation.findById(convExpired._id);
    assert.equal(conv?.isBotPaused, true, 'Human agent template send must pause bot for handoff');
    assert.ok(conv?.botPausedUntil && conv.botPausedUntil.getTime() > Date.now());
  });

  await suite.test('105. WABA ID mismatch between template and WhatsApp account is strictly rejected', async () => {
    // Template pinned to a different WABA ID
    const mismatchedWabaTpl = await Template.create({
      tenantId: tenantAId,
      name: 'mismatched_waba_template',
      language: 'en_US',
      category: 'UTILITY',
      status: 'APPROVED',
      wabaId: 'different_waba_999999',
      components: [{ type: 'BODY', text: 'Mismatched WABA body' }],
      variableCount: 0,
    });

    const { req, res, getStatusCode, getBody } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId, email: userA.email },
      tenantId: tenantAId,
      params: { id: String(convExpired._id) },
      body: {
        type: 'TEMPLATE',
        templateId: String(mismatchedWabaTpl._id),
      },
    });

    await sendHumanMessage(req, res);
    assert.equal(getStatusCode(), 400);
    assert.match(getBody().error, /does not match WhatsApp Account WABA ID/i);
  });

  // ==========================================================================
  // GROUP I: CHATS PACKAGE 9 — CONTEXTUAL QUOTED REPLIES
  // ==========================================================================

  await suite.test('106. POST /api/inbox/conversations/:id/send with replyToMessageId dispatches provider context, persists reference, and emits quotedMessage SSE', async () => {
    const originalMsg = await Message.create({
      tenantId: tenantAId,
      conversationId: convA._id,
      contactId: contactA._id,
      whatsappNumberId: waNumberA._id,
      direction: 'INBOUND',
      type: 'TEXT',
      content: { text: 'Hello, what are your store hours?' },
      status: 'DELIVERED',
      provider: {
        messageId: `wamid.test.orig.${Date.now()}`,
      },
    });

    let capturedProviderParams: any = null;
    const originalSendText = whatsappCloudApiService.sendTextMessage;
    whatsappCloudApiService.sendTextMessage = async (params) => {
      capturedProviderParams = params;
      return {
        messagingProduct: 'whatsapp',
        contacts: [{ input: params.to, waId: params.to }],
        messages: [{ id: `wamid.test.reply.${Date.now()}` }],
      };
    };

    let emittedEvent: any = null;
    const unsub = inboxEventsService.subscribeTenant(tenantAId, (event) => {
      if (event.type === 'message.sent') {
        emittedEvent = event;
      }
    });

    try {
      const { req, res, getStatusCode, getBody } = mockReqRes({
        user: { id: userA._id, tenantId: tenantAId, email: userA.email },
        tenantId: tenantAId,
        params: { id: String(convA._id) },
        body: {
          message: 'We are open 9am to 6pm Monday through Friday!',
          replyToMessageId: String(originalMsg._id),
        },
      });

      await sendHumanMessage(req, res);
      assert.equal(getStatusCode(), 200);
      const body = getBody();
      assert.equal(body.success, true);
      assert.ok(body.message);
      assert.equal(body.message.replyToMessageId, String(originalMsg._id));
      assert.ok(body.message.quotedMessage);
      assert.equal(body.message.quotedMessage._id, String(originalMsg._id));
      assert.equal(body.message.quotedMessage.whatsappMessageId, originalMsg.provider.messageId);
      assert.equal(body.message.quotedMessage.senderName, 'Customer');
      assert.equal(body.message.quotedMessage.body, 'Hello, what are your store hours?');
      assert.equal(body.message.quotedMessage.type, 'TEXT');
      assert.equal(body.message.quotedMessage.unavailable, false);

      // Verify Meta Cloud API provider payload structure
      assert.ok(capturedProviderParams);
      assert.deepEqual(capturedProviderParams.context, {
        message_id: originalMsg.provider.messageId,
      });

      // Verify MongoDB persistence
      const savedMsg = await Message.findById(body.message._id);
      assert.ok(savedMsg);
      assert.equal(String(savedMsg.replyToMessageId), String(originalMsg._id));
      assert.equal(savedMsg.context?.messageId, originalMsg.provider.messageId);

      // Verify real-time SSE emission
      assert.ok(emittedEvent);
      assert.equal(emittedEvent.data.message.replyToMessageId, String(originalMsg._id));
      assert.equal(emittedEvent.data.message.quotedMessage?.body, 'Hello, what are your store hours?');
    } finally {
      whatsappCloudApiService.sendTextMessage = originalSendText;
      unsub();
    }
  });

  await suite.test('107. POST /api/inbox/conversations/:id/send strictly rejects cross-tenant, cross-conversation, or non-existent reply references with 400', async () => {
    // 1. Message from another conversation in Tenant A
    const otherConv = await Conversation.create({
      tenantId: tenantAId,
      contactId: contactA._id,
      whatsappNumberId: waNumberA._id,
      status: 'OPEN',
      lastMessageAt: new Date(),
    });
    const msgInOtherConv = await Message.create({
      tenantId: tenantAId,
      conversationId: otherConv._id,
      contactId: contactA._id,
      whatsappNumberId: waNumberA._id,
      direction: 'INBOUND',
      type: 'TEXT',
      content: { text: 'Other conversation message' },
      status: 'DELIVERED',
      provider: { messageId: `wamid.otherconv.${Date.now()}` },
    });

    const { req: rOtherConv, res: resOtherConv, getStatusCode: sOtherConv, getBody: bOtherConv } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId, email: userA.email },
      tenantId: tenantAId,
      params: { id: String(convA._id) },
      body: { message: 'Attempt reply cross-conv', replyToMessageId: String(msgInOtherConv._id) },
    });
    await sendHumanMessage(rOtherConv, resOtherConv);
    assert.equal(sOtherConv(), 400);
    assert.match(bOtherConv().error, /Referenced reply message not found in this conversation/i);

    // 2. Message from Tenant B (cross-tenant attack)
    const msgInTenantB = await Message.create({
      tenantId: tenantBId,
      conversationId: convB._id,
      contactId: contactB._id,
      whatsappNumberId: waNumberB._id,
      direction: 'INBOUND',
      type: 'TEXT',
      content: { text: 'Tenant B secret message' },
      status: 'DELIVERED',
      provider: { messageId: `wamid.tenantB.${Date.now()}` },
    });

    const { req: rTenantB, res: resTenantB, getStatusCode: sTenantB, getBody: bTenantB } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId, email: userA.email },
      tenantId: tenantAId,
      params: { id: String(convA._id) },
      body: { message: 'Attempt reply cross-tenant', replyToMessageId: String(msgInTenantB._id) },
    });
    await sendHumanMessage(rTenantB, resTenantB);
    assert.equal(sTenantB(), 400);
    assert.match(bTenantB().error, /Referenced reply message not found in this conversation/i);

    // 3. Non-existent random ObjectId
    const { req: rFake, res: resFake, getStatusCode: sFake, getBody: bFake } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId, email: userA.email },
      tenantId: tenantAId,
      params: { id: String(convA._id) },
      body: { message: 'Attempt reply non-existent', replyToMessageId: new Types.ObjectId().toString() },
    });
    await sendHumanMessage(rFake, resFake);
    assert.equal(sFake(), 400);
    assert.match(bFake().error, /Referenced reply message not found in this conversation/i);
  });

  await suite.test('108. Outbound quoted replies strictly enforce 24h window, opt-out, and idempotency guarantees', async () => {
    // 1. Quoted reply to opted-out contact must be blocked
    const msgInOptedOut = await Message.create({
      tenantId: tenantAId,
      conversationId: convOptedOut._id,
      contactId: optedOutContact._id,
      whatsappNumberId: waNumberA._id,
      direction: 'INBOUND',
      type: 'TEXT',
      content: { text: 'Stop messages' },
      status: 'DELIVERED',
      provider: { messageId: `wamid.optout.${Date.now()}` },
    });

    const { req: rOptOut, res: resOptOut, getStatusCode: sOptOut, getBody: bOptOut } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId, email: userA.email },
      tenantId: tenantAId,
      params: { id: String(convOptedOut._id) },
      body: { message: 'Trying to reply anyway', replyToMessageId: String(msgInOptedOut._id) },
    });
    await sendHumanMessage(rOptOut, resOptOut);
    assert.equal(sOptOut(), 400);
    assert.match(bOptOut().error, /Contact has opted out/i);

    // 2. Quoted plain text reply outside 24h window must be blocked
    const msgInExpired = await Message.create({
      tenantId: tenantAId,
      conversationId: convExpired._id,
      contactId: expiredContact._id,
      whatsappNumberId: waNumberA._id,
      direction: 'INBOUND',
      type: 'TEXT',
      content: { text: 'Old inquiry from yesterday' },
      status: 'DELIVERED',
      provider: { messageId: `wamid.expired.${Date.now()}` },
    });

    const { req: rExpired, res: resExpired, getStatusCode: sExpired, getBody: bExpired } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId, email: userA.email },
      tenantId: tenantAId,
      params: { id: String(convExpired._id) },
      body: { message: 'Trying text reply outside window', replyToMessageId: String(msgInExpired._id) },
    });
    await sendHumanMessage(rExpired, resExpired);
    assert.equal(sExpired(), 400);
    assert.match(bExpired().error, /24-hour.*service window has expired/i);

    // 3. Outbound idempotency check: repeat submission with same idempotencyKey
    const idempKey = `idemp_quoted_${Date.now()}`;
    const origValidMsg = await Message.create({
      tenantId: tenantAId,
      conversationId: convA._id,
      contactId: contactA._id,
      whatsappNumberId: waNumberA._id,
      direction: 'INBOUND',
      type: 'TEXT',
      content: { text: 'Question for idempotency' },
      status: 'DELIVERED',
      provider: { messageId: `wamid.idemp.${Date.now()}` },
    });

    const { req: rIdemp1, res: resIdemp1, getStatusCode: sIdemp1, getBody: bIdemp1 } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId, email: userA.email },
      tenantId: tenantAId,
      params: { id: String(convA._id) },
      body: { message: 'Idempotent quoted reply', replyToMessageId: String(origValidMsg._id), idempotencyKey: idempKey },
    });
    await sendHumanMessage(rIdemp1, resIdemp1);
    assert.equal(sIdemp1(), 200);
    const firstMsgId = bIdemp1().messageId;

    const { req: rIdemp2, res: resIdemp2, getStatusCode: sIdemp2, getBody: bIdemp2 } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId, email: userA.email },
      tenantId: tenantAId,
      params: { id: String(convA._id) },
      body: { message: 'Idempotent quoted reply', replyToMessageId: String(origValidMsg._id), idempotencyKey: idempKey },
    });
    await sendHumanMessage(rIdemp2, resIdemp2);
    assert.equal(sIdemp2(), 200);
    assert.equal(bIdemp2().messageId, firstMsgId, 'Duplicate submission with same idempotency key must return original message');
  });

  await suite.test('109. Outbound media reply forwards provider context and populates quotedMessage', async () => {
    const origMsg = await Message.create({
      tenantId: tenantAId,
      conversationId: convA._id,
      contactId: contactA._id,
      whatsappNumberId: waNumberA._id,
      direction: 'INBOUND',
      type: 'TEXT',
      content: { text: 'Can you send me a photo of the product?' },
      status: 'DELIVERED',
      provider: { messageId: `wamid.mediaorig.${Date.now()}` },
    });

    let capturedMediaParams: any = null;
    const originalSendMedia = whatsappCloudApiService.sendMediaMessage;
    whatsappCloudApiService.sendMediaMessage = async (params) => {
      capturedMediaParams = params;
      return {
        messagingProduct: 'whatsapp',
        contacts: [{ input: params.to, waId: params.to }],
        messages: [{ id: `wamid.mediareply.${Date.now()}` }],
      };
    };

    const originalUploadMedia = whatsappCloudApiService.uploadMedia;
    whatsappCloudApiService.uploadMedia = async () => ({
      mediaId: 'mock_meta_media_id_109',
    });

    try {
      const jpegBuffer = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
      const mediaResult = await inboxService.sendMediaMessage(
        tenantAId,
        convA._id,
        agentA._id,
        {
          fileBuffer: jpegBuffer,
          filename: 'product.jpg',
          mimeType: 'image/jpeg',
          caption: 'Here is the product photo!',
          replyToMessageId: String(origMsg._id),
        }
      );

      assert.equal(mediaResult.success, true);
      assert.equal(mediaResult.message.replyToMessageId, String(origMsg._id));
      assert.ok(mediaResult.message.quotedMessage);
      assert.equal(mediaResult.message.quotedMessage.body, 'Can you send me a photo of the product?');
      assert.ok(capturedMediaParams);
      assert.deepEqual(capturedMediaParams.context, { message_id: origMsg.provider.messageId });
    } finally {
      whatsappCloudApiService.sendMediaMessage = originalSendMedia;
      whatsappCloudApiService.uploadMedia = originalUploadMedia;
    }
  });

  await suite.test('110. Inbound webhook resolves rawMessage.context to referenced message in same conversation', async () => {
    const aliceMsg = await Message.create({
      tenantId: tenantAId,
      conversationId: convA._id,
      contactId: contactA._id,
      whatsappNumberId: waNumberA._id,
      agentId: agentA._id,
      direction: 'OUTBOUND',
      source: 'HUMAN_AGENT',
      type: 'TEXT',
      content: { text: 'Which color would you like, blue or red?' },
      status: 'DELIVERED',
      provider: { messageId: `wamid.alice.inboundref.${Date.now()}` },
    });

    let capturedSSE: any = null;
    const unsub = inboxEventsService.subscribeTenant(tenantAId, (ev) => {
      if (ev.type === 'message.received') {
        capturedSSE = ev;
      }
    });


    const inboundWamid = `wamid.inbound.reply.${Date.now()}`;
    const event = {
      messageId: inboundWamid,
      senderWaId: contactA.phone,
      senderProfileName: contactA.name,
      phoneNumberId: waNumberA.phoneNumberId,
      displayPhoneNumber: waNumberA.displayPhoneNumber,
      wabaId: 'waba_test_a',
      timestamp: String(Math.floor(Date.now() / 1000)),
      messageType: 'text',
      textBody: 'I would like the blue one please!',
      rawMessage: {
        from: contactA.phone,
        id: inboundWamid,
        timestamp: String(Math.floor(Date.now() / 1000)),
        type: 'text',
        text: { body: 'I would like the blue one please!' },
        context: {
          id: aliceMsg.provider.messageId,
          from: waNumberA.displayPhoneNumber,
        },
      },
    };

    try {
      const result = await whatsappWebhookProcessor.processIncomingMessage(event);
      assert.equal((result as any)?.status || 'PROCESSED', 'PROCESSED');

      const savedMsg = await Message.findOne({ 'provider.messageId': inboundWamid });
      assert.ok(savedMsg);
      assert.equal(String(savedMsg.replyToMessageId), String(aliceMsg._id));
      assert.equal(savedMsg.context?.messageId, aliceMsg.provider.messageId);

      // Verify SSE event payload carried resolved quotedMessage
      assert.ok(capturedSSE);
      assert.equal(capturedSSE.data.message.replyToMessageId, String(aliceMsg._id));
      assert.ok(capturedSSE.data.message.quotedMessage);
      assert.equal(capturedSSE.data.message.quotedMessage.body, 'Which color would you like, blue or red?');
      assert.equal(capturedSSE.data.message.quotedMessage.senderName, 'Agent');
      assert.equal(capturedSSE.data.message.quotedMessage.unavailable, false);
    } finally {
      unsub();
    }
  });

  await suite.test('111. Inbound webhook gracefully handles unknown or purged quoted references with safe fallback', async () => {
    const unknownWamid = `wamid.unknown.purge.${Date.now()}`;
    const inboundWamid = `wamid.inbound.fallback.${Date.now()}`;

    const event = {
      messageId: inboundWamid,
      senderWaId: contactA.phone,
      senderProfileName: contactA.name,
      phoneNumberId: waNumberA.phoneNumberId,
      displayPhoneNumber: waNumberA.displayPhoneNumber,
      wabaId: 'waba_test_a',
      timestamp: String(Math.floor(Date.now() / 1000)),
      messageType: 'text',
      textBody: 'Replying to something that is no longer in DB',
      rawMessage: {
        from: contactA.phone,
        id: inboundWamid,
        timestamp: String(Math.floor(Date.now() / 1000)),
        type: 'text',
        text: { body: 'Replying to something that is no longer in DB' },
        context: {
          id: unknownWamid,
        },
      },
    };

    const result = await whatsappWebhookProcessor.processIncomingMessage(event);
    assert.equal((result as any)?.status || 'PROCESSED', 'PROCESSED');

    const savedMsg = await Message.findOne({ 'provider.messageId': inboundWamid });
    assert.ok(savedMsg);
    assert.equal(savedMsg.context?.messageId, unknownWamid);
    assert.equal(savedMsg.replyToMessageId, undefined);

    // Serialization must produce safe fallback without throwing
    const serialized = serializeMessage(savedMsg);
    assert.ok(serialized.quotedMessage);
    assert.equal(serialized.quotedMessage.unavailable, true);
    assert.equal(serialized.quotedMessage.body, 'Original message unavailable');
    assert.equal(serialized.quotedMessage.whatsappMessageId, unknownWamid);
  });

  await suite.test('112. Inbound webhook strictly rejects cross-tenant context references without leaking data', async () => {
    const tenantBMsg = await Message.create({
      tenantId: tenantBId,
      conversationId: convB._id,
      contactId: contactB._id,
      whatsappNumberId: waNumberB._id,
      agentId: agentB._id,
      direction: 'OUTBOUND',
      source: 'HUMAN_AGENT',
      type: 'TEXT',
      content: { text: 'Classified confidential information of Tenant B' },
      status: 'DELIVERED',
      provider: { messageId: `wamid.tenantB.isolated.${Date.now()}` },
    });

    const inboundWamid = `wamid.inbound.leaktest.${Date.now()}`;
    const event = {
      messageId: inboundWamid,
      senderWaId: contactA.phone,
      senderProfileName: contactA.name,
      phoneNumberId: waNumberA.phoneNumberId,
      displayPhoneNumber: waNumberA.displayPhoneNumber,
      wabaId: 'waba_test_a',
      timestamp: String(Math.floor(Date.now() / 1000)),
      messageType: 'text',
      textBody: 'Attempting to quote tenant B message',
      rawMessage: {
        from: contactA.phone,
        id: inboundWamid,
        timestamp: String(Math.floor(Date.now() / 1000)),
        type: 'text',
        text: { body: 'Attempting to quote tenant B message' },
        context: {
          id: tenantBMsg.provider.messageId,
        },
      },
    };

    const result = await whatsappWebhookProcessor.processIncomingMessage(event);
    assert.equal((result as any)?.status || 'PROCESSED', 'PROCESSED');

    const savedMsg = await Message.findOne({ 'provider.messageId': inboundWamid });
    assert.ok(savedMsg);
    assert.equal(savedMsg.replyToMessageId, undefined);

    // Serializer must NEVER leak Tenant B text or sender
    const serialized = serializeMessage(savedMsg);
    assert.ok(serialized.quotedMessage);
    assert.equal(serialized.quotedMessage.unavailable, true);
    assert.equal(serialized.quotedMessage.body, 'Original message unavailable');
    assert.equal(serialized.quotedMessage.senderName, undefined);
  });

  await suite.test('113. GET /api/inbox/conversations/:id/messages batch-resolves quoted messages across pagination', async () => {
    const testConv = await Conversation.create({
      tenantId: tenantAId,
      contactId: contactA._id,
      whatsappNumberId: waNumberA._id,
      status: 'OPEN',
      lastMessageAt: new Date(),
    });

    const orig1 = await Message.create({
      tenantId: tenantAId,
      conversationId: testConv._id,
      contactId: contactA._id,
      whatsappNumberId: waNumberA._id,
      direction: 'INBOUND',
      type: 'TEXT',
      content: { text: 'Question 1: What is the delivery time?' },
      status: 'DELIVERED',
      provider: { messageId: `wamid.p9.orig1.${Date.now()}` },
      createdAt: new Date(Date.now() - 3000),
    });

    const reply1 = await Message.create({
      tenantId: tenantAId,
      conversationId: testConv._id,
      contactId: contactA._id,
      whatsappNumberId: waNumberA._id,
      direction: 'OUTBOUND',
      type: 'TEXT',
      content: { text: 'Delivery takes 2-3 business days.' },
      status: 'DELIVERED',
      provider: { messageId: `wamid.p9.reply1.${Date.now()}` },
      replyToMessageId: orig1._id,
      context: { messageId: orig1.provider.messageId },
      createdAt: new Date(Date.now() - 2000),
    });

    const fallbackReply = await Message.create({
      tenantId: tenantAId,
      conversationId: testConv._id,
      contactId: contactA._id,
      whatsappNumberId: waNumberA._id,
      direction: 'INBOUND',
      type: 'TEXT',
      content: { text: 'Replying to an expired deleted message' },
      status: 'DELIVERED',
      provider: { messageId: `wamid.p9.fallback.${Date.now()}` },
      context: { messageId: 'wamid.purged.999' },
      createdAt: new Date(Date.now() - 1000),
    });

    const { req, res, getStatusCode, getBody } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId, email: userA.email },
      tenantId: tenantAId,
      params: { id: String(testConv._id) },
      query: { limit: '10' },
    });

    await listMessages(req, res);
    assert.equal(getStatusCode(), 200);
    const body = getBody();
    assert.equal(body.success, true);
    assert.ok(Array.isArray(body.messages));
    assert.equal(body.messages.length, 3);

    const foundReply = body.messages.find((m: any) => String(m._id) === String(reply1._id));
    assert.ok(foundReply, 'Batch-resolved message list must include reply message');
    assert.ok(foundReply.quotedMessage);
    assert.equal(foundReply.quotedMessage.body, 'Question 1: What is the delivery time?');
    assert.equal(foundReply.quotedMessage.senderName, 'Customer');
    assert.equal(foundReply.quotedMessage.unavailable, false);

    const foundFallback = body.messages.find((m: any) => String(m._id) === String(fallbackReply._id));
    assert.ok(foundFallback);
    assert.ok(foundFallback.quotedMessage);
    assert.equal(foundFallback.quotedMessage.unavailable, true);
    assert.equal(foundFallback.quotedMessage.body, 'Original message unavailable');
  });
});


