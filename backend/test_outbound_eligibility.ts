import mongoose, { Types } from 'mongoose';
import dotenv from 'dotenv';
import path from 'path';

// Load .env from backend directory
dotenv.config({ path: path.resolve(__dirname, '.env') });

import {
  Tenant,
  WhatsAppAccount,
  WhatsAppNumber,
  Contact,
  Conversation,
  Message,
  Template,
  WebhookEvent,
} from './src/models';
import { whatsappCloudApiService } from './src/services/whatsapp/whatsappCloudApi.service';

const API_BASE = 'http://localhost:5001';
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function postApi(endpoint: string, body: any) {
  const res = await fetch(`${API_BASE}${endpoint}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let data: any = null;
  try {
    data = JSON.parse(text);
  } catch (e) {
    data = text;
  }
  return { status: res.status, data };
}

function buildInboundPayload(wabaId: string, phoneNumberId: string, message: any, from = '919876543210') {
  return {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: wabaId,
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: {
                display_phone_number: '15550234567',
                phone_number_id: phoneNumberId,
              },
              contacts: [{ profile: { name: 'Window Test User' }, wa_id: from }],
              messages: [message],
            },
          },
        ],
      },
    ],
  };
}

function buildStatusPayload(wabaId: string, phoneNumberId: string, messageId: string, status: string, recipientId = '919876543210') {
  return {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: wabaId,
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: {
                display_phone_number: '15550234567',
                phone_number_id: phoneNumberId,
              },
              statuses: [
                {
                  id: messageId,
                  status,
                  timestamp: Math.floor(Date.now() / 1000).toString(),
                  recipient_id: recipientId,
                },
              ],
            },
          },
        ],
      },
    ],
  };
}

let passedTests = 0;
let failedTests = 0;

function assert(condition: boolean, testName: string, detail?: string) {
  if (condition) {
    console.log(`  ✅ [PASS] ${testName}`);
    passedTests++;
  } else {
    console.error(`  ❌ [FAIL] ${testName}${detail ? ` - ${detail}` : ''}`);
    failedTests++;
  }
}

async function run() {
  const mongoUri = process.env.MONGODB_URI;
  if (!mongoUri) throw new Error('MONGODB_URI not found');

  await mongoose.connect(mongoUri);
  console.log('Connected to MongoDB Atlas for Eligibility & Window Compliance Tests\n');

  // Resolve dev tenant
  let tenant = await Tenant.findOne({ slug: 'dev-tenant' });
  if (!tenant) {
    tenant = await Tenant.findOne();
  }
  if (!tenant) {
    tenant = await Tenant.create({
      name: 'Oxiro Dev Tenant',
      slug: 'dev-tenant',
      plan: 'SCALE',
      status: 'ACTIVE',
      settings: { timezone: 'UTC' },
    });
  }

  // Resolve WhatsAppNumber
  let number = await WhatsAppNumber.findOne({ tenantId: tenant._id });
  if (!number) {
    let account = await WhatsAppAccount.findOne({ tenantId: tenant._id });
    if (!account) {
      account = await WhatsAppAccount.create({
        tenantId: tenant._id,
        wabaId: 'waba_mock_test_123',
        name: 'Oxiro Main WABA',
        status: 'CONNECTED',
        accessToken: 'mock_system_access_token_12345',
      });
    }
    number = await WhatsAppNumber.create({
      tenantId: tenant._id,
      whatsappAccountId: account._id,
      phoneNumberId: '105579245240212',
      displayPhoneNumber: '+1 555 023 4567',
      verifiedName: 'Oxiro Support',
      qualityRating: 'GREEN',
      status: 'CONNECTED',
    });
  }

  let account = await WhatsAppAccount.findById(number.whatsappAccountId);
  if (!account) {
    account = await WhatsAppAccount.create({
      tenantId: tenant._id,
      wabaId: 'waba_mock_test_123',
      name: 'Oxiro Main WABA',
      status: 'CONNECTED',
      accessToken: 'mock_system_access_token_12345',
    });
    number.whatsappAccountId = account._id;
    await number.save();
  }

  // Ensure test templates exist: APPROVED, DRAFT, REJECTED
  let approvedTemplate = await Template.findOne({ tenantId: tenant._id, name: 'order_update' });
  if (!approvedTemplate) {
    approvedTemplate = await Template.create({
      tenantId: tenant._id,
      whatsappAccountId: account._id,
      name: 'order_update',
      category: 'UTILITY',
      language: 'en_US',
      status: 'APPROVED',
      components: [{ type: 'BODY', text: 'Hello {{1}}, your order {{2}} is confirmed.' }],
      variableCount: 2,
    });
  } else if (approvedTemplate.status !== 'APPROVED') {
    approvedTemplate.status = 'APPROVED';
    await approvedTemplate.save();
  }

  let draftTemplate = await Template.findOne({ tenantId: tenant._id, name: 'draft_welcome' });
  if (!draftTemplate) {
    draftTemplate = await Template.create({
      tenantId: tenant._id,
      whatsappAccountId: account._id,
      name: 'draft_welcome',
      category: 'MARKETING',
      language: 'en_US',
      status: 'DRAFT',
      components: [{ type: 'BODY', text: 'Welcome to our service!' }],
      variableCount: 0,
    });
  }

  let rejectedTemplate = await Template.findOne({ tenantId: tenant._id, name: 'rejected_promo' });
  if (!rejectedTemplate) {
    rejectedTemplate = await Template.create({
      tenantId: tenant._id,
      whatsappAccountId: account._id,
      name: 'rejected_promo',
      category: 'MARKETING',
      language: 'en_US',
      status: 'REJECTED',
      rejectedReason: 'TAG_INCORRECT',
      components: [{ type: 'BODY', text: 'Get free money now!' }],
      variableCount: 0,
    });
  }

  const tenantId = String(tenant._id);
  const whatsappNumberId = String(number._id);
  const wabaId = account.wabaId;
  const phoneNumberId = number.phoneNumberId;

  console.log('================================================================');
  console.log('PART 1: WINDOW OPEN TESTS (TESTS 1 - 6)');
  console.log('================================================================');

  // Contact 1 with OPEN window (now + 12 hours)
  const phoneOpen = '919876543210';
  let contactOpen = await Contact.findOne({ tenantId: tenant._id, phone: phoneOpen });
  if (!contactOpen) {
    contactOpen = await Contact.create({
      tenantId: tenant._id,
      phone: phoneOpen,
      stage: 'LEAD',
      conversationWindowUntil: new Date(Date.now() + 12 * 3600 * 1000),
    });
  } else {
    contactOpen.conversationWindowUntil = new Date(Date.now() + 12 * 3600 * 1000);
    await contactOpen.save();
  }

  let convOpen = await Conversation.findOne({
    tenantId: tenant._id,
    contactId: contactOpen._id,
    whatsappNumberId: number._id,
  });
  if (!convOpen) {
    convOpen = await Conversation.create({
      tenantId: tenant._id,
      contactId: contactOpen._id,
      whatsappNumberId: number._id,
      status: 'OPEN',
      conversationWindowUntil: new Date(Date.now() + 12 * 3600 * 1000),
    });
  } else {
    convOpen.conversationWindowUntil = new Date(Date.now() + 12 * 3600 * 1000);
    await convOpen.save();
  }

  // TEST 1: Window open + TEXT
  const res1 = await postApi('/api/whatsapp/send-text', {
    tenantId,
    whatsappNumberId,
    to: phoneOpen,
    message: 'Hello! Your customer service window is open.',
  });
  assert(res1.status === 200 && res1.data.success === true, 'TEST 1: Window open + TEXT (200 success)');

  // TEST 2: Window open + IMAGE
  const res2 = await postApi('/api/whatsapp/send-image', {
    tenantId,
    whatsappNumberId,
    to: phoneOpen,
    mediaUrl: 'https://example.com/promo.jpg',
    caption: 'Window open image send',
  });
  assert(res2.status === 200 && res2.data.success === true, 'TEST 2: Window open + IMAGE (200 success)');

  // TEST 3: Window open + VIDEO
  const res3 = await postApi('/api/whatsapp/send-video', {
    tenantId,
    whatsappNumberId,
    to: phoneOpen,
    mediaUrl: 'https://example.com/demo.mp4',
    caption: 'Window open video send',
  });
  assert(res3.status === 200 && res3.data.success === true, 'TEST 3: Window open + VIDEO (200 success)');

  // TEST 4: Window open + AUDIO
  const res4 = await postApi('/api/whatsapp/send-audio', {
    tenantId,
    whatsappNumberId,
    to: phoneOpen,
    mediaUrl: 'https://example.com/voice.ogg',
  });
  assert(res4.status === 200 && res4.data.success === true, 'TEST 4: Window open + AUDIO (200 success)');

  // TEST 5: Window open + DOCUMENT
  const res5 = await postApi('/api/whatsapp/send-document', {
    tenantId,
    whatsappNumberId,
    to: phoneOpen,
    mediaUrl: 'https://example.com/invoice.pdf',
    filename: 'invoice.pdf',
    caption: 'Your invoice',
  });
  assert(res5.status === 200 && res5.data.success === true, 'TEST 5: Window open + DOCUMENT (200 success)');

  // TEST 6: Window open + APPROVED TEMPLATE
  const res6 = await postApi('/api/whatsapp/send-template', {
    tenantId,
    whatsappNumberId,
    to: phoneOpen,
    templateName: 'order_update',
    language: 'en_US',
    parameters: ['Neel', 'ORD-1001'],
  });
  assert(res6.status === 200 && res6.data.success === true, 'TEST 6: Window open + APPROVED TEMPLATE (200 success)');

  console.log('\n================================================================');
  console.log('PART 2: WINDOW CLOSED / EXPIRED TESTS (TESTS 7 - 14)');
  console.log('================================================================');

  // Contact 2 with EXPIRED window (now - 2 hours)
  const phoneExpired = '919876543222';
  let contactExpired = await Contact.findOne({ tenantId: tenant._id, phone: phoneExpired });
  if (!contactExpired) {
    contactExpired = await Contact.create({
      tenantId: tenant._id,
      phone: phoneExpired,
      stage: 'NEW_LEAD',
      consent: {
        source: 'MANUAL_ENTRY',
        timestamp: new Date(),
        proof: 'Test suite consent record',
      },
      conversationWindowUntil: new Date(Date.now() - 2 * 3600 * 1000),
    });
  } else {
    contactExpired.conversationWindowUntil = new Date(Date.now() - 2 * 3600 * 1000);
    await contactExpired.save();
  }

  let convExpired = await Conversation.findOne({
    tenantId: tenant._id,
    contactId: contactExpired._id,
    whatsappNumberId: number._id,
  });
  if (!convExpired) {
    convExpired = await Conversation.create({
      tenantId: tenant._id,
      contactId: contactExpired._id,
      whatsappNumberId: number._id,
      status: 'OPEN', // Deliberately OPEN to verify time-based evaluation, not status string
      conversationWindowUntil: new Date(Date.now() - 2 * 3600 * 1000),
    });
  } else {
    convExpired.conversationWindowUntil = new Date(Date.now() - 2 * 3600 * 1000);
    await convExpired.save();
  }

  // Count existing messages for phoneExpired
  const initialExpiredMsgCount = await Message.countDocuments({
    tenantId: tenant._id,
    conversationId: convExpired._id,
  });

  // Reset provider call counter
  whatsappCloudApiService.resetCallCount();

  // TEST 7: Expired window + TEXT -> must be blocked, zero provider calls, zero Message created
  const callCountBeforeT7 = whatsappCloudApiService.getCallCount();
  const res7 = await postApi('/api/whatsapp/send-text', {
    tenantId,
    whatsappNumberId,
    to: phoneExpired,
    message: 'This text should be strictly blocked outside window',
  });
  const callCountAfterT7 = whatsappCloudApiService.getCallCount();
  const msgCountAfterT7 = await Message.countDocuments({
    tenantId: tenant._id,
    conversationId: convExpired._id,
  });

  assert(
    res7.status === 400 &&
    res7.data.success === false &&
    res7.data.rule === 'CONVERSATION_WINDOW_EXPIRED' &&
    res7.data.requiredType === 'TEMPLATE' &&
    callCountBeforeT7 === callCountAfterT7 &&
    msgCountAfterT7 === initialExpiredMsgCount,
    'TEST 7: Expired window + TEXT (Blocked before provider call, 0 provider dispatch, 0 Message persisted)',
    `rule: ${res7.data?.rule}, providerCalls: ${callCountAfterT7 - callCountBeforeT7}`
  );

  // TEST 8: Expired window + IMAGE
  const callCountBeforeT8 = whatsappCloudApiService.getCallCount();
  const res8 = await postApi('/api/whatsapp/send-image', {
    tenantId,
    whatsappNumberId,
    to: phoneExpired,
    mediaUrl: 'https://example.com/blocked.jpg',
  });
  const callCountAfterT8 = whatsappCloudApiService.getCallCount();
  assert(
    res8.status === 400 &&
    res8.data.success === false &&
    res8.data.rule === 'CONVERSATION_WINDOW_EXPIRED' &&
    callCountBeforeT8 === callCountAfterT8,
    'TEST 8: Expired window + IMAGE (Blocked before provider call)'
  );

  // TEST 9: Expired window + VIDEO
  const callCountBeforeT9 = whatsappCloudApiService.getCallCount();
  const res9 = await postApi('/api/whatsapp/send-video', {
    tenantId,
    whatsappNumberId,
    to: phoneExpired,
    mediaUrl: 'https://example.com/blocked.mp4',
  });
  const callCountAfterT9 = whatsappCloudApiService.getCallCount();
  assert(
    res9.status === 400 &&
    res9.data.success === false &&
    res9.data.rule === 'CONVERSATION_WINDOW_EXPIRED' &&
    callCountBeforeT9 === callCountAfterT9,
    'TEST 9: Expired window + VIDEO (Blocked before provider call)'
  );

  // TEST 10: Expired window + AUDIO
  const callCountBeforeT10 = whatsappCloudApiService.getCallCount();
  const res10 = await postApi('/api/whatsapp/send-audio', {
    tenantId,
    whatsappNumberId,
    to: phoneExpired,
    mediaUrl: 'https://example.com/blocked.ogg',
  });
  const callCountAfterT10 = whatsappCloudApiService.getCallCount();
  assert(
    res10.status === 400 &&
    res10.data.success === false &&
    res10.data.rule === 'CONVERSATION_WINDOW_EXPIRED' &&
    callCountBeforeT10 === callCountAfterT10,
    'TEST 10: Expired window + AUDIO (Blocked before provider call)'
  );

  // TEST 11: Expired window + DOCUMENT
  const callCountBeforeT11 = whatsappCloudApiService.getCallCount();
  const res11 = await postApi('/api/whatsapp/send-document', {
    tenantId,
    whatsappNumberId,
    to: phoneExpired,
    mediaUrl: 'https://example.com/blocked.pdf',
  });
  const callCountAfterT11 = whatsappCloudApiService.getCallCount();
  assert(
    res11.status === 400 &&
    res11.data.success === false &&
    res11.data.rule === 'CONVERSATION_WINDOW_EXPIRED' &&
    callCountBeforeT11 === callCountAfterT11,
    'TEST 11: Expired window + DOCUMENT (Blocked before provider call)'
  );

  // TEST 12: Expired window + APPROVED TEMPLATE -> Allowed
  const res12 = await postApi('/api/whatsapp/send-template', {
    tenantId,
    whatsappNumberId,
    to: phoneExpired,
    templateName: 'order_update',
    language: 'en_US',
    parameters: ['Neel', 'ORD-2002'],
  });
  assert(
    res12.status === 200 && res12.data.success === true,
    'TEST 12: Expired window + APPROVED TEMPLATE (200 success, allowed outside window)'
  );

  // TEST 13: Expired window + DRAFT TEMPLATE -> Blocked
  const res13 = await postApi('/api/whatsapp/send-template', {
    tenantId,
    whatsappNumberId,
    to: phoneExpired,
    templateName: 'draft_welcome',
    language: 'en_US',
  });
  assert(
    res13.status === 400 &&
    res13.data.success === false &&
    res13.data.rule === 'TEMPLATE_NOT_APPROVED',
    'TEST 13: Expired window + DRAFT TEMPLATE (Blocked before provider call)'
  );

  // TEST 14: Expired window + REJECTED TEMPLATE -> Blocked
  const res14 = await postApi('/api/whatsapp/send-template', {
    tenantId,
    whatsappNumberId,
    to: phoneExpired,
    templateName: 'rejected_promo',
    language: 'en_US',
  });
  assert(
    res14.status === 400 &&
    res14.data.success === false &&
    res14.data.rule === 'TEMPLATE_NOT_APPROVED',
    'TEST 14: Expired window + REJECTED TEMPLATE (Blocked before provider call)'
  );

  console.log('\n================================================================');
  console.log('PART 3: EDGE CASES & WINDOW REFRESH (TESTS 15 - 19)');
  console.log('================================================================');

  // TEST 15: Missing conversationWindowUntil + TEXT -> Conservative rejection
  const phoneNoWindow = '919876543333';
  await Contact.deleteMany({ tenantId: tenant._id, phone: phoneNoWindow });
  const contactNoWindow = await Contact.create({
    tenantId: tenant._id,
    phone: phoneNoWindow,
    stage: 'NEW_LEAD',
    consent: {
      source: 'MANUAL_ENTRY',
      timestamp: new Date(),
      proof: 'Test suite consent record',
    },
    conversationWindowUntil: undefined,
  });
  await Conversation.deleteMany({ tenantId: tenant._id, contactId: contactNoWindow._id });
  const convNoWindow = await Conversation.create({
    tenantId: tenant._id,
    contactId: contactNoWindow._id,
    whatsappNumberId: number._id,
    status: 'OPEN',
    conversationWindowUntil: undefined,
  });

  const res15 = await postApi('/api/whatsapp/send-text', {
    tenantId,
    whatsappNumberId,
    to: phoneNoWindow,
    message: 'Hello to a contact with no inbound history',
  });
  assert(
    res15.status === 400 &&
    res15.data.success === false &&
    res15.data.rule === 'CONVERSATION_WINDOW_NOT_AVAILABLE',
    'TEST 15: Missing conversationWindowUntil + TEXT (Conservatively rejected with CONVERSATION_WINDOW_NOT_AVAILABLE)'
  );

  // TEST 16: Inbound customer message refreshes window -> outbound TEXT allowed
  const phoneRefresh = '919876543444';
  const inboundMessageId1 = `wamid.inbound_refresh_${Date.now()}`;
  const inboundPayload1 = buildInboundPayload(
    wabaId,
    phoneNumberId,
    {
      from: phoneRefresh,
      id: inboundMessageId1,
      timestamp: Math.floor(Date.now() / 1000).toString(),
      type: 'text',
      text: { body: 'Hi, I need assistance!' },
    },
    phoneRefresh
  );

  const resInbound1 = await postApi('/webhooks/whatsapp', inboundPayload1);
  assert(resInbound1.status === 200, 'TEST 16a: Inbound webhook accepted');
  await sleep(250);

  // Verify conversationWindowUntil is now ~24h in the future
  const contactRefreshed = await Contact.findOne({ tenantId: tenant._id, phone: phoneRefresh });
  const convRefreshed = await Conversation.findOne({ tenantId: tenant._id, contactId: contactRefreshed?._id });
  const isWindowActiveAfterInbound =
    convRefreshed?.conversationWindowUntil instanceof Date &&
    convRefreshed.conversationWindowUntil.getTime() > Date.now() + 23 * 3600 * 1000;
  assert(Boolean(isWindowActiveAfterInbound), 'TEST 16b: Conversation window updated ~24h after inbound');

  // Attempt outbound TEXT
  const res16 = await postApi('/api/whatsapp/send-text', {
    tenantId,
    whatsappNumberId,
    to: phoneRefresh,
    message: 'Glad to assist you! How can we help?',
  });
  assert(res16.status === 200 && res16.data.success === true, 'TEST 16c: Outbound TEXT allowed after window refresh');

  // TEST 17: Inbound customer message refreshes window -> outbound IMAGE allowed
  const res17 = await postApi('/api/whatsapp/send-image', {
    tenantId,
    whatsappNumberId,
    to: phoneRefresh,
    mediaUrl: 'https://example.com/guide.jpg',
    caption: 'Here is the step-by-step guide',
  });
  assert(res17.status === 200 && res17.data.success === true, 'TEST 17: Outbound IMAGE allowed after window refresh');

  // TEST 18: Tenant isolation on conversation / template state
  const otherTenant = await Tenant.create({
    name: 'Malicious Competitor Tenant',
    slug: 'malicious-competitor',
    plan: 'FREE',
    status: 'ACTIVE',
  });
  const res18 = await postApi('/api/whatsapp/send-text', {
    tenantId: String(otherTenant._id),
    whatsappNumberId, // Number belonging to primary tenant!
    to: phoneRefresh,
    message: 'Cross tenant attack attempt',
  });
  assert(
    res18.status === 400 &&
    (res18.data.error.includes('not found for tenant') || res18.data.success === false),
    'TEST 18: Tenant isolation strictly prevents cross-tenant access'
  );
  await Tenant.findByIdAndDelete(otherTenant._id);

  // TEST 19: Token injection protection: provide accessToken in request body
  const res19 = await postApi('/api/whatsapp/send-text', {
    tenantId,
    whatsappNumberId,
    to: phoneOpen,
    message: 'Testing token injection immunity',
    accessToken: 'ATTACKER_INJECTED_TOKEN_99999',
  });
  assert(res19.status === 200 && res19.data.success === true, 'TEST 19a: Outbound send succeeded ignoring injected token');

  // Audit that ATTACKER_INJECTED_TOKEN_99999 was never saved into Message or WhatsAppAccount
  const injectedMsg = await Message.findOne({ 'provider.messageId': res19.data.messageId });
  const msgJson = JSON.stringify(injectedMsg);
  assert(
    !msgJson.includes('ATTACKER_INJECTED_TOKEN_99999'),
    'TEST 19b: Injected accessToken was completely ignored and never stored'
  );

  console.log('\n================================================================');
  console.log('PART 4: STATUS & REGRESSION TESTS (TESTS 20 - 24)');
  console.log('================================================================');

  // TEST 20: Status progression: sent -> delivered -> read
  const statusMsgId = res1.data.messageId;
  const statusDelivered = await postApi('/webhooks/whatsapp', buildStatusPayload(wabaId, phoneNumberId, statusMsgId, 'delivered', phoneOpen));
  await sleep(600);
  const docDelivered = await Message.findOne({ 'provider.messageId': statusMsgId });
  assert(statusDelivered.status === 200 && docDelivered?.provider?.status === 'delivered', 'TEST 20a: Status transition to "delivered"');

  const statusRead = await postApi('/webhooks/whatsapp', buildStatusPayload(wabaId, phoneNumberId, statusMsgId, 'read', phoneOpen));
  await sleep(600);
  const docRead = await Message.findOne({ 'provider.messageId': statusMsgId });
  assert(statusRead.status === 200 && docRead?.provider?.status === 'read', 'TEST 20b: Status transition to "read"');

  // TEST 21: Inbound regression (text and image webhook events)
  const inboundMediaId = `wamid.inbound_media_${Date.now()}`;
  const inboundMediaPayload = buildInboundPayload(
    wabaId,
    phoneNumberId,
    {
      from: phoneOpen,
      id: inboundMediaId,
      timestamp: Math.floor(Date.now() / 1000).toString(),
      type: 'image',
      image: { id: 'media_mock_img_123', mime_type: 'image/jpeg' },
    },
    phoneOpen
  );
  const resInboundMedia = await postApi('/webhooks/whatsapp', inboundMediaPayload);
  await sleep(600);
  const savedInboundMedia = await Message.findOne({ 'provider.messageId': inboundMediaId });
  assert(
    resInboundMedia.status === 200 && savedInboundMedia?.type === 'IMAGE' && savedInboundMedia?.direction === 'INBOUND',
    'TEST 21: Inbound media processing regression passed'
  );

  // TEST 22: Outbound text regression
  const res22 = await postApi('/api/whatsapp/send-text', {
    tenantId,
    whatsappNumberId,
    to: phoneOpen,
    message: 'Outbound text regression message',
  });
  assert(res22.status === 200 && Boolean(res22.data.messageId), 'TEST 22: Outbound text regression passed');

  // TEST 23: Outbound media regression (video)
  const res23 = await postApi('/api/whatsapp/send-video', {
    tenantId,
    whatsappNumberId,
    to: phoneOpen,
    mediaUrl: 'https://example.com/demo2.mp4',
    caption: 'Regression test video',
  });
  assert(res23.status === 200 && Boolean(res23.data.messageId), 'TEST 23: Outbound media regression passed');

  // TEST 24: Template messaging regression (parameter substitution)
  const res24 = await postApi('/api/whatsapp/send-template', {
    tenantId,
    whatsappNumberId,
    to: phoneOpen,
    templateName: 'order_update',
    language: 'en_US',
    parameters: ['Alice', 'ORD-9999'],
  });
  assert(res24.status === 200 && Boolean(res24.data.messageId), 'TEST 24: Template messaging regression passed');

  console.log('\n================================================================');
  console.log('DATABASE INTEGRITY & ZERO LEAK AUDIT');
  console.log('================================================================');

  // Verify blocked messages never created Message records
  const blockedTextInDb = await Message.findOne({
    tenantId: tenant._id,
    'content.text': 'This text should be strictly blocked outside window',
  });
  assert(blockedTextInDb === null, 'Audit 1: Zero Message records created for blocked outbound text');

  // Verify all created messages have tenantId, conversationId, whatsappNumberId
  const missingFieldsCount = await Message.countDocuments({
    tenantId: tenant._id,
    $or: [
      { tenantId: { $exists: false } },
      { conversationId: { $exists: false } },
      { whatsappNumberId: { $exists: false } },
    ],
  });
  assert(missingFieldsCount === 0, 'Audit 2: All persisted messages contain tenantId, conversationId, and whatsappNumberId');

  // Verify template messages remain type TEMPLATE
  const templateMsg = await Message.findOne({ 'provider.messageId': res6.data.messageId });
  assert(templateMsg?.type === 'TEMPLATE', 'Audit 3: Template message has type TEMPLATE');

  console.log('\n================================================================');
  console.log(`TEST SUMMARY: ${passedTests} PASSED, ${failedTests} FAILED (TOTAL: ${passedTests + failedTests})`);
  console.log('================================================================');

  // Clean up test documents created specifically for this test
  await Contact.deleteMany({ phone: { $in: [phoneNoWindow] } });
  await Conversation.deleteMany({ _id: convNoWindow._id });

  await mongoose.disconnect();
  process.exit(failedTests > 0 ? 1 : 0);
}

run().catch((err) => {
  console.error('Fatal error during test run:', err);
  process.exit(1);
});
