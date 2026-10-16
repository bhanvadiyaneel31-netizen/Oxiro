import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose, { Types } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { whatsappWebhookProcessor, WhatsAppWebhookProcessor } from '../src/services/webhook/whatsappWebhookProcessor';
import { whatsappStatusProcessor, WhatsAppStatusProcessor } from '../src/services/webhook/whatsappStatusProcessor';
import { webhookClaimManager } from '../src/services/webhook/webhookClaimManager';
import { inboxEventsService } from '../src/services/inbox/inboxEvents.service';
import {
  WebhookEvent,
  InboundMessageLedger,
  Message,
  Contact,
  Conversation,
  WhatsAppNumber,
  WhatsAppAccount,
  Tenant,
} from '../src/models';

/**
 * ============================================================================
 * PHASE 3J REGRESSION TEST SUITE: WEBHOOK CONCURRENCY HARDENING & SECURITY
 * ============================================================================
 * Exercises real processor execution paths with deterministic synchronization
 * barriers and test hooks to prove zero duplicate business side effects:
 *
 * 1. Two processor instances attempt the same inbound event concurrently.
 * 2. Worker A's lease expires while paused before business writes; Worker B acquires claim & completes.
 * 3. Worker A resumes after losing ownership and cannot create duplicate business side effects.
 * 4. Conversation.unreadCount increments exactly once.
 * 5. Contact and consent-history changes are not duplicated.
 * 6. Duplicate inbound delivery does not emit duplicate SSE events.
 * 7. A crash after a message write can recover without duplicate side effects.
 * 8. A status event for a temporarily missing message is deferred/retried safely.
 * 9. A stale status worker cannot complete an event after lease takeover.
 * 10. Message status never regresses.
 * 11. Retry exhaustion follows the explicit terminal policy.
 * 12. Existing successful and failure-path webhook flows execute cleanly.
 * ============================================================================
 */

test('▶ Phase 3J: Webhook Concurrency Hardening & Deterministic Verification', async (t) => {
  let mongod: MongoMemoryServer | null = null;
  let tenantId: Types.ObjectId;
  let account: any;
  let numberDoc: any;
  const phoneNumberId = '998877665544332';
  const displayPhone = '+15550993311';
  const wabaId = 'waba_phase3j_test';

  t.before(async () => {
    if (mongoose.connection.readyState !== 1) {
      if (mongoose.connection.readyState !== 0) {
        await mongoose.disconnect();
      }
      mongod = await MongoMemoryServer.create();
      await mongoose.connect(mongod.getUri());
    }

    // Ensure database indexes are created
    await WebhookEvent.createIndexes();
    await Message.createIndexes();
    await Conversation.createIndexes();
    await Contact.createIndexes();

    tenantId = new Types.ObjectId();
    await Tenant.create({
      _id: tenantId,
      name: 'Phase 3J Verification Tenant',
      slug: `phase3j-tenant-${Date.now()}`,
      status: 'ACTIVE',
    });

    account = await WhatsAppAccount.create({
      tenantId,
      wabaId,
      status: 'ACTIVE',
    });

    numberDoc = await WhatsAppNumber.create({
      tenantId,
      whatsappAccountId: account._id,
      phoneNumberId,
      displayPhoneNumber: displayPhone,
      verifiedName: 'Phase 3J Verified Number',
      qualityRating: 'GREEN',
      status: 'CONNECTED',
    });
  });

  t.after(async () => {
    whatsappWebhookProcessor.setTestHooks(undefined);
    whatsappStatusProcessor.setTestHooks(undefined);
    // Preserve shared MongoDB instance for subsequent suites in same process runner
  });

  // Helper to create inbound message payload
  const makeInboundEvent = (messageId: string, phone: string, text: string) => ({
    messageId,
    senderWaId: phone,
    senderProfileName: 'Concurrent User',
    phoneNumberId,
    displayPhoneNumber: displayPhone,
    wabaId,
    timestamp: String(Math.floor(Date.now() / 1000)),
    messageType: 'text',
    textBody: text,
    rawMessage: {
      from: phone,
      id: messageId,
      timestamp: String(Math.floor(Date.now() / 1000)),
      type: 'text',
      text: { body: text },
    },
  });

  // --------------------------------------------------------------------------
  // Scenario 1: Two processor instances attempt the same inbound event concurrently
  // --------------------------------------------------------------------------
  await t.test('1. Two processor instances attempt same inbound event concurrently', async () => {
    const msgId = `wamid.p3j.concurrent.${Date.now()}`;
    const phone = '15551112233';
    const event = makeInboundEvent(msgId, phone, 'Concurrent hello');

    const proc1 = new WhatsAppWebhookProcessor();
    const proc2 = new WhatsAppWebhookProcessor();

    // Execute concurrently
    await Promise.all([
      proc1.processIncomingMessage(event),
      proc2.processIncomingMessage(event),
    ]);

    // Exactly 1 message document must exist
    const messages = await Message.find({ 'provider.messageId': msgId });
    assert.equal(messages.length, 1, 'Only one Message document should be created');

    // Conversation unreadCount must be exactly 1
    const conv = await Conversation.findOne({ tenantId, contactId: messages[0].contactId });
    assert.ok(conv);
    assert.equal(conv.unreadCount, 1, 'unreadCount must be exactly 1');

    // WebhookEvent must be PROCESSED
    const eventDoc = await WebhookEvent.findOne({ provider: 'WHATSAPP', providerEventId: msgId });
    assert.ok(eventDoc);
    assert.equal(eventDoc.status, 'PROCESSED');
  });

  // --------------------------------------------------------------------------
  // Scenarios 2, 3, 4, 5, 6:
  // Worker A's lease expires while paused before business writes;
  // Worker B acquires the claim and completes processing;
  // Worker A resumes and cannot produce duplicate side effects.
  // unreadCount increments once; consent-history not duplicated; SSE emitted once.
  // --------------------------------------------------------------------------
  await t.test('2-6. Worker A lease expires before writes; Worker B completes; Worker A resumes with ZERO duplicate side effects', async () => {
    const msgId = `wamid.p3j.lease_expiry.${Date.now()}`;
    const phone = '15552223344';
    // Use an opt-out message so consent history is tested
    const event = makeInboundEvent(msgId, phone, 'STOP');

    const procA = new WhatsAppWebhookProcessor();
    const procB = new WhatsAppWebhookProcessor();

    // Spy on inboxEventsService.emitToTenant
    const emittedEvents: Array<{ event: string; data: any }> = [];
    const originalEmit = inboxEventsService.emitToTenant.bind(inboxEventsService);
    inboxEventsService.emitToTenant = (tId: Types.ObjectId, evt: string, data: any) => {
      emittedEvents.push({ event: evt, data });
      return originalEmit(tId, evt, data);
    };

    let workerAPauseResolve: () => void;
    const workerAPausePromise = new Promise<void>((resolve) => {
      workerAPauseResolve = resolve;
    });

    let workerAStartedResolve: () => void;
    const workerAStartedPromise = new Promise<void>((resolve) => {
      workerAStartedResolve = resolve;
    });

    // Injected synchronization barrier for Worker A
    procA.setTestHooks({
      beforeBusinessWrites: async (claimId, mId) => {
        if (mId === msgId) {
          workerAStartedResolve();
          // Pause Worker A until Worker B has completely acquired and processed
          await workerAPausePromise;
        }
      },
    });

    // Start Worker A asynchronously
    const workerAPromise = procA.processIncomingMessage(event);

    // Wait until Worker A has claimed the event and reached the business-write barrier
    await workerAStartedPromise;

    // Verify Worker A claimed it initially
    const initialEventDoc = await WebhookEvent.findOne({ provider: 'WHATSAPP', providerEventId: msgId });
    assert.ok(initialEventDoc);
    assert.equal(initialEventDoc.status, 'PROCESSING');
    const workerAClaimId = initialEventDoc.claimId;
    assert.ok(workerAClaimId);

    // Now deterministically expire Worker A's lease in MongoDB
    await WebhookEvent.updateOne(
      { provider: 'WHATSAPP', providerEventId: msgId },
      { leaseExpiresAt: new Date(Date.now() - 5000) }
    );
    await InboundMessageLedger.updateOne(
      { providerMessageId: msgId },
      { leaseExpiresAt: new Date(Date.now() - 5000) }
    );

    // Now run Worker B - Worker B should acquire the expired claim and complete processing
    await procB.processIncomingMessage(event);

    // Verify Worker B completed processing
    const midEventDoc = await WebhookEvent.findOne({ provider: 'WHATSAPP', providerEventId: msgId });
    assert.ok(midEventDoc);
    assert.equal(midEventDoc.status, 'PROCESSED');
    assert.notEqual(midEventDoc.claimId, workerAClaimId, 'Worker B must have acquired a new claimId');

    // Snapshot state before Worker A wakes up
    const contactAfterB = await Contact.findOne({ tenantId, phone });
    assert.ok(contactAfterB);
    assert.equal(contactAfterB.optedOut, true);
    const consentCountAfterB = contactAfterB.consentHistory.length;
    assert.equal(consentCountAfterB, 1, 'Worker B should have added exactly 1 consent history entry');

    const convAfterB = await Conversation.findOne({ tenantId, contactId: contactAfterB._id });
    assert.ok(convAfterB);
    assert.equal(convAfterB.unreadCount, 1, 'unreadCount after Worker B must be 1');

    const sseCountAfterB = emittedEvents.filter((e) => e.event === 'message.received').length;
    assert.equal(sseCountAfterB, 1, 'Exactly 1 message.received SSE event emitted by Worker B');

    // Now release Worker A
    workerAPauseResolve!();
    await workerAPromise;

    // Assertions for zero duplicate side effects:
    // 1. Message collection: exactly 1 message
    const finalMessages = await Message.find({ 'provider.messageId': msgId });
    assert.equal(finalMessages.length, 1, 'Worker A must NOT create a duplicate Message');

    // 2. Conversation unreadCount: strictly 1 (Scenario 4)
    const convFinal = await Conversation.findById(convAfterB._id);
    assert.equal(convFinal?.unreadCount, 1, 'Conversation.unreadCount must NOT increment again (must stay 1)');

    // 3. Contact consent history: strictly 1 (Scenario 5)
    const contactFinal = await Contact.findById(contactAfterB._id);
    assert.equal(contactFinal?.consentHistory.length, 1, 'Contact consentHistory must NOT have duplicate entries');

    // 4. SSE events: strictly 1 (Scenario 6)
    const finalSseCount = emittedEvents.filter((e) => e.event === 'message.received').length;
    assert.equal(finalSseCount, 1, 'Stale Worker A must NOT emit duplicate SSE events');

    // Restore original emit
    inboxEventsService.emitToTenant = originalEmit;
  });

  // --------------------------------------------------------------------------
  // Scenario 7: Crash after message write can recover without duplicate side effects
  // --------------------------------------------------------------------------
  await t.test('7. Crash after message write recovers safely with zero duplicate side effects', async () => {
    const msgId = `wamid.p3j.crash.recovery.${Date.now()}`;
    const phone = '15553334455';
    const event = makeInboundEvent(msgId, phone, 'Crash recovery message');

    // Simulate crash: Message already created in MongoDB, but claim was not completed (e.g. killed process)
    const contact = await Contact.create({
      tenantId,
      phone,
      name: 'Crash User',
      stage: 'NEW_LEAD',
    });

    const conversation = await Conversation.create({
      tenantId,
      contactId: contact._id,
      whatsappNumberId: numberDoc._id,
      unreadCount: 1,
      lastInboundMessageId: msgId,
    });

    await Message.create({
      tenantId,
      conversationId: conversation._id,
      contactId: contact._id,
      whatsappNumberId: numberDoc._id,
      direction: 'INBOUND',
      type: 'TEXT',
      content: { text: 'Crash recovery message' },
      provider: {
        messageId: msgId,
        status: 'received',
        timestamp: new Date(),
      },
    });

    // Run processor on re-delivery
    const proc = new WhatsAppWebhookProcessor();
    await proc.processIncomingMessage(event);

    // WebhookEvent must be marked PROCESSED via fast-path
    const eventDoc = await WebhookEvent.findOne({ provider: 'WHATSAPP', providerEventId: msgId });
    assert.ok(eventDoc);
    assert.equal(eventDoc.status, 'PROCESSED');

    // Conversation unreadCount must still be 1 (not duplicated to 2)
    const convAfter = await Conversation.findById(conversation._id);
    assert.equal(convAfter?.unreadCount, 1, 'unreadCount must remain 1 after recovery');
  });

  // --------------------------------------------------------------------------
  // Scenario 8: Status event for a temporarily missing message is deferred/retried safely
  // --------------------------------------------------------------------------
  await t.test('8. Status event for temporarily missing message is deferred/retried safely without marking PROCESSED', async () => {
    const missingMsgId = `wamid.p3j.missing.${Date.now()}`;
    const ts = String(Math.floor(Date.now() / 1000));
    const statusKey = `status:${missingMsgId}:delivered:${ts}`;

    const statusEvent = {
      wabaId,
      displayPhoneNumber: displayPhone,
      phoneNumberId,
      messageId: missingMsgId,
      status: 'delivered',
      timestamp: ts,
      rawStatus: { id: missingMsgId, status: 'delivered' },
    };

    // Attempt 1: Message does NOT exist yet (out of order)
    await whatsappStatusProcessor.processMessageStatus(statusEvent);

    // Event must NOT be marked PROCESSED; must be marked FAILED with isTerminal = false (deferred)
    const eventDoc = await WebhookEvent.findOne({ provider: 'WHATSAPP', providerEventId: statusKey });
    assert.ok(eventDoc, 'WebhookEvent must be recorded');
    assert.equal(eventDoc.status, 'FAILED', 'Status must be FAILED, not PROCESSED');
    assert.equal(eventDoc.isTerminal, false, 'Event must not be terminal yet');
    assert.equal(eventDoc.attempts, 1);
    assert.ok(eventDoc.error?.includes('DEFERRED_MESSAGE_NOT_YET_FOUND'));

    // Now, create the message (simulating the inbound or outbound write completing)
    const contact = await Contact.create({
      tenantId,
      phone: '15554445566',
      name: 'Status User',
    });
    const conv = await Conversation.create({
      tenantId,
      contactId: contact._id,
      whatsappNumberId: numberDoc._id,
    });
    const createdMsg = await Message.create({
      tenantId,
      conversationId: conv._id,
      contactId: contact._id,
      whatsappNumberId: numberDoc._id,
      direction: 'OUTBOUND',
      type: 'TEXT',
      content: { text: 'Testing deferred status' },
      provider: {
        messageId: missingMsgId,
        status: 'sent',
      },
    });

    // Attempt 2: Re-deliver the status event
    await whatsappStatusProcessor.processMessageStatus(statusEvent);

    // Now the event should be successfully claimed, message updated, and completed
    const finalEventDoc = await WebhookEvent.findOne({ provider: 'WHATSAPP', providerEventId: statusKey });
    assert.ok(finalEventDoc);
    assert.equal(finalEventDoc.status, 'PROCESSED', 'Status should be PROCESSED after message is found');
    assert.equal(finalEventDoc.attempts, 2);

    const updatedMsg = await Message.findById(createdMsg._id);
    assert.equal(updatedMsg?.provider?.status, 'delivered', 'Message status should be updated to delivered');
  });

  // --------------------------------------------------------------------------
  // Scenario 9: Stale status worker cannot complete event after lease takeover
  // --------------------------------------------------------------------------
  await t.test('9. Stale status worker cannot complete an event after lease takeover', async () => {
    const msgId = `wamid.p3j.status.stale.${Date.now()}`;
    const ts = String(Math.floor(Date.now() / 1000));
    const statusKey = `status:${msgId}:read:${ts}`;

    const contact = await Contact.create({
      tenantId,
      phone: '15555556677',
      name: 'Status Stale User',
    });
    const conv = await Conversation.create({
      tenantId,
      contactId: contact._id,
      whatsappNumberId: numberDoc._id,
    });
    await Message.create({
      tenantId,
      conversationId: conv._id,
      contactId: contact._id,
      whatsappNumberId: numberDoc._id,
      direction: 'OUTBOUND',
      type: 'TEXT',
      content: { text: 'Testing status fencing' },
      provider: {
        messageId: msgId,
        status: 'delivered',
      },
    });

    const statusEvent = {
      wabaId,
      displayPhoneNumber: displayPhone,
      phoneNumberId,
      messageId: msgId,
      status: 'read',
      timestamp: ts,
      rawStatus: { id: msgId, status: 'read' },
    };

    const statusProcA = new WhatsAppStatusProcessor();
    const statusProcB = new WhatsAppStatusProcessor();

    let workerAPauseResolve: () => void;
    const workerAPausePromise = new Promise<void>((resolve) => {
      workerAPauseResolve = resolve;
    });

    let workerAStartedResolve: () => void;
    const workerAStartedPromise = new Promise<void>((resolve) => {
      workerAStartedResolve = resolve;
    });

    statusProcA.setTestHooks({
      beforeStatusUpdate: async (_claimId, mId) => {
        if (mId === msgId) {
          workerAStartedResolve();
          await workerAPausePromise;
        }
      },
    });

    const workerAPromise = statusProcA.processMessageStatus(statusEvent);
    await workerAStartedPromise;

    // Expire worker A lease
    await WebhookEvent.updateOne(
      { provider: 'WHATSAPP', providerEventId: statusKey },
      { leaseExpiresAt: new Date(Date.now() - 5000) }
    );

    // Worker B takes over and completes
    await statusProcB.processMessageStatus(statusEvent);

    const midEvent = await WebhookEvent.findOne({ provider: 'WHATSAPP', providerEventId: statusKey });
    assert.equal(midEvent?.status, 'PROCESSED');

    // Wake up worker A
    workerAPauseResolve!();
    await workerAPromise;

    // Verify claim remains PROCESSED under Worker B's completion
    const finalEvent = await WebhookEvent.findOne({ provider: 'WHATSAPP', providerEventId: statusKey });
    assert.equal(finalEvent?.status, 'PROCESSED');
    assert.equal(finalEvent?.claimId, midEvent?.claimId);
  });

  // --------------------------------------------------------------------------
  // Scenario 10: Message status never regresses
  // --------------------------------------------------------------------------
  await t.test('10. Message status never regresses (read -> delivered is blocked)', async () => {
    const msgId = `wamid.p3j.status.monotonic.${Date.now()}`;

    const contact = await Contact.create({
      tenantId,
      phone: '15556667788',
      name: 'Monotonic User',
    });
    const conv = await Conversation.create({
      tenantId,
      contactId: contact._id,
      whatsappNumberId: numberDoc._id,
    });
    const msg = await Message.create({
      tenantId,
      conversationId: conv._id,
      contactId: contact._id,
      whatsappNumberId: numberDoc._id,
      direction: 'OUTBOUND',
      type: 'TEXT',
      content: { text: 'Testing monotonic status' },
      provider: {
        messageId: msgId,
        status: 'read',
      },
    });

    // Send an out-of-order 'delivered' status receipt
    const regressiveStatusEvent = {
      wabaId,
      displayPhoneNumber: displayPhone,
      phoneNumberId,
      messageId: msgId,
      status: 'delivered',
      timestamp: String(Math.floor(Date.now() / 1000)),
      rawStatus: { id: msgId, status: 'delivered' },
    };

    await whatsappStatusProcessor.processMessageStatus(regressiveStatusEvent);

    const afterDoc = await Message.findById(msg._id);
    assert.equal(afterDoc?.provider?.status, 'read', 'Status must remain read');

    // Send a late 'failed' receipt
    const lateFailedEvent = {
      wabaId,
      displayPhoneNumber: displayPhone,
      phoneNumberId,
      messageId: msgId,
      status: 'failed',
      timestamp: String(Math.floor(Date.now() / 1000) + 1),
      rawStatus: { id: msgId, status: 'failed' },
    };

    await whatsappStatusProcessor.processMessageStatus(lateFailedEvent);

    const finalDoc = await Message.findById(msg._id);
    assert.equal(finalDoc?.provider?.status, 'read', 'Status must not regress to failed after read');
  });

  // --------------------------------------------------------------------------
  // Scenario 11: Retry exhaustion follows the explicit terminal policy
  // --------------------------------------------------------------------------
  await t.test('11. Retry exhaustion follows explicit terminal policy (maxAttempts = 5)', async () => {
    const missingMsgId = `wamid.p3j.permanent.missing.${Date.now()}`;
    const statusKey = `status:${missingMsgId}:sent:1000`;

    const statusEvent = {
      wabaId,
      displayPhoneNumber: displayPhone,
      phoneNumberId,
      messageId: missingMsgId,
      status: 'sent',
      timestamp: '1000',
      rawStatus: { id: missingMsgId, status: 'sent' },
    };

    // Deliver 4 times (attempts 1 to 4 should be deferred, isTerminal: false)
    for (let attempt = 1; attempt <= 4; attempt++) {
      await whatsappStatusProcessor.processMessageStatus(statusEvent);
      const doc = await WebhookEvent.findOne({ provider: 'WHATSAPP', providerEventId: statusKey });
      assert.ok(doc);
      assert.equal(doc.status, 'FAILED');
      assert.equal(doc.attempts, attempt);
      assert.equal(doc.isTerminal, false, `Attempt ${attempt} should not be terminal`);
    }

    // 5th attempt: Reaches MAX_STATUS_RETRIES (5) -> must be marked terminal
    await whatsappStatusProcessor.processMessageStatus(statusEvent);
    const terminalDoc = await WebhookEvent.findOne({ provider: 'WHATSAPP', providerEventId: statusKey });
    assert.ok(terminalDoc);
    assert.equal(terminalDoc.status, 'FAILED');
    assert.equal(terminalDoc.attempts, 5);
    assert.equal(terminalDoc.isTerminal, true, '5th attempt must mark isTerminal = true');
    assert.ok(terminalDoc.error?.includes('TERMINAL_UNMATCHED_MESSAGE'));

    // 6th attempt: acquireClaim must return RETRY_EXHAUSTED and skip without error
    const claimResult = await webhookClaimManager.acquireClaim({
      provider: 'WHATSAPP',
      providerEventId: statusKey,
      eventType: 'status:sent',
      payload: {},
    });
    assert.equal(claimResult.status, 'RETRY_EXHAUSTED', 'Subsequent attempt must return RETRY_EXHAUSTED');

    // Running processor on 6th attempt should safely drop it
    await whatsappStatusProcessor.processMessageStatus(statusEvent);
    const unchangedDoc = await WebhookEvent.findOne({ provider: 'WHATSAPP', providerEventId: statusKey });
    assert.equal(unchangedDoc?.attempts, 5, 'Attempts must not increment past terminal state');
  });

  // --------------------------------------------------------------------------
  // Scenario 12: Standard successful inbound and status flows execute cleanly
  // --------------------------------------------------------------------------
  await t.test('12. Standard successful inbound message and status transition execute cleanly', async () => {
    const msgId = `wamid.p3j.standard.${Date.now()}`;
    const phone = '15557778899';
    const inboundEvent = makeInboundEvent(msgId, phone, 'Normal text message');

    await whatsappWebhookProcessor.processIncomingMessage(inboundEvent);

    const messageDoc = await Message.findOne({ 'provider.messageId': msgId });
    assert.ok(messageDoc, 'Message must be stored');
    assert.equal(messageDoc.type, 'TEXT');
    assert.equal(messageDoc.provider?.status, 'received');

    const convDoc = await Conversation.findById(messageDoc.conversationId);
    assert.ok(convDoc);
    assert.equal(convDoc.unreadCount, 1);

    // Deliver status update for this newly created message
    const statusEvent = {
      wabaId,
      displayPhoneNumber: displayPhone,
      phoneNumberId,
      messageId: msgId,
      status: 'delivered',
      timestamp: String(Math.floor(Date.now() / 1000)),
      rawStatus: { id: msgId, status: 'delivered' },
    };

    await whatsappStatusProcessor.processMessageStatus(statusEvent);

    const updatedMsg = await Message.findById(messageDoc._id);
    assert.equal(updatedMsg?.provider?.status, 'delivered', 'Message status must transition to delivered');
  });
});
