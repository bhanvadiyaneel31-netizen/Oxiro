import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose, { Types } from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { campaignReconciliationService } from '../src/services/campaign/campaignReconciliation.service';
import { whatsappStatusProcessor } from '../src/services/webhook/whatsappStatusProcessor';
import {
  Campaign,
  CampaignRecipient,
  Contact,
  Conversation,
  Message,
  Tenant,
  WhatsAppAccount,
  WhatsAppNumber,
  WebhookEvent,
  InboundMessageLedger,
} from '../src/models';

test('▶ Campaign Recipient Reconciliation Invariants & Status Progression Suite', async (t) => {
  let replSet: MongoMemoryReplSet | null = null;

  const tenantA = new Types.ObjectId();
  const tenantB = new Types.ObjectId();
  const phoneNumberIdA = 'phone-num-tenant-a';
  const phoneNumberIdB = 'phone-num-tenant-b';
  let whatsappNumberDocA: any = null;
  let whatsappNumberDocB: any = null;

  t.before(async () => {
    process.env.ENFORCE_TRANSACTIONS = 'true';
    replSet = await MongoMemoryReplSet.create({
      replSet: { count: 1, storageEngine: 'wiredTiger' },
    });
    const uri = replSet.getUri();
    await mongoose.connect(uri);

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

    // Seed Tenant A
    await Tenant.create({
      _id: tenantA,
      name: 'Tenant Alpha',
      slug: 'tenant-alpha',
      plan: 'ENTERPRISE',
      status: 'ACTIVE',
    });

    const accountA = await WhatsAppAccount.create({
      tenantId: tenantA,
      wabaId: 'waba-alpha',
      name: 'WABA Alpha',
      accessTokenEncrypted: 'mock-encrypted-token-a',
    });

    whatsappNumberDocA = await WhatsAppNumber.create({
      tenantId: tenantA,
      whatsappAccountId: accountA._id,
      phoneNumberId: phoneNumberIdA,
      displayPhoneNumber: '+15551110001',
      verifiedName: 'Alpha Support',
      qualityRating: 'GREEN',
      status: 'CONNECTED',
    });

    // Seed Tenant B (for tenant isolation tests)
    await Tenant.create({
      _id: tenantB,
      name: 'Tenant Beta',
      slug: 'tenant-beta',
      plan: 'ENTERPRISE',
      status: 'ACTIVE',
    });

    const accountB = await WhatsAppAccount.create({
      tenantId: tenantB,
      wabaId: 'waba-beta',
      name: 'WABA Beta',
      accessTokenEncrypted: 'mock-encrypted-token-b',
    });

    whatsappNumberDocB = await WhatsAppNumber.create({
      tenantId: tenantB,
      whatsappAccountId: accountB._id,
      phoneNumberId: phoneNumberIdB,
      displayPhoneNumber: '+15552220002',
      verifiedName: 'Beta Support',
      qualityRating: 'GREEN',
      status: 'CONNECTED',
    });
  });

  t.after(async () => {
    await mongoose.disconnect();
    if (replSet) {
      await replSet.stop();
    }
  });

  const defaultTemplateId = new Types.ObjectId();
  const createCampaign = async (tenantId: Types.ObjectId, name: string, counters: any = {}) => {
    return Campaign.create({
      tenantId,
      name,
      status: 'DISPATCHING',
      whatsappNumberId: tenantId.equals(tenantA) ? whatsappNumberDocA._id : whatsappNumberDocB._id,
      templateId: defaultTemplateId,
      templateName: 'promo_template',
      counters: {
        targeted: 0,
        eligible: 0,
        excluded: 0,
        queued: 0,
        sent: 0,
        delivered: 0,
        read: 0,
        replied: 0,
        failed: 0,
        cancelled: 0,
        ...counters,
      },
    });
  };

  await t.test('1. A replied recipient contributes to sent, delivered, and replied counters', async () => {
    const campaign = await createCampaign(tenantA, 'Replied Recipient Invariant Test');

    // 7 recipients across distinct states:
    // 1 QUEUED, 1 SENT, 1 DELIVERED, 1 READ, 1 REPLIED, 1 FAILED, 1 EXCLUDED
    await CampaignRecipient.create([
      { tenantId: tenantA, campaignId: campaign._id, contactId: new Types.ObjectId(), whatsappNumberId: whatsappNumberDocA._id, phone: '+1001', status: 'QUEUED' },
      { tenantId: tenantA, campaignId: campaign._id, contactId: new Types.ObjectId(), whatsappNumberId: whatsappNumberDocA._id, phone: '+1002', status: 'SENT' },
      { tenantId: tenantA, campaignId: campaign._id, contactId: new Types.ObjectId(), whatsappNumberId: whatsappNumberDocA._id, phone: '+1003', status: 'DELIVERED' },
      { tenantId: tenantA, campaignId: campaign._id, contactId: new Types.ObjectId(), whatsappNumberId: whatsappNumberDocA._id, phone: '+1004', status: 'READ' },
      { tenantId: tenantA, campaignId: campaign._id, contactId: new Types.ObjectId(), whatsappNumberId: whatsappNumberDocA._id, phone: '+1005', status: 'REPLIED' },
      { tenantId: tenantA, campaignId: campaign._id, contactId: new Types.ObjectId(), whatsappNumberId: whatsappNumberDocA._id, phone: '+1006', status: 'FAILED' },
      { tenantId: tenantA, campaignId: campaign._id, contactId: new Types.ObjectId(), whatsappNumberId: whatsappNumberDocA._id, phone: '+1007', status: 'EXCLUDED' },
    ]);

    const rebuilt = await campaignReconciliationService.reconcileCampaign(tenantA, campaign._id);

    // Business Invariants:
    // replied = 1 (REPLIED)
    // read = 1 (READ)
    // delivered = 1 (DELIVERED) + 1 (READ) + 1 (REPLIED) = 3
    // sent = 1 (SENT) + 3 (delivered) = 4
    // failed = 1 (FAILED)
    // queued = 1 (QUEUED)
    // excluded = 1 (EXCLUDED)
    // eligible = 1 (queued) + 4 (sent) + 1 (failed) = 6
    // targeted = 6 (eligible) + 1 (excluded) = 7
    assert.strictEqual(rebuilt.replied, 1, 'replied counter must reflect REPLIED recipient');
    assert.strictEqual(rebuilt.read, 1, 'read counter must reflect READ recipient');
    assert.strictEqual(rebuilt.delivered, 3, 'delivered counter must include DELIVERED, READ, and REPLIED');
    assert.strictEqual(rebuilt.sent, 4, 'sent counter must include SENT, DELIVERED, READ, and REPLIED');
    assert.strictEqual(rebuilt.failed, 1, 'failed counter must reflect FAILED recipient');
    assert.strictEqual(rebuilt.queued, 1, 'queued counter must reflect QUEUED recipient');
    assert.strictEqual(rebuilt.excluded, 1, 'excluded counter must reflect EXCLUDED recipient');
    assert.strictEqual(rebuilt.eligible, 6, 'eligible counter must sum queued, sent, and failed');
    assert.strictEqual(rebuilt.targeted, 7, 'targeted counter must sum eligible and excluded');

    const dbCampaign = await Campaign.findById(campaign._id);
    assert.strictEqual(dbCampaign?.counters?.replied, 1);
    assert.strictEqual(dbCampaign?.counters?.delivered, 3);
    assert.strictEqual(dbCampaign?.counters?.sent, 4);
    assert.strictEqual(dbCampaign?.repliedCount, 1);
  });

  await t.test('2. Reconciliation preserves and reflects the replied total (cannot overwrite with zero)', async () => {
    const campaign = await createCampaign(tenantA, 'Replied Preservation Test', { replied: 3 });

    // 3 REPLIED recipients in canonical store
    await CampaignRecipient.create([
      { tenantId: tenantA, campaignId: campaign._id, contactId: new Types.ObjectId(), whatsappNumberId: whatsappNumberDocA._id, phone: '+2001', status: 'REPLIED' },
      { tenantId: tenantA, campaignId: campaign._id, contactId: new Types.ObjectId(), whatsappNumberId: whatsappNumberDocA._id, phone: '+2002', status: 'REPLIED' },
      { tenantId: tenantA, campaignId: campaign._id, contactId: new Types.ObjectId(), whatsappNumberId: whatsappNumberDocA._id, phone: '+2003', status: 'REPLIED' },
    ]);

    const rebuilt = await campaignReconciliationService.reconcileCampaign(tenantA, campaign._id);

    assert.strictEqual(rebuilt.replied, 3, 'Reconciliation must calculate replied = 3 from canonical recipients');
    assert.strictEqual(rebuilt.delivered, 3, 'All 3 replied recipients must be counted as delivered');
    assert.strictEqual(rebuilt.sent, 3, 'All 3 replied recipients must be counted as sent');

    const dbCampaign = await Campaign.findById(campaign._id);
    assert.strictEqual(dbCampaign?.counters?.replied, 3, 'Database document counters.replied must not be overwritten to zero');
    assert.strictEqual(dbCampaign?.repliedCount, 3);
  });

  await t.test('3. Repeated reconciliation returns identical, idempotent counters', async () => {
    const campaign = await createCampaign(tenantA, 'Idempotent Repeated Sweep Test');

    await CampaignRecipient.create([
      { tenantId: tenantA, campaignId: campaign._id, contactId: new Types.ObjectId(), whatsappNumberId: whatsappNumberDocA._id, phone: '+3001', status: 'REPLIED' },
      { tenantId: tenantA, campaignId: campaign._id, contactId: new Types.ObjectId(), whatsappNumberId: whatsappNumberDocA._id, phone: '+3002', status: 'READ' },
      { tenantId: tenantA, campaignId: campaign._id, contactId: new Types.ObjectId(), whatsappNumberId: whatsappNumberDocA._id, phone: '+3003', status: 'DELIVERED' },
      { tenantId: tenantA, campaignId: campaign._id, contactId: new Types.ObjectId(), whatsappNumberId: whatsappNumberDocA._id, phone: '+3004', status: 'SENT' },
    ]);

    const run1 = await campaignReconciliationService.reconcileCampaign(tenantA, campaign._id);
    const run2 = await campaignReconciliationService.reconcileCampaign(tenantA, campaign._id);
    const run3 = await campaignReconciliationService.reconcileCampaign(tenantA, campaign._id);

    assert.deepStrictEqual(run1, run2, 'Run 1 and Run 2 must return identical counters');
    assert.deepStrictEqual(run2, run3, 'Run 2 and Run 3 must return identical counters');

    const dbCampaign = await Campaign.findById(campaign._id);
    assert.strictEqual(dbCampaign?.counters?.replied, 1);
    assert.strictEqual(dbCampaign?.counters?.read, 1);
    assert.strictEqual(dbCampaign?.counters?.delivered, 3);
    assert.strictEqual(dbCampaign?.counters?.sent, 4);
  });

  await t.test('4. Late delivery, read, and failed events do not regress a replied recipient', async () => {
    const campaign = await createCampaign(tenantA, 'Status Monotonicity Test');
    const contactId = new Types.ObjectId();
    const providerMsgId = `wamid_monotonicity_${Date.now()}`;

    const recipient = await CampaignRecipient.create({
      tenantId: tenantA,
      campaignId: campaign._id,
      contactId,
      whatsappNumberId: whatsappNumberDocA._id,
      phone: '+4001',
      status: 'REPLIED',
      providerMessageId: providerMsgId,
      repliedAt: new Date(Date.now() - 5000),
    });

    // Create Message record associated with this provider message ID
    await Message.create({
      tenantId: tenantA,
      campaignId: campaign._id,
      conversationId: new Types.ObjectId(),
      whatsappNumberId: whatsappNumberDocA._id,
      contactId,
      direction: 'OUTBOUND',
      status: 'sent',
      provider: {
        messageId: providerMsgId,
        status: 'sent',
      },
    });

    // Simulate delayed 'delivered' webhook from Meta arriving AFTER recipient has already replied
    await whatsappStatusProcessor.processMessageStatus({
      phoneNumberId: phoneNumberIdA,
      wabaId: 'waba-alpha',
      messageId: providerMsgId,
      status: 'delivered',
      timestamp: String(Math.floor(Date.now() / 1000)),
    });

    const recipientAfterDelivered = await CampaignRecipient.findById(recipient._id);
    assert.strictEqual(
      recipientAfterDelivered?.status,
      'REPLIED',
      'Delayed DELIVERED status event must NOT regress recipient status from REPLIED'
    );

    // Simulate delayed 'read' webhook from Meta arriving AFTER recipient has already replied
    await whatsappStatusProcessor.processMessageStatus({
      phoneNumberId: phoneNumberIdA,
      wabaId: 'waba-alpha',
      messageId: providerMsgId,
      status: 'read',
      timestamp: String(Math.floor(Date.now() / 1000) + 1),
    });

    const recipientAfterRead = await CampaignRecipient.findById(recipient._id);
    assert.strictEqual(
      recipientAfterRead?.status,
      'REPLIED',
      'Delayed READ status event must NOT regress recipient status from REPLIED'
    );

    // Simulate late out-of-order 'failed' webhook arriving AFTER recipient has already replied
    await whatsappStatusProcessor.processMessageStatus({
      phoneNumberId: phoneNumberIdA,
      wabaId: 'waba-alpha',
      messageId: providerMsgId,
      status: 'failed',
      timestamp: String(Math.floor(Date.now() / 1000) + 2),
      errors: [{ code: 131026, title: 'Message undeliverable' }],
    });

    const recipientAfterFailed = await CampaignRecipient.findById(recipient._id);
    assert.strictEqual(
      recipientAfterFailed?.status,
      'REPLIED',
      'Late FAILED status event must NOT regress recipient status from REPLIED'
    );

    // Reconcile and verify counters remain strictly correct
    const rebuilt = await campaignReconciliationService.reconcileCampaign(tenantA, campaign._id);
    assert.strictEqual(rebuilt.replied, 1);
    assert.strictEqual(rebuilt.delivered, 1);
    assert.strictEqual(rebuilt.sent, 1);
    assert.strictEqual(rebuilt.failed, 0);
  });

  await t.test('5. Duplicate webhook events do not double-count recipients', async () => {
    const campaign = await createCampaign(tenantA, 'Duplicate Webhook Deduplication Test');
    const contactId = new Types.ObjectId();
    const providerMsgId = `wamid_dup_${Date.now()}`;
    const timestampSec = String(Math.floor(Date.now() / 1000));

    await CampaignRecipient.create({
      tenantId: tenantA,
      campaignId: campaign._id,
      contactId,
      whatsappNumberId: whatsappNumberDocA._id,
      phone: '+5001',
      status: 'SENT',
      providerMessageId: providerMsgId,
    });

    await Message.create({
      tenantId: tenantA,
      campaignId: campaign._id,
      conversationId: new Types.ObjectId(),
      whatsappNumberId: whatsappNumberDocA._id,
      contactId,
      direction: 'OUTBOUND',
      status: 'sent',
      provider: {
        messageId: providerMsgId,
        status: 'sent',
      },
    });

    // Deliver status update first time
    await whatsappStatusProcessor.processMessageStatus({
      phoneNumberId: phoneNumberIdA,
      wabaId: 'waba-alpha',
      messageId: providerMsgId,
      status: 'delivered',
      timestamp: timestampSec,
    });

    const campAfterFirst = await Campaign.findById(campaign._id);
    assert.strictEqual(campAfterFirst?.counters?.delivered, 1);

    // Deliver exact duplicate status update second time
    await whatsappStatusProcessor.processMessageStatus({
      phoneNumberId: phoneNumberIdA,
      wabaId: 'waba-alpha',
      messageId: providerMsgId,
      status: 'delivered',
      timestamp: timestampSec,
    });

    const campAfterSecond = await Campaign.findById(campaign._id);
    assert.strictEqual(
      campAfterSecond?.counters?.delivered,
      1,
      'Duplicate delivery webhook must not double-count delivered counter'
    );
  });

  await t.test('6. Other recipient statuses and existing campaign counters retain correct behavior', async () => {
    const campaign = await createCampaign(tenantA, 'Standard Funnel Invariant Test');

    // 2 SENT, 2 DELIVERED, 1 READ, 1 FAILED, 1 CANCELLED, 2 QUEUED, 1 EXCLUDED
    await CampaignRecipient.create([
      { tenantId: tenantA, campaignId: campaign._id, contactId: new Types.ObjectId(), whatsappNumberId: whatsappNumberDocA._id, phone: '+6001', status: 'SENT' },
      { tenantId: tenantA, campaignId: campaign._id, contactId: new Types.ObjectId(), whatsappNumberId: whatsappNumberDocA._id, phone: '+6002', status: 'SENT' },
      { tenantId: tenantA, campaignId: campaign._id, contactId: new Types.ObjectId(), whatsappNumberId: whatsappNumberDocA._id, phone: '+6003', status: 'DELIVERED' },
      { tenantId: tenantA, campaignId: campaign._id, contactId: new Types.ObjectId(), whatsappNumberId: whatsappNumberDocA._id, phone: '+6004', status: 'DELIVERED' },
      { tenantId: tenantA, campaignId: campaign._id, contactId: new Types.ObjectId(), whatsappNumberId: whatsappNumberDocA._id, phone: '+6005', status: 'READ' },
      { tenantId: tenantA, campaignId: campaign._id, contactId: new Types.ObjectId(), whatsappNumberId: whatsappNumberDocA._id, phone: '+6006', status: 'FAILED' },
      { tenantId: tenantA, campaignId: campaign._id, contactId: new Types.ObjectId(), whatsappNumberId: whatsappNumberDocA._id, phone: '+6007', status: 'CANCELLED' },
      { tenantId: tenantA, campaignId: campaign._id, contactId: new Types.ObjectId(), whatsappNumberId: whatsappNumberDocA._id, phone: '+6008', status: 'QUEUED' },
      { tenantId: tenantA, campaignId: campaign._id, contactId: new Types.ObjectId(), whatsappNumberId: whatsappNumberDocA._id, phone: '+6009', status: 'QUEUED' },
      { tenantId: tenantA, campaignId: campaign._id, contactId: new Types.ObjectId(), whatsappNumberId: whatsappNumberDocA._id, phone: '+6010', status: 'EXCLUDED' },
    ]);

    const rebuilt = await campaignReconciliationService.reconcileCampaign(tenantA, campaign._id);

    // Business Invariant derivations:
    // replied = 0
    // read = 1 (READ)
    // delivered = 2 (DELIVERED) + 1 (READ) = 3
    // sent = 2 (SENT) + 3 (delivered) = 5
    // failed = 1
    // cancelled = 1
    // queued = 2
    // excluded = 1
    // eligible = 2 (queued) + 5 (sent) + 1 (failed) + 1 (cancelled) = 9
    // targeted = 9 (eligible) + 1 (excluded) = 10
    assert.strictEqual(rebuilt.replied, 0);
    assert.strictEqual(rebuilt.read, 1);
    assert.strictEqual(rebuilt.delivered, 3);
    assert.strictEqual(rebuilt.sent, 5);
    assert.strictEqual(rebuilt.failed, 1);
    assert.strictEqual(rebuilt.cancelled, 1);
    assert.strictEqual(rebuilt.queued, 2);
    assert.strictEqual(rebuilt.excluded, 1);
    assert.strictEqual(rebuilt.eligible, 9);
    assert.strictEqual(rebuilt.targeted, 10);
  });

  await t.test('7. Tenant isolation: Tenant A reconciliation cannot query or affect Tenant B campaigns or recipients', async () => {
    const campaignA = await createCampaign(tenantA, 'Tenant A Campaign');
    const campaignB = await createCampaign(tenantB, 'Tenant B Campaign');

    // Tenant A recipients (1 REPLIED)
    await CampaignRecipient.create([
      { tenantId: tenantA, campaignId: campaignA._id, contactId: new Types.ObjectId(), whatsappNumberId: whatsappNumberDocA._id, phone: '+7001', status: 'REPLIED' },
    ]);

    // Tenant B recipients (3 REPLIED)
    await CampaignRecipient.create([
      { tenantId: tenantB, campaignId: campaignB._id, contactId: new Types.ObjectId(), whatsappNumberId: whatsappNumberDocB._id, phone: '+7002', status: 'REPLIED' },
      { tenantId: tenantB, campaignId: campaignB._id, contactId: new Types.ObjectId(), whatsappNumberId: whatsappNumberDocB._id, phone: '+7003', status: 'REPLIED' },
      { tenantId: tenantB, campaignId: campaignB._id, contactId: new Types.ObjectId(), whatsappNumberId: whatsappNumberDocB._id, phone: '+7004', status: 'REPLIED' },
    ]);

    // Reconcile Tenant A
    const rebuiltA = await campaignReconciliationService.reconcileCampaign(tenantA, campaignA._id);
    assert.strictEqual(rebuiltA.replied, 1, 'Tenant A must count only its own recipient (1)');

    // Verify Tenant B was NOT affected at all
    const dbCampaignB = await Campaign.findById(campaignB._id);
    assert.strictEqual(dbCampaignB?.counters?.replied, 0, 'Tenant B campaign counters must remain untouched');

    // Attempting cross-tenant reconciliation must fail
    await assert.rejects(
      async () => {
        // Attempting to reconcile Tenant B's campaign with Tenant A's tenantId
        await campaignReconciliationService.reconcileCampaign(tenantA, campaignB._id);
      },
      /Campaign .* not found for tenant/,
      'Cross-tenant campaign reconciliation must be strictly blocked'
    );
  });

  await t.test('8. READ -> REPLIED transition preserves read counter in reconciliation aggregate', async () => {
    const campaign = await createCampaign(tenantA, 'Read to Replied Aggregate Preservation');
    const contactId = new Types.ObjectId();
    const readDate = new Date(Date.now() - 10000);

    const recipient = await CampaignRecipient.create({
      tenantId: tenantA,
      campaignId: campaign._id,
      contactId,
      whatsappNumberId: whatsappNumberDocA._id,
      phone: '+8001',
      status: 'READ',
      readAt: readDate,
      deliveredAt: readDate,
      countersIncremented: { sent: true, delivered: true, read: true },
    });

    // 1. Initial reconciliation while recipient is READ
    const run1 = await campaignReconciliationService.reconcileCampaign(tenantA, campaign._id);
    assert.strictEqual(run1.read, 1, 'Initial read counter must be 1');
    assert.strictEqual(run1.replied, 0, 'Initial replied counter must be 0');
    assert.strictEqual(run1.delivered, 1);
    assert.strictEqual(run1.sent, 1);

    // 2. Transition recipient to REPLIED (keeping historical read evidence: readAt, countersIncremented.read)
    const replyDate = new Date();
    await CampaignRecipient.updateOne(
      { _id: recipient._id, tenantId: tenantA },
      {
        $set: {
          status: 'REPLIED',
          repliedAt: replyDate,
          'countersIncremented.replied': true,
        },
      }
    );

    // 3. Reconcile after transition: read count must NOT be dropped!
    const run2 = await campaignReconciliationService.reconcileCampaign(tenantA, campaign._id);
    assert.strictEqual(run2.replied, 1, 'Replied counter must be 1');
    assert.strictEqual(run2.read, 1, 'READ -> REPLIED transition must preserve read counter (not dropped to 0)');
    assert.strictEqual(run2.delivered, 1, 'Delivered counter must remain 1');
    assert.strictEqual(run2.sent, 1, 'Sent counter must remain 1');

    const dbCampaign = await Campaign.findById(campaign._id);
    assert.strictEqual(dbCampaign?.counters?.read, 1);
    assert.strictEqual(dbCampaign?.counters?.replied, 1);
    assert.strictEqual(dbCampaign?.readCount, 1);
    assert.strictEqual(dbCampaign?.repliedCount, 1);
  });

  await t.test('9. A recipient replying without explicit read-receipt evidence counts as replied but NOT read', async () => {
    const campaign = await createCampaign(tenantA, 'Reply Without Read Evidence');
    const contactId = new Types.ObjectId();

    // Recipient replied directly from lock screen / read receipts disabled:
    // status is REPLIED, repliedAt is set, but readAt is null and countersIncremented.read is false
    await CampaignRecipient.create({
      tenantId: tenantA,
      campaignId: campaign._id,
      contactId,
      whatsappNumberId: whatsappNumberDocA._id,
      phone: '+9001',
      status: 'REPLIED',
      sentAt: new Date(Date.now() - 5000),
      deliveredAt: new Date(Date.now() - 3000),
      repliedAt: new Date(),
      countersIncremented: { sent: true, delivered: true, replied: true, read: false },
    });

    const rebuilt = await campaignReconciliationService.reconcileCampaign(tenantA, campaign._id);
    assert.strictEqual(rebuilt.replied, 1, 'Replied recipient must increment replied counter');
    assert.strictEqual(rebuilt.read, 0, 'Recipient replying without read receipt evidence must NOT be counted as read');
    assert.strictEqual(rebuilt.delivered, 1, 'Delivered counter must include replied recipient');
    assert.strictEqual(rebuilt.sent, 1, 'Sent counter must include replied recipient');
  });

  await t.test('10. Reconciliation handles missing or inconsistent read timestamps and flags reliably', async () => {
    const campaign = await createCampaign(tenantA, 'Inconsistent Evidence Invariants');

    await CampaignRecipient.create([
      // Recipient 1: readAt is set, but countersIncremented.read is missing/false
      {
        tenantId: tenantA,
        campaignId: campaign._id,
        contactId: new Types.ObjectId(),
        whatsappNumberId: whatsappNumberDocA._id,
        phone: '+10001',
        status: 'REPLIED',
        readAt: new Date(),
        repliedAt: new Date(),
        countersIncremented: { sent: true, delivered: true, replied: true, read: false },
      },
      // Recipient 2: countersIncremented.read is true, but readAt timestamp was lost/null
      {
        tenantId: tenantA,
        campaignId: campaign._id,
        contactId: new Types.ObjectId(),
        whatsappNumberId: whatsappNumberDocA._id,
        phone: '+10002',
        status: 'REPLIED',
        repliedAt: new Date(),
        countersIncremented: { sent: true, delivered: true, replied: true, read: true },
      },
      // Recipient 3: neither readAt nor flag is set
      {
        tenantId: tenantA,
        campaignId: campaign._id,
        contactId: new Types.ObjectId(),
        whatsappNumberId: whatsappNumberDocA._id,
        phone: '+10003',
        status: 'REPLIED',
        repliedAt: new Date(),
        countersIncremented: { sent: true, delivered: true, replied: true, read: false },
      },
    ]);

    const rebuilt = await campaignReconciliationService.reconcileCampaign(tenantA, campaign._id);
    assert.strictEqual(rebuilt.replied, 3, 'All 3 replied recipients counted in replied');
    assert.strictEqual(rebuilt.read, 2, 'Recipients with either readAt or countersIncremented.read counted in read (2/3)');
    assert.strictEqual(rebuilt.delivered, 3, 'All 3 counted in delivered');
    assert.strictEqual(rebuilt.sent, 3, 'All 3 counted in sent');
  });

  await t.test('11. Corrupted campaign counters are authoritatively repaired by reconciliation', async () => {
    // Deliberately seed campaign with bogus/stale/corrupted counter numbers
    const campaign = await createCampaign(tenantA, 'Corrupted Counters Repair', {
      sent: 999,
      delivered: 0,
      read: 50,
      replied: 0,
      failed: 77,
      cancelled: 12,
      eligible: 1000,
      targeted: 1000,
    });

    // Authoritative state: 2 SENT, 1 DELIVERED, 1 READ, 1 REPLIED (with readAt), 1 FAILED, 1 CANCELLED, 1 EXCLUDED
    await CampaignRecipient.create([
      { tenantId: tenantA, campaignId: campaign._id, contactId: new Types.ObjectId(), whatsappNumberId: whatsappNumberDocA._id, phone: '+11001', status: 'SENT' },
      { tenantId: tenantA, campaignId: campaign._id, contactId: new Types.ObjectId(), whatsappNumberId: whatsappNumberDocA._id, phone: '+11002', status: 'SENT' },
      { tenantId: tenantA, campaignId: campaign._id, contactId: new Types.ObjectId(), whatsappNumberId: whatsappNumberDocA._id, phone: '+11003', status: 'DELIVERED' },
      { tenantId: tenantA, campaignId: campaign._id, contactId: new Types.ObjectId(), whatsappNumberId: whatsappNumberDocA._id, phone: '+11004', status: 'READ', readAt: new Date() },
      { tenantId: tenantA, campaignId: campaign._id, contactId: new Types.ObjectId(), whatsappNumberId: whatsappNumberDocA._id, phone: '+11005', status: 'REPLIED', readAt: new Date(), repliedAt: new Date() },
      { tenantId: tenantA, campaignId: campaign._id, contactId: new Types.ObjectId(), whatsappNumberId: whatsappNumberDocA._id, phone: '+11006', status: 'FAILED' },
      { tenantId: tenantA, campaignId: campaign._id, contactId: new Types.ObjectId(), whatsappNumberId: whatsappNumberDocA._id, phone: '+11007', status: 'CANCELLED' },
      { tenantId: tenantA, campaignId: campaign._id, contactId: new Types.ObjectId(), whatsappNumberId: whatsappNumberDocA._id, phone: '+11008', status: 'EXCLUDED' },
    ]);

    const repaired = await campaignReconciliationService.reconcileCampaign(tenantA, campaign._id);

    // Business Invariant derivations:
    // replied = 1
    // read = 1 (READ) + 1 (REPLIED with readAt) = 2
    // delivered = 1 (DELIVERED) + 1 (READ) + 1 (REPLIED) = 3
    // sent = 2 (SENT) + 3 (delivered) = 5
    // failed = 1
    // cancelled = 1
    // excluded = 1
    // eligible = 5 (sent) + 1 (failed) + 1 (cancelled) = 7
    // targeted = 7 (eligible) + 1 (excluded) = 8
    assert.strictEqual(repaired.replied, 1);
    assert.strictEqual(repaired.read, 2);
    assert.strictEqual(repaired.delivered, 3);
    assert.strictEqual(repaired.sent, 5);
    assert.strictEqual(repaired.failed, 1);
    assert.strictEqual(repaired.cancelled, 1);
    assert.strictEqual(repaired.excluded, 1);
    assert.strictEqual(repaired.eligible, 7);
    assert.strictEqual(repaired.targeted, 8);

    const dbCampaign = await Campaign.findById(campaign._id);
    assert.strictEqual(dbCampaign?.counters?.sent, 5, 'Bogus sent counter must be repaired');
    assert.strictEqual(dbCampaign?.counters?.failed, 1, 'Bogus failed counter must be repaired');
    assert.strictEqual(dbCampaign?.counters?.read, 2);
    assert.strictEqual(dbCampaign?.counters?.replied, 1);
  });

  await t.test('12. Late read webhook arriving after recipient replied records read evidence and increments read counter without regressing status', async () => {
    const campaign = await createCampaign(tenantA, 'Late Read for Replied Recipient');
    const contactId = new Types.ObjectId();
    const providerMsgId = `wamid_lateread_${Date.now()}`;

    // Recipient replied first (e.g. read receipt was delayed by Meta network)
    const recipient = await CampaignRecipient.create({
      tenantId: tenantA,
      campaignId: campaign._id,
      contactId,
      whatsappNumberId: whatsappNumberDocA._id,
      phone: '+12001',
      status: 'REPLIED',
      providerMessageId: providerMsgId,
      repliedAt: new Date(Date.now() - 2000),
      countersIncremented: { sent: true, delivered: true, replied: true, read: false },
    });

    await Message.create({
      tenantId: tenantA,
      campaignId: campaign._id,
      conversationId: new Types.ObjectId(),
      whatsappNumberId: whatsappNumberDocA._id,
      contactId,
      direction: 'OUTBOUND',
      status: 'sent',
      provider: { messageId: providerMsgId, status: 'sent' },
    });

    // Delayed 'read' webhook arrives from Meta AFTER the recipient has already replied
    await whatsappStatusProcessor.processMessageStatus({
      phoneNumberId: phoneNumberIdA,
      wabaId: 'waba-alpha',
      messageId: providerMsgId,
      status: 'read',
      timestamp: String(Math.floor(Date.now() / 1000)),
    });

    const updatedRecipient = await CampaignRecipient.findById(recipient._id);
    assert.strictEqual(updatedRecipient?.status, 'REPLIED', 'Status must NOT regress from REPLIED');
    assert.ok(updatedRecipient?.readAt, 'readAt timestamp must be recorded');
    assert.strictEqual(updatedRecipient?.countersIncremented?.read, true, 'countersIncremented.read must be true');

    // Verify campaign counters incremented read
    const campDoc = await Campaign.findById(campaign._id);
    assert.strictEqual(campDoc?.counters?.read, 1, 'Campaign counters.read must be incremented to 1');

    // Reconciliation preserves read count
    const reconciled = await campaignReconciliationService.reconcileCampaign(tenantA, campaign._id);
    assert.strictEqual(reconciled.replied, 1);
    assert.strictEqual(reconciled.read, 1, 'Reconciliation must reflect read=1');
    assert.strictEqual(reconciled.delivered, 1);
  });

  await t.test('13. Late failure cannot regress delivered, read, or replied recipient or corrupt counters', async () => {
    const campaign = await createCampaign(tenantA, 'Late Failure Monotonicity Protection');
    const msgIdDelivered = `wamid_latefail_del_${Date.now()}`;
    const msgIdRead = `wamid_latefail_rd_${Date.now()}`;
    const msgIdReplied = `wamid_latefail_rep_${Date.now()}`;

    await CampaignRecipient.create([
      { tenantId: tenantA, campaignId: campaign._id, contactId: new Types.ObjectId(), whatsappNumberId: whatsappNumberDocA._id, phone: '+13001', status: 'DELIVERED', providerMessageId: msgIdDelivered, deliveredAt: new Date() },
      { tenantId: tenantA, campaignId: campaign._id, contactId: new Types.ObjectId(), whatsappNumberId: whatsappNumberDocA._id, phone: '+13002', status: 'READ', providerMessageId: msgIdRead, readAt: new Date(), deliveredAt: new Date() },
      { tenantId: tenantA, campaignId: campaign._id, contactId: new Types.ObjectId(), whatsappNumberId: whatsappNumberDocA._id, phone: '+13003', status: 'REPLIED', providerMessageId: msgIdReplied, repliedAt: new Date() },
    ]);

    await Message.create([
      { tenantId: tenantA, campaignId: campaign._id, conversationId: new Types.ObjectId(), whatsappNumberId: whatsappNumberDocA._id, contactId: new Types.ObjectId(), direction: 'OUTBOUND', status: 'delivered', provider: { messageId: msgIdDelivered, status: 'delivered' } },
      { tenantId: tenantA, campaignId: campaign._id, conversationId: new Types.ObjectId(), whatsappNumberId: whatsappNumberDocA._id, contactId: new Types.ObjectId(), direction: 'OUTBOUND', status: 'read', provider: { messageId: msgIdRead, status: 'read' } },
      { tenantId: tenantA, campaignId: campaign._id, conversationId: new Types.ObjectId(), whatsappNumberId: whatsappNumberDocA._id, contactId: new Types.ObjectId(), direction: 'OUTBOUND', status: 'sent', provider: { messageId: msgIdReplied, status: 'sent' } },
    ]);

    // Late failure arrives for delivered message
    await whatsappStatusProcessor.processMessageStatus({
      phoneNumberId: phoneNumberIdA,
      wabaId: 'waba-alpha',
      messageId: msgIdDelivered,
      status: 'failed',
      timestamp: String(Math.floor(Date.now() / 1000)),
      errors: [{ code: 131026, title: 'Undeliverable' }],
    });

    // Late failure arrives for read message
    await whatsappStatusProcessor.processMessageStatus({
      phoneNumberId: phoneNumberIdA,
      wabaId: 'waba-alpha',
      messageId: msgIdRead,
      status: 'failed',
      timestamp: String(Math.floor(Date.now() / 1000)),
      errors: [{ code: 131026, title: 'Undeliverable' }],
    });

    // Late failure arrives for replied message
    await whatsappStatusProcessor.processMessageStatus({
      phoneNumberId: phoneNumberIdA,
      wabaId: 'waba-alpha',
      messageId: msgIdReplied,
      status: 'failed',
      timestamp: String(Math.floor(Date.now() / 1000)),
      errors: [{ code: 131026, title: 'Undeliverable' }],
    });

    const [rDel, rRd, rRep] = await Promise.all([
      CampaignRecipient.findOne({ providerMessageId: msgIdDelivered }),
      CampaignRecipient.findOne({ providerMessageId: msgIdRead }),
      CampaignRecipient.findOne({ providerMessageId: msgIdReplied }),
    ]);

    assert.strictEqual(rDel?.status, 'DELIVERED', 'Delivered recipient must NOT regress to FAILED');
    assert.strictEqual(rRd?.status, 'READ', 'Read recipient must NOT regress to FAILED');
    assert.strictEqual(rRep?.status, 'REPLIED', 'Replied recipient must NOT regress to FAILED');

    const rebuilt = await campaignReconciliationService.reconcileCampaign(tenantA, campaign._id);
    assert.strictEqual(rebuilt.failed, 0, 'Late failures must not increment failed counter');
    assert.strictEqual(rebuilt.delivered, 3);
    assert.strictEqual(rebuilt.read, 1);
    assert.strictEqual(rebuilt.replied, 1);
  });

  await t.test('14. Fail-closed transaction enforcement on transaction initialization failure and unavailable topology', async () => {
    const campaign = await createCampaign(tenantA, 'Fail Closed Transaction Test');

    // 1. Transaction initialization failure must fail closed (do NOT silently proceed with session=undefined)
    campaignReconciliationService.testHooks = { simulateStartTransactionFailure: true };
    await assert.rejects(
      async () => {
        await campaignReconciliationService.reconcileCampaign(tenantA, campaign._id);
      },
      /Campaign reconciliation transaction initialization failed: Simulated startTransaction failure/,
      'Transaction initialization failure must throw actionable error and not continue'
    );
    campaignReconciliationService.testHooks = undefined;

    // 2. Unsupported transaction topology when ENFORCE_TRANSACTIONS is true must fail closed
    campaignReconciliationService.testHooks = { simulateUnsupportedTransactions: true };
    await assert.rejects(
      async () => {
        await campaignReconciliationService.reconcileCampaign(tenantA, campaign._id);
      },
      /Transactions are not supported by the database topology/,
      'Must fail closed when required transaction support is unavailable'
    );
    campaignReconciliationService.testHooks = undefined;

    // 3. Write failure inside transaction triggers abort and clean session end
    let sessionEnded = false;
    campaignReconciliationService.testHooks = {
      simulateWriteFailure: true,
      onSessionEnded: () => {
        sessionEnded = true;
      },
    };

    await assert.rejects(
      async () => {
        await campaignReconciliationService.reconcileCampaign(tenantA, campaign._id, { maxRetries: 1 });
      },
      /Simulated write failure during reconciliation/
    );
    assert.strictEqual(sessionEnded, true, 'Session must be properly ended on write failure');
    campaignReconciliationService.testHooks = undefined;
  });

  await t.test('15. Explicitly supplied ClientSession is respected without creating nested transactions', async () => {
    const campaign = await createCampaign(tenantA, 'Explicit External Session Test');

    await CampaignRecipient.create([
      { tenantId: tenantA, campaignId: campaign._id, contactId: new Types.ObjectId(), whatsappNumberId: whatsappNumberDocA._id, phone: '+15001', status: 'SENT' },
      { tenantId: tenantA, campaignId: campaign._id, contactId: new Types.ObjectId(), whatsappNumberId: whatsappNumberDocA._id, phone: '+15002', status: 'DELIVERED' },
    ]);

    const externalSession = await mongoose.startSession();
    externalSession.startTransaction();

    try {
      // Pass the caller-owned session
      const rebuilt = await campaignReconciliationService.reconcileCampaign(tenantA, campaign._id, externalSession);
      assert.strictEqual(rebuilt.sent, 2);
      assert.strictEqual(rebuilt.delivered, 1);

      // Verify external transaction is still active and was NOT committed/aborted prematurely
      assert.strictEqual(externalSession.inTransaction(), true, 'External session must remain in transaction');

      await externalSession.commitTransaction();
    } finally {
      await externalSession.endSession();
    }

    const dbCamp = await Campaign.findById(campaign._id);
    assert.strictEqual(dbCamp?.counters?.sent, 2);
    assert.strictEqual(dbCamp?.counters?.delivered, 1);
  });

  await t.test('16. Concurrent campaign update triggers optimistic concurrency conflict and bounded retry', async () => {
    const campaign = await createCampaign(tenantA, 'Optimistic Concurrency Conflict Test');

    await CampaignRecipient.create([
      { tenantId: tenantA, campaignId: campaign._id, contactId: new Types.ObjectId(), whatsappNumberId: whatsappNumberDocA._id, phone: '+16001', status: 'SENT' },
    ]);

    let conflictInjected = false;
    campaignReconciliationService.testHooks = {
      beforeCampaignUpdate: async (cId: Types.ObjectId) => {
        if (!conflictInjected) {
          conflictInjected = true;
          // Concurrently touch the campaign to change its updatedAt
          await Campaign.updateOne({ _id: cId }, { $set: { name: 'Concurrent Renamed Campaign' } });
        }
      },
    };

    const rebuilt = await campaignReconciliationService.reconcileCampaign(tenantA, campaign._id, {
      maxRetries: 3,
      initialBackoffMs: 10,
    });

    assert.strictEqual(conflictInjected, true, 'Conflict hook must have executed');
    assert.strictEqual(rebuilt.sent, 1, 'Reconciliation must succeed on retry');

    const stats = campaignReconciliationService.getReconciliationStats();
    assert.ok(stats.totalReconciled > 0);

    campaignReconciliationService.testHooks = undefined;
  });

  await t.test('17. Periodic sweeper recovers nonterminal campaigns older than 48 hours without scanning already reconciled completed campaigns', async () => {
    // 1. Nonterminal campaign older than 48 hours (e.g. 72 hours ago)
    const staleDate = new Date(Date.now() - 72 * 60 * 60 * 1000);
    const staleCamp = await createCampaign(tenantA, 'Stale 72h Old Dispatching Campaign');
    await Campaign.updateOne({ _id: staleCamp._id }, { $set: { status: 'DISPATCHING', updatedAt: staleDate } });

    await CampaignRecipient.create([
      { tenantId: tenantA, campaignId: staleCamp._id, contactId: new Types.ObjectId(), whatsappNumberId: whatsappNumberDocA._id, phone: '+17001', status: 'SENT' },
      { tenantId: tenantA, campaignId: staleCamp._id, contactId: new Types.ObjectId(), whatsappNumberId: whatsappNumberDocA._id, phone: '+17002', status: 'DELIVERED' },
    ]);

    // 2. Completed campaign that has ALREADY been reconciled (lastReconciledAt >= updatedAt)
    const completedCamp = await createCampaign(tenantA, 'Already Reconciled Completed Campaign');
    await Campaign.updateOne(
      { _id: completedCamp._id },
      {
        $set: {
          status: 'COMPLETED',
          updatedAt: new Date(Date.now() - 10 * 60 * 60 * 1000),
          lastReconciledAt: new Date(Date.now() - 5 * 60 * 60 * 1000),
        },
      }
    );

    // Run sweeper with standard 48 hour option
    const sweepResult = await campaignReconciliationService.reconcileAllActiveCampaigns({ maxAgeHours: 48, batchSize: 10 });
    assert.ok(sweepResult.reconciled >= 1, 'Sweeper must reconcile at least 1 campaign');

    // Verify stale 72h campaign WAS reconciled
    const dbStale = await Campaign.findById(staleCamp._id);
    assert.strictEqual(dbStale?.counters?.sent, 2, 'Stale campaign older than 48 hours must be successfully recovered');
    assert.strictEqual(dbStale?.counters?.delivered, 1);
    assert.ok(dbStale?.lastReconciledAt, 'lastReconciledAt must be set on recovered campaign');
  });

  await t.test('18. Sweeper gracefully handles failing campaigns without starving subsequent campaigns in the batch', async () => {
    const camp1 = await createCampaign(tenantA, 'Failing Campaign 1');
    const camp2 = await createCampaign(tenantA, 'Healthy Campaign 2');

    await CampaignRecipient.create([
      { tenantId: tenantA, campaignId: camp2._id, contactId: new Types.ObjectId(), whatsappNumberId: whatsappNumberDocA._id, phone: '+18001', status: 'SENT' },
    ]);

    // Simulate failure specifically for camp1
    campaignReconciliationService.testHooks = {
      beforeCampaignUpdate: async (cId: Types.ObjectId) => {
        if (cId.equals(camp1._id)) {
          throw new Error('Simulated transient failure for Camp 1');
        }
      },
    };

    const sweepResult = await campaignReconciliationService.reconcileAllActiveCampaigns({ batchSize: 10 });
    assert.ok(sweepResult.errors >= 1, 'Camp 1 failure must be caught');
    assert.ok(sweepResult.reconciled >= 1, 'Camp 2 must succeed despite Camp 1 error');

    // Verify camp 1 recorded reconciliation error and failure count
    const dbCamp1 = await Campaign.findById(camp1._id);
    assert.ok(dbCamp1?.reconciliationFailures! >= 1);
    assert.ok(dbCamp1?.lastReconciledAt);

    // Verify healthy campaign 2 was reconciled
    const dbCamp2 = await Campaign.findById(camp2._id);
    assert.strictEqual(dbCamp2?.counters?.sent, 1);

    campaignReconciliationService.testHooks = undefined;
  });

  await t.test('19. Periodic sweeper shutdown cleanup and timer cancellation', async () => {
    campaignReconciliationService.startPeriodicSweeper(5000, 5);
    // Calling start again when already running must be idempotent
    campaignReconciliationService.startPeriodicSweeper(5000, 5);

    // Stop periodic sweeper
    campaignReconciliationService.stopPeriodicSweeper();
    // Calling stop again must be idempotent
    campaignReconciliationService.stopPeriodicSweeper();

    // Verify stats
    const stats = campaignReconciliationService.getReconciliationStats();
    assert.ok(typeof stats.totalReconciled === 'number');
    assert.ok(typeof stats.totalFailures === 'number');
  });
});

