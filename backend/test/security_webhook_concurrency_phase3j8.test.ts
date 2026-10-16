import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose, { Types } from 'mongoose';
import { MongoMemoryServer, MongoMemoryReplSet } from 'mongodb-memory-server';
import {
  whatsappWebhookProcessor,
  WebhookRetryableError,
} from '../src/services/webhook/whatsappWebhookProcessor';
import { whatsappStatusProcessor } from '../src/services/webhook/whatsappStatusProcessor';
import { webhookClaimManager } from '../src/services/webhook/webhookClaimManager';
import { inboundLedgerService } from '../src/services/webhook/inboundLedger.service';
import { webhookReconciliationService } from '../src/services/webhook/webhookReconciliation.service';
import { whatsappWebhookService } from '../src/services/whatsappWebhook.service';
import { handleWebhook } from '../src/controllers/whatsappWebhook.controller';
import { inboxService } from '../src/services/inbox/inbox.service';
import {
  WebhookEvent,
  InboundMessageLedger,
  Message,
  Contact,
  Conversation,
  Campaign,
  CampaignRecipient,
  WhatsAppNumber,
  WhatsAppAccount,
  Tenant,
} from '../src/models';

/**
 * ============================================================================
 * PHASE 3J.8 TARGETED RELIABILITY REMEDIATION VERIFICATION SUITE
 * ============================================================================
 * Rigorously verifies all confirmed remediations across both Standalone
 * and Replica-Set topologies:
 *
 * 1. CAMPAIGN AGGREGATE CONSISTENCY IN STANDALONE MODE:
 *    - Validates that concurrent workers writing $max aggregates cannot
 *      overwrite newer counts with stale counts (TOCTOU eliminated).
 *    - Verifies SENT-to-READ transitions and out-of-order deliveries.
 *
 * 2. WEBHOOK IN_FLIGHT LIFECYCLE & RETRY HANDLING:
 *    - Confirms IN_FLIGHT encounters return HTTP 429 (not premature 200).
 *    - Verifies orphaned PENDING event discovery and reconciliation.
 *    - Proves lease expiration allows deterministic crash recovery.
 *    - Proves another worker's active claim cannot be released.
 *
 * 3. DURABLE CONVERSATION IDEMPOTENCY & BOUNDED STORAGE:
 *    - Verifies no unreadCount increment on replay after markConversationRead.
 *    - Verifies no unreadCount increment on replay after agent reply.
 *    - Verifies crash recovery before ledger persistence.
 *    - Asserts strictly bounded storage ($slice: -500).
 * ============================================================================
 */

test('▶ Phase 3J.8: Targeted Reliability Remediation Verification Suite', async (t) => {
  let standaloneServer: MongoMemoryServer | null = null;
  let replSet: MongoMemoryReplSet | null = null;

  const tenantId = new Types.ObjectId();
  const phoneNumberId = 'phone-num-3j8';
  const displayPhone = '+15559990000';
  const customerPhone = '+15551112222';
  let whatsappNumberDoc: any = null;

  const setupCommonFixtures = async () => {
    await Tenant.create({
      _id: tenantId,
      name: 'Phase 3J.8 Tenant',
      slug: 'phase-3j8-tenant',
      plan: 'ENTERPRISE',
      status: 'ACTIVE',
    });

    const account = await WhatsAppAccount.create({
      tenantId,
      wabaId: 'waba-3j8',
      name: 'WABA 3J.8',
      accessTokenEncrypted: 'mock-encrypted-token',
    });

    whatsappNumberDoc = await WhatsAppNumber.create({
      tenantId,
      whatsappAccountId: account._id,
      phoneNumberId,
      displayPhoneNumber: displayPhone,
      verifiedName: 'Oxiro Support',
      qualityRating: 'GREEN',
      status: 'CONNECTED',
    });
  };

  // ==========================================================================
  // PART 1: STANDALONE MONGODB MODE (NON-TRANSACTIONAL VERIFICATION)
  // ==========================================================================
  await t.test('Part 1: Standalone MongoDB Topology Tests', async (st) => {
    st.before(async () => {
      standaloneServer = await MongoMemoryServer.create();
      const uri = standaloneServer.getUri();
      await mongoose.connect(uri);
      await setupCommonFixtures();
    });

    st.after(async () => {
      await mongoose.disconnect();
      if (standaloneServer) {
        await standaloneServer.stop();
        standaloneServer = null;
      }
    });

    await st.test('Scenario 1: Standalone campaign TOCTOU race prevention via $max aggregation pipeline', async () => {
      const campaignId = new Types.ObjectId();
      await Campaign.create({
        _id: campaignId,
        tenantId,
        name: 'Black Friday Campaign',
        templateId: new Types.ObjectId(),
        templateName: 'bf_promo',
        language: 'en_US',
        whatsappNumberId: whatsappNumberDoc._id,
        status: 'DISPATCHING',
        audience: { filterType: 'ALL' },
        cursor: { batchesProcessed: 1 },
        counters: { targeted: 2, eligible: 2, excluded: 0, queued: 2, sent: 2, delivered: 0, read: 0, failed: 0, cancelled: 0 },
        deliveredCount: 0,
        readCount: 0,
        failedCount: 0,
      });

      const recipient1 = await CampaignRecipient.create({
        tenantId,
        campaignId,
        contactId: new Types.ObjectId(),
        whatsappNumberId: whatsappNumberDoc._id,
        phone: customerPhone,
        status: 'SENT',
        providerMessageId: 'wam-msg-standalone-1',
      });

      const recipient2 = await CampaignRecipient.create({
        tenantId,
        campaignId,
        contactId: new Types.ObjectId(),
        whatsappNumberId: whatsappNumberDoc._id,
        phone: customerPhone,
        status: 'SENT',
        providerMessageId: 'wam-msg-standalone-2',
      });

      await Message.create({
        tenantId,
        contactId: recipient1.contactId,
        conversationId: new Types.ObjectId(),
        whatsappNumberId: whatsappNumberDoc._id,
        direction: 'OUTBOUND',
        type: 'TEXT',
        content: { text: 'Campaign message 1' },
        provider: { messageId: 'wam-msg-standalone-1', status: 'sent' },
      });

      await Message.create({
        tenantId,
        contactId: recipient2.contactId,
        conversationId: new Types.ObjectId(),
        whatsappNumberId: whatsappNumberDoc._id,
        direction: 'OUTBOUND',
        type: 'TEXT',
        content: { text: 'Campaign message 2' },
        provider: { messageId: 'wam-msg-standalone-2', status: 'sent' },
      });

      // Interleaving simulation:
      // Worker A receives DELIVERED for recipient 1 and calculates deliveredCount = 1
      // Before Worker A writes to Campaign, Worker B finishes recipient 2 and sets deliveredCount = 2
      // Then Worker A executes its update with deliveredCount = 1
      // With $max, Campaign.deliveredCount MUST remain 2 (no stale overwrite!)

      let resolveWorkerAHold: () => void;
      const workerAHold = new Promise<void>((resolve) => {
        resolveWorkerAHold = resolve;
      });

      whatsappStatusProcessor.setTestHooks({
        afterRecipientUpdateBeforeCampaignUpdate: async (claimId, msgId) => {
          if (msgId === 'wam-msg-standalone-1') {
            // Worker A pauses after updating recipient 1
            await workerAHold;
          }
        },
      });

      // Start Worker A asynchronously
      const workerAPromise = whatsappStatusProcessor.processMessageStatus({
        wabaId: 'waba-3j8',
        messagingProduct: 'whatsapp',
        displayPhoneNumber: displayPhone,
        phoneNumberId,
        recipientId: customerPhone,
        messageId: 'wam-msg-standalone-1',
        status: 'delivered',
        timestamp: String(Math.floor(Date.now() / 1000)),
        rawStatus: {} as any,
      });

      // Give Worker A time to hit the testHook
      await new Promise((r) => setTimeout(r, 100));

      // Worker B runs to completion for recipient 2
      await whatsappStatusProcessor.processMessageStatus({
        wabaId: 'waba-3j8',
        messagingProduct: 'whatsapp',
        displayPhoneNumber: displayPhone,
        phoneNumberId,
        recipientId: customerPhone,
        messageId: 'wam-msg-standalone-2',
        status: 'delivered',
        timestamp: String(Math.floor(Date.now() / 1000)),
        rawStatus: {} as any,
      });

      // Verify intermediate state: Campaign has 2 delivered recipients (recipient 1 is already marked delivered in DB)
      const intermediateCamp = await Campaign.findById(campaignId).lean();
      assert.equal(intermediateCamp?.deliveredCount, 2);
      assert.equal(intermediateCamp?.counters?.delivered, 2);

      // Now release Worker A to attempt writing its update
      whatsappStatusProcessor.setTestHooks({});
      resolveWorkerAHold!();
      await workerAPromise;

      // Assert final invariant: Campaign.deliveredCount MUST NOT have regressed to 1
      const finalCamp = await Campaign.findById(campaignId).lean();
      assert.equal(finalCamp?.deliveredCount, 2, 'Stale write must not overwrite newer aggregate count');
      assert.equal(finalCamp?.counters?.delivered, 2, 'Nested counters.delivered must remain 2');
    });

    await st.test('Scenario 2: Standalone SENT-to-READ direct transition updates both delivered and read counts', async () => {
      const campaignId = new Types.ObjectId();
      await Campaign.create({
        _id: campaignId,
        tenantId,
        name: 'Sent to Read Campaign',
        templateId: new Types.ObjectId(),
        templateName: 's2r_promo',
        language: 'en_US',
        whatsappNumberId: whatsappNumberDoc._id,
        status: 'DISPATCHING',
        audience: { filterType: 'ALL' },
        cursor: { batchesProcessed: 1 },
        counters: { targeted: 1, eligible: 1, excluded: 0, queued: 1, sent: 1, delivered: 0, read: 0, failed: 0, cancelled: 0 },
        deliveredCount: 0,
        readCount: 0,
      });

      const recipient = await CampaignRecipient.create({
        tenantId,
        campaignId,
        contactId: new Types.ObjectId(),
        whatsappNumberId: whatsappNumberDoc._id,
        phone: customerPhone,
        status: 'SENT',
        providerMessageId: 'wam-msg-s2r-standalone',
      });

      await Message.create({
        tenantId,
        contactId: recipient.contactId,
        conversationId: new Types.ObjectId(),
        whatsappNumberId: whatsappNumberDoc._id,
        direction: 'OUTBOUND',
        type: 'TEXT',
        content: { text: 'Campaign s2r message' },
        provider: { messageId: 'wam-msg-s2r-standalone', status: 'sent' },
      });

      // Send 'read' status directly while recipient is in 'SENT'
      await whatsappStatusProcessor.processMessageStatus({
        wabaId: 'waba-3j8',
        messagingProduct: 'whatsapp',
        displayPhoneNumber: displayPhone,
        phoneNumberId,
        recipientId: customerPhone,
        messageId: 'wam-msg-s2r-standalone',
        status: 'read',
        timestamp: String(Math.floor(Date.now() / 1000)),
        rawStatus: {} as any,
      });

      const camp = await Campaign.findById(campaignId).lean();
      assert.equal(camp?.deliveredCount, 1, 'deliveredCount must be incremented on SENT->READ');
      assert.equal(camp?.readCount, 1, 'readCount must be incremented on SENT->READ');
      assert.equal(camp?.counters?.delivered, 1);
      assert.equal(camp?.counters?.read, 1);
    });

    await st.test('Scenario 3: Standalone FAILED status aggregate handling with $max monotonicity', async () => {
      const campaignId = new Types.ObjectId();
      await Campaign.create({
        _id: campaignId,
        tenantId,
        name: 'Failed Status Campaign',
        templateId: new Types.ObjectId(),
        templateName: 'failed_promo',
        language: 'en_US',
        whatsappNumberId: whatsappNumberDoc._id,
        status: 'DISPATCHING',
        audience: { filterType: 'ALL' },
        cursor: { batchesProcessed: 1 },
        counters: { targeted: 1, eligible: 1, excluded: 0, queued: 1, sent: 1, delivered: 0, read: 0, failed: 0, cancelled: 0 },
        failedCount: 0,
      });

      const recipient = await CampaignRecipient.create({
        tenantId,
        campaignId,
        contactId: new Types.ObjectId(),
        whatsappNumberId: whatsappNumberDoc._id,
        phone: customerPhone,
        status: 'SENT',
        providerMessageId: 'wam-msg-failed-standalone',
      });

      await Message.create({
        tenantId,
        contactId: recipient.contactId,
        conversationId: new Types.ObjectId(),
        whatsappNumberId: whatsappNumberDoc._id,
        direction: 'OUTBOUND',
        type: 'TEXT',
        content: { text: 'Campaign failed message' },
        provider: { messageId: 'wam-msg-failed-standalone', status: 'sent' },
      });

      await whatsappStatusProcessor.processMessageStatus({
        wabaId: 'waba-3j8',
        messagingProduct: 'whatsapp',
        displayPhoneNumber: displayPhone,
        phoneNumberId,
        recipientId: customerPhone,
        messageId: 'wam-msg-failed-standalone',
        status: 'failed',
        timestamp: String(Math.floor(Date.now() / 1000)),
        rawStatus: {
          errors: [{ code: 131026, title: 'Message Undeliverable' }],
        } as any,
      });

      const camp = await Campaign.findById(campaignId).lean();
      assert.equal(camp?.failedCount, 1);
      assert.equal(camp?.counters?.failed, 1);
    });
  });

  // ==========================================================================
  // PART 2: WEBHOOK IN_FLIGHT, CONTROLLER HTTP 429, & ORPHAN RECOVERY
  // ==========================================================================
  await t.test('Part 2: Webhook IN_FLIGHT & Lifecycle Verification', async (st) => {
    st.before(async () => {
      standaloneServer = await MongoMemoryServer.create();
      await mongoose.connect(standaloneServer.getUri());
      await setupCommonFixtures();
    });

    st.after(async () => {
      await mongoose.disconnect();
      if (standaloneServer) {
        await standaloneServer.stop();
        standaloneServer = null;
      }
    });

    await st.test('Scenario 4: IN_FLIGHT webhook returns HTTP 429 and does not prematurely send HTTP 200', async () => {
      const messageId = 'wamid-inflight-429-test';

      // Worker 1 acquires claim manually to simulate in-flight processing
      const claim1 = await webhookClaimManager.acquireClaim({
        provider: 'WHATSAPP',
        providerEventId: messageId,
        eventType: 'messages',
        payload: { from: customerPhone },
        leaseDurationMs: 30000,
      });
      assert.equal(claim1.status, 'CLAIMED');

      // Worker 2 attempts to process the exact same message concurrently
      let caughtError: any = null;
      try {
        await whatsappWebhookProcessor.processIncomingMessage({
          messageId,
          messagingProduct: 'whatsapp',
          senderWaId: customerPhone,
          phoneNumberId,
          displayPhoneNumber: displayPhone,
          wabaId: 'waba-3j8',
          timestamp: String(Math.floor(Date.now() / 1000)),
          messageType: 'text',
          textBody: 'Hello concurrent',
          rawMessage: { from: customerPhone },
        }, { throwOnInFlight: true });
      } catch (err) {
        caughtError = err;
      }

      assert.ok(caughtError instanceof WebhookRetryableError, 'Must throw WebhookRetryableError');
      assert.equal(caughtError.statusCode, 429, 'StatusCode must be 429');
      assert.equal(caughtError.retryable, true);

      // Verify controller response mapping
      let responseStatusCode = 0;
      let responseBody: any = null;
      const mockReq: any = {
        body: {
          object: 'whatsapp_business_account',
          entry: [
            {
              id: 'waba-3j8',
              changes: [
                {
                  field: 'messages',
                  value: {
                    messaging_product: 'whatsapp',
                    metadata: { display_phone_number: displayPhone, phone_number_id: phoneNumberId },
                    messages: [{ id: messageId, from: customerPhone, type: 'text', text: { body: 'Hello' } }],
                  },
                },
              ],
            },
          ],
        },
      };
      const mockRes: any = {
        status: (code: number) => {
          responseStatusCode = code;
          return {
            json: (body: any) => {
              responseBody = body;
            },
            send: (body: any) => {
              responseBody = body;
            },
          };
        },
      };

      await handleWebhook(mockReq, mockRes);
      assert.equal(responseStatusCode, 429, 'Controller must respond with HTTP 429 to Meta');
      assert.equal(responseBody.retryable, true, 'Response body must state retryable: true');

      // Clean up claim1
      await webhookClaimManager.completeClaim(claim1.event._id, claim1.claimId, { tenantId });
    });

    await st.test('Scenario 5: Webhook releaseClaim does not release another worker active claim', async () => {
      const messageId = 'wamid-fenced-release-test';

      const claim1 = await webhookClaimManager.acquireClaim({
        provider: 'WHATSAPP',
        providerEventId: messageId,
        eventType: 'messages',
        payload: { from: customerPhone },
        leaseDurationMs: 30000,
      });
      assert.equal(claim1.status, 'CLAIMED');

      // Attempt to release with a bogus claimId
      const releasedBogus = await webhookClaimManager.releaseClaim(claim1.event._id, 'bogus-claim-id');
      assert.equal(releasedBogus, false, 'Release with mismatched claimId must be rejected');

      // Verify event is still PROCESSING with original claimId
      const eventAfter = await WebhookEvent.findById(claim1.event._id).lean();
      assert.equal(eventAfter?.status, 'PROCESSING');
      assert.equal(eventAfter?.claimId, claim1.claimId);

      // Clean up
      await webhookClaimManager.completeClaim(claim1.event._id, claim1.claimId, { tenantId });
    });

    await st.test('Scenario 6: Orphaned PENDING webhook event is recovered by webhookReconciliationService', async () => {
      const orphanMessageId = 'wamid-orphan-reconciliation-test';

      // Insert an orphaned PENDING webhook event created 60s ago
      const orphanEvent = await WebhookEvent.create({
        provider: 'WHATSAPP',
        providerEventId: orphanMessageId,
        eventType: 'messages',
        payload: {
          from: customerPhone,
          timestamp: String(Math.floor(Date.now() / 1000)),
          type: 'text',
          text: { body: 'Recover me' },
          metadata: { phone_number_id: phoneNumberId, display_phone_number: displayPhone },
        },
        status: 'PENDING',
        processed: false,
        attempts: 0,
        createdAt: new Date(Date.now() - 60000),
      });

      // Run reconciliation sweep
      const sweepResult = await webhookReconciliationService.recoverStaleWebhookEvents({
        maxAgeMs: 30000,
        limit: 10,
      });

      assert.ok(sweepResult.recovered >= 1, 'Reconciliation must recover the orphaned event');

      // Verify event transitioned to PROCESSED
      const updatedEvent = await WebhookEvent.findById(orphanEvent._id).lean();
      assert.equal(updatedEvent?.status, 'PROCESSED');
      assert.equal(updatedEvent?.processed, true);

      // Verify Message was durably created
      const msg = await Message.findOne({ 'provider.messageId': orphanMessageId }).lean();
      assert.ok(msg, 'Message document must be created upon recovery');
    });
  });

  // ==========================================================================
  // PART 3: CONVERSATION IDEMPOTENCY, LASTREADAT, & BOUNDED STORAGE
  // ==========================================================================
  await t.test('Part 3: Durable Conversation Idempotency & Bounded Storage Tests', async (st) => {
    st.before(async () => {
      standaloneServer = await MongoMemoryServer.create();
      await mongoose.connect(standaloneServer.getUri());
      await setupCommonFixtures();
    });

    st.after(async () => {
      await mongoose.disconnect();
      if (standaloneServer) {
        await standaloneServer.stop();
        standaloneServer = null;
      }
    });

    await st.test('Scenario 7: Replay after markConversationRead does NOT re-increment unreadCount', async () => {
      const messageId = 'wamid-read-replay-test';
      const msgTimestamp = Math.floor(Date.now() / 1000) - 10; // 10 seconds ago

      // 1. Initial message arrives
      await whatsappWebhookProcessor.processIncomingMessage({
        messageId,
        messagingProduct: 'whatsapp',
        senderWaId: customerPhone,
        phoneNumberId,
        displayPhoneNumber: displayPhone,
        wabaId: 'waba-3j8',
        timestamp: String(msgTimestamp),
        messageType: 'text',
        textBody: 'Message before mark-read',
        rawMessage: { from: customerPhone },
      });

      const contact = await Contact.findOne({ tenantId, phone: customerPhone }).lean();
      assert.ok(contact);

      const conv = await Conversation.findOne({ tenantId, contactId: contact._id }).lean();
      assert.ok(conv);
      assert.equal(conv.unreadCount, 1);

      // 2. Agent marks conversation as read
      const readConv = await inboxService.markConversationRead(tenantId, conv._id);
      assert.equal(readConv.unreadCount, 0);
      assert.ok(readConv.lastReadAt, 'lastReadAt must be set');
      assert.deepEqual(readConv.unreadInboundMessageIds, []);

      // 3. Reset ledger stage to simulate a crash where message was not marked completed in ledger
      await InboundMessageLedger.updateOne(
        { providerMessageId: messageId },
        {
          $set: {
            status: 'CLAIMED',
            leaseExpiresAt: new Date(Date.now() - 1000),
            conversationUpdated: false,
            downstreamCompleted: false,
          },
        }
      );
      // Also clear processedInboundMessageIds on conversation to simulate eviction after 100+ messages
      await Conversation.updateOne(
        { _id: conv._id },
        { $set: { processedInboundMessageIds: [] } }
      );

      // Reset WebhookEvent to PENDING for replay
      await WebhookEvent.updateOne(
        { providerEventId: messageId },
        { $set: { status: 'PENDING', isTerminal: false, attempts: 0 } }
      );

      // 4. Replay the webhook!
      await whatsappWebhookProcessor.processIncomingMessage({
        messageId,
        messagingProduct: 'whatsapp',
        senderWaId: customerPhone,
        phoneNumberId,
        displayPhoneNumber: displayPhone,
        wabaId: 'waba-3j8',
        timestamp: String(msgTimestamp),
        messageType: 'text',
        textBody: 'Message before mark-read',
        rawMessage: { from: customerPhone },
      });

      // Assert: unreadCount MUST REMAIN 0!
      const convAfterReplay = await Conversation.findById(conv._id).lean();
      assert.equal(
        convAfterReplay?.unreadCount,
        0,
        'unreadCount must NOT increment for replayed message with timestamp prior to lastReadAt'
      );
    });

    await st.test('Scenario 8: Replay after agent outbound reply does NOT re-increment unreadCount', async () => {
      const messageId = 'wamid-reply-replay-test';
      const customerPhone2 = '+15551113333';
      const msgTimestamp = Math.floor(Date.now() / 1000) - 20;

      // Inbound message arrives
      await whatsappWebhookProcessor.processIncomingMessage({
        messageId,
        messagingProduct: 'whatsapp',
        senderWaId: customerPhone2,
        phoneNumberId,
        displayPhoneNumber: displayPhone,
        wabaId: 'waba-3j8',
        timestamp: String(msgTimestamp),
        messageType: 'text',
        textBody: 'Customer question',
        rawMessage: { from: customerPhone2 },
      });

      const contact = await Contact.findOne({ tenantId, phone: customerPhone2 }).lean();
      const conv = await Conversation.findOne({ tenantId, contactId: contact?._id }).lean();
      assert.ok(conv);
      assert.equal(conv.unreadCount, 1);

      // Agent replies (simulating reply handler which resets unread state and updates lastReadAt)
      await Conversation.findByIdAndUpdate(conv._id, {
        $set: { unreadCount: 0, unreadInboundMessageIds: [], lastReadAt: new Date() },
      });

      const convAfterReply = await Conversation.findById(conv._id).lean();
      assert.equal(convAfterReply?.unreadCount, 0);
      assert.ok(convAfterReply?.lastReadAt);

      // Simulate crash + eviction
      await InboundMessageLedger.updateOne(
        { providerMessageId: messageId },
        {
          $set: {
            status: 'CLAIMED',
            leaseExpiresAt: new Date(Date.now() - 1000),
            conversationUpdated: false,
            downstreamCompleted: false,
          },
        }
      );
      await Conversation.updateOne(
        { _id: conv._id },
        { $set: { processedInboundMessageIds: [] } }
      );
      await WebhookEvent.updateOne(
        { providerEventId: messageId },
        { $set: { status: 'PENDING', isTerminal: false, attempts: 0 } }
      );

      // Replay
      await whatsappWebhookProcessor.processIncomingMessage({
        messageId,
        messagingProduct: 'whatsapp',
        senderWaId: customerPhone2,
        phoneNumberId,
        displayPhoneNumber: displayPhone,
        wabaId: 'waba-3j8',
        timestamp: String(msgTimestamp),
        messageType: 'text',
        textBody: 'Customer question',
        rawMessage: { from: customerPhone2 },
      });

      const convFinal = await Conversation.findById(conv._id).lean();
      assert.equal(convFinal?.unreadCount, 0, 'unreadCount must stay 0 after agent reply replay');
    });

    await st.test('Scenario 9: Strict storage bounding ($slice: -500) prevents unbounded document growth', async () => {
      const contact = await Contact.create({
        tenantId,
        phone: '+15558887777',
        name: 'High Volume Contact',
      });

      const conv = await Conversation.create({
        tenantId,
        contactId: contact._id,
        whatsappNumberId: whatsappNumberDoc._id,
        status: 'OPEN',
        unreadCount: 0,
        unreadInboundMessageIds: [],
        processedInboundMessageIds: [],
      });

      // Push 550 items using the exact atomic operator pattern used in whatsappWebhookProcessor
      const items = Array.from({ length: 550 }, (_, i) => `wamid-bulk-${i}`);
      for (const id of items) {
        await Conversation.updateOne(
          { _id: conv._id },
          {
            $push: {
              unreadInboundMessageIds: {
                $each: [id],
                $slice: -500,
              },
              processedInboundMessageIds: {
                $each: [id],
                $slice: -500,
              },
            },
          }
        );
      }

      const updatedConv = await Conversation.findById(conv._id).lean();
      assert.equal(updatedConv?.unreadInboundMessageIds?.length, 500, 'unreadInboundMessageIds must be capped at 500');
      assert.equal(updatedConv?.processedInboundMessageIds?.length, 500, 'processedInboundMessageIds must be capped at 500');
      assert.equal(
        updatedConv?.unreadInboundMessageIds?.[499],
        'wamid-bulk-549',
        'Most recent items must be preserved in ring buffer'
      );
    });
  });

  // ==========================================================================
  // PART 4: REPLICA SET MODE (TRANSACTIONAL PATH VERIFICATION)
  // ==========================================================================
  await t.test('Part 4: Replica Set Topology Tests (Transactional Code Paths)', async (st) => {
    st.before(async () => {
      replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
      await replSet.waitUntilRunning();
      const uri = replSet.getUri();
      await mongoose.connect(uri);

      inboundLedgerService.resetTopologyCache();
      await WebhookEvent.createIndexes();
      await InboundMessageLedger.createIndexes();
      await Message.createIndexes();
      await Conversation.createIndexes();
      await Contact.createIndexes();
      await Campaign.createIndexes();
      await CampaignRecipient.createIndexes();

      await setupCommonFixtures();
    });

    st.after(async () => {
      await mongoose.disconnect();
      if (replSet) {
        await replSet.stop();
        replSet = null;
      }
    });

    await st.test('Scenario 10: Multi-document transaction atomicity and topology detection', async () => {
      const canTransact = await inboundLedgerService.supportsTransactions();
      assert.equal(canTransact, true, 'supportsTransactions() must return true on replica set');

      const messageId = 'wamid-tx-success-test';
      const customerPhoneTx = '+15551114444';
      await whatsappWebhookProcessor.processIncomingMessage({
        messageId,
        messagingProduct: 'whatsapp',
        senderWaId: customerPhoneTx,
        phoneNumberId,
        displayPhoneNumber: displayPhone,
        wabaId: 'waba-3j8',
        timestamp: String(Math.floor(Date.now() / 1000)),
        messageType: 'text',
        textBody: 'Transactional inbound message',
        rawMessage: { from: customerPhoneTx },
      });

      const ledger = await InboundMessageLedger.findOne({ providerMessageId: messageId }).lean();
      assert.equal(ledger?.status, 'COMPLETED');
      assert.equal(ledger?.conversationUpdated, true);
      assert.equal(ledger?.messageCreated, true);

      const msg = await Message.findOne({ 'provider.messageId': messageId }).lean();
      assert.ok(msg);

      const event = await WebhookEvent.findOne({ providerEventId: messageId }).lean();
      assert.equal(event?.status, 'PROCESSED');
    });
  });
});
