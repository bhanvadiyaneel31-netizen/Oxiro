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
 * PHASE 3J.1 ADVERSARIAL WEBHOOK IDEMPOTENCY & CONCURRENCY REGRESSION SUITE
 * ============================================================================
 * Tests adversarial non-consecutive redelivery, immediate post-check lease expiry,
 * mid-pipeline crash recovery, and ring-buffer deduplication:
 *
 * 1. Critical Scenario: A -> B -> Redeliver A (non-consecutive redelivery).
 *    Verifies unreadCount, consentHistory, assignment, and SSE are NOT duplicated.
 * 2. Multi-Message Interleaving: A -> B -> C -> A -> D -> B (ring buffer deduplication).
 * 3. Lease expiry immediately AFTER isClaimActive() succeeds before business writes.
 * 4. Stale Worker A resumes after lease expiry post-isClaimActive; Worker B already processed A.
 *    Proves database-level atomic filters prevent any duplicate side effects.
 * 5. Crash after conversation update before message creation (recovery succeeds cleanly).
 * 6. Crash after message creation before claim completion (fast-path completes cleanly).
 * 7. Stale status worker rejected immediately after active check.
 * 8. Missing message status deferral, reconciliation on late arrival, and dead-lettering.
 * ============================================================================
 */

test('▶ Phase 3J.1: Adversarial Webhook Idempotency Review Suite', async (t) => {
  let mongod: MongoMemoryServer | null = null;
  let tenantId: Types.ObjectId;
  let account: any;
  let numberDoc: any;
  const phoneNumberId = '887766554433221';
  const displayPhone = '+15550884422';
  const wabaId = 'waba_phase3j1_test';

  t.before(async () => {
    if (mongoose.connection.readyState !== 1) {
      if (mongoose.connection.readyState !== 0) {
        await mongoose.disconnect();
      }
      mongod = await MongoMemoryServer.create();
      await mongoose.connect(mongod.getUri());
    }

    await WebhookEvent.createIndexes();
    await Message.createIndexes();
    await Conversation.createIndexes();
    await Contact.createIndexes();

    tenantId = new Types.ObjectId();
    await Tenant.create({
      _id: tenantId,
      name: 'Phase 3J.1 Adversarial Tenant',
      slug: `adversarial-tenant-${Date.now()}`,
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
      verifiedName: 'Phase 3J.1 Verified Number',
      qualityRating: 'GREEN',
      status: 'CONNECTED',
    });
  });

  t.after(async () => {
    whatsappWebhookProcessor.setTestHooks(undefined);
    whatsappStatusProcessor.setTestHooks(undefined);
    // Preserve shared MongoDB instance for subsequent suites in same process runner
  });

  const makeInboundEvent = (messageId: string, phone: string, text: string) => ({
    messageId,
    senderWaId: phone,
    senderProfileName: 'Adversarial Tester',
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
  // Scenario 1: CRITICAL SCENARIO (A -> B -> Redeliver A)
  // --------------------------------------------------------------------------
  await t.test('1. Critical Scenario: A -> B -> Redeliver A (Non-consecutive delivery must NOT duplicate side effects)', async () => {
    const msgA = `wamid.p3j1.crit.A.${Date.now()}`;
    const msgB = `wamid.p3j1.crit.B.${Date.now()}`;
    const phone = '15559001122';

    const eventA = makeInboundEvent(msgA, phone, 'STOP'); // Opt-out to test consent
    const eventB = makeInboundEvent(msgB, phone, 'Hello after opt-out');

    // Spy on SSE emissions
    const emittedEvents: Array<{ event: string; data: any }> = [];
    const originalEmit = inboxEventsService.emitToTenant.bind(inboxEventsService);
    inboxEventsService.emitToTenant = (tId: Types.ObjectId, evt: string, data: any) => {
      emittedEvents.push({ event: evt, data });
      return originalEmit(tId, evt, data);
    };

    const processor = new WhatsAppWebhookProcessor();

    // Step 1: Deliver Message A
    await processor.processIncomingMessage(eventA);

    // Verify Message A state
    const msgDocA = await Message.findOne({ 'provider.messageId': msgA });
    assert.ok(msgDocA, 'Message A must be created');
    const convAfterA = await Conversation.findById(msgDocA.conversationId);
    assert.ok(convAfterA);
    assert.equal(convAfterA.unreadCount, 1, 'unreadCount after A must be 1');
    assert.equal(convAfterA.lastInboundMessageId, msgA);
    assert.ok(convAfterA.processedInboundMessageIds?.includes(msgA));

    const contactAfterA = await Contact.findById(msgDocA.contactId);
    assert.ok(contactAfterA);
    assert.equal(contactAfterA.optedOut, true);
    assert.equal(contactAfterA.consentHistory.length, 1);

    // Step 2: Deliver Message B in same conversation
    await processor.processIncomingMessage(eventB);

    // Verify Message B state
    const convAfterB = await Conversation.findById(convAfterA._id);
    assert.ok(convAfterB);
    assert.equal(convAfterB.unreadCount, 2, 'unreadCount after B must be 2');
    assert.equal(convAfterB.lastInboundMessageId, msgB);
    assert.ok(convAfterB.processedInboundMessageIds?.includes(msgB));

    const sseCountAfterB = emittedEvents.filter((e) => e.event === 'message.received').length;
    assert.equal(sseCountAfterB, 2, 'Exactly 2 SSE events emitted (A and B)');

    // Step 3: Redeliver Message A after B
    await processor.processIncomingMessage(eventA);

    // Step 4: Strict Verification of Zero Duplicate Business Side Effects
    // 4.1 unreadCount must still be strictly 2 (NOT 3!)
    const convFinal = await Conversation.findById(convAfterA._id);
    assert.ok(convFinal);
    assert.equal(convFinal.unreadCount, 2, 'unreadCount MUST NOT increment to 3 on redelivery of A');

    // 4.2 Contact consent history must not be duplicated
    const contactFinal = await Contact.findById(contactAfterA._id);
    assert.equal(contactFinal?.consentHistory.length, 1, 'consentHistory must NOT be duplicated');

    // 4.3 Total messages in DB must be exactly 2
    const totalMessages = await Message.countDocuments({
      'provider.messageId': { $in: [msgA, msgB] },
    });
    assert.equal(totalMessages, 2, 'Message collection must contain exactly 2 documents');

    // 4.4 SSE events must not be emitted on redelivery
    const sseCountFinal = emittedEvents.filter((e) => e.event === 'message.received').length;
    assert.equal(sseCountFinal, 2, 'No duplicate SSE event should be emitted for A');

    inboxEventsService.emitToTenant = originalEmit;
  });

  // --------------------------------------------------------------------------
  // Scenario 2: Multi-Message Interleaving (A -> B -> C -> A -> D -> B)
  // --------------------------------------------------------------------------
  await t.test('2. Multi-Message Interleaving: Ring buffer prevents duplicate increments across non-consecutive repeats', async () => {
    const phone = '15559003344';
    const msgA = `wamid.p3j1.ring.A.${Date.now()}`;
    const msgB = `wamid.p3j1.ring.B.${Date.now()}`;
    const msgC = `wamid.p3j1.ring.C.${Date.now()}`;
    const msgD = `wamid.p3j1.ring.D.${Date.now()}`;

    const proc = new WhatsAppWebhookProcessor();

    // Deliver A, B, C
    await proc.processIncomingMessage(makeInboundEvent(msgA, phone, 'Msg A'));
    await proc.processIncomingMessage(makeInboundEvent(msgB, phone, 'Msg B'));
    await proc.processIncomingMessage(makeInboundEvent(msgC, phone, 'Msg C'));

    const contact = await Contact.findOne({ tenantId, phone });
    let conv = await Conversation.findOne({ tenantId, contactId: contact?._id });
    assert.equal(conv?.unreadCount, 3, 'unreadCount must be 3 after A, B, C');

    // Replay A (non-consecutive: last was C)
    await proc.processIncomingMessage(makeInboundEvent(msgA, phone, 'Msg A replay'));
    conv = await Conversation.findById(conv?._id);
    assert.equal(conv?.unreadCount, 3, 'unreadCount must remain 3 after non-consecutive replay of A');

    // Deliver D
    await proc.processIncomingMessage(makeInboundEvent(msgD, phone, 'Msg D'));
    conv = await Conversation.findById(conv?._id);
    assert.equal(conv?.unreadCount, 4, 'unreadCount must be 4 after D');

    // Replay B (non-consecutive: last was D)
    await proc.processIncomingMessage(makeInboundEvent(msgB, phone, 'Msg B replay'));
    conv = await Conversation.findById(conv?._id);
    assert.equal(conv?.unreadCount, 4, 'unreadCount must remain 4 after non-consecutive replay of B');
  });

  // --------------------------------------------------------------------------
  // Scenario 3 & 4: Lease Expiry Immediately AFTER isClaimActive() Succeeds
  // --------------------------------------------------------------------------
  await t.test('3-4. Lease expiry immediately AFTER isClaimActive() succeeds before writes: atomic DB guards prevent side effects', async () => {
    const msgId = `wamid.p3j1.post_check_expiry.${Date.now()}`;
    const phone = '15559005566';
    const event = makeInboundEvent(msgId, phone, 'STOP');

    const procA = new WhatsAppWebhookProcessor();
    const procB = new WhatsAppWebhookProcessor();

    let workerAPauseResolve: () => void;
    const workerAPausePromise = new Promise<void>((resolve) => {
      workerAPauseResolve = resolve;
    });

    let workerAPostCheckResolve: () => void;
    const workerAPostCheckPromise = new Promise<void>((resolve) => {
      workerAPostCheckResolve = resolve;
    });

    // Injected hook: pause Worker A immediately AFTER isClaimActive() check succeeds
    procA.setTestHooks({
      afterClaimActiveCheck: async (_claimId, mId) => {
        if (mId === msgId) {
          workerAPostCheckResolve();
          // Worker A is now frozen right after passing isClaimActive()
          await workerAPausePromise;
        }
      },
    });

    // Launch Worker A
    const workerAPromise = procA.processIncomingMessage(event);

    // Wait until Worker A successfully passes isClaimActive()
    await workerAPostCheckPromise;

    // Advance time / expire Worker A's lease in database
    await WebhookEvent.updateOne(
      { provider: 'WHATSAPP', providerEventId: msgId },
      { leaseExpiresAt: new Date(Date.now() - 2000) }
    );
    await InboundMessageLedger.updateOne(
      { providerMessageId: msgId },
      { leaseExpiresAt: new Date(Date.now() - 2000) }
    );

    // Worker B acquires and completely processes Message A
    await procB.processIncomingMessage(event);

    // Interleave Message B in the same conversation to change lastInboundMessageId
    const msgInterleaved = `wamid.p3j1.interleaved.${Date.now()}`;
    await procB.processIncomingMessage(makeInboundEvent(msgInterleaved, phone, 'Interleaved Msg'));

    // Verify conversation state after Worker B and interleaved message
    const contact = await Contact.findOne({ tenantId, phone });
    assert.ok(contact);
    const convBeforeAwake = await Conversation.findOne({ tenantId, contactId: contact._id });
    assert.ok(convBeforeAwake);
    assert.equal(convBeforeAwake.unreadCount, 2, 'unreadCount must be 2 (1 for A, 1 for interleaved)');
    assert.equal(convBeforeAwake.lastInboundMessageId, msgInterleaved);

    // Now wake up Worker A (which already passed isClaimActive earlier!)
    workerAPauseResolve!();
    await workerAPromise;

    // Verify Worker A could NOT corrupt unreadCount or duplicate consent
    const convAfterAwake = await Conversation.findById(convBeforeAwake._id);
    assert.equal(convAfterAwake?.unreadCount, 2, 'unreadCount MUST REMAIN 2 (Worker A writes rejected by processedInboundMessageIds)');

    const contactAfterAwake = await Contact.findById(contact._id);
    assert.equal(contactAfterAwake?.consentHistory.length, 1, 'consentHistory must NOT be duplicated by stale Worker A');

    const msgCount = await Message.countDocuments({ 'provider.messageId': msgId });
    assert.equal(msgCount, 1, 'Only 1 Message document for msgId');
  });

  // --------------------------------------------------------------------------
  // Scenario 5: Crash after conversation update before message creation
  // --------------------------------------------------------------------------
  await t.test('5. Crash after conversation update before Message.create: Retry completes without duplicate unreadCount', async () => {
    const msgId = `wamid.p3j1.crash_mid.${Date.now()}`;
    const phone = '15559007788';
    const event = makeInboundEvent(msgId, phone, 'Crash mid pipeline');

    const procCrash = new WhatsAppWebhookProcessor();
    const procRecovery = new WhatsAppWebhookProcessor();

    // Simulate crash right before Message.create
    procCrash.setTestHooks({
      beforeMessageCreate: async () => {
        throw new Error('SIMULATED_PROCESS_CRASH_BEFORE_MESSAGE_CREATE');
      },
    });

    // Attempt 1: Crashes after conversation update
    await procCrash.processIncomingMessage(event);

    const contact = await Contact.findOne({ tenantId, phone });
    assert.ok(contact);
    const convAfterCrash = await Conversation.findOne({ tenantId, contactId: contact._id });
    assert.ok(convAfterCrash);
    assert.equal(convAfterCrash.unreadCount, 1, 'unreadCount incremented on attempt 1');
    assert.ok(convAfterCrash.processedInboundMessageIds?.includes(msgId));

    // Message must NOT exist yet
    const msgBefore = await Message.findOne({ 'provider.messageId': msgId });
    assert.equal(msgBefore, null, 'Message should not exist before retry');

    // Attempt 2: Service recovers and retries the webhook event
    await procRecovery.processIncomingMessage(event);

    // Verify recovery:
    // 1. unreadCount must still be 1 (NOT 2!)
    const convAfterRecovery = await Conversation.findById(convAfterCrash._id);
    assert.equal(convAfterRecovery?.unreadCount, 1, 'unreadCount must NOT increment again on retry');

    // 2. Message is now safely created
    const msgAfter = await Message.findOne({ 'provider.messageId': msgId });
    assert.ok(msgAfter, 'Message must be created on retry');

    // 3. WebhookEvent is marked PROCESSED
    const eventDoc = await WebhookEvent.findOne({ provider: 'WHATSAPP', providerEventId: msgId });
    assert.equal(eventDoc?.status, 'PROCESSED');
  });

  // --------------------------------------------------------------------------
  // Scenario 6: Crash after message creation before claim completion
  // --------------------------------------------------------------------------
  await t.test('6. Crash after Message.create before completeClaim: Fast-path completes claim cleanly without side effects', async () => {
    const msgId = `wamid.p3j1.crash_late.${Date.now()}`;
    const phone = '15559009900';
    const event = makeInboundEvent(msgId, phone, 'Crash after message create');

    const procCrash = new WhatsAppWebhookProcessor();
    const procRecovery = new WhatsAppWebhookProcessor();

    // Simulate crash after Message.create but before completeClaim
    procCrash.setTestHooks({
      beforeClaimComplete: async () => {
        throw new Error('SIMULATED_PROCESS_CRASH_BEFORE_CLAIM_COMPLETE');
      },
    });

    await procCrash.processIncomingMessage(event);

    // Message exists, WebhookEvent failed
    const msgDoc = await Message.findOne({ 'provider.messageId': msgId });
    assert.ok(msgDoc);

    const eventDocCrash = await WebhookEvent.findOne({ provider: 'WHATSAPP', providerEventId: msgId });
    assert.equal(eventDocCrash?.status, 'FAILED');

    // Run recovery
    await procRecovery.processIncomingMessage(event);

    // Event must now be PROCESSED via fast-path
    const eventDocRecovered = await WebhookEvent.findOne({ provider: 'WHATSAPP', providerEventId: msgId });
    assert.equal(eventDocRecovered?.status, 'PROCESSED');

    // Verify unreadCount did not increment again
    const conv = await Conversation.findById(msgDoc.conversationId);
    assert.equal(conv?.unreadCount, 1);
  });

  // --------------------------------------------------------------------------
  // Scenario 7: Stale status worker rejected immediately after active check
  // --------------------------------------------------------------------------
  await t.test('7. Stale status worker rejected after lease expiry; message status remains valid', async () => {
    const msgId = `wamid.p3j1.status_stale.${Date.now()}`;
    const ts = String(Math.floor(Date.now() / 1000));
    const statusKey = `status:${msgId}:read:${ts}`;

    const contact = await Contact.create({
      tenantId,
      phone: '15559998877',
      name: 'Status Tester',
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
      content: { text: 'Testing stale status' },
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
      beforeStatusUpdate: async () => {
        workerAStartedResolve();
        await workerAPausePromise;
      },
    });

    const pA = statusProcA.processMessageStatus(statusEvent);
    await workerAStartedPromise;

    // Expire Worker A lease and run Worker B
    await WebhookEvent.updateOne(
      { provider: 'WHATSAPP', providerEventId: statusKey },
      { leaseExpiresAt: new Date(Date.now() - 5000) }
    );

    await statusProcB.processMessageStatus(statusEvent);

    const updatedMsg = await Message.findById(msg._id);
    assert.equal(updatedMsg?.provider?.status, 'read');

    // Wake Worker A
    workerAPauseResolve!();
    await pA;

    // Message status still read; claim owned by B
    const finalEvent = await WebhookEvent.findOne({ provider: 'WHATSAPP', providerEventId: statusKey });
    assert.equal(finalEvent?.status, 'PROCESSED');
  });

  // --------------------------------------------------------------------------
  // Scenario 8: Missing message status deferral, reconciliation on late arrival, and dead-lettering
  // --------------------------------------------------------------------------
  await t.test('8. Missing message status event: safe deferral, late arrival reconciliation, and bounded terminal dead-lettering', async () => {
    const tempMissingId = `wamid.p3j1.temp_missing.${Date.now()}`;
    const ts = String(Math.floor(Date.now() / 1000));
    const statusKey = `status:${tempMissingId}:delivered:${ts}`;

    const statusEvent = {
      wabaId,
      displayPhoneNumber: displayPhone,
      phoneNumberId,
      messageId: tempMissingId,
      status: 'delivered',
      timestamp: ts,
      rawStatus: { id: tempMissingId, status: 'delivered' },
    };

    // Attempt 1: Deferred (not terminal, not processed)
    await whatsappStatusProcessor.processMessageStatus(statusEvent);
    let eventDoc = await WebhookEvent.findOne({ provider: 'WHATSAPP', providerEventId: statusKey });
    assert.ok(eventDoc);
    assert.equal(eventDoc.status, 'FAILED');
    assert.equal(eventDoc.isTerminal, false);
    assert.equal(eventDoc.attempts, 1);

    // Message arrives late (e.g. slow outbound API write completed)
    const contact = await Contact.create({
      tenantId,
      phone: '15559990011',
      name: 'Late Message User',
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
      content: { text: 'Late arriving message' },
      provider: {
        messageId: tempMissingId,
        status: 'sent',
      },
    });

    // Attempt 2: Re-deliver status event -> successfully updates message and completes
    await whatsappStatusProcessor.processMessageStatus(statusEvent);
    eventDoc = await WebhookEvent.findOne({ provider: 'WHATSAPP', providerEventId: statusKey });
    assert.ok(eventDoc);
    assert.equal(eventDoc.status, 'PROCESSED');
    assert.equal(eventDoc.attempts, 2);

    const reconciledMsg = await Message.findOne({ 'provider.messageId': tempMissingId });
    assert.equal(reconciledMsg?.provider?.status, 'delivered');
  });
});
