import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose, { Types } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { whatsappStatusProcessor } from '../src/services/webhook/whatsappStatusProcessor';
import { inboxEventsService, InboxEventPayload } from '../src/services/inbox/inboxEvents.service';
import { whatsappOutboundService } from '../src/services/outbound/whatsappOutbound.service';
import { closeRedis } from '../src/config/redis';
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
  Template,
} from '../src/models';

test('▶ Phase 3A: WhatsApp Delivery Status Integration, SSE, and Campaign Analytics', async (t) => {
  let mongod: MongoMemoryServer | null = null;

  let tenantAId: Types.ObjectId;
  let tenantBId: Types.ObjectId;
  let accountA: any;
  let numberA: any;
  let accountB: any;
  let numberB: any;
  let contactA: any;
  let conversationA: any;

  t.before(async () => {
    if (mongoose.connection.readyState !== 1) {
      if (mongoose.connection.readyState !== 0) {
        await mongoose.disconnect();
      }
      mongod = await MongoMemoryServer.create();
      await mongoose.connect(mongod.getUri());
    }

    // Setup test tenant fixtures
    tenantAId = new Types.ObjectId();
    tenantBId = new Types.ObjectId();

    await Tenant.create([
      { _id: tenantAId, name: 'Status Tenant A', slug: `status-tenant-a-${Date.now()}`, status: 'ACTIVE' },
      { _id: tenantBId, name: 'Status Tenant B', slug: `status-tenant-b-${Date.now()}`, status: 'ACTIVE' },
    ]);

    accountA = await WhatsAppAccount.create({
      tenantId: tenantAId,
      wabaId: `waba_stat_a_${Date.now()}`,
      status: 'ACTIVE',
    });

    numberA = await WhatsAppNumber.create({
      tenantId: tenantAId,
      whatsappAccountId: accountA._id,
      phoneNumberId: `pn_stat_a_${Date.now()}`,
      displayPhoneNumber: '+15551112222',
      verifiedName: 'Status Number A',
      status: 'ACTIVE',
    });

    accountB = await WhatsAppAccount.create({
      tenantId: tenantBId,
      wabaId: `waba_stat_b_${Date.now()}`,
      status: 'ACTIVE',
    });

    numberB = await WhatsAppNumber.create({
      tenantId: tenantBId,
      whatsappAccountId: accountB._id,
      phoneNumberId: `pn_stat_b_${Date.now()}`,
      displayPhoneNumber: '+15553334444',
      verifiedName: 'Status Number B',
      status: 'ACTIVE',
    });

    contactA = await Contact.create({
      tenantId: tenantAId,
      phone: '15551119999',
      stage: 'CLIENT',
      optedOut: false,
      marketingConsent: true,
    });

    conversationA = await Conversation.create({
      tenantId: tenantAId,
      contactId: contactA._id,
      whatsappNumberId: numberA._id,
      status: 'OPEN',
      assignmentStatus: 'UNASSIGNED',
      unreadCount: 0,
    });
  });

  t.after(async () => {
    try {
      await closeRedis();
    } catch {
      // Ignore redis cleanup error
    }
    if (mongod) {
      await mongoose.disconnect();
      await mongod.stop();
    }
  });

  await t.test('1. SSE events emitted after valid message status transitions', async () => {
    const providerMessageId = `wamid.status_test_1_${Date.now()}`;
    const initialMessage = await Message.create({
      tenantId: tenantAId,
      conversationId: conversationA._id,
      contactId: contactA._id,
      whatsappNumberId: numberA._id,
      direction: 'OUTBOUND',
      type: 'TEXT',
      content: { text: 'Hello status test' },
      provider: {
        messageId: providerMessageId,
        status: 'accepted',
        timestamp: new Date(),
      },
    });

    const receivedEvents: InboxEventPayload[] = [];
    const unsubscribe = inboxEventsService.subscribeTenant(tenantAId, (event) => {
      receivedEvents.push(event);
    });

    try {
      // 1a. Transition: accepted -> delivered
      await whatsappStatusProcessor.processMessageStatus({
        wabaId: accountA.wabaId,
        messagingProduct: 'whatsapp',
        displayPhoneNumber: numberA.displayPhoneNumber,
        phoneNumberId: numberA.phoneNumberId,
        recipientId: contactA.phone,
        messageId: providerMessageId,
        status: 'delivered',
        timestamp: String(Math.floor(Date.now() / 1000)),
        rawStatus: { id: providerMessageId, status: 'delivered' } as any,
      });

      assert.equal(receivedEvents.length, 1, 'Should emit 1 SSE event for delivered transition');
      assert.equal(receivedEvents[0].type, 'message.status.updated');
      assert.equal(receivedEvents[0].data.messageId, initialMessage._id.toString());
      assert.equal(receivedEvents[0].data.whatsappMessageId, providerMessageId);
      assert.equal(receivedEvents[0].data.status, 'DELIVERED');
      assert.equal(receivedEvents[0].data.conversationId, conversationA._id.toString());

      // Check DB message was updated
      const updatedMsg = await Message.findById(initialMessage._id);
      assert.equal(updatedMsg?.provider?.status, 'delivered');

      // 1b. Transition: delivered -> read
      await whatsappStatusProcessor.processMessageStatus({
        wabaId: accountA.wabaId,
        messagingProduct: 'whatsapp',
        displayPhoneNumber: numberA.displayPhoneNumber,
        phoneNumberId: numberA.phoneNumberId,
        recipientId: contactA.phone,
        messageId: providerMessageId,
        status: 'read',
        timestamp: String(Math.floor(Date.now() / 1000)),
        rawStatus: { id: providerMessageId, status: 'read' } as any,
      });

      assert.equal(receivedEvents.length, 2, 'Should emit 2nd SSE event for read transition');
      assert.equal(receivedEvents[1].data.status, 'READ');

      const readMsg = await Message.findById(initialMessage._id);
      assert.equal(readMsg?.provider?.status, 'read');
    } finally {
      unsubscribe();
    }
  });

  await t.test('2. Tenant-scoped event routing: Tenant B receives nothing for Tenant A', async () => {
    const providerMessageId = `wamid.tenant_route_test_${Date.now()}`;
    await Message.create({
      tenantId: tenantAId,
      conversationId: conversationA._id,
      contactId: contactA._id,
      whatsappNumberId: numberA._id,
      direction: 'OUTBOUND',
      type: 'TEXT',
      content: { text: 'Tenant routing check' },
      provider: {
        messageId: providerMessageId,
        status: 'accepted',
      },
    });

    const tenantBEvents: InboxEventPayload[] = [];
    const unsubscribeB = inboxEventsService.subscribeTenant(tenantBId, (event) => {
      tenantBEvents.push(event);
    });

    try {
      await whatsappStatusProcessor.processMessageStatus({
        wabaId: accountA.wabaId,
        messagingProduct: 'whatsapp',
        displayPhoneNumber: numberA.displayPhoneNumber,
        phoneNumberId: numberA.phoneNumberId,
        recipientId: contactA.phone,
        messageId: providerMessageId,
        status: 'delivered',
        timestamp: String(Math.floor(Date.now() / 1000)),
        rawStatus: { id: providerMessageId, status: 'delivered' } as any,
      });

      assert.equal(tenantBEvents.length, 0, 'Tenant B must NOT receive Tenant A events');
    } finally {
      unsubscribeB();
    }
  });

  await t.test('3. Duplicate webhooks do not duplicate events or change counters twice', async () => {
    const providerMessageId = `wamid.duplicate_test_${Date.now()}`;
    const timestampStr = String(Math.floor(Date.now() / 1000));

    await Message.create({
      tenantId: tenantAId,
      conversationId: conversationA._id,
      contactId: contactA._id,
      whatsappNumberId: numberA._id,
      direction: 'OUTBOUND',
      type: 'TEXT',
      content: { text: 'Duplicate test' },
      provider: {
        messageId: providerMessageId,
        status: 'sent',
      },
    });

    const campaign = await Campaign.create({
      tenantId: tenantAId,
      name: `Duplicate Counter Campaign ${Date.now()}`,
      templateId: new Types.ObjectId(),
      templateName: 'test_tpl',
      whatsappNumberId: numberA._id,
      status: 'DISPATCHING',
      counters: { targeted: 1, eligible: 1, excluded: 0, queued: 0, sent: 1, delivered: 0, read: 0, failed: 0, cancelled: 0 },
    });

    await CampaignRecipient.create({
      tenantId: tenantAId,
      campaignId: campaign._id,
      contactId: contactA._id,
      whatsappNumberId: numberA._id,
      phone: contactA.phone,
      status: 'SENT',
      providerMessageId,
    });

    const events: InboxEventPayload[] = [];
    const unsubscribe = inboxEventsService.subscribeTenant(tenantAId, (e) => events.push(e));

    try {
      // First webhook
      await whatsappStatusProcessor.processMessageStatus({
        wabaId: accountA.wabaId,
        messagingProduct: 'whatsapp',
        displayPhoneNumber: numberA.displayPhoneNumber,
        phoneNumberId: numberA.phoneNumberId,
        recipientId: contactA.phone,
        messageId: providerMessageId,
        status: 'delivered',
        timestamp: timestampStr,
        rawStatus: { id: providerMessageId, status: 'delivered' } as any,
      });

      assert.equal(events.length, 1, 'First receipt should emit 1 event');

      let campAfter1 = await Campaign.findById(campaign._id);
      assert.equal(campAfter1?.counters?.delivered, 1, 'Delivered counter should increment to 1');

      // Duplicate webhook with same timestamp
      await whatsappStatusProcessor.processMessageStatus({
        wabaId: accountA.wabaId,
        messagingProduct: 'whatsapp',
        displayPhoneNumber: numberA.displayPhoneNumber,
        phoneNumberId: numberA.phoneNumberId,
        recipientId: contactA.phone,
        messageId: providerMessageId,
        status: 'delivered',
        timestamp: timestampStr,
        rawStatus: { id: providerMessageId, status: 'delivered' } as any,
      });

      assert.equal(events.length, 1, 'Duplicate webhook must NOT emit another event');

      // Duplicate webhook with newer timestamp but same status (already delivered)
      await whatsappStatusProcessor.processMessageStatus({
        wabaId: accountA.wabaId,
        messagingProduct: 'whatsapp',
        displayPhoneNumber: numberA.displayPhoneNumber,
        phoneNumberId: numberA.phoneNumberId,
        recipientId: contactA.phone,
        messageId: providerMessageId,
        status: 'delivered',
        timestamp: String(Math.floor(Date.now() / 1000) + 10),
        rawStatus: { id: providerMessageId, status: 'delivered' } as any,
      });

      assert.equal(events.length, 1, 'Redundant status receipt must NOT emit another event');

      let campAfterDuplicate = await Campaign.findById(campaign._id);
      assert.equal(campAfterDuplicate?.counters?.delivered, 1, 'Delivered counter must remain 1 (zero drift)');
    } finally {
      unsubscribe();
    }
  });

  await t.test('4. Campaign recipient and counter updates for delivered, read, and failed states', async () => {
    const providerMsgDelivered = `wamid.camp_success_${Date.now()}`;
    const providerMsgFailed = `wamid.camp_fail_${Date.now()}`;

    await Message.create([
      {
        tenantId: tenantAId,
        conversationId: conversationA._id,
        contactId: contactA._id,
        whatsappNumberId: numberA._id,
        direction: 'OUTBOUND',
        type: 'TEMPLATE',
        provider: { messageId: providerMsgDelivered, status: 'sent' },
      },
      {
        tenantId: tenantAId,
        conversationId: conversationA._id,
        contactId: contactA._id,
        whatsappNumberId: numberA._id,
        direction: 'OUTBOUND',
        type: 'TEMPLATE',
        provider: { messageId: providerMsgFailed, status: 'sent' },
      },
    ]);

    const campaign = await Campaign.create({
      tenantId: tenantAId,
      name: `Full Lifecycle Campaign ${Date.now()}`,
      templateId: new Types.ObjectId(),
      templateName: 'tpl_full',
      whatsappNumberId: numberA._id,
      status: 'DISPATCHING',
      counters: { targeted: 2, eligible: 2, excluded: 0, queued: 0, sent: 2, delivered: 0, read: 0, failed: 0, cancelled: 0 },
    });

    const recipient1 = await CampaignRecipient.create({
      tenantId: tenantAId,
      campaignId: campaign._id,
      contactId: contactA._id,
      whatsappNumberId: numberA._id,
      phone: contactA.phone,
      status: 'SENT',
      providerMessageId: providerMsgDelivered,
    });

    const recipient2 = await CampaignRecipient.create({
      tenantId: tenantAId,
      campaignId: campaign._id,
      contactId: new Types.ObjectId(),
      whatsappNumberId: numberA._id,
      phone: '15559998888',
      status: 'SENT',
      providerMessageId: providerMsgFailed,
    });

    // 4a. Process 'delivered' for recipient 1
    await whatsappStatusProcessor.processMessageStatus({
      wabaId: accountA.wabaId,
      messagingProduct: 'whatsapp',
      displayPhoneNumber: numberA.displayPhoneNumber,
      phoneNumberId: numberA.phoneNumberId,
      recipientId: contactA.phone,
      messageId: providerMsgDelivered,
      status: 'delivered',
      timestamp: String(Math.floor(Date.now() / 1000)),
      rawStatus: { id: providerMsgDelivered, status: 'delivered' } as any,
    });

    let r1 = await CampaignRecipient.findById(recipient1._id);
    assert.equal(r1?.status, 'DELIVERED');
    assert.ok(r1?.deliveredAt, 'deliveredAt timestamp must be set');

    let c = await Campaign.findById(campaign._id);
    assert.equal(c?.counters?.delivered, 1);
    assert.equal(c?.deliveredCount, 1);

    // 4b. Process 'read' for recipient 1
    await whatsappStatusProcessor.processMessageStatus({
      wabaId: accountA.wabaId,
      messagingProduct: 'whatsapp',
      displayPhoneNumber: numberA.displayPhoneNumber,
      phoneNumberId: numberA.phoneNumberId,
      recipientId: contactA.phone,
      messageId: providerMsgDelivered,
      status: 'read',
      timestamp: String(Math.floor(Date.now() / 1000) + 1),
      rawStatus: { id: providerMsgDelivered, status: 'read' } as any,
    });

    r1 = await CampaignRecipient.findById(recipient1._id);
    assert.equal(r1?.status, 'READ');
    assert.ok(r1?.readAt, 'readAt timestamp must be set');

    c = await Campaign.findById(campaign._id);
    assert.equal(c?.counters?.read, 1);
    assert.equal(c?.readCount, 1);
    assert.equal(c?.counters?.delivered, 1, 'Delivered counter stays 1');

    // 4c. Process 'failed' for recipient 2
    await whatsappStatusProcessor.processMessageStatus({
      wabaId: accountA.wabaId,
      messagingProduct: 'whatsapp',
      displayPhoneNumber: numberA.displayPhoneNumber,
      phoneNumberId: numberA.phoneNumberId,
      recipientId: '15559998888',
      messageId: providerMsgFailed,
      status: 'failed',
      timestamp: String(Math.floor(Date.now() / 1000) + 2),
      errors: [{ code: 131026, title: 'Message undeliverable', message: 'Receiver phone is offline' }],
      rawStatus: { id: providerMsgFailed, status: 'failed' } as any,
    });

    let r2 = await CampaignRecipient.findById(recipient2._id);
    assert.equal(r2?.status, 'FAILED');
    assert.ok(r2?.failedAt, 'failedAt timestamp must be set');
    assert.equal(r2?.reason, 'Receiver phone is offline');
    assert.equal(r2?.reasonCode, '131026');

    c = await Campaign.findById(campaign._id);
    assert.equal(c?.counters?.failed, 1);
    assert.equal(c?.failedCount, 1);
  });

  await t.test('5. Out-of-order, late failure, skipped delivery, and concurrent receipts', async () => {
    const providerMsg = `wamid.ooo_test_${Date.now()}`;

    await Message.create({
      tenantId: tenantAId,
      conversationId: conversationA._id,
      contactId: contactA._id,
      whatsappNumberId: numberA._id,
      direction: 'OUTBOUND',
      type: 'TEMPLATE',
      provider: { messageId: providerMsg, status: 'sent' },
    });

    const campaign = await Campaign.create({
      tenantId: tenantAId,
      name: `OOO Campaign ${Date.now()}`,
      templateId: new Types.ObjectId(),
      templateName: 'tpl_ooo',
      whatsappNumberId: numberA._id,
      status: 'DISPATCHING',
      counters: { targeted: 1, eligible: 1, excluded: 0, queued: 0, sent: 1, delivered: 0, read: 0, failed: 0, cancelled: 0 },
    });

    const recipient = await CampaignRecipient.create({
      tenantId: tenantAId,
      campaignId: campaign._id,
      contactId: contactA._id,
      whatsappNumberId: numberA._id,
      phone: contactA.phone,
      status: 'SENT',
      providerMessageId: providerMsg,
    });

    // 5a. Skipped delivery: 'read' arrives directly while recipient is 'SENT'
    await whatsappStatusProcessor.processMessageStatus({
      wabaId: accountA.wabaId,
      messagingProduct: 'whatsapp',
      displayPhoneNumber: numberA.displayPhoneNumber,
      phoneNumberId: numberA.phoneNumberId,
      recipientId: contactA.phone,
      messageId: providerMsg,
      status: 'read',
      timestamp: String(Math.floor(Date.now() / 1000)),
      rawStatus: { id: providerMsg, status: 'read' } as any,
    });

    let r = await CampaignRecipient.findById(recipient._id);
    assert.equal(r?.status, 'READ');
    assert.ok(r?.deliveredAt, 'Direct read sets deliveredAt');
    assert.ok(r?.readAt, 'Direct read sets readAt');

    let c = await Campaign.findById(campaign._id);
    assert.equal(c?.counters?.delivered, 1, 'Delivered counter set to 1');
    assert.equal(c?.counters?.read, 1, 'Read counter set to 1');

    // 5b. Out-of-order: Delayed 'delivered' arrives after 'read'
    await whatsappStatusProcessor.processMessageStatus({
      wabaId: accountA.wabaId,
      messagingProduct: 'whatsapp',
      displayPhoneNumber: numberA.displayPhoneNumber,
      phoneNumberId: numberA.phoneNumberId,
      recipientId: contactA.phone,
      messageId: providerMsg,
      status: 'delivered',
      timestamp: String(Math.floor(Date.now() / 1000) - 1),
      rawStatus: { id: providerMsg, status: 'delivered' } as any,
    });

    r = await CampaignRecipient.findById(recipient._id);
    assert.equal(r?.status, 'READ', 'Status must NOT regress from READ to DELIVERED');

    c = await Campaign.findById(campaign._id);
    assert.equal(c?.counters?.delivered, 1, 'Delivered counter remains 1');
    assert.equal(c?.counters?.read, 1, 'Read counter remains 1');

    // 5c. Late failure: Late 'failed' receipt arrives after message is already read
    await whatsappStatusProcessor.processMessageStatus({
      wabaId: accountA.wabaId,
      messagingProduct: 'whatsapp',
      displayPhoneNumber: numberA.displayPhoneNumber,
      phoneNumberId: numberA.phoneNumberId,
      recipientId: contactA.phone,
      messageId: providerMsg,
      status: 'failed',
      timestamp: String(Math.floor(Date.now() / 1000) + 10),
      errors: [{ code: 131000, title: 'Late error' }],
      rawStatus: { id: providerMsg, status: 'failed' } as any,
    });

    r = await CampaignRecipient.findById(recipient._id);
    assert.equal(r?.status, 'READ', 'Late failure must NOT overwrite READ status');

    c = await Campaign.findById(campaign._id);
    assert.equal(c?.counters?.failed, 0, 'Late failure must NOT increment failed counter');

    // 5d. Concurrency: Multiple concurrent calls with same transition
    const concMsg = `wamid.conc_${Date.now()}`;
    await Message.create({
      tenantId: tenantAId,
      conversationId: conversationA._id,
      contactId: contactA._id,
      whatsappNumberId: numberA._id,
      direction: 'OUTBOUND',
      type: 'TEMPLATE',
      provider: { messageId: concMsg, status: 'sent' },
    });

    const concCamp = await Campaign.create({
      tenantId: tenantAId,
      name: `Conc Campaign ${Date.now()}`,
      templateId: new Types.ObjectId(),
      templateName: 'tpl_conc',
      whatsappNumberId: numberA._id,
      status: 'DISPATCHING',
      counters: { targeted: 1, eligible: 1, excluded: 0, queued: 0, sent: 1, delivered: 0, read: 0, failed: 0, cancelled: 0 },
    });

    await CampaignRecipient.create({
      tenantId: tenantAId,
      campaignId: concCamp._id,
      contactId: contactA._id,
      whatsappNumberId: numberA._id,
      phone: contactA.phone,
      status: 'SENT',
      providerMessageId: concMsg,
    });

    // Run 3 concurrent processMessageStatus calls
    await Promise.all([
      whatsappStatusProcessor.processMessageStatus({
        wabaId: accountA.wabaId,
        messagingProduct: 'whatsapp',
        displayPhoneNumber: numberA.displayPhoneNumber,
        phoneNumberId: numberA.phoneNumberId,
        recipientId: contactA.phone,
        messageId: concMsg,
        status: 'delivered',
        timestamp: String(Math.floor(Date.now() / 1000)),
        rawStatus: { id: concMsg, status: 'delivered' } as any,
      }),
      whatsappStatusProcessor.processMessageStatus({
        wabaId: accountA.wabaId,
        messagingProduct: 'whatsapp',
        displayPhoneNumber: numberA.displayPhoneNumber,
        phoneNumberId: numberA.phoneNumberId,
        recipientId: contactA.phone,
        messageId: concMsg,
        status: 'delivered',
        timestamp: String(Math.floor(Date.now() / 1000) + 1),
        rawStatus: { id: concMsg, status: 'delivered' } as any,
      }),
      whatsappStatusProcessor.processMessageStatus({
        wabaId: accountA.wabaId,
        messagingProduct: 'whatsapp',
        displayPhoneNumber: numberA.displayPhoneNumber,
        phoneNumberId: numberA.phoneNumberId,
        recipientId: contactA.phone,
        messageId: concMsg,
        status: 'delivered',
        timestamp: String(Math.floor(Date.now() / 1000) + 2),
        rawStatus: { id: concMsg, status: 'delivered' } as any,
      }),
    ]);

    const concCampAfter = await Campaign.findById(concCamp._id);
    assert.equal(concCampAfter?.counters?.delivered, 1, 'Concurrent delivered calls must increment counter exactly once');
  });

  await t.test('6. Non-campaign messages update message & SSE without affecting campaign counters', async () => {
    const nonCampMsgId = `wamid.human_chat_${Date.now()}`;
    const humanMsg = await Message.create({
      tenantId: tenantAId,
      conversationId: conversationA._id,
      contactId: contactA._id,
      whatsappNumberId: numberA._id,
      direction: 'OUTBOUND',
      type: 'TEXT',
      content: { text: 'Manual agent reply' },
      provider: { messageId: nonCampMsgId, status: 'sent' },
    });

    // Count existing campaign documents to verify counters don't change
    const campCountBefore = await Campaign.countDocuments();
    const campBefore = await Campaign.findOne({ tenantId: tenantAId }).sort({ createdAt: -1 });
    const deliveredBefore = campBefore?.counters?.delivered || 0;

    const sseEvents: InboxEventPayload[] = [];
    const unsubscribe = inboxEventsService.subscribeTenant(tenantAId, (e) => sseEvents.push(e));

    try {
      await whatsappStatusProcessor.processMessageStatus({
        wabaId: accountA.wabaId,
        messagingProduct: 'whatsapp',
        displayPhoneNumber: numberA.displayPhoneNumber,
        phoneNumberId: numberA.phoneNumberId,
        recipientId: contactA.phone,
        messageId: nonCampMsgId,
        status: 'delivered',
        timestamp: String(Math.floor(Date.now() / 1000)),
        rawStatus: { id: nonCampMsgId, status: 'delivered' } as any,
      });

      assert.equal(sseEvents.length, 1, 'Non-campaign message emits SSE');
      assert.equal(sseEvents[0].data.status, 'DELIVERED');

      const updatedHumanMsg = await Message.findById(humanMsg._id);
      assert.equal(updatedHumanMsg?.provider?.status, 'delivered');

      // Campaign counters untouched
      const campAfter = await Campaign.findById(campBefore?._id);
      assert.equal(campAfter?.counters?.delivered, deliveredBefore, 'Campaign counters must remain unchanged');
    } finally {
      unsubscribe();
    }
  });

  await t.test('7. Mock outbound with explicit tenant credentials succeeds in mock mode', async () => {
    const origMock = process.env.WHATSAPP_MOCK_OUTBOUND;
    process.env.WHATSAPP_MOCK_OUTBOUND = 'true';

    // Tenant with account having explicit mock accessToken
    const mockTokenAccount = await WhatsAppAccount.create({
      tenantId: tenantAId,
      wabaId: `waba_mock_${Date.now()}`,
      status: 'ACTIVE',
      accessToken: 'mock_tenant_token_phase3',
    });

    const mockTokenNumber = await WhatsAppNumber.create({
      tenantId: tenantAId,
      whatsappAccountId: mockTokenAccount._id,
      phoneNumberId: `pn_mock_${Date.now()}`,
      displayPhoneNumber: '+15550009999',
      verifiedName: 'Mock Token Store',
      status: 'ACTIVE',
    });

    await Conversation.create({
      tenantId: tenantAId,
      contactId: contactA._id,
      whatsappNumberId: mockTokenNumber._id,
      status: 'OPEN',
      conversationWindowUntil: new Date(Date.now() + 86400000),
      lastInboundAt: new Date(),
    });

    try {
      const result = await whatsappOutboundService.sendTextMessage({
        tenantId: tenantAId,
        whatsappNumberId: mockTokenNumber._id,
        to: contactA.phone,
        message: 'Mock outbound test message',
      });

      assert.equal(result.success, true);
      assert.ok(result.messageId.startsWith('wamid.outbound_mock_'), 'Returns simulated mock ID');
      assert.equal(result.status, 'accepted');
    } finally {
      process.env.WHATSAPP_MOCK_OUTBOUND = origMock;
    }
  });

  await t.test('8. Missing token rejection even when global WHATSAPP_ACCESS_TOKEN is set', async () => {
    const origMock = process.env.WHATSAPP_MOCK_OUTBOUND;
    const origToken = process.env.WHATSAPP_ACCESS_TOKEN;
    // Set a global fallback token; strict isolation must NOT use it
    process.env.WHATSAPP_ACCESS_TOKEN = 'global_developer_fallback_token_should_not_leak';
    process.env.WHATSAPP_MOCK_OUTBOUND = 'false';

    const noTokenAccount = await WhatsAppAccount.create({
      tenantId: tenantBId,
      wabaId: `waba_notoken_prod_${Date.now()}`,
      status: 'ACTIVE',
    });

    const noTokenNumber = await WhatsAppNumber.create({
      tenantId: tenantBId,
      whatsappAccountId: noTokenAccount._id,
      phoneNumberId: `pn_notoken_prod_${Date.now()}`,
      displayPhoneNumber: '+15550008888',
      verifiedName: 'No Token Store Prod',
      status: 'ACTIVE',
    });

    try {
      await assert.rejects(
        async () => {
          await whatsappOutboundService.sendTextMessage({
            tenantId: tenantBId,
            whatsappNumberId: noTokenNumber._id,
            to: '15553339999',
            message: 'Should fail closed without global fallback',
          });
        },
        /WhatsApp access token is not configured for this account/,
        'Must fail closed when credentials missing, never falling back to global token'
      );
    } finally {
      process.env.WHATSAPP_MOCK_OUTBOUND = origMock;
      if (origToken !== undefined) {
        process.env.WHATSAPP_ACCESS_TOKEN = origToken;
      } else {
        delete process.env.WHATSAPP_ACCESS_TOKEN;
      }
    }
  });
});
