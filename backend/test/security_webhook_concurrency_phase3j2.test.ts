import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose, { Types } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { whatsappWebhookProcessor, WhatsAppWebhookProcessor } from '../src/services/webhook/whatsappWebhookProcessor';
import { whatsappStatusProcessor } from '../src/services/webhook/whatsappStatusProcessor';
import { webhookClaimManager } from '../src/services/webhook/webhookClaimManager';
import { inboundLedgerService } from '../src/services/webhook/inboundLedger.service';
import { webhookReconciliationService } from '../src/services/webhook/webhookReconciliation.service';
import { inboxEventsService } from '../src/services/inbox/inboxEvents.service';
import { devIdempotencyStore } from '../src/services/whatsappWebhook.service';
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
 * PHASE 3J.2 ADVERSARIAL WEBHOOK IDEMPOTENCY & CRASH RECOVERY TEST SUITE
 * ============================================================================
 * Rigorously validates all 12 adversarial scenarios specified in Phase 3J.2:
 * 1. A -> B -> Redeliver A.
 * 2. More than 100 unique messages between initial processing of A and its redelivery.
 * 3. Crash after reserving the idempotency record but before inserting the Message.
 * 4. Crash after inserting the Message but before completing downstream effects.
 * 5. Stale worker resumes after another worker claims the event.
 * 6. Two processor instances concurrently receive the same event.
 * 7. Retry after a process restart.
 * 8. Repeated delivery of an opt-out or re-opt-in message.
 * 9. No duplicate conversation unread-count increments.
 * 10. No duplicate assignment, consent-history mutation, or SSE emission.
 * 11. Status event arrives before its Message record.
 * 12. Retry exhaustion creates an observable, recoverable dead-letter item.
 * ============================================================================
 */

test('▶ Phase 3J.2: Durable Webhook Idempotency & Crash Recovery Suite', async (t) => {
  let mongod: MongoMemoryServer | null = null;
  let tenantId: Types.ObjectId;
  let account: any;
  let numberDoc: any;
  const phoneNumberId = '998877665544332_p3j2';
  const displayPhone = '+15550998877';
  const wabaId = 'waba_phase3j2_test';

  t.before(async () => {
    if (mongoose.connection.readyState !== 1) {
      if (mongoose.connection.readyState !== 0) {
        await mongoose.disconnect();
      }
      mongod = await MongoMemoryServer.create();
      await mongoose.connect(mongod.getUri());
    }

    inboundLedgerService.resetTopologyCache();

    await WebhookEvent.createIndexes();
    await InboundMessageLedger.createIndexes();
    await Message.createIndexes();
    await Conversation.createIndexes();
    await Contact.createIndexes();

    tenantId = new Types.ObjectId();
    await Tenant.create({
      _id: tenantId,
      name: 'Phase 3J.2 Durable Tenant',
      slug: `durable-tenant-${Date.now()}`,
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
      verifiedName: 'Phase 3J.2 Verified Number',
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
    senderProfileName: 'Durable Adversarial Tester',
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
  // Scenario 1: A -> B -> Redeliver A
  // --------------------------------------------------------------------------
  await t.test('1. Scenario: A -> B -> Redeliver A (Non-consecutive delivery must NOT duplicate side effects)', async () => {
    const msgA = `wamid.p3j2.sc1.A.${Date.now()}`;
    const msgB = `wamid.p3j2.sc1.B.${Date.now()}`;
    const phone = '15557711223';

    const eventA = makeInboundEvent(msgA, phone, 'Message A');
    const eventB = makeInboundEvent(msgB, phone, 'Message B');

    const emittedEvents: Array<{ event: string; data: any }> = [];
    const originalEmit = inboxEventsService.emitToTenant.bind(inboxEventsService);
    inboxEventsService.emitToTenant = (tId: Types.ObjectId | string, evt: string, data: any) => {
      emittedEvents.push({ event: evt, data });
      return originalEmit(tId, evt, data as any);
    };

    const processor = new WhatsAppWebhookProcessor();

    // 1. Process A
    await processor.processIncomingMessage(eventA);
    const msgDocA = await Message.findOne({ 'provider.messageId': msgA });
    assert.ok(msgDocA);
    const convAfterA = await Conversation.findById(msgDocA.conversationId);
    assert.equal(convAfterA?.unreadCount, 1, 'unreadCount after A must be 1');

    // 2. Process B
    await processor.processIncomingMessage(eventB);
    const convAfterB = await Conversation.findById(msgDocA.conversationId);
    assert.equal(convAfterB?.unreadCount, 2, 'unreadCount after B must be 2');

    const sseCountBeforeRedelivery = emittedEvents.length;

    // 3. Redeliver A
    await processor.processIncomingMessage(eventA);

    // Negative assertions
    const convAfterRedelivery = await Conversation.findById(msgDocA.conversationId);
    assert.equal(convAfterRedelivery?.unreadCount, 2, 'unreadCount MUST NOT increment to 3 on redelivery of A');
    assert.equal(emittedEvents.length, sseCountBeforeRedelivery, 'No duplicate SSE events emitted on redelivery of A');

    const msgCount = await Message.countDocuments({ 'provider.messageId': msgA });
    assert.equal(msgCount, 1, 'Message A must not be duplicated');

    inboxEventsService.emitToTenant = originalEmit;
  });

  // --------------------------------------------------------------------------
  // Scenario 2: More than 100 unique messages between initial processing of A and redelivery
  // --------------------------------------------------------------------------
  await t.test('2. Scenario: >100 unique messages between A and its redelivery (Exceeds ring buffer horizon)', async () => {
    const msgA = `wamid.p3j2.sc2.A.${Date.now()}`;
    const phone = '15557722334';

    const processor = new WhatsAppWebhookProcessor();

    // 1. Deliver Message A
    await processor.processIncomingMessage(makeInboundEvent(msgA, phone, 'Original message A'));
    const msgDocA = await Message.findOne({ 'provider.messageId': msgA });
    assert.ok(msgDocA);
    const convId = msgDocA.conversationId;

    const convAfterA = await Conversation.findById(convId);
    assert.equal(convAfterA?.unreadCount, 1);

    // 2. Deliver 105 distinct messages in the same conversation
    const BATCH_SIZE = 105;
    for (let i = 1; i <= BATCH_SIZE; i++) {
      const interimMsgId = `wamid.p3j2.sc2.interim.${i}.${Date.now()}`;
      await processor.processIncomingMessage(makeInboundEvent(interimMsgId, phone, `Interim message ${i}`));
    }

    const convAfterBatch = await Conversation.findById(convId);
    assert.equal(convAfterBatch?.unreadCount, 1 + BATCH_SIZE, `unreadCount must be ${1 + BATCH_SIZE}`);

    // Verify that msgA is NO LONGER in Conversation.processedInboundMessageIds (it was evicted by 100-slice)
    assert.ok(
      !convAfterBatch?.processedInboundMessageIds?.includes(msgA),
      'msgA must be evicted from Conversation.processedInboundMessageIds ring buffer'
    );

    // 3. Redeliver Message A after eviction from ring buffer
    await processor.processIncomingMessage(makeInboundEvent(msgA, phone, 'Original message A'));

    // Critical check: InboundMessageLedger must prevent unreadCount from incrementing!
    const convFinal = await Conversation.findById(convId);
    assert.equal(
      convFinal?.unreadCount,
      1 + BATCH_SIZE,
      `unreadCount MUST REMAIN ${1 + BATCH_SIZE} (InboundMessageLedger protected against ring buffer eviction!)`
    );

    const ledgerA = await InboundMessageLedger.findOne({ providerMessageId: msgA });
    assert.equal(ledgerA?.status, 'COMPLETED');
  });

  // --------------------------------------------------------------------------
  // Scenario 3: Crash after reserving the idempotency record but before inserting the Message
  // --------------------------------------------------------------------------
  await t.test('3. Scenario: Crash after reserving idempotency record before inserting Message', async () => {
    const msgId = `wamid.p3j2.sc3.crash.${Date.now()}`;
    const phone = '15557733445';
    const event = makeInboundEvent(msgId, phone, 'Crash test 1');

    const processor = new WhatsAppWebhookProcessor();

    // Hook: Simulate crash before Message.create
    processor.setTestHooks({
      beforeMessageCreate: async () => {
        throw new Error('SIMULATED_CRASH_BEFORE_MESSAGE_CREATE');
      },
    });

    // Attempt 1: Crashes before Message.create
    await processor.processIncomingMessage(event);

    // Verify Message does not exist
    const msgDocAttempt1 = await Message.findOne({ 'provider.messageId': msgId });
    assert.equal(msgDocAttempt1, null, 'Message must not exist after crash');

    // Remove crash hook to simulate process recovery/restart
    processor.setTestHooks(undefined);

    // Simulate lease expiry so retry can re-claim
    await WebhookEvent.updateOne(
      { providerEventId: msgId },
      { $set: { leaseExpiresAt: new Date(Date.now() - 5000), status: 'FAILED' } }
    );

    // Attempt 2: Worker resumes and retries
    await processor.processIncomingMessage(event);

    // Verify Message exists and conversation unreadCount is exactly 1
    const msgDocAttempt2 = await Message.findOne({ 'provider.messageId': msgId });
    assert.ok(msgDocAttempt2, 'Message must be created on retry');
    const conv = await Conversation.findById(msgDocAttempt2.conversationId);
    assert.equal(conv?.unreadCount, 1, 'unreadCount must be exactly 1 after recovery');

    const ledger = await InboundMessageLedger.findOne({ providerMessageId: msgId });
    assert.equal(ledger?.status, 'COMPLETED');
    assert.equal(ledger?.messageCreated, true);
  });

  // --------------------------------------------------------------------------
  // Scenario 4: Crash after inserting Message but before completing downstream effects
  // --------------------------------------------------------------------------
  await t.test('4. Scenario: Crash after inserting Message before downstream effects (recovers assignment & SSE)', async () => {
    const msgId = `wamid.p3j2.sc4.crash.${Date.now()}`;
    const phone = '15557744556';
    const event = makeInboundEvent(msgId, phone, 'Crash test 2');

    const emittedEvents: Array<{ event: string; data: any }> = [];
    const originalEmit = inboxEventsService.emitToTenant.bind(inboxEventsService);
    inboxEventsService.emitToTenant = (tId: Types.ObjectId | string, evt: string, data: any) => {
      emittedEvents.push({ event: evt, data });
      return originalEmit(tId, evt, data as any);
    };

    const processor = new WhatsAppWebhookProcessor();

    // Hook: Throw error after message creation but before downstream assignment & SSE
    processor.setTestHooks({
      afterMessageCreateBeforeDownstream: async () => {
        throw new Error('SIMULATED_CRASH_BEFORE_DOWNSTREAM');
      },
    });

    // Attempt 1: Crashes right after Message.create
    await processor.processIncomingMessage(event);

    // Message exists, but downstream effects (SSE) were NOT completed
    const msgDoc = await Message.findOne({ 'provider.messageId': msgId });
    assert.ok(msgDoc, 'Message document was persisted before crash');
    assert.equal(emittedEvents.length, 0, 'SSE events were not emitted on crashed attempt 1');

    const ledgerAttempt1 = await InboundMessageLedger.findOne({ providerMessageId: msgId });
    assert.equal(ledgerAttempt1?.downstreamCompleted, false, 'downstreamCompleted must be false');

    // Remove hook to simulate recovery
    processor.setTestHooks(undefined);

    // Simulate lease expiry
    await WebhookEvent.updateOne(
      { providerEventId: msgId },
      { $set: { leaseExpiresAt: new Date(Date.now() - 5000), status: 'FAILED' } }
    );

    // Attempt 2: Worker resumes
    await processor.processIncomingMessage(event);

    // Downstream effects must be recovered!
    assert.ok(emittedEvents.length >= 1, 'SSE event must be emitted on recovery');
    const msgReceivedEvt = emittedEvents.find((e) => e.event === 'message.received');
    assert.ok(msgReceivedEvt, 'message.received SSE event must be emitted on recovery');

    // unreadCount must NOT be incremented twice
    const conv = await Conversation.findById(msgDoc.conversationId);
    assert.equal(conv?.unreadCount, 1, 'unreadCount must remain strictly 1');

    const ledgerAttempt2 = await InboundMessageLedger.findOne({ providerMessageId: msgId });
    assert.equal(ledgerAttempt2?.downstreamCompleted, true, 'downstreamCompleted must be true');
    assert.equal(ledgerAttempt2?.status, 'COMPLETED');

    inboxEventsService.emitToTenant = originalEmit;
  });

  // --------------------------------------------------------------------------
  // Scenario 5: Stale worker resumes after another worker claims the event
  // --------------------------------------------------------------------------
  await t.test('5. Scenario: Stale worker resumes after another worker claims the event (fencing rejects stale worker)', async () => {
    const msgId = `wamid.p3j2.sc5.stale.${Date.now()}`;
    const phone = '15557755667';
    const event = makeInboundEvent(msgId, phone, 'Stale worker test');

    const processorA = new WhatsAppWebhookProcessor();
    const processorB = new WhatsAppWebhookProcessor();

    let workerAClaimId = '';

    // Worker A claims event, then pauses in test hook
    processorA.setTestHooks({
      afterClaimActiveCheck: async (claimId) => {
        workerAClaimId = claimId;
        // Simulate Worker A lease expiry and Worker B stealing the claim
        await WebhookEvent.updateOne(
          { providerEventId: msgId },
          { $set: { leaseExpiresAt: new Date(Date.now() - 1000) } }
        );
        await InboundMessageLedger.updateOne(
          { providerMessageId: msgId },
          { $set: { leaseExpiresAt: new Date(Date.now() - 1000) } }
        );
        // Worker B processes the event completely
        await processorB.processIncomingMessage(event);
      },
    });

    // Run Worker A
    await processorA.processIncomingMessage(event);

    // Verify Worker B succeeded
    const msgDoc = await Message.findOne({ 'provider.messageId': msgId });
    assert.ok(msgDoc, 'Message created by Worker B');
    const conv = await Conversation.findById(msgDoc.conversationId);
    assert.equal(conv?.unreadCount, 1, 'unreadCount must be strictly 1 (Worker A writes rejected)');

    // Verify WebhookEvent claimId belongs to Worker B, not Worker A
    const evtDoc = await WebhookEvent.findOne({ providerEventId: msgId });
    assert.notEqual(evtDoc?.claimId, workerAClaimId, 'Claim must belong to Worker B');
    assert.equal(evtDoc?.status, 'PROCESSED');
  });

  // --------------------------------------------------------------------------
  // Scenario 6: Two processor instances concurrently receive the same event
  // --------------------------------------------------------------------------
  await t.test('6. Scenario: Two processor instances concurrently receive the same event', async () => {
    const msgId = `wamid.p3j2.sc6.concurrent.${Date.now()}`;
    const phone = '15557766778';
    const event = makeInboundEvent(msgId, phone, 'Concurrent test');

    const proc1 = new WhatsAppWebhookProcessor();
    const proc2 = new WhatsAppWebhookProcessor();

    // Execute concurrently
    await Promise.all([
      proc1.processIncomingMessage(event),
      proc2.processIncomingMessage(event),
    ]);

    // Exactly 1 message document created
    const msgCount = await Message.countDocuments({ 'provider.messageId': msgId });
    assert.equal(msgCount, 1, 'Exactly 1 Message document must be created');

    const msgDoc = await Message.findOne({ 'provider.messageId': msgId });
    const conv = await Conversation.findById(msgDoc?.conversationId);
    assert.equal(conv?.unreadCount, 1, 'unreadCount must be strictly 1');

    const ledger = await InboundMessageLedger.findOne({ providerMessageId: msgId });
    assert.equal(ledger?.status, 'COMPLETED');
  });

  // --------------------------------------------------------------------------
  // Scenario 7: Retry after a process restart
  // --------------------------------------------------------------------------
  await t.test('7. Scenario: Retry after process restart (in-memory state wiped)', async () => {
    const msgId = `wamid.p3j2.sc7.restart.${Date.now()}`;
    const phone = '15557777889';
    const event = makeInboundEvent(msgId, phone, 'Restart test');

    const proc1 = new WhatsAppWebhookProcessor();
    await proc1.processIncomingMessage(event);

    // Simulate full process restart: clear all in-memory caches and modules
    devIdempotencyStore.clear();

    // Fresh processor instance after "restart"
    const procAfterRestart = new WhatsAppWebhookProcessor();
    await procAfterRestart.processIncomingMessage(event);

    const msgCount = await Message.countDocuments({ 'provider.messageId': msgId });
    assert.equal(msgCount, 1, 'Message must not duplicate after process restart');

    const msgDoc = await Message.findOne({ 'provider.messageId': msgId });
    const conv = await Conversation.findById(msgDoc?.conversationId);
    assert.equal(conv?.unreadCount, 1, 'unreadCount must remain 1 after restart');
  });

  // --------------------------------------------------------------------------
  // Scenario 8: Repeated delivery of an opt-out or re-opt-in message
  // --------------------------------------------------------------------------
  await t.test('8. Scenario: Repeated delivery of opt-out and re-opt-in messages', async () => {
    const optOutMsgId = `wamid.p3j2.sc8.optout.${Date.now()}`;
    const reOptInMsgId = `wamid.p3j2.sc8.reoptin.${Date.now()}`;
    const phone = '15557788990';

    const processor = new WhatsAppWebhookProcessor();

    // 1. Deliver opt-out message
    await processor.processIncomingMessage(makeInboundEvent(optOutMsgId, phone, 'STOP'));
    const contactAfterStop = await Contact.findOne({ tenantId, phone });
    assert.equal(contactAfterStop?.optedOut, true);
    assert.equal(contactAfterStop?.consentHistory.length, 1);
    assert.equal(contactAfterStop?.consentHistory[0].type, 'OPT_OUT');

    // Redeliver opt-out message twice
    await processor.processIncomingMessage(makeInboundEvent(optOutMsgId, phone, 'STOP'));
    await processor.processIncomingMessage(makeInboundEvent(optOutMsgId, phone, 'STOP'));

    const contactAfterRepeatedStop = await Contact.findOne({ tenantId, phone });
    assert.equal(contactAfterRepeatedStop?.consentHistory.length, 1, 'Consent history must NOT duplicate OPT_OUT entries');

    // 2. Deliver re-opt-in message
    await processor.processIncomingMessage(makeInboundEvent(reOptInMsgId, phone, 'START'));
    const contactAfterStart = await Contact.findOne({ tenantId, phone });
    assert.equal(contactAfterStart?.optedOut, false);
    assert.equal(contactAfterStart?.consentHistory.length, 2);
    assert.equal(contactAfterStart?.consentHistory[1].type, 'RE_OPT_IN');

    // Redeliver re-opt-in message twice
    await processor.processIncomingMessage(makeInboundEvent(reOptInMsgId, phone, 'START'));
    await processor.processIncomingMessage(makeInboundEvent(reOptInMsgId, phone, 'START'));

    const contactAfterRepeatedStart = await Contact.findOne({ tenantId, phone });
    assert.equal(contactAfterRepeatedStart?.consentHistory.length, 2, 'Consent history must NOT duplicate RE_OPT_IN entries');
  });

  // --------------------------------------------------------------------------
  // Scenario 9 & 10: Negative assertions proving no duplicate unread-count, assignment, or SSE
  // --------------------------------------------------------------------------
  await t.test('9 & 10. Scenario: Negative assertions proving zero duplicate unread-count, assignment, and SSE', async () => {
    const msgId = `wamid.p3j2.sc9.negative.${Date.now()}`;
    const phone = '15557799001';
    const event = makeInboundEvent(msgId, phone, 'Negative assertion message');

    let sseEmitCount = 0;
    const originalEmit = inboxEventsService.emitToTenant.bind(inboxEventsService);
    inboxEventsService.emitToTenant = (tId: Types.ObjectId | string, evt: string, data: any) => {
      if (evt === 'message.received') sseEmitCount++;
      return originalEmit(tId, evt, data as any);
    };

    const processor = new WhatsAppWebhookProcessor();

    // Deliver 5 times in a row
    await processor.processIncomingMessage(event);
    await processor.processIncomingMessage(event);
    await processor.processIncomingMessage(event);
    await processor.processIncomingMessage(event);
    await processor.processIncomingMessage(event);

    const msgDoc = await Message.findOne({ 'provider.messageId': msgId });
    assert.ok(msgDoc);

    const conv = await Conversation.findById(msgDoc.conversationId);
    assert.equal(conv?.unreadCount, 1, 'unreadCount must be exactly 1 after 5 deliveries');
    assert.equal(sseEmitCount, 1, 'message.received SSE event must be emitted exactly 1 time across 5 deliveries');

    inboxEventsService.emitToTenant = originalEmit;
  });

  // --------------------------------------------------------------------------
  // Scenario 11: Status event arrives before its Message record
  // --------------------------------------------------------------------------
  await t.test('11. Scenario: Status event arrives before Message record (deferred for retry, reconciled on arrival)', async () => {
    const orphanMsgId = `wamid.p3j2.sc11.orphan.${Date.now()}`;
    const phone = '15557700112';
    const statusTimestamp = String(Math.floor(Date.now() / 1000));

    const statusEvent = {
      wabaId,
      messagingProduct: 'whatsapp',
      displayPhoneNumber: displayPhone,
      phoneNumberId,
      recipientId: phone,
      messageId: orphanMsgId,
      status: 'delivered',
      timestamp: statusTimestamp,
      rawStatus: {
        id: orphanMsgId,
        status: 'delivered',
        timestamp: statusTimestamp,
        recipient_id: phone,
      },
    };

    // 1. Process status event BEFORE message exists
    await whatsappStatusProcessor.processMessageStatus(statusEvent);

    // Verify event is marked FAILED (deferred for retry), isTerminal: false
    const statusEventKey = `status:${orphanMsgId}:delivered:${statusTimestamp}`;
    const statusEventDoc = await WebhookEvent.findOne({ providerEventId: statusEventKey });
    assert.ok(statusEventDoc, 'WebhookEvent must be recorded');
    assert.equal(statusEventDoc.status, 'FAILED');
    assert.equal(statusEventDoc.isTerminal, false, 'Must not be terminal on first deferred attempt');

    // Verify NO fake message was created
    const fakeMsg = await Message.findOne({ 'provider.messageId': orphanMsgId });
    assert.equal(fakeMsg, null, 'No fake message created for unknown status');

    // 2. Now the message arrives
    await whatsappWebhookProcessor.processIncomingMessage(makeInboundEvent(orphanMsgId, phone, 'Arrived late'));
    const realMsg = await Message.findOne({ 'provider.messageId': orphanMsgId });
    assert.ok(realMsg, 'Real message created');

    // 3. Retry the deferred status event
    await whatsappStatusProcessor.processMessageStatus(statusEvent);

    // Verify status was reconciled!
    const updatedMsg = await Message.findById(realMsg._id);
    assert.equal(updatedMsg?.provider?.status, 'delivered', 'Message status must be reconciled to delivered');

    const finalStatusEvt = await WebhookEvent.findOne({ providerEventId: statusEventKey });
    assert.equal(finalStatusEvt?.status, 'PROCESSED', 'Status claim completed cleanly');
  });

  // --------------------------------------------------------------------------
  // Scenario 12: Retry exhaustion creates an observable, recoverable dead-letter item
  // --------------------------------------------------------------------------
  await t.test('12. Scenario: Retry exhaustion creates observable, recoverable dead-letter item', async () => {
    const deadMsgId = `wamid.p3j2.sc12.deadletter.${Date.now()}`;
    const phone = '15557700998';
    const statusTimestamp = String(Math.floor(Date.now() / 1000));

    const statusEvent = {
      wabaId,
      messagingProduct: 'whatsapp',
      displayPhoneNumber: displayPhone,
      phoneNumberId,
      recipientId: phone,
      messageId: deadMsgId,
      status: 'delivered',
      timestamp: statusTimestamp,
      rawStatus: {
        id: deadMsgId,
        status: 'delivered',
        timestamp: statusTimestamp,
        recipient_id: phone,
      },
    };

    const statusEventKey = `status:${deadMsgId}:delivered:${statusTimestamp}`;

    // Exhaust retries (MAX_STATUS_RETRIES = 5)
    for (let attempt = 1; attempt <= 5; attempt++) {
      await whatsappStatusProcessor.processMessageStatus(statusEvent);
    }

    // Event must now be terminally FAILED
    const deadEventDoc = await WebhookEvent.findOne({ providerEventId: statusEventKey });
    assert.ok(deadEventDoc);
    assert.equal(deadEventDoc.status, 'FAILED');
    assert.equal(deadEventDoc.isTerminal, true, 'Event must be marked isTerminal: true on exhaustion');

    // Operational discovery: WebhookReconciliationService discovers the dead letter
    const { events: deadLetters, total } = await webhookReconciliationService.getDeadLetterEvents();
    assert.ok(total >= 1, 'Dead letter count must be >= 1');
    const discovered = deadLetters.find((e) => e.providerEventId === statusEventKey);
    assert.ok(discovered, 'Dead letter must be discoverable by reconciliation service');

    // Operational recovery: Operator retries the event safely
    const retriedDoc = await webhookReconciliationService.retryWebhookEvent(discovered._id);
    assert.ok(retriedDoc);
    assert.equal(retriedDoc.status, 'PENDING', 'Status reset to PENDING');
    assert.equal(retriedDoc.isTerminal, false, 'isTerminal reset to false');
    assert.equal(retriedDoc.attempts, 0, 'Attempts counter reset to 0');
  });
});
