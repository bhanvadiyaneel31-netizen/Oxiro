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
} from '../src/models';

import { inboxService } from '../src/services/inbox/inbox.service';
import { inboxEventsService, InboxEventPayload } from '../src/services/inbox/inboxEvents.service';
import { markRead, markUnread, listConversations } from '../src/controllers/inbox.controller';
import { requireRole } from '../src/middleware/auth.middleware';

function mockReqRes(options: {
  user?: any;
  tenantId?: Types.ObjectId | string;
  params?: Record<string, string>;
  query?: Record<string, any>;
  body?: Record<string, any>;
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
    headers: options.headers || {},
  };

  const res: any = {
    status(code: number) {
      statusCode = code;
      return this;
    },
    json(data: any) {
      responseBody = data;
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

test('▶ Chats Package 11: Manual Mark-as-Unread & Read-State Reliability Suite', async (suite) => {
  let mongod: MongoMemoryServer;
  let tenantAId: Types.ObjectId;
  let tenantBId: Types.ObjectId;
  let userA: any;
  let contactA: any;
  let waAccountA: any;
  let waNumberA: any;
  let convA: any;
  let convB: any;

  suite.before(async () => {
    mongod = await MongoMemoryServer.create({
      instance: { launchTimeout: 60000 },
    });
    await mongoose.connect(mongod.getUri());

    tenantAId = new Types.ObjectId();
    tenantBId = new Types.ObjectId();

    await Tenant.create({ _id: tenantAId, name: 'Tenant A', slug: 'tenant-a', status: 'ACTIVE' });
    await Tenant.create({ _id: tenantBId, name: 'Tenant B', slug: 'tenant-b', status: 'ACTIVE' });

    userA = await User.create({
      _id: new Types.ObjectId(),
      tenantId: tenantAId,
      email: 'agentA@tenanta.com',
      displayName: 'Agent A',
      role: 'AGENT',
    });

    waAccountA = await WhatsAppAccount.create({
      tenantId: tenantAId,
      wabaId: `waba_${Date.now()}`,
      status: 'CONNECTED',
    });

    waNumberA = await WhatsAppNumber.create({
      tenantId: tenantAId,
      whatsappAccountId: waAccountA._id,
      phoneNumberId: `pn_${Date.now()}`,
      displayPhoneNumber: '+15550001111',
      status: 'ACTIVE',
    });

    contactA = await Contact.create({
      tenantId: tenantAId,
      phone: '15550002222',
      name: 'Customer A',
    });

    convA = await Conversation.create({
      tenantId: tenantAId,
      contactId: contactA._id,
      whatsappNumberId: waNumberA._id,
      status: 'OPEN',
      assignmentStatus: 'UNASSIGNED',
      unreadCount: 0,
      isMarkedUnread: false,
    });

    const contactB = await Contact.create({
      tenantId: tenantBId,
      phone: '15550003333',
      name: 'Customer B',
    });

    const waAccountB = await WhatsAppAccount.create({
      tenantId: tenantBId,
      wabaId: `waba_b_${Date.now()}`,
      status: 'CONNECTED',
    });

    const waNumberB = await WhatsAppNumber.create({
      tenantId: tenantBId,
      whatsappAccountId: waAccountB._id,
      phoneNumberId: `pn_b_${Date.now()}`,
      displayPhoneNumber: '+15550004444',
      status: 'ACTIVE',
    });

    convB = await Conversation.create({
      tenantId: tenantBId,
      contactId: contactB._id,
      whatsappNumberId: waNumberB._id,
      status: 'OPEN',
      assignmentStatus: 'UNASSIGNED',
      unreadCount: 0,
      isMarkedUnread: false,
    });
  });

  suite.after(async () => {
    await mongoose.disconnect();
    if (mongod) {
      await mongod.stop();
    }
  });

  // 1. Authorized actor can mark a tenant-owned conversation unread
  await suite.test('1. Authorized actor can mark a tenant-owned conversation unread', async () => {
    const { req, res, getStatusCode, getBody } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      params: { id: String(convA._id) },
    });

    await markUnread(req, res);
    assert.equal(getStatusCode(), 200);
    assert.equal(getBody().success, true);
    assert.equal(getBody().conversation.isMarkedUnread, true);
    assert.ok(getBody().conversation.markedUnreadAt);
  });

  // 2. The resulting state is persisted and returned correctly
  await suite.test('2. The resulting state is persisted and returned correctly in MongoDB', async () => {
    const fresh = await Conversation.findById(convA._id);
    assert.ok(fresh);
    assert.equal(fresh.isMarkedUnread, true);
    assert.ok(fresh.markedUnreadAt instanceof Date);
  });

  // 3. Repeating the same operation is safe and idempotent
  await suite.test('3. Repeating mark-as-unread operation is safe and idempotent', async () => {
    const { req: r1, res: s1, getStatusCode: c1, getBody: b1 } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      params: { id: String(convA._id) },
    });
    await markUnread(r1, s1);
    assert.equal(c1(), 200);
    assert.equal(b1().success, true);
    assert.equal(b1().conversation.isMarkedUnread, true);

    const { req: r2, res: s2, getStatusCode: c2, getBody: b2 } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      params: { id: String(convA._id) },
    });
    await markUnread(r2, s2);
    assert.equal(c2(), 200);
    assert.equal(b2().success, true);
    assert.equal(b2().conversation.isMarkedUnread, true);

    // Unread count must still not be corrupted or doubled
    const conv = await Conversation.findById(convA._id);
    assert.equal(conv?.unreadCount, 0);
  });

  // 4. An unauthorized actor cannot perform the operation
  await suite.test('4. An unauthorized actor without verified tenantId cannot perform the operation', async () => {
    const { req, res, getStatusCode, getBody } = mockReqRes({
      user: undefined,
      tenantId: undefined, // Missing auth context
      params: { id: String(convA._id) },
    });

    await markUnread(req, res);
    assert.equal(getStatusCode(), 400);
    assert.equal(getBody().success, false);
    assert.match(getBody().error, /Authentication required/);
  });

  // 5. A conversation belonging to another tenant cannot be accessed or modified
  await suite.test('5. Strict tenant isolation: Tenant A cannot mark Tenant B conversation as unread', async () => {
    const { req, res, getStatusCode, getBody } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      params: { id: String(convB._id) }, // Conv B belongs to Tenant B
    });

    await markUnread(req, res);
    assert.equal(getStatusCode(), 400);
    assert.equal(getBody().success, false);
    assert.match(getBody().error, /Conversation not found for tenant/);

    // Verify Tenant B conversation was NOT mutated
    const freshB = await Conversation.findById(convB._id);
    assert.equal(freshB?.isMarkedUnread, false);
    assert.equal(freshB?.markedUnreadAt, null);
  });

  // 6. Missing or invalid conversation IDs return appropriate error without mutation
  await suite.test('6. Missing or invalid conversation IDs return 400 without database mutation', async () => {
    const { req: rInvalid, res: sInvalid, getStatusCode: cInvalid, getBody: bInvalid } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      params: { id: 'invalid-non-object-id' },
    });

    await markUnread(rInvalid, sInvalid);
    assert.equal(cInvalid(), 400);
    assert.equal(bInvalid().success, false);
    assert.equal(bInvalid().error, 'Invalid conversation identifier');

    // Missing/non-existent valid ObjectId
    const nonExistentId = new Types.ObjectId();
    const { req: rMissing, res: sMissing, getStatusCode: cMissing, getBody: bMissing } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      params: { id: String(nonExistentId) },
    });

    await markUnread(rMissing, sMissing);
    assert.equal(cMissing(), 400);
    assert.equal(bMissing().success, false);
    assert.match(bMissing().error, /Conversation not found for tenant/);
  });

  // 7. Manual unread state does not fabricate or corrupt message counts
  await suite.test('7. Manual unread state does not fabricate or corrupt message counts or insert fake messages', async () => {
    const messageCountBefore = await Message.countDocuments({ conversationId: convA._id });

    // Mark unread again
    await inboxService.markConversationUnread(tenantAId, convA._id);

    const messageCountAfter = await Message.countDocuments({ conversationId: convA._id });
    assert.equal(messageCountAfter, messageCountBefore, 'Message count must not increase');

    const conv = await Conversation.findById(convA._id);
    assert.equal(conv?.unreadCount, 0, 'unreadCount must remain 0 when no unread inbound messages exist');
    assert.equal(conv?.isMarkedUnread, true);
  });

  // 8. A subsequent legitimate read transition behaves correctly
  await suite.test('8. A subsequent legitimate read transition clears manual unread state and resets unread count', async () => {
    const { req, res, getStatusCode, getBody } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId },
      tenantId: tenantAId,
      params: { id: String(convA._id) },
    });

    await markRead(req, res);
    assert.equal(getStatusCode(), 200);
    assert.equal(getBody().success, true);
    assert.equal(getBody().conversation.isMarkedUnread, false);
    assert.equal(getBody().conversation.unreadCount, 0);

    const fresh = await Conversation.findById(convA._id);
    assert.equal(fresh?.isMarkedUnread, false);
    assert.equal(fresh?.markedUnreadAt, null);
    assert.ok(fresh?.lastReadAt);
  });

  // 9. A new inbound message updates unread state correctly
  await suite.test('9. A new inbound message updates unread state correctly on an existing conversation', async () => {
    // Start with conversation marked unread
    await inboxService.markConversationUnread(tenantAId, convA._id);
    const beforeConv = await Conversation.findById(convA._id);
    assert.equal(beforeConv?.isMarkedUnread, true);

    // Simulate inbound message arriving
    const messageId = `wamid.test_inbound_${Date.now()}`;
    await Message.create({
      tenantId: tenantAId,
      conversationId: convA._id,
      contactId: contactA._id,
      whatsappNumberId: waNumberA._id,
      direction: 'INBOUND',
      type: 'TEXT',
      content: { text: 'New inbound customer message' },
      provider: { messageId, status: 'received', timestamp: new Date() },
    });

    // Inbound webhook processing updates conversation
    await Conversation.findByIdAndUpdate(convA._id, {
      $inc: { unreadCount: 1 },
      $set: { lastMessageAt: new Date() },
      $push: { unreadInboundMessageIds: messageId },
    });

    const updated = await Conversation.findById(convA._id);
    assert.equal(updated?.unreadCount, 1);

    // Legitimate read action clears both genuine unread count and manual unread marker
    await inboxService.markConversationRead(tenantAId, convA._id);
    const afterRead = await Conversation.findById(convA._id);
    assert.equal(afterRead?.unreadCount, 0);
    assert.equal(afterRead?.isMarkedUnread, false);
  });

  // 10. SSE emits the appropriate tenant-scoped event only after successful persistence
  await suite.test('10. SSE emits tenant-scoped conversation.updated event after successful persistence', async () => {
    let capturedEvent: InboxEventPayload | null = null;
    const unsubscribe = inboxEventsService.subscribeTenant(tenantAId, (event) => {
      if (event.type === 'conversation.updated') {
        capturedEvent = event;
      }
    });

    try {
      await inboxService.markConversationUnread(tenantAId, convA._id);

      assert.ok(capturedEvent, 'Expected conversation.updated event to be emitted');
      assert.equal(capturedEvent.tenantId, String(tenantAId));
      assert.equal(capturedEvent.type, 'conversation.updated');
      assert.equal(capturedEvent.data.conversationId, String(convA._id));
      assert.equal(capturedEvent.data.isMarkedUnread, true);
      assert.ok(capturedEvent.data.markedUnreadAt);

      // Verify that Tenant B did NOT receive Tenant A's event
      let tenantBEvent: any = null;
      const unsubB = inboxEventsService.subscribeTenant(tenantBId, (event) => {
        tenantBEvent = event;
      });
      await inboxService.markConversationUnread(tenantAId, convA._id);
      assert.equal(tenantBEvent, null, 'Tenant B must not receive Tenant A realtime events');
      unsubB();
    } finally {
      unsubscribe();
    }
  });

  // 11. unreadOnly filter includes conversations with isMarkedUnread: true
  await suite.test('11. listConversations with unreadOnly: true includes manually marked unread conversations', async () => {
    // convA is currently marked unread
    await inboxService.markConversationUnread(tenantAId, convA._id);

    const { conversations: unreadList } = await inboxService.listConversations(tenantAId, {
      unreadOnly: true,
    });

    const foundA = unreadList.some((c) => String(c._id) === String(convA._id));
    assert.ok(foundA, 'Manually unread conversation must be returned when unreadOnly is true');

    // Mark read and verify it disappears from unreadOnly filter
    await inboxService.markConversationRead(tenantAId, convA._id);
    const { conversations: afterReadList } = await inboxService.listConversations(tenantAId, {
      unreadOnly: true,
    });
    const foundAfterRead = afterReadList.some((c) => String(c._id) === String(convA._id));
    assert.equal(foundAfterRead, false, 'Read conversation must not appear in unreadOnly filter');
  });

  // 12. Operational Status remains independent of manual unread state (NEEDS_REPLY vs WAITING)
  await suite.test('12. Operational Status remains independent of manual unread state (NEEDS_REPLY vs WAITING)', async () => {
    // Create a conversation that has genuinely replied, unreadCount: 0, status: 'OPEN' -> WAITING
    const convWaiting = await Conversation.create({
      tenantId: tenantAId,
      contactId: contactA._id,
      whatsappNumberId: waNumberA._id,
      status: 'OPEN',
      assignmentStatus: 'UNASSIGNED',
      unreadCount: 0,
      isMarkedUnread: false,
    });

    // Before marking unread:
    // WAITING includes convWaiting
    const { conversations: waitingBefore } = await inboxService.listConversations(tenantAId, {
      operationalStatus: 'WAITING',
    });
    assert.ok(waitingBefore.some((c) => String(c._id) === String(convWaiting._id)));

    // NEEDS_REPLY does NOT include convWaiting
    const { conversations: needsReplyBefore } = await inboxService.listConversations(tenantAId, {
      operationalStatus: 'NEEDS_REPLY',
    });
    assert.ok(!needsReplyBefore.some((c) => String(c._id) === String(convWaiting._id)));

    // unreadOnly does NOT include convWaiting
    const { conversations: unreadOnlyBefore } = await inboxService.listConversations(tenantAId, {
      unreadOnly: true,
    });
    assert.ok(!unreadOnlyBefore.some((c) => String(c._id) === String(convWaiting._id)));

    // Now, agent marks convWaiting as manually unread
    await inboxService.markConversationUnread(tenantAId, convWaiting._id);

    // Verify properties on document:
    const freshWaiting = await Conversation.findById(convWaiting._id);
    assert.equal(freshWaiting?.unreadCount, 0, 'Genuine unreadCount must remain 0 and not be fabricated');
    assert.equal(freshWaiting?.status, 'OPEN', 'Status remains OPEN');
    assert.equal(freshWaiting?.isMarkedUnread, true, 'isMarkedUnread is true');

    // Operational Status must remain independent:
    // 1. WAITING still includes convWaiting!
    const { conversations: waitingAfter } = await inboxService.listConversations(tenantAId, {
      operationalStatus: 'WAITING',
    });
    assert.ok(
      waitingAfter.some((c) => String(c._id) === String(convWaiting._id)),
      'Manually unread conversation must still be classified as WAITING on customer'
    );

    // 2. NEEDS_REPLY does NOT include convWaiting!
    const { conversations: needsReplyAfter } = await inboxService.listConversations(tenantAId, {
      operationalStatus: 'NEEDS_REPLY',
    });
    assert.ok(
      !needsReplyAfter.some((c) => String(c._id) === String(convWaiting._id)),
      'Manual unread must not alter operational status to NEEDS_REPLY'
    );

    // 3. unreadOnly: true DOES include convWaiting!
    const { conversations: unreadOnlyAfter } = await inboxService.listConversations(tenantAId, {
      unreadOnly: true,
    });
    assert.ok(
      unreadOnlyAfter.some((c) => String(c._id) === String(convWaiting._id)),
      'unreadOnly filter must include manually unread conversations'
    );

    // 4. Genuine inbound unread conversation is correctly classified as NEEDS_REPLY
    const convNeedsReply = await Conversation.create({
      tenantId: tenantAId,
      contactId: contactA._id,
      whatsappNumberId: waNumberA._id,
      status: 'OPEN',
      assignmentStatus: 'UNASSIGNED',
      unreadCount: 3,
      isMarkedUnread: false,
    });

    const { conversations: needsReplyWithInbound } = await inboxService.listConversations(tenantAId, {
      operationalStatus: 'NEEDS_REPLY',
    });
    assert.ok(
      needsReplyWithInbound.some((c) => String(c._id) === String(convNeedsReply._id)),
      'Conversation with unreadCount > 0 must be included in NEEDS_REPLY'
    );

    const { conversations: waitingWithInbound } = await inboxService.listConversations(tenantAId, {
      operationalStatus: 'WAITING',
    });
    assert.ok(
      !waitingWithInbound.some((c) => String(c._id) === String(convNeedsReply._id)),
      'Conversation with unreadCount > 0 must NOT be included in WAITING'
    );

    // Cleanup
    await Conversation.deleteMany({ _id: { $in: [convWaiting._id, convNeedsReply._id] } });
  });

  // 13. Real RBAC: Unauthenticated requests are denied without state mutation or SSE event
  await suite.test('13. Real RBAC: Unauthenticated requests are denied without state mutation or SSE event', async () => {
    let eventFired = false;
    const unsub = inboxEventsService.subscribeTenant(tenantAId, () => {
      eventFired = true;
    });

    const testConv = await Conversation.create({
      tenantId: tenantAId,
      contactId: contactA._id,
      whatsappNumberId: waNumberA._id,
      status: 'OPEN',
      unreadCount: 0,
      isMarkedUnread: false,
    });

    try {
      const { req, res, getStatusCode, getBody } = mockReqRes({
        user: undefined,
        tenantId: undefined, // Missing authentication
        params: { id: String(testConv._id) },
      });

      await markUnread(req, res);
      assert.equal(getStatusCode(), 400);
      assert.equal(getBody().success, false);
      assert.match(getBody().error, /Authentication required/);

      // Verify no mutation
      const fresh = await Conversation.findById(testConv._id);
      assert.equal(fresh?.isMarkedUnread, false);
      assert.equal(fresh?.markedUnreadAt, null);

      // Verify no SSE event emitted
      assert.equal(eventFired, false, 'No SSE event should be emitted on unauthenticated failure');
    } finally {
      unsub();
      await Conversation.deleteOne({ _id: testConv._id });
    }
  });

  // 14. Real RBAC: Authenticated actor lacking permission is denied (403 Forbidden)
  await suite.test('14. Real RBAC: Authenticated actor lacking permission is denied (403 Forbidden)', async () => {
    let eventFired = false;
    const unsub = inboxEventsService.subscribeTenant(tenantAId, () => {
      eventFired = true;
    });

    const testConv = await Conversation.create({
      tenantId: tenantAId,
      contactId: contactA._id,
      whatsappNumberId: waNumberA._id,
      status: 'OPEN',
      unreadCount: 0,
      isMarkedUnread: false,
    });

    try {
      // User with unauthorized role 'VIEWER' (not in ['ADMIN', 'AGENT'])
      const { req, res, getStatusCode, getBody } = mockReqRes({
        user: { id: new Types.ObjectId(), tenantId: tenantAId, role: 'VIEWER' },
        tenantId: tenantAId,
        params: { id: String(testConv._id) },
      });

      await markUnread(req, res);
      assert.equal(getStatusCode(), 403);
      assert.equal(getBody().success, false);
      assert.match(getBody().error, /Forbidden: Action requires one of the following roles: ADMIN, AGENT/);

      // Verify no mutation
      const fresh = await Conversation.findById(testConv._id);
      assert.equal(fresh?.isMarkedUnread, false);
      assert.equal(fresh?.markedUnreadAt, null);

      // Verify no SSE event emitted
      assert.equal(eventFired, false, 'No SSE event should be emitted on 403 Forbidden');
    } finally {
      unsub();
      await Conversation.deleteOne({ _id: testConv._id });
    }
  });

  // 15. Real RBAC: Authorized actors (ADMIN and AGENT) can perform the operation according to RBAC policy
  await suite.test('15. Real RBAC: Authorized actors (ADMIN and AGENT) can perform the operation according to RBAC policy', async () => {
    const testConv = await Conversation.create({
      tenantId: tenantAId,
      contactId: contactA._id,
      whatsappNumberId: waNumberA._id,
      status: 'OPEN',
      unreadCount: 0,
      isMarkedUnread: false,
    });

    try {
      // 1. AGENT role
      const { req: reqAgent, res: resAgent, getStatusCode: codeAgent, getBody: bodyAgent } = mockReqRes({
        user: { id: new Types.ObjectId(), tenantId: tenantAId, role: 'AGENT' },
        tenantId: tenantAId,
        params: { id: String(testConv._id) },
      });
      await markUnread(reqAgent, resAgent);
      assert.equal(codeAgent(), 200);
      assert.equal(bodyAgent().success, true);
      assert.equal(bodyAgent().conversation.isMarkedUnread, true);

      // Reset to read
      await inboxService.markConversationRead(tenantAId, testConv._id);

      // 2. ADMIN role
      const { req: reqAdmin, res: resAdmin, getStatusCode: codeAdmin, getBody: bodyAdmin } = mockReqRes({
        user: { id: new Types.ObjectId(), tenantId: tenantAId, role: 'ADMIN' },
        tenantId: tenantAId,
        params: { id: String(testConv._id) },
      });
      await markUnread(reqAdmin, resAdmin);
      assert.equal(codeAdmin(), 200);
      assert.equal(bodyAdmin().success, true);
      assert.equal(bodyAdmin().conversation.isMarkedUnread, true);
    } finally {
      await Conversation.deleteOne({ _id: testConv._id });
    }
  });

  // 16. Real RBAC: Cross-tenant conversation IDs cannot be read or modified, with zero mutation & zero SSE events
  await suite.test('16. Real RBAC: Cross-tenant conversation IDs cannot be read or modified, with zero mutation & zero SSE events', async () => {
    let eventFiredTenantA = false;
    let eventFiredTenantB = false;
    const unsubA = inboxEventsService.subscribeTenant(tenantAId, () => {
      eventFiredTenantA = true;
    });
    const unsubB = inboxEventsService.subscribeTenant(tenantBId, () => {
      eventFiredTenantB = true;
    });

    try {
      // Tenant A ADMIN attempts to modify Tenant B conversation (convB)
      const { req, res, getStatusCode, getBody } = mockReqRes({
        user: { id: new Types.ObjectId(), tenantId: tenantAId, role: 'ADMIN' },
        tenantId: tenantAId,
        params: { id: String(convB._id) },
      });

      await markUnread(req, res);
      assert.equal(getStatusCode(), 400);
      assert.equal(getBody().success, false);
      assert.match(getBody().error, /Conversation not found for tenant/);

      // Verify Conv B remains completely unmutated
      const freshB = await Conversation.findById(convB._id);
      assert.equal(freshB?.isMarkedUnread, false);
      assert.equal(freshB?.markedUnreadAt, null);

      // Verify no SSE events emitted
      assert.equal(eventFiredTenantA, false, 'Tenant A must receive zero SSE events');
      assert.equal(eventFiredTenantB, false, 'Tenant B must receive zero SSE events');
    } finally {
      unsubA();
      unsubB();
    }
  });

  // 17. Real RBAC: Route-level requireRole middleware verification
  await suite.test('17. Real RBAC: Route-level requireRole middleware enforces authentication and role policy', async () => {
    const middleware = requireRole('ADMIN', 'AGENT');

    // A. Unauthenticated request (no req.user)
    let nextCalled = false;
    const { req: rUnauth, res: sUnauth, getStatusCode: cUnauth, getBody: bUnauth } = mockReqRes({});
    middleware(rUnauth, sUnauth, () => {
      nextCalled = true;
    });
    assert.equal(nextCalled, false);
    assert.equal(cUnauth(), 401);
    assert.equal(bUnauth().error, 'Authentication required');

    // B. Authenticated but unauthorized role ('VIEWER')
    nextCalled = false;
    const { req: rWrong, res: sWrong, getStatusCode: cWrong, getBody: bWrong } = mockReqRes({
      user: { id: new Types.ObjectId(), role: 'VIEWER' as any },
    });
    middleware(rWrong, sWrong, () => {
      nextCalled = true;
    });
    assert.equal(nextCalled, false);
    assert.equal(cWrong(), 403);
    assert.match(bWrong().error, /Forbidden: Action requires one of the following roles: ADMIN, AGENT/);

    // C. Authorized role ('AGENT')
    nextCalled = false;
    const { req: rAgent, res: sAgent } = mockReqRes({
      user: { id: new Types.ObjectId(), role: 'AGENT' as any },
    });
    middleware(rAgent, sAgent, () => {
      nextCalled = true;
    });
    assert.equal(nextCalled, true);

    // D. Authorized role ('ADMIN')
    nextCalled = false;
    const { req: rAdmin, res: sAdmin } = mockReqRes({
      user: { id: new Types.ObjectId(), role: 'ADMIN' as any },
    });
    middleware(rAdmin, sAdmin, () => {
      nextCalled = true;
    });
    assert.equal(nextCalled, true);
  });
});
