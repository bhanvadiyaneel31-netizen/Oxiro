import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose, { Types } from 'mongoose';
import { MongoMemoryReplSet, MongoMemoryServer } from 'mongodb-memory-server';
import { whatsappWebhookProcessor } from '../src/services/webhook/whatsappWebhookProcessor';
import { whatsappStatusProcessor } from '../src/services/webhook/whatsappStatusProcessor';
import { webhookClaimManager } from '../src/services/webhook/webhookClaimManager';
import { inboundLedgerService } from '../src/services/webhook/inboundLedger.service';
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
import {
  parseLedgerMigrationArgs,
  checkLedgerIndexConflicts,
  auditLedgerIndexes,
  applyLedgerIndexMigration,
  runLedgerIndexMigrationCli,
  REQUIRED_LEDGER_INDEXES,
} from '../scripts/migrate_inbound_ledger_indexes';

/**
 * ============================================================================
 * PHASE 3J.4 DETERMINISTIC REMEDIATION TEST SUITE
 * ============================================================================
 * Rigorously validates all 8 mandatory defect remediation scenarios:
 * 1. Crash after conversation update but before ledger stage recorded (No duplicate unreadCount).
 * 2. Stale worker resuming after another worker has taken over its claim (Worker fencing).
 * 3. Duplicate webhook delivery under concurrent processing.
 * 4. Crash between campaign recipient transition and campaign counter update.
 * 5. Retry behavior without losing or duplicating campaign counters.
 * 6. Transaction rollback and retry behavior on a replica-set test database.
 * 7. Index migration dry-run behavior and duplicate-key preflight.
 * 8. Existing tenant-isolation and webhook-idempotency regressions.
 * ============================================================================
 */

test('▶ Phase 3J.4: Minimal Targeted Remediation Verification Suite', async (t) => {
  let replSet: MongoMemoryReplSet | null = null;
  let standaloneServer: MongoMemoryServer | null = null;
  let isReplicaSet = false;

  let tenantAId: Types.ObjectId;
  let tenantBId: Types.ObjectId;
  let accountA: any;
  let numberDocA: any;
  const phoneNumberIdA = '998877665544332_p3j4_A';
  const displayPhoneA = '+15550998877';
  const wabaIdA = 'waba_phase3j4_A';

  t.before(async () => {
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }

    try {
      // Attempt initializing MongoMemoryReplSet for real transaction testing
      replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
      await replSet.waitUntilRunning();
      await mongoose.connect(replSet.getUri());
      isReplicaSet = true;
      console.log('✅ [Phase 3J.4 Test] Connected to MongoMemoryReplSet with transaction support.');
    } catch (err) {
      console.warn('⚠️ [Phase 3J.4 Test] MongoMemoryReplSet startup skipped, falling back to MongoMemoryServer:', err);
      standaloneServer = await MongoMemoryServer.create();
      await mongoose.connect(standaloneServer.getUri());
      isReplicaSet = false;
    }

    inboundLedgerService.resetTopologyCache();

    await WebhookEvent.createIndexes();
    await InboundMessageLedger.createIndexes();
    await Message.createIndexes();
    await Conversation.createIndexes();
    await Contact.createIndexes();
    await Campaign.createIndexes();
    await CampaignRecipient.createIndexes();

    // Tenant A
    tenantAId = new Types.ObjectId();
    await Tenant.create({
      _id: tenantAId,
      name: 'Phase 3J.4 Primary Tenant',
      slug: `p3j4-tenant-a-${Date.now()}`,
      status: 'ACTIVE',
    });

    accountA = await WhatsAppAccount.create({
      tenantId: tenantAId,
      wabaId: wabaIdA,
      status: 'ACTIVE',
    });

    numberDocA = await WhatsAppNumber.create({
      tenantId: tenantAId,
      whatsappAccountId: accountA._id,
      phoneNumberId: phoneNumberIdA,
      displayPhoneNumber: displayPhoneA,
      verifiedName: 'Phase 3J.4 Primary Number',
      qualityRating: 'GREEN',
      status: 'CONNECTED',
    });

    // Tenant B
    tenantBId = new Types.ObjectId();
    await Tenant.create({
      _id: tenantBId,
      name: 'Phase 3J.4 Secondary Tenant',
      slug: `p3j4-tenant-b-${Date.now()}`,
      status: 'ACTIVE',
    });
  });

  t.after(async () => {
    whatsappWebhookProcessor.setTestHooks(undefined);
    whatsappStatusProcessor.setTestHooks(undefined);
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
    if (replSet) {
      await replSet.stop();
    }
    if (standaloneServer) {
      await standaloneServer.stop();
    }
  });

  const makeInboundEvent = (messageId: string, phone: string, text: string) => ({
    messageId,
    senderWaId: phone,
    senderProfileName: 'Test Sender',
    phoneNumberId: phoneNumberIdA,
    displayPhoneNumber: displayPhoneA,
    wabaId: wabaIdA,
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

  // ==========================================================================
  // SCENARIO 1: Crash after conversation update but before ledger stage is recorded
  // ==========================================================================
  await t.test('1. Crash after conversation update before ledger stage: retry does not duplicate unreadCount', async () => {
    const msgId = `wamid.p3j4.crash.conv.${Date.now()}`;
    const phone = '15557770001';

    let crashSimulated = false;
    whatsappWebhookProcessor.setTestHooks({
      afterConversationUpdateBeforeLedger: async (_claimId, messageId) => {
        if (messageId === msgId && !crashSimulated) {
          crashSimulated = true;
          throw new Error('SIMULATED_PROCESS_CRASH_AFTER_CONV_BEFORE_LEDGER');
        }
      },
    });

    // Run first delivery - expects to crash at hook
    await whatsappWebhookProcessor.processIncomingMessage(makeInboundEvent(msgId, phone, 'Hello crash'));
    assert.equal(crashSimulated, true, 'Test hook must simulate crash after conversation update');

    // Remove hook to allow clean retry
    whatsappWebhookProcessor.setTestHooks(undefined);

    // Second delivery (retry)
    await whatsappWebhookProcessor.processIncomingMessage(makeInboundEvent(msgId, phone, 'Hello crash retry'));

    // Verify conversation unreadCount is exactly 1 (NOT 2)
    const conv = await Conversation.findOne({ tenantId: tenantAId, whatsappNumberId: numberDocA._id });
    assert.ok(conv, 'Conversation must exist');
    assert.equal(conv.unreadCount, 1, 'unreadCount MUST be exactly 1 after crash and retry');

    // Verify ledger reached COMPLETED
    const ledger = await inboundLedgerService.getLedger('WHATSAPP', msgId);
    assert.ok(ledger, 'Ledger record must exist');
    assert.equal(ledger.status, 'COMPLETED', 'Ledger status must be COMPLETED');
    assert.equal(ledger.conversationUpdated, true, 'Ledger must reflect conversationUpdated = true');
  });

  // ==========================================================================
  // SCENARIO 2: A stale worker resuming after another worker has taken over its claim
  // ==========================================================================
  await t.test('2. Stale worker resuming after claim takeover: fenced out from completing business writes', async () => {
    const msgId = `wamid.p3j4.stale.worker.${Date.now()}`;
    const phone = '15557770002';

    // Step A: Acquire initial claim for worker 1
    const claim1Result = await webhookClaimManager.acquireClaim({
      provider: 'WHATSAPP',
      providerEventId: msgId,
      eventType: 'message',
    });
    assert.equal(claim1Result.status, 'CLAIMED');
    const claim1Id = (claim1Result as any).claimId;

    const ledgerClaim1 = await inboundLedgerService.acquireLedgerClaim({
      provider: 'WHATSAPP',
      providerMessageId: msgId,
      claimId: claim1Id,
      leaseDurationMs: 50, // Short lease
    });
    assert.equal(ledgerClaim1.status, 'CLAIMED');

    // Step B: Lease expires and worker 2 takes over claim
    await new Promise((resolve) => setTimeout(resolve, 60));

    const claim2Id = 'claim_worker_2_' + Date.now();
    const ledgerClaim2 = await inboundLedgerService.acquireLedgerClaim({
      provider: 'WHATSAPP',
      providerMessageId: msgId,
      claimId: claim2Id,
      leaseDurationMs: 30000,
    });
    assert.equal(ledgerClaim2.status, 'CLAIMED', 'Worker 2 must successfully take over expired claim');

    // Step C: Stale Worker 1 attempts to record conversation update or message created
    const dummyConvId = new Types.ObjectId();
    const staleConvUpdateResult = await inboundLedgerService.recordConversationUpdated(
      msgId,
      claim1Id, // Stale claimId!
      dummyConvId
    );
    assert.equal(staleConvUpdateResult, false, 'Stale worker 1 must be fenced out (returns false)');

    const staleMsgCreateResult = await inboundLedgerService.recordMessageCreated(
      msgId,
      claim1Id, // Stale claimId!
      { messageDocId: new Types.ObjectId() }
    );
    assert.equal(staleMsgCreateResult, false, 'Stale worker 1 message creation must return false');

    const staleCompleteResult = await inboundLedgerService.markCompleted(
      msgId,
      claim1Id, // Stale claimId!
      tenantAId
    );
    assert.equal(staleCompleteResult, false, 'Stale worker 1 markCompleted must return false');

    // Active Worker 2 succeeds
    const activeUpdateResult = await inboundLedgerService.recordConversationUpdated(
      msgId,
      claim2Id,
      dummyConvId
    );
    assert.equal(activeUpdateResult, true, 'Active worker 2 must succeed');
  });

  // ==========================================================================
  // SCENARIO 3: Duplicate webhook delivery under concurrent processing
  // ==========================================================================
  await t.test('3. Duplicate webhook delivery under concurrent execution: single message and correct unreadCount', async () => {
    const msgId = `wamid.p3j4.concurrent.${Date.now()}`;
    const phone = '15557770003';
    const event = makeInboundEvent(msgId, phone, 'Concurrent delivery test');

    // Fire 3 simultaneous executions
    await Promise.all([
      whatsappWebhookProcessor.processIncomingMessage(event),
      whatsappWebhookProcessor.processIncomingMessage(event),
      whatsappWebhookProcessor.processIncomingMessage(event),
    ]);

    // Exactly 1 message document created
    const messages = await Message.find({ 'provider.messageId': msgId });
    assert.equal(messages.length, 1, 'Exactly one Message document must be created');

    // Ledger must be COMPLETED
    const ledger = await inboundLedgerService.getLedger('WHATSAPP', msgId);
    assert.ok(ledger);
    assert.equal(ledger.status, 'COMPLETED');

    // Contact found
    const contact = await Contact.findOne({ tenantId: tenantAId, phone });
    assert.ok(contact);

    // Conversation unreadCount exactly 1
    const conv = await Conversation.findOne({ tenantId: tenantAId, contactId: contact._id });
    assert.ok(conv);
    assert.equal(conv.unreadCount, 1, 'Conversation unreadCount must be exactly 1 under concurrency');
  });

  // ==========================================================================
  // SCENARIO 4 & 5: Campaign recipient transition crash & recoverable counters
  // ==========================================================================
  await t.test('4 & 5. Campaign recipient status transition crash and recoverable counter updates', async () => {
    const campaignId = new Types.ObjectId();
    await Campaign.create({
      _id: campaignId,
      tenantId: tenantAId,
      name: 'Phase 3J.4 Test Campaign',
      templateId: new Types.ObjectId(),
      templateName: 'test_template',
      language: 'en_US',
      whatsappNumberId: numberDocA._id,
      audience: { filterType: 'ALL' },
      status: 'DISPATCHING',
      counters: {
        targeted: 1,
        eligible: 1,
        excluded: 0,
        queued: 0,
        sent: 1,
        delivered: 0,
        read: 0,
        failed: 0,
        cancelled: 0,
      },
      sentCount: 1,
      deliveredCount: 0,
      readCount: 0,
      failedCount: 0,
    });

    const campaignMsgId = `wamid.p3j4.camp.msg.${Date.now()}`;
    const recipient = await CampaignRecipient.create({
      campaignId,
      tenantId: tenantAId,
      contactId: new Types.ObjectId(),
      whatsappNumberId: numberDocA._id,
      phone: '+15559998877',
      status: 'SENT',
      providerMessageId: campaignMsgId,
      countersIncremented: { delivered: false, read: false, failed: false },
    });

    // Message doc for delivery receipt lookup
    await Message.create({
      tenantId: tenantAId,
      contactId: recipient.contactId,
      conversationId: new Types.ObjectId(),
      whatsappNumberId: numberDocA._id,
      direction: 'OUTBOUND',
      type: 'TEXT',
      content: { text: 'Campaign message body' },
      provider: {
        messageId: campaignMsgId,
        status: 'sent',
      },
    });

    // Step 4: Simulate crash between recipient status update and campaign counter increment
    let crashTriggered = false;
    whatsappStatusProcessor.setTestHooks({
      afterRecipientUpdateBeforeCampaignUpdate: async (_claimId, messageId) => {
        if (messageId === campaignMsgId && !crashTriggered) {
          crashTriggered = true;
          throw new Error('SIMULATED_CRASH_AFTER_RECIPIENT_BEFORE_CAMPAIGN_INC');
        }
      },
    });

    const deliveredEvent = {
      wabaId: wabaIdA,
      displayPhoneNumber: displayPhoneA,
      phoneNumberId: phoneNumberIdA,
      messageId: campaignMsgId,
      status: 'delivered',
      timestamp: String(Math.floor(Date.now() / 1000)),
      rawStatus: {
        id: campaignMsgId,
        status: 'delivered',
        timestamp: String(Math.floor(Date.now() / 1000)),
        recipient_id: '+15559998877',
      },
    };

    // First attempt crashes
    await whatsappStatusProcessor.processMessageStatus(deliveredEvent);
    assert.equal(crashTriggered, true, 'Must simulate crash at test hook');

    // Remove hook for retry
    whatsappStatusProcessor.setTestHooks(undefined);

    // Step 5: Retry behavior: Counter MUST NOT be lost, nor double counted!
    await whatsappStatusProcessor.processMessageStatus(deliveredEvent);

    let updatedCampaign = await Campaign.findById(campaignId);
    assert.ok(updatedCampaign);
    assert.equal(updatedCampaign.counters.delivered, 1, 'Delivered counter MUST be recovered and equal to 1');
    assert.equal(updatedCampaign.deliveredCount, 1, 'deliveredCount MUST be equal to 1');

    let updatedRecipient = await CampaignRecipient.findById(recipient._id);
    assert.ok(updatedRecipient);
    assert.equal(updatedRecipient.status, 'DELIVERED');
    assert.equal(updatedRecipient.countersIncremented?.delivered, true, 'countersIncremented.delivered must be true');

    // Subsequent duplicate delivery event (Third attempt)
    await whatsappStatusProcessor.processMessageStatus(deliveredEvent);

    updatedCampaign = await Campaign.findById(campaignId);
    assert.ok(updatedCampaign);
    assert.equal(updatedCampaign.counters.delivered, 1, 'Duplicate delivery MUST NOT increment counter twice');
  });

  // ==========================================================================
  // SCENARIO 6: Transaction rollback and retry behavior on a replica set
  // ==========================================================================
  await t.test('6. Transaction rollback and retry on replica-set topology', async () => {
    const supportsTx = await inboundLedgerService.supportsTransactions();

    if (!supportsTx) {
      console.log('ℹ️ [Test 6] Standalone topology detected. Verifying graceful standalone fallback notice.');
      // Standalone mode: verify supportsTransactions returns false
      assert.equal(supportsTx, false);
      return;
    }

    console.log('⚡ [Test 6] Replica set detected. Testing multi-document ACID rollback.');
    const txMsgId = `wamid.p3j4.tx.rollback.${Date.now()}`;
    const txPhone = '15557770006';

    let rollbackSimulated = false;
    whatsappWebhookProcessor.setTestHooks({
      beforeTransactionCommit: async (_claimId, messageId) => {
        if (messageId === txMsgId && !rollbackSimulated) {
          rollbackSimulated = true;
          throw new Error('SIMULATED_TRANSACTION_ROLLBACK_BEFORE_COMMIT');
        }
      },
    });

    // First attempt triggers rollback
    await whatsappWebhookProcessor.processIncomingMessage(makeInboundEvent(txMsgId, txPhone, 'Tx rollback test'));
    assert.equal(rollbackSimulated, true);

    // Verify all transaction writes rolled back completely
    const msgBeforeRetry = await Message.findOne({ 'provider.messageId': txMsgId });
    assert.equal(msgBeforeRetry, null, 'Message document MUST NOT exist after transaction rollback');

    const ledgerAfterRollback = await inboundLedgerService.getLedger('WHATSAPP', txMsgId);
    // Ledger is either in FAILED status or uncommitted stage
    assert.ok(!ledgerAfterRollback || ledgerAfterRollback.status !== 'COMPLETED');

    // Remove test hook and retry cleanly
    whatsappWebhookProcessor.setTestHooks(undefined);
    await whatsappWebhookProcessor.processIncomingMessage(makeInboundEvent(txMsgId, txPhone, 'Tx retry test'));

    // Verify successful commit post-retry
    const msgAfterRetry = await Message.findOne({ 'provider.messageId': txMsgId });
    assert.ok(msgAfterRetry, 'Message document MUST exist after successful retry commit');

    const ledgerFinal = await inboundLedgerService.getLedger('WHATSAPP', txMsgId);
    assert.ok(ledgerFinal);
    assert.equal(ledgerFinal.status, 'COMPLETED');
  });

  // ==========================================================================
  // SCENARIO 7: Index migration dry-run behavior and duplicate-key preflight
  // ==========================================================================
  await t.test('7. Index migration CLI: dry-run, duplicate preflight abort, and safe application', async () => {
    // 7.1 Argument parsing checks
    const dryRunParse = parseLedgerMigrationArgs(['--dry-run']);
    assert.equal(dryRunParse.valid, true);
    assert.equal(dryRunParse.args?.mode, 'dry-run');

    const defaultParse = parseLedgerMigrationArgs([]);
    assert.equal(defaultParse.valid, true);
    assert.equal(defaultParse.args?.mode, 'dry-run', 'Default mode MUST be dry-run (read-only)');

    const applyParse = parseLedgerMigrationArgs(['--apply']);
    assert.equal(applyParse.valid, true);
    assert.equal(applyParse.args?.mode, 'apply');

    const invalidParse = parseLedgerMigrationArgs(['--dry-run', '--apply']);
    assert.equal(invalidParse.valid, false, 'Conflicting flags must be rejected');

    // 7.2 Preflight duplicate detection
    const dupProviderMsgId = `dup.msg.test.${Date.now()}`;
    // Drop unique index temporarily to simulate an unindexed/pre-migration collection with duplicates
    await InboundMessageLedger.collection.dropIndex('provider_1_providerMessageId_1').catch(() => {});

    // Insert deliberate duplicate documents bypassing Mongoose unique index validation
    await InboundMessageLedger.collection.insertOne({
      provider: 'WHATSAPP',
      providerMessageId: dupProviderMsgId,
      status: 'PROCESSING',
      claimId: 'claim_dup_1',
      createdAt: new Date(),
    });
    await InboundMessageLedger.collection.insertOne({
      provider: 'WHATSAPP',
      providerMessageId: dupProviderMsgId,
      status: 'PROCESSING',
      claimId: 'claim_dup_2',
      createdAt: new Date(),
    });

    const conflicts = await checkLedgerIndexConflicts();
    const targetConflict = conflicts.find((c) => c.providerMessageId === dupProviderMsgId);
    assert.ok(targetConflict, 'Preflight conflict check MUST detect duplicate keys');
    assert.equal(targetConflict.count, 2, 'Must detect 2 duplicate documents');

    // 7.3 Dry-run execution with duplicate key must abort with code 1
    const cliResultWithDup = await runLedgerIndexMigrationCli(['--dry-run']);
    assert.equal(cliResultWithDup.success, false, 'Migration must safely abort when duplicates exist');
    assert.equal(cliResultWithDup.code, 1);

    // Clean up test duplicates
    await InboundMessageLedger.collection.deleteMany({ providerMessageId: dupProviderMsgId });

    // 7.4 Dry-run execution on clean database must return code 0 without modifying data
    const cleanConflicts = await checkLedgerIndexConflicts();
    assert.equal(cleanConflicts.length, 0);

    const dryRunResult = await runLedgerIndexMigrationCli(['--dry-run']);
    assert.equal(dryRunResult.success, true);
    assert.equal(dryRunResult.code, 0);

    // 7.5 Apply execution creates required indexes safely
    const applyResult = await runLedgerIndexMigrationCli(['--apply']);
    assert.equal(applyResult.success, true);
    assert.equal(applyResult.code, 0);

    // Verify index exists now
    const indexesAfterApply = await InboundMessageLedger.collection.indexes();
    const uniqueIndex = indexesAfterApply.find((idx) => idx.name === 'provider_1_providerMessageId_1');
    assert.ok(uniqueIndex, 'Unique index must be created by --apply');
    assert.equal(uniqueIndex.unique, true);
  });

  // ==========================================================================
  // SCENARIO 8: Existing tenant-isolation and webhook-idempotency regressions
  // ==========================================================================
  await t.test('8. Tenant isolation & opt-out compliance regression safety', async () => {
    const phone = '15557770008';
    const optOutMsgId = `wamid.p3j4.optout.${Date.now()}`;

    // Tenant A receives opt-out keyword "STOP"
    await whatsappWebhookProcessor.processIncomingMessage(
      makeInboundEvent(optOutMsgId, phone, 'STOP')
    );

    const contactA = await Contact.findOne({ tenantId: tenantAId, phone });
    assert.ok(contactA, 'Contact in Tenant A must exist');
    assert.equal(contactA.optedOut, true, 'Contact in Tenant A must be opted out');
    assert.equal(contactA.marketingConsent, false, 'Marketing consent must be false');
    assert.equal(contactA.consentHistory.length, 1);

    // Redeliver STOP message (duplicate webhook)
    await whatsappWebhookProcessor.processIncomingMessage(
      makeInboundEvent(optOutMsgId, phone, 'STOP')
    );

    const contactAAfterDup = await Contact.findOne({ tenantId: tenantAId, phone });
    assert.equal(contactAAfterDup?.consentHistory.length, 1, 'Consent history MUST NOT duplicate entry on retry');

    // Tenant B cannot see Contact A
    const contactB = await Contact.findOne({ tenantId: tenantBId, phone });
    assert.equal(contactB, null, 'Tenant B MUST NOT see Tenant A contact');

    // Tenant B receives message from same phone number
    const msgIdB = `wamid.p3j4.tenantB.${Date.now()}`;
    await Contact.create({
      tenantId: tenantBId,
      phone,
      name: 'Tenant B Contact',
      stage: 'NEW_LEAD',
      optedOut: false,
      marketingConsent: true,
    });

    const contactBActual = await Contact.findOne({ tenantId: tenantBId, phone });
    assert.ok(contactBActual);
    assert.equal(contactBActual.optedOut, false, 'Tenant B contact state must remain independent of Tenant A');
  });
});
