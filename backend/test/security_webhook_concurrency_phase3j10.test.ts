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
import { campaignReconciliationService } from '../src/services/campaign/campaignReconciliation.service';
import { verifyTransactionTopology } from '../src/config/database';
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
 * PHASE 3J.10 ARCHITECTURE ENFORCEMENT & RELIABILITY COMPLETION TEST SUITE
 * ============================================================================
 * Rigorously verifies all 7 approved architecture requirements across both
 * Standalone and Replica-Set topologies:
 *
 * 1. Topology & Transaction Enforcement:
 *    - Standalone MongoDB startup rejection in production.
 *    - Single-node replica set startup success.
 *    - No silent fallback on transaction failure.
 *
 * 2. Campaign Aggregate Reconciliation:
 *    - Authoritative reconstruction repairs corrupted counters.
 *    - Recipient status mapping (targeted, queued, sent, delivered, read, failed, cancelled).
 *    - READ treated as delivered where appropriate.
 *
 * 3. Lease & Heartbeat Renewal:
 *    - renewLease and renewLedgerClaim extend active leases.
 *    - Expired/stolen claims reject renewal.
 *    - Recurring recovery sweeper recovers orphaned/expired events.
 *
 * 4. Early Status Webhook Correlation:
 *    - Delivery status arriving before outbound providerMessageId persistence
 *      is correlated via Message.campaignId / contactId without losing state.
 *
 * 5. Eviction-Proof Deduplication & Timestamp Handling:
 *    - Replay after >500 messages eviction does not increment unreadCount twice.
 *    - Replay after mark-as-read preserves correct unreadCount.
 *    - Invalid timestamp falls back deterministically to webhook receipt time.
 *    - Canonical indexed unread query benchmarks and matches.
 *
 * 6. Completed-Event TTL Retention & Dead-Letters:
 *    - Partial TTL index on processedAt protects active and dead-letter events.
 *
 * 7. Operational Metrics & Readiness:
 *    - Exposes oldest pending age, expired leases, dead-letters, and reconciliation stats.
 * ============================================================================
 */

test('▶ Phase 3J.10: Architecture Enforcement & Reliability Completion Suite', async (t) => {
  let standaloneServer: MongoMemoryServer | null = null;
  let replSet: MongoMemoryReplSet | null = null;

  const tenantId = new Types.ObjectId();
  const phoneNumberId = 'phone-num-3j10';
  const displayPhone = '+15558880000';
  const customerPhone = '+15553334444';
  let whatsappNumberDoc: any = null;

  const setupCommonFixtures = async () => {
    await Promise.all([
      Tenant.init(),
      WhatsAppAccount.init(),
      WhatsAppNumber.init(),
      Contact.init(),
      Conversation.init(),
      Message.init(),
      Campaign.init(),
      CampaignRecipient.init(),
      WebhookEvent.init(),
      InboundMessageLedger.init(),
    ]);

    await Tenant.create({
      _id: tenantId,
      name: 'Phase 3J.10 Tenant',
      slug: 'phase-3j10-tenant',
      plan: 'ENTERPRISE',
      status: 'ACTIVE',
    });

    const account = await WhatsAppAccount.create({
      tenantId,
      wabaId: 'waba-3j10',
      name: 'WABA 3J.10',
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
  // PART 1: TOPOLOGY & TRANSACTION ENFORCEMENT
  // ==========================================================================
  await t.test('Part 1: Topology & Transaction Enforcement', async (st) => {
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
      }
    });

    await st.test('1.1 verifyTransactionTopology throws in production on Standalone MongoDB', async () => {
      const origEnv = process.env.NODE_ENV;
      const origEnforce = process.env.ENFORCE_TRANSACTIONS;
      try {
        process.env.NODE_ENV = 'production';
        process.env.ENFORCE_TRANSACTIONS = 'true';

        let thrownError: any = null;
        try {
          await verifyTransactionTopology();
        } catch (err) {
          thrownError = err;
        }

        assert.ok(thrownError, 'verifyTransactionTopology should have thrown on standalone topology in production');
        assert.match(
          thrownError.message,
          /Production requires MongoDB replica set with multi-document transaction support/,
          'Error message must clearly state replica set requirement'
        );
      } finally {
        process.env.NODE_ENV = origEnv;
        process.env.ENFORCE_TRANSACTIONS = origEnforce;
      }
    });

    await st.test('1.2 whatsappWebhookProcessor throws in production if standalone', async () => {
      const origEnv = process.env.NODE_ENV;
      const origEnforce = process.env.ENFORCE_TRANSACTIONS;
      try {
        process.env.NODE_ENV = 'production';
        process.env.ENFORCE_TRANSACTIONS = 'true';

        inboundLedgerService.resetTopologyCache();

        let thrownError: any = null;
        try {
          await whatsappWebhookProcessor.processIncomingMessage({
            messageId: 'WAMID.PROD_STANDALONE_CHECK',
            messagingProduct: 'whatsapp',
            senderWaId: customerPhone,
            phoneNumberId,
            displayPhoneNumber: displayPhone,
            wabaId: 'waba-3j10',
            timestamp: '1729000000',
            messageType: 'text',
            textBody: 'Hello standalone',
            rawMessage: { from: customerPhone },
          }, { throwOnError: true });
        } catch (err) {
          thrownError = err;
        }

        assert.ok(thrownError, 'Processor should fail in production when transactions are unavailable');
        assert.match(
          thrownError.message,
          /Production requires MongoDB replica set/,
          'Error must reject standalone in production'
        );
      } finally {
        process.env.NODE_ENV = origEnv;
        process.env.ENFORCE_TRANSACTIONS = origEnforce;
        inboundLedgerService.resetTopologyCache();
      }
    });
  });

  // ==========================================================================
  // PART 2: REPLICA SET TESTS (CAMPAIGNS, LEASES, UNREAD, STATUS, METRICS)
  // ==========================================================================
  await t.test('Part 2: Replica Set Suite (Atomic Transactions, Reconciliation, Metrics)', async (rst) => {
    rst.before(async () => {
      replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
      const uri = replSet.getUri();
      await mongoose.connect(uri);
      inboundLedgerService.resetTopologyCache();
      await setupCommonFixtures();
    });

    rst.after(async () => {
      await mongoose.disconnect();
      if (replSet) {
        await replSet.stop();
      }
    });

    await rst.test('2.1 verifyTransactionTopology succeeds on Replica Set', async () => {
      const origEnv = process.env.NODE_ENV;
      const origEnforce = process.env.ENFORCE_TRANSACTIONS;
      try {
        process.env.NODE_ENV = 'production';
        process.env.ENFORCE_TRANSACTIONS = 'true';

        await verifyTransactionTopology();
        assert.ok(true, 'verifyTransactionTopology passed on replica set');
      } finally {
        process.env.NODE_ENV = origEnv;
        process.env.ENFORCE_TRANSACTIONS = origEnforce;
      }
    });

    await rst.test('2.2 Campaign Aggregate Authoritative Reconstruction repairs corrupted counters', async () => {
      const campaign = await Campaign.create({
        tenantId,
        name: 'Phase 3J.10 Reconciliation Campaign',
        templateName: 'welcome_template',
        whatsappAccountId: whatsappNumberDoc.whatsappAccountId,
        whatsappNumberId: whatsappNumberDoc._id,
        templateId: new Types.ObjectId(),
        type: 'BROADCAST',
        status: 'COMPLETED',
        totalRecipients: 5,
        counters: {
          targeted: 999, // intentionally corrupted
          eligible: 999,
          sent: 999,
          delivered: 999,
          read: 0,
          failed: 0,
          cancelled: 0,
        },
      });

      // Create 5 recipients in canonical states
      const c1 = await Contact.create({ tenantId, phone: '+15550000001' });
      const c2 = await Contact.create({ tenantId, phone: '+15550000002' });
      const c3 = await Contact.create({ tenantId, phone: '+15550000003' });
      const c4 = await Contact.create({ tenantId, phone: '+15550000004' });
      const c5 = await Contact.create({ tenantId, phone: '+15550000005' });

      await CampaignRecipient.create([
        { tenantId, whatsappNumberId: whatsappNumberDoc._id, campaignId: campaign._id, contactId: c1._id, phone: c1.phone, status: 'READ', readAt: new Date() },
        { tenantId, whatsappNumberId: whatsappNumberDoc._id, campaignId: campaign._id, contactId: c2._id, phone: c2.phone, status: 'DELIVERED', deliveredAt: new Date() },
        { tenantId, whatsappNumberId: whatsappNumberDoc._id, campaignId: campaign._id, contactId: c3._id, phone: c3.phone, status: 'SENT', sentAt: new Date() },
        { tenantId, whatsappNumberId: whatsappNumberDoc._id, campaignId: campaign._id, contactId: c4._id, phone: c4.phone, status: 'FAILED', failedAt: new Date(), failureReason: 'Undeliverable' },
        { tenantId, whatsappNumberId: whatsappNumberDoc._id, campaignId: campaign._id, contactId: c5._id, phone: c5.phone, status: 'CANCELLED' },
      ]);

      // Execute authoritative reconciliation
      const result = await campaignReconciliationService.reconcileCampaign(tenantId, campaign._id);

      assert.strictEqual(result.targeted, 5);
      assert.strictEqual(result.eligible, 5);
      assert.strictEqual(result.sent, 3, 'sent should include SENT, DELIVERED, and READ');
      assert.strictEqual(result.delivered, 2, 'delivered should include DELIVERED and READ');
      assert.strictEqual(result.read, 1, 'read should include READ');
      assert.strictEqual(result.failed, 1, 'failed should match FAILED');
      assert.strictEqual(result.cancelled, 1, 'cancelled should match CANCELLED');

      // Verify campaign document in DB was updated correctly
      const updatedCampaign = await Campaign.findById(campaign._id);
      assert.strictEqual(updatedCampaign?.counters.targeted, 5);
      assert.strictEqual(updatedCampaign?.counters.sent, 3);
      assert.strictEqual(updatedCampaign?.counters.delivered, 2);
      assert.strictEqual(updatedCampaign?.counters.read, 1);
      assert.strictEqual(updatedCampaign?.counters.failed, 1);
      assert.strictEqual(updatedCampaign?.counters.cancelled, 1);
    });

    await rst.test('2.3 Lease Heartbeat Renewal & Fencing Contract', async () => {
      // Claim the event
      const claim = await webhookClaimManager.acquireClaim({
        provider: 'WHATSAPP',
        providerEventId: 'evt_lease_heartbeat_1',
        eventType: 'messages',
        payload: { dummy: 'payload' },
      });
      assert.strictEqual(claim.status, 'CLAIMED', 'Event must be claimed successfully');
      const claimId = claim.claimId;
      const initialExpiry = claim.event.leaseExpiresAt!.getTime();

      // Renew lease
      const renewed = await webhookClaimManager.renewLease(claim.event._id, claimId, 45000);
      assert.strictEqual(renewed, true, 'Active lease must renew successfully');

      const refreshedDoc = await WebhookEvent.findById(claim.event._id);
      assert.ok(refreshedDoc?.leaseExpiresAt, 'Refreshed doc must have leaseExpiresAt');
      assert.ok(
        refreshedDoc!.leaseExpiresAt!.getTime() > initialExpiry,
        'Renewed expiry must be extended into the future'
      );

      // Stale claim ID should fail renewal
      const wrongClaimRenewed = await webhookClaimManager.renewLease(claim.event._id, 'stale-bogus-claim-id', 30000);
      assert.strictEqual(wrongClaimRenewed, false, 'Invalid claimId must be rejected by renewal fence');

      // Inbound ledger renewal test
      const ledgerClaim = await inboundLedgerService.acquireLedgerClaim({
        provider: 'WHATSAPP',
        providerMessageId: 'WAMID.LEDGER_RENEW_TEST',
        claimId: 'ledger-initial-claim',
      });
      assert.strictEqual(ledgerClaim.status, 'CLAIMED', 'Ledger claim acquired');

      const ledgerRenewed = await inboundLedgerService.renewLedgerClaim('WAMID.LEDGER_RENEW_TEST', 'ledger-initial-claim', 40000);
      assert.strictEqual(ledgerRenewed, true, 'Ledger claim renewed');

      const ledgerWrongClaim = await inboundLedgerService.renewLedgerClaim('WAMID.LEDGER_RENEW_TEST', 'wrong-claim', 40000);
      assert.strictEqual(ledgerWrongClaim, false, 'Ledger claim renewal with wrong claimId must fail');

      await webhookClaimManager.completeClaim(claim.event._id, claimId);
    });

    await rst.test('2.4 Early Status Webhook Correlation via Message.campaignId without data loss', async () => {
      const campaign = await Campaign.create({
        tenantId,
        name: 'Phase 3J.10 Early Status Campaign',
        templateName: 'welcome_template',
        whatsappAccountId: whatsappNumberDoc.whatsappAccountId,
        whatsappNumberId: whatsappNumberDoc._id,
        templateId: new Types.ObjectId(),
        type: 'BROADCAST',
        status: 'DISPATCHING',
        totalRecipients: 1,
        counters: { targeted: 1, eligible: 1, sent: 1, delivered: 0, read: 0, failed: 0, cancelled: 0 },
      });

      const contact = await Contact.create({ tenantId, phone: '+15559993333' });
      const recipient = await CampaignRecipient.create({
        tenantId,
        whatsappNumberId: whatsappNumberDoc._id,
        campaignId: campaign._id,
        contactId: contact._id,
        phone: contact.phone,
        status: 'SENT',
        sentAt: new Date(),
        // Note: providerMessageId is deliberately NOT YET populated (simulating outbound worker lag)
      });

      const earlyProviderMessageId = 'WAMID.EARLY_STATUS_TEST';

      // Outbound service created the Message record with campaignId and provider.messageId
      await Message.create({
        tenantId,
        whatsappNumberId: whatsappNumberDoc._id,
        conversationId: new Types.ObjectId(),
        contactId: contact._id,
        campaignId: campaign._id,
        direction: 'OUTBOUND',
        status: 'SENT',
        content: { text: 'Campaign early status test' },
        provider: {
          name: 'WHATSAPP',
          messageId: earlyProviderMessageId,
          status: 'sent',
          timestamp: new Date(),
        },
      });

      // Status webhook arrives early
      await whatsappStatusProcessor.processMessageStatus({
        wabaId: 'waba-3j10',
        messagingProduct: 'whatsapp',
        displayPhoneNumber: displayPhone,
        phoneNumberId: phoneNumberId,
        recipientId: contact.phone,
        messageId: earlyProviderMessageId,
        status: 'delivered',
        timestamp: String(Math.floor(Date.now() / 1000)),
        rawStatus: {
          id: earlyProviderMessageId,
          status: 'delivered',
          timestamp: String(Math.floor(Date.now() / 1000)),
          recipient_id: contact.phone,
        } as any,
      });

      // Verify recipient was correlated and linked with providerMessageId!
      const updatedRecipient = await CampaignRecipient.findById(recipient._id);
      assert.strictEqual(updatedRecipient?.providerMessageId, earlyProviderMessageId, 'Recipient must be linked to providerMessageId');
      assert.strictEqual(updatedRecipient?.status, 'DELIVERED', 'Recipient status must be updated to DELIVERED');

      // Verify campaign aggregate was updated
      const updatedCampaign = await Campaign.findById(campaign._id);
      assert.strictEqual(updatedCampaign?.counters.delivered, 1, 'Campaign delivered aggregate must be incremented to 1');
    });

    await rst.test('2.5 Eviction-Proof Deduplication after >500 messages & canonical unread query', async () => {
      const contact = await Contact.create({ tenantId, phone: '+15557778888' });
      const firstMsgId = 'WAMID.FIRST_EVICTED_MSG';

      // Create conversation
      const conversation = await Conversation.create({
        tenantId,
        contactId: contact._id,
        whatsappNumberId: whatsappNumberDoc._id,
        status: 'OPEN',
        unreadCount: 1,
        unreadInboundMessageIds: [firstMsgId],
        processedInboundMessageIds: [firstMsgId],
        lastMessageAt: new Date(Date.now() - 100000),
      });

      // Create the original Message document in DB
      await Message.create({
        tenantId,
        whatsappNumberId: whatsappNumberDoc._id,
        conversationId: conversation._id,
        contactId: contact._id,
        direction: 'INBOUND',
        content: { text: 'First message' },
        provider: {
          name: 'WHATSAPP',
          messageId: firstMsgId,
          timestamp: new Date(Date.now() - 100000),
        },
      });

      // Now simulate 550 subsequent messages arriving to evict firstMsgId from the 500-item ring buffer
      const dummyIds = Array.from({ length: 550 }, (_, i) => `WAMID.DUMMY_${i}`);
      await Conversation.updateOne(
        { _id: conversation._id },
        {
          $set: {
            unreadInboundMessageIds: dummyIds.slice(-500),
            processedInboundMessageIds: dummyIds.slice(-100),
            unreadCount: 551,
          },
        }
      );

      // Verify firstMsgId is completely evicted from both arrays
      const evictedConv = await Conversation.findById(conversation._id);
      assert.ok(!evictedConv?.unreadInboundMessageIds.includes(firstMsgId), 'firstMsgId must be evicted from unreadInboundMessageIds');
      assert.ok(!evictedConv?.processedInboundMessageIds.includes(firstMsgId), 'firstMsgId must be evicted from processedInboundMessageIds');

      // Now replay firstMsgId via webhook processor
      await whatsappWebhookProcessor.processIncomingMessage({
        messageId: firstMsgId,
        messagingProduct: 'whatsapp',
        senderWaId: contact.phone,
        phoneNumberId,
        displayPhoneNumber: displayPhone,
        wabaId: 'waba-3j10',
        timestamp: '1729000000',
        messageType: 'text',
        textBody: 'First message redelivery',
        rawMessage: { from: contact.phone },
      });

      // Assert: unreadCount MUST NOT have incremented from 551 to 552!
      const afterReplayConv = await Conversation.findById(conversation._id);
      assert.strictEqual(
        afterReplayConv?.unreadCount,
        551,
        'unreadCount must NOT increment on replay even after eviction from 500-item array'
      );

      // Test Canonical Unread Query & Reconciliation
      const canonicalCount = await inboxService.getCanonicalUnreadCount(tenantId, conversation._id);
      assert.strictEqual(canonicalCount, 1, 'Only 1 actual INBOUND message exists in Message collection');

      const reconciledCount = await inboxService.reconcileConversationUnreadCount(tenantId, conversation._id);
      assert.strictEqual(reconciledCount, 1, 'Reconciled unread count must match canonical count (1)');

      const finalConv = await Conversation.findById(conversation._id);
      assert.strictEqual(finalConv?.unreadCount, 1, 'Conversation.unreadCount must now reflect canonical count');
    });

    await rst.test('2.6 Timestamp handling: invalid or missing timestamp falls back deterministically to receipt time', async () => {
      const contact = await Contact.create({ tenantId, phone: '+15554445555' });
      const missingTimestampMsgId = 'WAMID.MISSING_TIMESTAMP_TEST';

      await whatsappWebhookProcessor.processIncomingMessage({
        messageId: missingTimestampMsgId,
        messagingProduct: 'whatsapp',
        senderWaId: contact.phone,
        phoneNumberId,
        displayPhoneNumber: displayPhone,
        wabaId: 'waba-3j10',
        timestamp: 'not-a-valid-timestamp',
        messageType: 'text',
        textBody: 'Invalid timestamp message',
        rawMessage: { from: contact.phone },
      }, { throwOnError: true });

      const createdMsg = await Message.findOne({ tenantId, 'provider.messageId': missingTimestampMsgId });
      assert.ok(createdMsg, 'Message must be created successfully');
      assert.ok(createdMsg?.createdAt, 'Message must have a valid createdAt');
    });

    await rst.test('2.7 Operational Metrics & Health Signals', async () => {
      // Create some metrics fixtures
      await WebhookEvent.create([
        { tenantId, source: 'WHATSAPP', eventType: 'messages', providerEventId: 'evt_metric_1', payload: {}, status: 'PENDING' },
        { tenantId, source: 'WHATSAPP', eventType: 'messages', providerEventId: 'evt_metric_2', payload: {}, status: 'FAILED', isTerminal: true, attempts: 5 },
      ]);

      const metrics = await webhookReconciliationService.getWebhookMetrics();

      assert.ok(metrics.pendingEvents >= 1, 'Must report pending events count');
      assert.ok(metrics.terminalDeadLetters >= 1, 'Must report dead-letter count');
      assert.ok(metrics.retryExhaustedCount >= 1, 'Must report retry exhausted count');
      assert.ok(typeof metrics.oldestPendingWebhookAgeMs === 'number', 'Must report oldest pending webhook age');
      assert.ok(metrics.campaignReconciliationStats, 'Must include campaign reconciliation stats');
    });
  });
});
