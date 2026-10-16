import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose, { Types } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { whatsappWebhookProcessor, WhatsAppWebhookProcessor } from '../src/services/webhook/whatsappWebhookProcessor';
import { whatsappStatusProcessor } from '../src/services/webhook/whatsappStatusProcessor';
import { webhookClaimManager } from '../src/services/webhook/webhookClaimManager';
import { devIdempotencyStore } from '../src/services/whatsappWebhook.service';
import {
  WebhookEvent,
  Message,
  Contact,
  Conversation,
  WhatsAppNumber,
  WhatsAppAccount,
  Campaign,
  CampaignRecipient,
  Tenant,
} from '../src/models';

/**
 * ============================================================================
 * PHASE 3H REGRESSION TEST SUITE: WEBHOOK IDEMPOTENCY & CONCURRENCY REMEDIATION
 * ============================================================================
 * Validates atomic, database-backed webhook claiming and idempotency across
 * concurrent deliveries, multiple independent processor instances, and failure modes:
 *
 * Scenarios Tested:
 * 1. Two concurrent deliveries of the same incoming message
 * 2. Two concurrent deliveries of the same status event
 * 3. The same event delivered to two independent processor instances sharing the same DB
 * 4. Duplicate provider message IDs under concurrent inserts (sparse unique index)
 * 5. Crash or failure after claim acquisition (state retained in PROCESSING)
 * 6. Lease expiration and safe recovery by a second worker
 * 7. Fencing token rejection: stale worker attempting completion after lease reassignment
 * 8. Recovery when message exists in DB but claim was not completed (zero duplicate side effects)
 * 9. Duplicate delivery after successful processing (ALREADY_PROCESSED short-circuit)
 * 10. Safe retry recovery after a transient error (FAILED state reclaiming)
 * 11. Duplicate-key E11000 handling during concurrent event claiming & message insertion
 * 12. Status-event replay and out-of-order monotonic status progression protection
 * ============================================================================
 */

test('▶ Phase 3H: Targeted Webhook Idempotency & Multi-Instance Concurrency Suite', async (t) => {
  let mongod: MongoMemoryServer | null = null;
  let tenantId: Types.ObjectId;
  let account: any;
  let numberDoc: any;
  let contactDoc: any;
  let conversationDoc: any;
  const phoneNumberId = '109988776655443';
  const displayPhone = '+15550199222';
  const wabaId = 'waba_phase3h_test';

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

    tenantId = new Types.ObjectId();
    await Tenant.create({
      _id: tenantId,
      name: 'Phase 3H Idempotency Tenant',
      slug: `idempotency-tenant-${Date.now()}`,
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
      verifiedName: 'Phase 3H Verified Number',
      qualityRating: 'GREEN',
      status: 'CONNECTED',
    });

    contactDoc = await Contact.create({
      tenantId,
      phone: '15551239999',
      name: 'Test Contact',
      stage: 'NEW_LEAD',
    });

    conversationDoc = await Conversation.create({
      tenantId,
      contactId: contactDoc._id,
      whatsappNumberId: numberDoc._id,
      status: 'OPEN',
    });
  });

  t.after(async () => {
    // Preserve shared MongoDB instance for subsequent suites in same process runner
  });

  t.beforeEach(async () => {
    devIdempotencyStore.clear();
  });

  // --------------------------------------------------------------------------
  // 1. Two concurrent deliveries of the same incoming message
  // --------------------------------------------------------------------------
  await t.test('1. Two concurrent deliveries of the same incoming message produce exactly 1 Message and 1 side effect', async () => {
    const messageId = `wamid.concurrent.${Date.now()}`;
    const senderWaId = '15551230001';

    const event = {
      wabaId,
      messagingProduct: 'whatsapp',
      displayPhoneNumber: displayPhone,
      phoneNumberId,
      senderWaId,
      senderProfileName: 'Alice Inbound',
      messageId,
      timestamp: String(Math.floor(Date.now() / 1000)),
      messageType: 'text',
      textBody: 'Hello concurrent world',
      rawMessage: {
        from: senderWaId,
        id: messageId,
        timestamp: String(Math.floor(Date.now() / 1000)),
        type: 'text',
        text: { body: 'Hello concurrent world' },
      },
    };

    // Fire both deliveries concurrently
    const [res1, res2] = await Promise.allSettled([
      whatsappWebhookProcessor.processIncomingMessage(event),
      whatsappWebhookProcessor.processIncomingMessage(event),
    ]);

    assert.strictEqual(res1.status, 'fulfilled');
    assert.strictEqual(res2.status, 'fulfilled');

    // Exactly 1 message document must exist
    const messages = await Message.find({ 'provider.messageId': messageId });
    assert.strictEqual(messages.length, 1, 'Only one Message record must be created');

    // Conversation unread count must be exactly 1, not 2
    const conversation = await Conversation.findById(messages[0].conversationId);
    assert.ok(conversation);
    assert.strictEqual(conversation.unreadCount, 1, 'Unread count must be incremented exactly once');

    // Exactly 1 WebhookEvent must exist in PROCESSED status
    const events = await WebhookEvent.find({ provider: 'WHATSAPP', providerEventId: messageId });
    assert.strictEqual(events.length, 1);
    assert.strictEqual(events[0].status, 'PROCESSED');
    assert.strictEqual(events[0].processed, true);
  });

  // --------------------------------------------------------------------------
  // 2. Two concurrent deliveries of the same status event
  // --------------------------------------------------------------------------
  await t.test('2. Two concurrent deliveries of the same status event process idempotently', async () => {
    const messageId = `wamid.status.${Date.now()}`;
    const statusTimestamp = String(Math.floor(Date.now() / 1000));

    // Seed outbound message in 'sent' status
    const message = await Message.create({
      tenantId,
      contactId: contactDoc._id,
      conversationId: conversationDoc._id,
      whatsappNumberId: numberDoc._id,
      direction: 'OUTBOUND',
      type: 'TEXT',
      content: { text: 'Outbound update test' },
      provider: {
        messageId,
        status: 'sent',
        timestamp: new Date(),
      },
    });

    const statusEvent = {
      wabaId,
      messagingProduct: 'whatsapp',
      displayPhoneNumber: displayPhone,
      phoneNumberId,
      recipientId: '15551239999',
      messageId,
      status: 'delivered',
      timestamp: statusTimestamp,
      rawStatus: {
        id: messageId,
        status: 'delivered',
        timestamp: statusTimestamp,
        recipient_id: '15551239999',
      },
    };

    // Execute concurrently
    const [res1, res2] = await Promise.allSettled([
      whatsappStatusProcessor.processMessageStatus(statusEvent),
      whatsappStatusProcessor.processMessageStatus(statusEvent),
    ]);

    assert.strictEqual(res1.status, 'fulfilled');
    assert.strictEqual(res2.status, 'fulfilled');

    const updatedMsg = await Message.findById(message._id);
    assert.strictEqual(updatedMsg?.provider?.status, 'delivered');

    const statusKey = `status:${messageId}:delivered:${statusTimestamp}`;
    const events = await WebhookEvent.find({ provider: 'WHATSAPP', providerEventId: statusKey });
    assert.strictEqual(events.length, 1);
    assert.strictEqual(events[0].status, 'PROCESSED');
  });

  // --------------------------------------------------------------------------
  // 3. The same event delivered to two independent processor instances sharing the same DB
  // --------------------------------------------------------------------------
  await t.test('3. Two independent processor instances sharing the same DB safely handle duplicate events', async () => {
    const processorA = new WhatsAppWebhookProcessor();
    const processorB = new WhatsAppWebhookProcessor();

    const messageId = `wamid.dual.processor.${Date.now()}`;
    const senderWaId = '15559876543';

    const event = {
      wabaId,
      messagingProduct: 'whatsapp',
      displayPhoneNumber: displayPhone,
      phoneNumberId,
      senderWaId,
      senderProfileName: 'Dual Instance Tester',
      messageId,
      timestamp: String(Math.floor(Date.now() / 1000)),
      messageType: 'text',
      textBody: 'Message to two independent instances',
      rawMessage: {
        from: senderWaId,
        id: messageId,
        timestamp: String(Math.floor(Date.now() / 1000)),
        type: 'text',
        text: { body: 'Message to two independent instances' },
      },
    };

    // Fire across two distinct instances simultaneously
    await Promise.all([
      processorA.processIncomingMessage(event),
      processorB.processIncomingMessage(event),
    ]);

    const messages = await Message.find({ 'provider.messageId': messageId });
    assert.strictEqual(messages.length, 1, 'Only one instance must create the message');

    const webhookEvent = await WebhookEvent.findOne({ provider: 'WHATSAPP', providerEventId: messageId });
    assert.ok(webhookEvent);
    assert.strictEqual(webhookEvent.status, 'PROCESSED');
  });

  // --------------------------------------------------------------------------
  // 4. Duplicate provider message IDs under concurrent inserts (sparse unique index)
  // --------------------------------------------------------------------------
  await t.test('4. Database unique sparse index rejects duplicate provider.messageId under concurrent inserts', async () => {
    const duplicateMessageId = `wamid.unique.test.${Date.now()}`;

    const [res1, res2] = await Promise.allSettled([
      Message.create({
        tenantId,
        contactId: contactDoc._id,
        conversationId: conversationDoc._id,
        whatsappNumberId: numberDoc._id,
        direction: 'INBOUND',
        type: 'TEXT',
        content: { text: 'Direct insert A' },
        provider: { messageId: duplicateMessageId, status: 'received' },
      }),
      Message.create({
        tenantId,
        contactId: contactDoc._id,
        conversationId: conversationDoc._id,
        whatsappNumberId: numberDoc._id,
        direction: 'INBOUND',
        type: 'TEXT',
        content: { text: 'Direct insert B' },
        provider: { messageId: duplicateMessageId, status: 'received' },
      }),
    ]);

    // One must fulfill and one must reject with duplicate key error code 11000
    const fulfilled = [res1, res2].filter((r) => r.status === 'fulfilled');
    const rejected = [res1, res2].filter((r) => r.status === 'rejected');

    assert.strictEqual(fulfilled.length, 1, 'Exactly one concurrent insert must succeed');
    assert.strictEqual(rejected.length, 1, 'Exactly one concurrent insert must be rejected');
    assert.strictEqual((rejected[0] as PromiseRejectedResult).reason?.code, 11000);
  });

  // --------------------------------------------------------------------------
  // 5. Crash or failure after claim acquisition
  // --------------------------------------------------------------------------
  await t.test('5. Crash after claim acquisition leaves event in PROCESSING with active lease', async () => {
    const eventId = `event.crash.${Date.now()}`;

    // Worker acquires claim
    const claim = await webhookClaimManager.acquireClaim({
      provider: 'WHATSAPP',
      providerEventId: eventId,
      eventType: 'messages',
      payload: { crash: true },
      leaseDurationMs: 15000,
    });

    assert.strictEqual(claim.status, 'CLAIMED');
    if (claim.status === 'CLAIMED') {
      assert.ok(claim.claimId);
      assert.strictEqual(claim.event.status, 'PROCESSING');
      assert.strictEqual(claim.event.attempts, 1);
      assert.ok(claim.event.leaseExpiresAt);
      assert.ok(claim.event.leaseExpiresAt.getTime() > Date.now());
    }

    // Verify DB state
    const saved = await WebhookEvent.findOne({ provider: 'WHATSAPP', providerEventId: eventId });
    assert.strictEqual(saved?.status, 'PROCESSING');
    assert.strictEqual(saved?.processed, false);
  });

  // --------------------------------------------------------------------------
  // 6. Lease expiration and safe recovery
  // --------------------------------------------------------------------------
  await t.test('6. Expired lease is safely recovered by a new worker with incremented attempts', async () => {
    const eventId = `event.lease.expired.${Date.now()}`;

    // Worker 1 acquires claim with an immediate expiration in the past
    const claim1 = await webhookClaimManager.acquireClaim({
      provider: 'WHATSAPP',
      providerEventId: eventId,
      eventType: 'messages',
      payload: { test: 1 },
      leaseDurationMs: -1000, // Expired immediately
    });
    assert.strictEqual(claim1.status, 'CLAIMED');

    // Worker 2 attempts to claim the event
    const claim2 = await webhookClaimManager.acquireClaim({
      provider: 'WHATSAPP',
      providerEventId: eventId,
      eventType: 'messages',
      payload: { test: 1 },
      leaseDurationMs: 30000,
    });

    assert.strictEqual(claim2.status, 'CLAIMED');
    if (claim1.status === 'CLAIMED' && claim2.status === 'CLAIMED') {
      assert.notStrictEqual(claim1.claimId, claim2.claimId, 'Worker 2 must have a new fencing claimId');
      assert.strictEqual(claim2.event.attempts, 2, 'Attempts must increment on lease recovery');
    }
  });

  // --------------------------------------------------------------------------
  // 7. Stale worker attempting to complete after another worker acquires the lease (Fencing token)
  // --------------------------------------------------------------------------
  await t.test('7. Fencing token rejects stale worker attempting to complete after lease reassignment', async () => {
    const eventId = `event.fencing.${Date.now()}`;

    // Worker 1 acquires lease
    const claim1 = await webhookClaimManager.acquireClaim({
      provider: 'WHATSAPP',
      providerEventId: eventId,
      eventType: 'messages',
      payload: { data: 'initial' },
      leaseDurationMs: -500, // Stale/expired
    });
    assert.strictEqual(claim1.status, 'CLAIMED');

    // Worker 2 acquires the expired lease
    const claim2 = await webhookClaimManager.acquireClaim({
      provider: 'WHATSAPP',
      providerEventId: eventId,
      eventType: 'messages',
      payload: { data: 'recovered' },
      leaseDurationMs: 30000,
    });
    assert.strictEqual(claim2.status, 'CLAIMED');

    if (claim1.status === 'CLAIMED' && claim2.status === 'CLAIMED') {
      // Stale Worker 1 attempts to complete using its old claimId
      const staleCompleted = await webhookClaimManager.completeClaim(claim1.event._id, claim1.claimId);
      assert.strictEqual(staleCompleted, false, 'Stale worker claim completion must be rejected by fencing');

      // Verify event is still PROCESSING under Worker 2
      const midEvent = await WebhookEvent.findById(claim1.event._id);
      assert.strictEqual(midEvent?.status, 'PROCESSING');
      assert.strictEqual(midEvent?.claimId, claim2.claimId);

      // Current Worker 2 completes using active claimId
      const validCompleted = await webhookClaimManager.completeClaim(claim2.event._id, claim2.claimId);
      assert.strictEqual(validCompleted, true, 'Active worker claim completion must succeed');

      // Final state is PROCESSED
      const finalEvent = await WebhookEvent.findById(claim1.event._id);
      assert.strictEqual(finalEvent?.status, 'PROCESSED');
      assert.strictEqual(finalEvent?.processed, true);
    }
  });

  // --------------------------------------------------------------------------
  // 8. Recovery when message exists in DB but claim was not completed
  // --------------------------------------------------------------------------
  await t.test('8. Safe recovery when Message already exists in DB completes claim with zero duplicate side effects', async () => {
    const messageId = `wamid.preexisting.${Date.now()}`;
    const senderWaId = '15554443322';

    // Seed existing message in database (simulating a crash right after Message.create)
    const existingMsg = await Message.create({
      tenantId,
      contactId: contactDoc._id,
      conversationId: conversationDoc._id,
      whatsappNumberId: numberDoc._id,
      direction: 'INBOUND',
      type: 'TEXT',
      content: { text: 'Pre-existing message' },
      provider: { messageId, status: 'received' },
    });

    const event = {
      wabaId,
      messagingProduct: 'whatsapp',
      displayPhoneNumber: displayPhone,
      phoneNumberId,
      senderWaId,
      senderProfileName: 'Pre-existing Sender',
      messageId,
      timestamp: String(Math.floor(Date.now() / 1000)),
      messageType: 'text',
      textBody: 'Pre-existing message',
      rawMessage: {
        from: senderWaId,
        id: messageId,
        timestamp: String(Math.floor(Date.now() / 1000)),
        type: 'text',
        text: { body: 'Pre-existing message' },
      },
    };

    // Process retry delivery
    await whatsappWebhookProcessor.processIncomingMessage(event);

    // Verify still exactly 1 message
    const msgCount = await Message.countDocuments({ 'provider.messageId': messageId });
    assert.strictEqual(msgCount, 1);

    // Webhook event is cleanly marked PROCESSED
    const eventDoc = await WebhookEvent.findOne({ provider: 'WHATSAPP', providerEventId: messageId });
    assert.ok(eventDoc);
    assert.strictEqual(eventDoc.status, 'PROCESSED');
    assert.strictEqual(eventDoc.processed, true);
  });

  // --------------------------------------------------------------------------
  // 9. Duplicate delivery after successful processing
  // --------------------------------------------------------------------------
  await t.test('9. Duplicate delivery after successful processing immediately returns ALREADY_PROCESSED', async () => {
    const eventId = `event.already.processed.${Date.now()}`;

    // Mark event PROCESSED
    await WebhookEvent.create({
      provider: 'WHATSAPP',
      providerEventId: eventId,
      eventType: 'messages',
      payload: { done: true },
      status: 'PROCESSED',
      processed: true,
      processedAt: new Date(),
    });

    const claim = await webhookClaimManager.acquireClaim({
      provider: 'WHATSAPP',
      providerEventId: eventId,
      eventType: 'messages',
      payload: { done: true },
    });

    assert.strictEqual(claim.status, 'ALREADY_PROCESSED');
  });

  // --------------------------------------------------------------------------
  // 10. Retry after a transient error (FAILED state reclaiming)
  // --------------------------------------------------------------------------
  await t.test('10. Retry after a transient error successfully reclaims FAILED event', async () => {
    const eventId = `event.transient.fail.${Date.now()}`;

    // Worker 1 acquires claim and encounters an error
    const claim1 = await webhookClaimManager.acquireClaim({
      provider: 'WHATSAPP',
      providerEventId: eventId,
      eventType: 'messages',
      payload: { transient: true },
    });
    assert.strictEqual(claim1.status, 'CLAIMED');

    if (claim1.status === 'CLAIMED') {
      await webhookClaimManager.failClaim(claim1.event._id, claim1.claimId, 'E_TIMEOUT');
    }

    // Verify status is FAILED
    const failedEvent = await WebhookEvent.findOne({ provider: 'WHATSAPP', providerEventId: eventId });
    assert.strictEqual(failedEvent?.status, 'FAILED');
    assert.strictEqual(failedEvent?.error, 'E_TIMEOUT');

    // Retry delivery arrives
    const claim2 = await webhookClaimManager.acquireClaim({
      provider: 'WHATSAPP',
      providerEventId: eventId,
      eventType: 'messages',
      payload: { transient: true },
    });

    assert.strictEqual(claim2.status, 'CLAIMED');
    if (claim2.status === 'CLAIMED') {
      assert.strictEqual(claim2.event.status, 'PROCESSING');
      assert.strictEqual(claim2.event.attempts, 2);

      // Complete successfully on retry
      const completed = await webhookClaimManager.completeClaim(claim2.event._id, claim2.claimId);
      assert.strictEqual(completed, true);
    }
  });

  // --------------------------------------------------------------------------
  // 11. Duplicate-key E11000 handling during concurrent event claiming & message insertion
  // --------------------------------------------------------------------------
  await t.test('11. Concurrent upserts handle duplicate key E11000 gracefully', async () => {
    const eventId = `event.concurrent.upsert.${Date.now()}`;

    // Simulate 5 simultaneous workers attempting to claim the exact same fresh event ID
    const claims = await Promise.all(
      Array.from({ length: 5 }).map(() =>
        webhookClaimManager.acquireClaim({
          provider: 'WHATSAPP',
          providerEventId: eventId,
          eventType: 'messages',
          payload: { batch: true },
          leaseDurationMs: 30000,
        })
      )
    );

    const claimedCount = claims.filter((c) => c.status === 'CLAIMED').length;
    const inFlightCount = claims.filter((c) => c.status === 'IN_FLIGHT').length;

    assert.strictEqual(claimedCount, 1, 'Exactly one worker must acquire the claim');
    assert.strictEqual(inFlightCount, 4, 'Remaining workers must receive IN_FLIGHT without throwing errors');
  });

  // --------------------------------------------------------------------------
  // 12. Status-event replay and out-of-order monotonic status progression protection
  // --------------------------------------------------------------------------
  await t.test('12. Status processor rejects regressions and protects monotonic status ordering', async () => {
    const messageId = `wamid.monotonic.${Date.now()}`;

    // Seed message in 'read' status
    const message = await Message.create({
      tenantId,
      contactId: contactDoc._id,
      conversationId: conversationDoc._id,
      whatsappNumberId: numberDoc._id,
      direction: 'OUTBOUND',
      type: 'TEXT',
      content: { text: 'Monotonic status test' },
      provider: {
        messageId,
        status: 'read',
        timestamp: new Date(),
      },
    });

    // 1. Try to regress to 'delivered'
    const regressiveEvent = {
      wabaId,
      messagingProduct: 'whatsapp',
      displayPhoneNumber: displayPhone,
      phoneNumberId,
      recipientId: '15559998877',
      messageId,
      status: 'delivered',
      timestamp: String(Math.floor(Date.now() / 1000)),
      rawStatus: {
        id: messageId,
        status: 'delivered',
        timestamp: String(Math.floor(Date.now() / 1000)),
        recipient_id: '15559998877',
      },
    };

    await whatsappStatusProcessor.processMessageStatus(regressiveEvent);

    let currentMsg = await Message.findById(message._id);
    assert.strictEqual(currentMsg?.provider?.status, 'read', 'Status must not regress from read to delivered');

    // 2. Try to apply late failure to a message that was already read
    const lateFailureEvent = {
      wabaId,
      messagingProduct: 'whatsapp',
      displayPhoneNumber: displayPhone,
      phoneNumberId,
      recipientId: '15559998877',
      messageId,
      status: 'failed',
      timestamp: String(Math.floor(Date.now() / 1000) + 1),
      rawStatus: {
        id: messageId,
        status: 'failed',
        timestamp: String(Math.floor(Date.now() / 1000) + 1),
        recipient_id: '15559998877',
      },
    };

    await whatsappStatusProcessor.processMessageStatus(lateFailureEvent);

    currentMsg = await Message.findById(message._id);
    assert.strictEqual(currentMsg?.provider?.status, 'read', 'Late failure must not overwrite an already read message');
  });
});
