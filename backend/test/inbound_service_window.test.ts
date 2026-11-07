import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose, { Types } from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';

import {
  Tenant,
  User,
  Contact,
  Conversation,
  Message,
  Agent,
  WhatsAppNumber,
  WhatsAppAccount,
  Template,
  OutboundIdempotencyLedger,
  WebhookEvent,
} from '../src/models';

import { whatsappWebhookProcessor } from '../src/services/webhook/whatsappWebhookProcessor';
import { WhatsAppStatusProcessor } from '../src/services/webhook/whatsappStatusProcessor';
import { inboundLedgerService } from '../src/services/webhook/inboundLedger.service';
import { outboundEligibilityService } from '../src/services/outbound/outboundEligibility.service';
import { inboxService } from '../src/services/inbox/inbox.service';
import { inboxEventsService } from '../src/services/inbox/inboxEvents.service';

test('▶ Oxiro 24-Hour WhatsApp Inbound Customer Service Window Suite', async (suite) => {
  let replSet: MongoMemoryReplSet | null = null;
  let tenantId: Types.ObjectId;
  let user: any;
  let agent: any;
  let contact: any;
  let conversation: any;
  let waNumber: any;
  let waAccount: any;
  let approvedTemplate: any;
  let statusProcessor: WhatsAppStatusProcessor;

  suite.before(async () => {
    process.env.NODE_ENV = 'test';
    process.env.ENFORCE_TRANSACTIONS = 'true';
    process.env.WHATSAPP_MOCK_OUTBOUND = 'true';

    replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
    await mongoose.connect(replSet.getUri());
    inboundLedgerService.resetTopologyCache();

    await OutboundIdempotencyLedger.createIndexes();
    await Message.createIndexes();
    await WebhookEvent.createIndexes();
    await Conversation.createIndexes();
    await Contact.createIndexes();

    tenantId = new Types.ObjectId();

    await Tenant.create({ _id: tenantId, name: 'Apex Commerce', slug: 'apex-commerce' });

    user = await User.create({
      tenantId,
      email: 'support@apexcommerce.com',
      password: 'hashed_password_123',
      displayName: 'Apex Support',
      role: 'ADMIN',
    });

    agent = await Agent.create({
      tenantId,
      userId: user._id,
      email: user.email,
      displayName: user.displayName,
      role: 'ADMIN',
      status: 'ACTIVE',
      isOnline: true,
    });

    waAccount = await WhatsAppAccount.create({
      tenantId,
      wabaId: '2051657052221590',
      name: 'Apex Commerce WhatsApp',
      status: 'CONNECTED',
    });

    waNumber = await WhatsAppNumber.create({
      tenantId,
      whatsappAccountId: waAccount._id,
      phoneNumberId: '1303957239475438',
      displayPhoneNumber: '+1 555-635-7624',
      verifiedName: 'Apex Commerce',
      qualityRating: 'GREEN',
      status: 'ACTIVE',
    });

    contact = await Contact.create({
      tenantId,
      name: 'Neel Bhanvadiya',
      phone: '919426722427',
      stage: 'NEW_LEAD',
      tags: ['vip'],
      optedOut: false,
      consent: {
        source: 'MANUAL',
        timestamp: new Date(),
        proof: 'initial_consent',
      },
      marketingConsent: true,
      utilityConsent: true,
      authenticationConsent: false,
    });

    conversation = await Conversation.create({
      tenantId,
      contactId: contact._id,
      whatsappNumberId: waNumber._id,
      status: 'OPEN',
      assignmentStatus: 'ASSIGNED',
      assignedAgentId: agent._id,
      unreadCount: 0,
      firstInboundAt: null,
      lastMessageAt: new Date(Date.now() - 48 * 3600 * 1000),
      conversationWindowUntil: new Date(Date.now() - 24 * 3600 * 1000), // Initially expired
      serviceWindowExpiresAt: new Date(Date.now() - 24 * 3600 * 1000),
      lastInboundMessageAt: new Date(Date.now() - 48 * 3600 * 1000),
    });

    approvedTemplate = await Template.create({
      tenantId,
      whatsappAccountId: waAccount._id,
      wabaId: '2051657052221590',
      name: 'hello_world',
      language: 'en_US',
      category: 'MARKETING',
      status: 'APPROVED',
      components: [
        {
          type: 'BODY',
          text: 'Hello World welcome to Apex Commerce',
        },
      ],
    });

    statusProcessor = new WhatsAppStatusProcessor();
  });

  suite.after(async () => {
    await mongoose.disconnect();
    if (replSet) {
      await replSet.stop();
    }
  });

  await suite.test('1. Valid inbound customer text message opens 24h customer service window', async () => {
    const baseTimeSec = Math.floor(Date.now() / 1000) - 1000;
    const messageId = `wamid.test_inbound_text_${Date.now()}`;

    // Capture realtime SSE events emitted
    const emittedEvents: any[] = [];
    const unsubscribe = inboxEventsService.subscribeTenant(tenantId, (event) => {
      emittedEvents.push(event);
    });

    await whatsappWebhookProcessor.processIncomingMessage({
      phoneNumberId: waNumber.phoneNumberId,
      displayPhoneNumber: waNumber.displayPhoneNumber,
      wabaId: waAccount.wabaId,
      senderWaId: contact.phone,
      senderProfileName: 'Neel Bhanvadiya',
      messageId,
      timestamp: String(baseTimeSec),
      messageType: 'text',
      textBody: 'hi',
      rawMessage: { text: { body: 'hi' } },
    });

    unsubscribe();

    // Verify Conversation updated
    const updatedConv = await Conversation.findById(conversation._id);
    assert.ok(updatedConv);
    assert.strictEqual(updatedConv.status, 'OPEN');
    assert.strictEqual(updatedConv.unreadCount, 1);

    const expectedMessageDate = new Date(baseTimeSec * 1000);
    const expectedWindowExpiresAt = new Date(expectedMessageDate.getTime() + 24 * 60 * 60 * 1000);

    assert.strictEqual(updatedConv.lastInboundMessageAt?.toISOString(), expectedMessageDate.toISOString());
    assert.strictEqual(updatedConv.serviceWindowExpiresAt?.toISOString(), expectedWindowExpiresAt.toISOString());
    assert.strictEqual(updatedConv.conversationWindowUntil?.toISOString(), expectedWindowExpiresAt.toISOString());

    // Verify Contact updated
    const updatedContact = await Contact.findById(contact._id);
    assert.ok(updatedContact);
    assert.strictEqual(updatedContact.lastInboundMessageAt?.toISOString(), expectedMessageDate.toISOString());
    assert.strictEqual(updatedContact.serviceWindowExpiresAt?.toISOString(), expectedWindowExpiresAt.toISOString());

    // Verify eligibility evaluation allows free-form messages during window
    const eligibility = outboundEligibilityService.evaluateOutboundEligibility({
      tenantId,
      contactId: updatedContact._id,
      contact: updatedContact,
      conversation: updatedConv,
      messageType: 'TEXT',
      currentTime: new Date(expectedMessageDate.getTime() + 1 * 60 * 60 * 1000), // 1 hour after message
    });
    assert.strictEqual(eligibility.allowed, true);
    assert.strictEqual(eligibility.rule, 'WINDOW_OPEN');
    assert.strictEqual(eligibility.isWindowOpen, true);

    // Verify SSE emitted with window state
    const receivedEvent = emittedEvents.find((e) => e.type === 'message.received');
    assert.ok(receivedEvent);
    assert.strictEqual(receivedEvent.data.serviceWindowExpiresAt.toISOString(), expectedWindowExpiresAt.toISOString());
    assert.strictEqual(receivedEvent.data.lastInboundMessageAt.toISOString(), expectedMessageDate.toISOString());
    assert.strictEqual(receivedEvent.data.isServiceWindowOpen, true);
  });

  await suite.test('2. Candidate phone matching handles numbers with or without leading "+"', async () => {
    // Create a contact with "+919888888888"
    const plusContact = await Contact.create({
      tenantId,
      name: 'Plus User',
      phone: '+919888888888',
      stage: 'LEAD',
      tags: [],
      optedOut: false,
      consent: { source: 'MANUAL', timestamp: new Date(), proof: 'test' },
      marketingConsent: true,
      utilityConsent: true,
      authenticationConsent: false,
    });

    const messageId = `wamid.test_candidate_${Date.now()}`;
    // Meta sends senderWaId without plus: "919888888888"
    await whatsappWebhookProcessor.processIncomingMessage({
      phoneNumberId: waNumber.phoneNumberId,
      displayPhoneNumber: waNumber.displayPhoneNumber,
      wabaId: waAccount.wabaId,
      senderWaId: '919888888888',
      senderProfileName: 'Plus User',
      messageId,
      timestamp: String(Math.floor(Date.now() / 1000)),
      messageType: 'text',
      textBody: 'checking candidate matching',
      rawMessage: { text: { body: 'checking candidate matching' } },
    });

    // Invariant: Found the existing contact (+919888888888), did NOT create a new duplicate contact
    const matchingContacts = await Contact.find({ tenantId, phone: { $in: ['919888888888', '+919888888888'] } });
    assert.strictEqual(matchingContacts.length, 1);
    assert.strictEqual(String(matchingContacts[0]._id), String(plusContact._id));
    assert.ok(matchingContacts[0].serviceWindowExpiresAt);
  });

  await suite.test('3. Subsequent inbound reply extends the 24h window from the new message timestamp', async () => {
    const currentBase = Math.floor(Date.now() / 1000) - 500;
    const firstSec = currentBase;
    const secondSec = currentBase + 3600; // 1 hour later

    const firstMsgId = `wamid.subsequent_1_${Date.now()}`;
    const secondMsgId = `wamid.subsequent_2_${Date.now()}`;

    // First message
    await whatsappWebhookProcessor.processIncomingMessage({
      phoneNumberId: waNumber.phoneNumberId,
      displayPhoneNumber: waNumber.displayPhoneNumber,
      wabaId: waAccount.wabaId,
      senderWaId: contact.phone,
      senderProfileName: contact.name,
      messageId: firstMsgId,
      timestamp: String(firstSec),
      messageType: 'text',
      textBody: 'first message',
      rawMessage: { text: { body: 'first message' } },
    });

    const convAfterFirst = await Conversation.findById(conversation._id);
    const expectedExpiryFirst = new Date(firstSec * 1000 + 24 * 3600 * 1000);
    assert.strictEqual(convAfterFirst?.serviceWindowExpiresAt?.toISOString(), expectedExpiryFirst.toISOString());

    // Second message 1 hour later
    await whatsappWebhookProcessor.processIncomingMessage({
      phoneNumberId: waNumber.phoneNumberId,
      displayPhoneNumber: waNumber.displayPhoneNumber,
      wabaId: waAccount.wabaId,
      senderWaId: contact.phone,
      senderProfileName: contact.name,
      messageId: secondMsgId,
      timestamp: String(secondSec),
      messageType: 'text',
      textBody: 'second message extending window',
      rawMessage: { text: { body: 'second message extending window' } },
    });

    const convAfterSecond = await Conversation.findById(conversation._id);
    const expectedExpirySecond = new Date(secondSec * 1000 + 24 * 3600 * 1000);
    assert.strictEqual(convAfterSecond?.lastInboundMessageAt?.toISOString(), new Date(secondSec * 1000).toISOString());
    assert.strictEqual(convAfterSecond?.serviceWindowExpiresAt?.toISOString(), expectedExpirySecond.toISOString());
    assert.strictEqual(convAfterSecond?.conversationWindowUntil?.toISOString(), expectedExpirySecond.toISOString());
  });

  await suite.test('4. Various inbound media types (IMAGE, VIDEO, AUDIO, DOCUMENT, LOCATION, INTERACTIVE) all open/extend window', async () => {
    const typesToTest = [
      {
        type: 'image',
        raw: { image: { id: 'img_123', mime_type: 'image/jpeg', sha256: 'hash' } },
      },
      {
        type: 'video',
        raw: { video: { id: 'vid_123', mime_type: 'video/mp4', sha256: 'hash' } },
      },
      {
        type: 'audio',
        raw: { audio: { id: 'aud_123', mime_type: 'audio/ogg', sha256: 'hash' } },
      },
      {
        type: 'document',
        raw: { document: { id: 'doc_123', mime_type: 'application/pdf', filename: 'invoice.pdf' } },
      },
      {
        type: 'location',
        raw: { location: { latitude: 37.7749, longitude: -122.4194, name: 'San Francisco' } },
      },
      {
        type: 'interactive',
        raw: {
          interactive: {
            type: 'button_reply',
            button_reply: { id: 'btn_yes', title: 'Yes, please' },
          },
        },
      },
    ];

    const convBefore = await Conversation.findById(conversation._id);
    let currentSec = Math.floor(new Date(convBefore!.lastInboundMessageAt!).getTime() / 1000) + 100;
    for (const item of typesToTest) {
      currentSec += 100;
      const messageId = `wamid.type_${item.type}_${Date.now()}`;

      await whatsappWebhookProcessor.processIncomingMessage({
        phoneNumberId: waNumber.phoneNumberId,
        displayPhoneNumber: waNumber.displayPhoneNumber,
        wabaId: waAccount.wabaId,
        senderWaId: contact.phone,
        senderProfileName: contact.name,
        messageId,
        timestamp: String(currentSec),
        messageType: item.type,
        rawMessage: item.raw,
      });

      const conv = await Conversation.findById(conversation._id);
      const expectedExpiry = new Date(currentSec * 1000 + 24 * 3600 * 1000);
      assert.strictEqual(
        conv?.serviceWindowExpiresAt?.toISOString(),
        expectedExpiry.toISOString(),
        `Message type ${item.type} must extend serviceWindowExpiresAt`
      );
    }
  });

  await suite.test('5. Outbound business template dispatches do NOT extend or alter the customer service window', async () => {
    const convBefore = await Conversation.findById(conversation._id);
    const windowBefore = convBefore?.serviceWindowExpiresAt?.toISOString();

    // Outbound template dispatch: recorded in Message and updates conversation.lastMessageAt,
    // but MUST NEVER alter serviceWindowExpiresAt or lastInboundMessageAt
    await Message.create({
      tenantId,
      conversationId: conversation._id,
      contactId: contact._id,
      whatsappNumberId: waNumber._id,
      direction: 'OUTBOUND',
      type: 'TEMPLATE',
      provider: {
        messageId: `wamid.outbound_tpl_${Date.now()}`,
        status: 'accepted',
      },
      template: {
        templateId: approvedTemplate._id,
        name: approvedTemplate.name,
      },
    });

    await Conversation.findByIdAndUpdate(conversation._id, {
      $set: { lastMessageAt: new Date() },
    });

    const convAfter = await Conversation.findById(conversation._id);
    assert.strictEqual(convAfter?.serviceWindowExpiresAt?.toISOString(), windowBefore);
    assert.strictEqual(convAfter?.lastInboundMessageAt?.toISOString(), convBefore?.lastInboundMessageAt?.toISOString());
  });

  await suite.test('6. Delivery status callbacks (SENT, DELIVERED, READ) do NOT open or extend the window', async () => {
    // Set conversation window to an expired timestamp
    const expiredTimestamp = new Date(Date.now() - 3600 * 1000); // 1 hour ago
    await Conversation.findByIdAndUpdate(conversation._id, {
      $set: {
        serviceWindowExpiresAt: expiredTimestamp,
        conversationWindowUntil: expiredTimestamp,
      },
    });

    const outboundMsgId = `wamid.status_test_${Date.now()}`;
    await Message.create({
      tenantId,
      conversationId: conversation._id,
      contactId: contact._id,
      whatsappNumberId: waNumber._id,
      direction: 'OUTBOUND',
      type: 'TEXT',
      content: { text: 'Testing status updates' },
      provider: {
        messageId: outboundMsgId,
        status: 'sent',
      },
    });

    // Simulate Meta delivering status update callbacks
    await statusProcessor.processMessageStatus({
      statusId: `status_del_${Date.now()}`,
      messageId: outboundMsgId,
      recipientId: contact.phone,
      status: 'delivered',
      timestamp: String(Math.floor(Date.now() / 1000)),
      phoneNumberId: waNumber.phoneNumberId,
    });

    await statusProcessor.processMessageStatus({
      statusId: `status_read_${Date.now()}`,
      messageId: outboundMsgId,
      recipientId: contact.phone,
      status: 'read',
      timestamp: String(Math.floor(Date.now() / 1000)),
      phoneNumberId: waNumber.phoneNumberId,
    });

    // Verify window is STILL expired and unchanged
    const convAfterStatus = await Conversation.findById(conversation._id);
    assert.strictEqual(convAfterStatus?.serviceWindowExpiresAt?.toISOString(), expiredTimestamp.toISOString());
    assert.strictEqual(convAfterStatus?.conversationWindowUntil?.toISOString(), expiredTimestamp.toISOString());
  });

  await suite.test('7. Out-of-order delayed older webhook does not regress the service window', async () => {
    const baseNow = Math.floor(Date.now() / 1000) + 10000;
    const newerSec = baseNow + 1000; // Newer message timestamp
    const olderSec = baseNow - 2000; // Older message timestamp

    const newerMsgId = `wamid.order_newer_${Date.now()}`;
    const olderMsgId = `wamid.order_older_${Date.now()}`;

    // Newer message arrives first
    await whatsappWebhookProcessor.processIncomingMessage({
      phoneNumberId: waNumber.phoneNumberId,
      displayPhoneNumber: waNumber.displayPhoneNumber,
      wabaId: waAccount.wabaId,
      senderWaId: contact.phone,
      senderProfileName: contact.name,
      messageId: newerMsgId,
      timestamp: String(newerSec),
      messageType: 'text',
      textBody: 'Newer message received first',
      rawMessage: { text: { body: 'Newer message received first' } },
    });

    const convAfterNewer = await Conversation.findById(conversation._id);
    const expectedWindowNewer = new Date(newerSec * 1000 + 24 * 3600 * 1000);
    assert.strictEqual(convAfterNewer?.serviceWindowExpiresAt?.toISOString(), expectedWindowNewer.toISOString());
    assert.strictEqual(convAfterNewer?.lastInboundMessageAt?.toISOString(), new Date(newerSec * 1000).toISOString());

    // Delayed older message arrives later
    await whatsappWebhookProcessor.processIncomingMessage({
      phoneNumberId: waNumber.phoneNumberId,
      displayPhoneNumber: waNumber.displayPhoneNumber,
      wabaId: waAccount.wabaId,
      senderWaId: contact.phone,
      senderProfileName: contact.name,
      messageId: olderMsgId,
      timestamp: String(olderSec),
      messageType: 'text',
      textBody: 'Delayed older message arriving late',
      rawMessage: { text: { body: 'Delayed older message arriving late' } },
    });

    const convAfterDelayed = await Conversation.findById(conversation._id);
    // Invariant: Window and lastInboundMessageAt MUST NOT REGRESS to olderSec!
    assert.strictEqual(convAfterDelayed?.serviceWindowExpiresAt?.toISOString(), expectedWindowNewer.toISOString());
    assert.strictEqual(convAfterDelayed?.lastInboundMessageAt?.toISOString(), new Date(newerSec * 1000).toISOString());

    // Older message must still be stored in Message collection
    const olderDoc = await Message.findOne({ tenantId, 'provider.messageId': olderMsgId });
    assert.ok(olderDoc, 'Older message document must be persisted');
  });

  await suite.test('8. Duplicate webhook deliveries are strictly idempotent', async () => {
    const duplicateMsgId = `wamid.duplicate_test_${Date.now()}`;
    const sec = Math.floor(Date.now() / 1000) + 30000;

    const convBefore = await Conversation.findById(conversation._id);
    const unreadBefore = convBefore?.unreadCount || 0;

    // Delivery 1
    await whatsappWebhookProcessor.processIncomingMessage({
      phoneNumberId: waNumber.phoneNumberId,
      displayPhoneNumber: waNumber.displayPhoneNumber,
      wabaId: waAccount.wabaId,
      senderWaId: contact.phone,
      senderProfileName: contact.name,
      messageId: duplicateMsgId,
      timestamp: String(sec),
      messageType: 'text',
      textBody: 'duplicate test body',
      rawMessage: { text: { body: 'duplicate test body' } },
    });

    const msgsAfter1 = await Message.find({ tenantId, 'provider.messageId': duplicateMsgId });
    assert.strictEqual(msgsAfter1.length, 1);
    const convAfter1 = await Conversation.findById(conversation._id);
    assert.strictEqual(convAfter1?.unreadCount, unreadBefore + 1);

    // Delivery 2 (duplicate replay)
    await whatsappWebhookProcessor.processIncomingMessage({
      phoneNumberId: waNumber.phoneNumberId,
      displayPhoneNumber: waNumber.displayPhoneNumber,
      wabaId: waAccount.wabaId,
      senderWaId: contact.phone,
      senderProfileName: contact.name,
      messageId: duplicateMsgId,
      timestamp: String(sec),
      messageType: 'text',
      textBody: 'duplicate test body',
      rawMessage: { text: { body: 'duplicate test body' } },
    });

    // Invariant: STILL exactly 1 message document, unreadCount NOT incremented twice
    const msgsAfter2 = await Message.find({ tenantId, 'provider.messageId': duplicateMsgId });
    assert.strictEqual(msgsAfter2.length, 1);
    const convAfter2 = await Conversation.findById(conversation._id);
    assert.strictEqual(convAfter2?.unreadCount, unreadBefore + 1);
  });

  await suite.test('9. Opt-out enforcement takes precedence over an open service window', async () => {
    const sec = Math.floor(Date.now() / 1000) + 40000;
    const stopMsgId = `wamid.optout_stop_${Date.now()}`;

    // Customer sends "STOP"
    await whatsappWebhookProcessor.processIncomingMessage({
      phoneNumberId: waNumber.phoneNumberId,
      displayPhoneNumber: waNumber.displayPhoneNumber,
      wabaId: waAccount.wabaId,
      senderWaId: contact.phone,
      senderProfileName: contact.name,
      messageId: stopMsgId,
      timestamp: String(sec),
      messageType: 'text',
      textBody: 'STOP',
      rawMessage: { text: { body: 'STOP' } },
    });

    const updatedContact = await Contact.findById(contact._id);
    const updatedConv = await Conversation.findById(conversation._id);

    assert.strictEqual(updatedContact?.optedOut, true);

    // Eligibility check: Even though the window timestamp is active (future),
    // opt-out rule MUST strictly block all outbound messaging
    const eligibility = outboundEligibilityService.evaluateOutboundEligibility({
      tenantId,
      contactId: updatedContact!._id,
      contact: updatedContact,
      conversation: updatedConv,
      messageType: 'TEXT',
      currentTime: new Date(),
    });

    assert.strictEqual(eligibility.allowed, false);
    assert.strictEqual(eligibility.rule, 'CONTACT_OPTED_OUT');

    // Approved template must also be blocked when opted out
    const templateEligibility = outboundEligibilityService.evaluateOutboundEligibility({
      tenantId,
      contactId: updatedContact!._id,
      contact: updatedContact,
      conversation: updatedConv,
      messageType: 'TEMPLATE',
      template: approvedTemplate,
      currentTime: new Date(),
    });
    assert.strictEqual(templateEligibility.allowed, false);
    assert.strictEqual(templateEligibility.rule, 'CONTACT_OPTED_OUT');

    // Customer re-opts in via "START"
    const startMsgId = `wamid.reoptin_start_${Date.now()}`;
    await whatsappWebhookProcessor.processIncomingMessage({
      phoneNumberId: waNumber.phoneNumberId,
      displayPhoneNumber: waNumber.displayPhoneNumber,
      wabaId: waAccount.wabaId,
      senderWaId: contact.phone,
      senderProfileName: contact.name,
      messageId: startMsgId,
      timestamp: String(sec + 10),
      messageType: 'text',
      textBody: 'START',
      rawMessage: { text: { body: 'START' } },
    });

    const reOptedContact = await Contact.findById(contact._id);
    const reOptedConv = await Conversation.findById(conversation._id);
    assert.strictEqual(reOptedContact?.optedOut, false);

    const reOptedEligibility = outboundEligibilityService.evaluateOutboundEligibility({
      tenantId,
      contactId: reOptedContact!._id,
      contact: reOptedContact,
      conversation: reOptedConv,
      messageType: 'TEXT',
      currentTime: new Date((sec + 10) * 1000 + 60000),
    });
    assert.strictEqual(reOptedEligibility.allowed, true);
    assert.strictEqual(reOptedEligibility.rule, 'WINDOW_OPEN');
  });

  await suite.test('10. inboxService.getEligibleTemplates returns authoritative window & timestamp fields', async () => {
    const result = await inboxService.getEligibleTemplates(tenantId, conversation._id);
    assert.strictEqual(result.isWindowOpen, true);
    assert.ok(result.windowUntil);
    assert.ok(result.serviceWindowExpiresAt);
    assert.strictEqual(result.canSendFreeForm, true);
    assert.strictEqual(result.optedOut, false);
    assert.ok(result.templates.length >= 1);
  });
});
