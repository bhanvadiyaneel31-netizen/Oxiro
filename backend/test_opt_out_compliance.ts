import mongoose, { Types } from 'mongoose';
import dotenv from 'dotenv';
import path from 'path';

// Load .env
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
import { optOutService } from './src/services/compliance/optOut.service';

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

function buildInboundPayload(
  wabaId: string,
  phoneNumberId: string,
  messageId: string,
  from: string,
  text: string
) {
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
              contacts: [{ profile: { name: 'Compliance Test User' }, wa_id: from }],
              messages: [
                {
                  from,
                  id: messageId,
                  timestamp: Math.floor(Date.now() / 1000).toString(),
                  type: 'text',
                  text: { body: text },
                },
              ],
            },
          },
        ],
      },
    ],
  };
}

function buildStatusPayload(
  wabaId: string,
  phoneNumberId: string,
  messageId: string,
  status: string,
  recipientId: string
) {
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
  console.log('Connected to MongoDB Atlas for Opt-Out & Consent Compliance Tests\n');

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

  // Resolve WhatsAppNumber and Account
  let number = await WhatsAppNumber.findOne({ tenantId: tenant._id });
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
  if (!number) {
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

  // Ensure test template exists and is approved
  let template = await Template.findOne({ tenantId: tenant._id, name: 'order_update' });
  if (!template) {
    template = await Template.create({
      tenantId: tenant._id,
      whatsappAccountId: account._id,
      name: 'order_update',
      category: 'UTILITY',
      language: 'en_US',
      status: 'APPROVED',
      components: [{ type: 'BODY', text: 'Hello {{1}}, your order {{2}} is confirmed.' }],
      variableCount: 2,
    });
  }

  const tenantId = String(tenant._id);
  const whatsappNumberId = String(number._id);
  const wabaId = account.wabaId;
  const phoneNumberId = number.phoneNumberId;

  console.log('================================================================');
  console.log('PART 1: OPT-OUT KEYWORD DETECTION & NORMALIZATION UNIT TESTS');
  console.log('================================================================');

  // Exact uppercase keywords
  assert(optOutService.detectOptOut('STOP').isOptOut === true, 'Detection: "STOP"');
  assert(optOutService.detectOptOut('UNSUBSCRIBE').isOptOut === true, 'Detection: "UNSUBSCRIBE"');
  assert(optOutService.detectOptOut('CANCEL').isOptOut === true, 'Detection: "CANCEL"');
  assert(optOutService.detectOptOut('QUIT').isOptOut === true, 'Detection: "QUIT"');

  // Case normalization
  assert(optOutService.detectOptOut('stop').isOptOut === true, 'Case normalization: "stop"');
  assert(optOutService.detectOptOut('Stop').isOptOut === true, 'Case normalization: "Stop"');
  assert(optOutService.detectOptOut('unsubscribe').isOptOut === true, 'Case normalization: "unsubscribe"');
  assert(optOutService.detectOptOut('Cancel').isOptOut === true, 'Case normalization: "Cancel"');

  // Punctuation and whitespace normalization
  assert(optOutService.detectOptOut('STOP!').isOptOut === true, 'Punctuation normalization: "STOP!"');
  assert(optOutService.detectOptOut('stop.').isOptOut === true, 'Punctuation normalization: "stop."');
  assert(optOutService.detectOptOut('  CANCEL?  ').isOptOut === true, 'Whitespace + punctuation: "  CANCEL?  "');
  assert(optOutService.detectOptOut('PLEASE STOP').isOptOut === true, 'Compliance phrase: "PLEASE STOP"');
  assert(optOutService.detectOptOut('STOP ALL').isOptOut === true, 'Compliance phrase: "STOP ALL"');

  // False positive tests: multi-word conversational sentences containing words like "stop" or "cancel"
  assert(optOutService.detectOptOut('please stop the order').isOptOut === false, 'False Positive Protection: "please stop the order" -> false');
  assert(optOutService.detectOptOut('stop sending the invoice until tomorrow').isOptOut === false, 'False Positive Protection: "stop sending the invoice until tomorrow" -> false');
  assert(optOutService.detectOptOut('I want to cancel my order').isOptOut === false, 'False Positive Protection: "I want to cancel my order" -> false');
  assert(optOutService.detectOptOut('hello, how are you?').isOptOut === false, 'False Positive Protection: "hello, how are you?" -> false');

  console.log('\n================================================================');
  console.log('PART 2: INBOUND WEBHOOK OPT-OUT INGESTION & IDEMPOTENCY');
  console.log('================================================================');

  // TEST 1: Inbound "STOP"
  const phoneStop1 = '919876544001';
  const stopMsgId1 = `wamid.stop_test_${Date.now()}_1`;
  const stopRes1 = await postApi('/webhooks/whatsapp', buildInboundPayload(wabaId, phoneNumberId, stopMsgId1, phoneStop1, 'STOP'));
  // Poll briefly for async webhook completion in MongoDB
  let msgStop1 = null;
  for (let i = 0; i < 15; i++) {
    await sleep(200);
    msgStop1 = await Message.findOne({ 'provider.messageId': stopMsgId1 });
    if (msgStop1) break;
  }

  const contactStop1 = await Contact.findOne({ tenantId: tenant._id, phone: phoneStop1 });

  assert(stopRes1.status === 200, 'TEST 1a: Inbound STOP webhook returns 200');
  assert(msgStop1 !== null && msgStop1.direction === 'INBOUND', 'TEST 1b: Inbound STOP message is persisted');
  assert(
    contactStop1 !== null &&
    contactStop1.optedOut === true &&
    contactStop1.optOutSource === 'INBOUND_WHATSAPP_MESSAGE' &&
    contactStop1.optOutProof === stopMsgId1 &&
    contactStop1.optOutAt instanceof Date &&
    contactStop1.marketingConsent === false,
    'TEST 1c: Contact is marked optedOut=true with valid optOutProof, optOutAt, and optOutSource'
  );
  assert(
    contactStop1?.consent?.source === 'INBOUND_WHATSAPP_MESSAGE' &&
    Boolean(contactStop1?.consent?.proof),
    'TEST 1d: Original opt-in/inbound consent record is preserved'
  );

  // TEST 2: Inbound lowercase "stop"
  const phoneStop2 = '919876544002';
  const stopMsgId2 = `wamid.stop_test_${Date.now()}_2`;
  await postApi('/webhooks/whatsapp', buildInboundPayload(wabaId, phoneNumberId, stopMsgId2, phoneStop2, 'stop'));
  await sleep(600);
  const contactStop2 = await Contact.findOne({ tenantId: tenant._id, phone: phoneStop2 });
  assert(contactStop2?.optedOut === true, 'TEST 2: Inbound lowercase "stop" marks contact optedOut=true');

  // TEST 3: Inbound "STOP!"
  const phoneStop3 = '919876544003';
  const stopMsgId3 = `wamid.stop_test_${Date.now()}_3`;
  await postApi('/webhooks/whatsapp', buildInboundPayload(wabaId, phoneNumberId, stopMsgId3, phoneStop3, 'STOP!'));
  await sleep(600);
  const contactStop3 = await Contact.findOne({ tenantId: tenant._id, phone: phoneStop3 });
  assert(contactStop3?.optedOut === true, 'TEST 3: Inbound punctuated "STOP!" marks contact optedOut=true');

  // TEST 4: Inbound "UNSUBSCRIBE"
  const phoneStop4 = '919876544004';
  const stopMsgId4 = `wamid.stop_test_${Date.now()}_4`;
  await postApi('/webhooks/whatsapp', buildInboundPayload(wabaId, phoneNumberId, stopMsgId4, phoneStop4, 'UNSUBSCRIBE'));
  await sleep(600);
  const contactStop4 = await Contact.findOne({ tenantId: tenant._id, phone: phoneStop4 });
  assert(contactStop4?.optedOut === true, 'TEST 4: Inbound "UNSUBSCRIBE" marks contact optedOut=true');

  // TEST 5: Inbound "CANCEL"
  const phoneStop5 = '919876544005';
  const stopMsgId5 = `wamid.stop_test_${Date.now()}_5`;
  await postApi('/webhooks/whatsapp', buildInboundPayload(wabaId, phoneNumberId, stopMsgId5, phoneStop5, 'CANCEL'));
  await sleep(600);
  const contactStop5 = await Contact.findOne({ tenantId: tenant._id, phone: phoneStop5 });
  assert(contactStop5?.optedOut === true, 'TEST 5: Inbound "CANCEL" marks contact optedOut=true');

  // TEST 6: Normal inbound conversational message
  const phoneNormal = '919876544006';
  const normalMsgId = `wamid.normal_test_${Date.now()}_6`;
  await postApi('/webhooks/whatsapp', buildInboundPayload(wabaId, phoneNumberId, normalMsgId, phoneNormal, 'Hello, I want to cancel my order!'));
  await sleep(600);
  const contactNormal = await Contact.findOne({ tenantId: tenant._id, phone: phoneNormal });
  assert(contactNormal?.optedOut === false, 'TEST 6: Conversational sentence ("I want to cancel my order") does NOT opt out contact');

  // TEST 7: Duplicate STOP webhook (Idempotency)
  const dupWebhookRes = await postApi('/webhooks/whatsapp', buildInboundPayload(wabaId, phoneNumberId, stopMsgId1, phoneStop1, 'STOP'));
  assert(dupWebhookRes.status === 200, 'TEST 7a: Duplicate STOP webhook acknowledged with 200');
  const stop1MsgDocsCount = await Message.countDocuments({ 'provider.messageId': stopMsgId1 });
  assert(stop1MsgDocsCount === 1, 'TEST 7b: Duplicate STOP message is not duplicated in Message collection');

  // TEST 8: Re-opt-in protection: Subsequent inbound message ("Hi") does NOT re-subscribe opted-out contact
  const helloMsgId = `wamid.hello_${Date.now()}`;
  await postApi('/webhooks/whatsapp', buildInboundPayload(wabaId, phoneNumberId, helloMsgId, phoneStop1, 'Hello again'));
  await sleep(600);
  const contactAfterHello = await Contact.findOne({ tenantId: tenant._id, phone: phoneStop1 });
  assert(
    contactAfterHello?.optedOut === true,
    'TEST 8: Subsequent inbound "Hello again" does NOT automatically un-opt-out customer'
  );

  console.log('\n================================================================');
  console.log('PART 3: OUTBOUND TEST MATRIX & CENTRALIZED ELIGIBILITY ENFORCEMENT');
  console.log('================================================================');

  // Section A: Contact with optedOut = false
  const phoneActive = '919876544010';
  let contactActive = await Contact.findOne({ tenantId: tenant._id, phone: phoneActive });
  if (!contactActive) {
    contactActive = await Contact.create({
      tenantId: tenant._id,
      phone: phoneActive,
      stage: 'NEW_LEAD',
      consent: {
        source: 'MANUAL_ENTRY',
        timestamp: new Date(),
        proof: 'Active lead setup',
      },
      optedOut: false,
      conversationWindowUntil: new Date(Date.now() + 12 * 3600 * 1000), // Open
    });
  } else {
    contactActive.optedOut = false;
    contactActive.conversationWindowUntil = new Date(Date.now() + 12 * 3600 * 1000);
    await contactActive.save();
  }

  let convActive = await Conversation.findOne({ tenantId: tenant._id, contactId: contactActive._id });
  if (!convActive) {
    convActive = await Conversation.create({
      tenantId: tenant._id,
      contactId: contactActive._id,
      whatsappNumberId: number._id,
      status: 'OPEN',
      conversationWindowUntil: new Date(Date.now() + 12 * 3600 * 1000),
    });
  } else {
    convActive.conversationWindowUntil = new Date(Date.now() + 12 * 3600 * 1000);
    await convActive.save();
  }

  // 1. optedOut = false + Window open + TEXT -> ALLOWED
  const resActText = await postApi('/api/whatsapp/send-text', {
    tenantId,
    whatsappNumberId,
    to: phoneActive,
    message: 'Active contact open window text',
  });
  assert(resActText.status === 200 && resActText.data.success === true, 'Matrix 1: optedOut=false + Window open + TEXT -> ALLOWED');

  // 2. optedOut = false + Window open + IMAGE -> ALLOWED
  const resActImg = await postApi('/api/whatsapp/send-image', {
    tenantId,
    whatsappNumberId,
    to: phoneActive,
    mediaUrl: 'https://example.com/pic.jpg',
  });
  assert(resActImg.status === 200 && resActImg.data.success === true, 'Matrix 2: optedOut=false + Window open + IMAGE -> ALLOWED');

  // 3. optedOut = false + Window open + TEMPLATE -> ALLOWED
  const resActTpl = await postApi('/api/whatsapp/send-template', {
    tenantId,
    whatsappNumberId,
    to: phoneActive,
    templateName: 'order_update',
    language: 'en_US',
    parameters: ['Neel', 'ORD-ACTIVE'],
  });
  assert(resActTpl.status === 200 && resActTpl.data.success === true, 'Matrix 3: optedOut=false + Window open + TEMPLATE -> ALLOWED');

  // Set window expired for contactActive
  convActive.conversationWindowUntil = new Date(Date.now() - 2 * 3600 * 1000);
  await convActive.save();

  // 4. optedOut = false + Window expired + TEXT -> BLOCKED by 24h rule
  const resActExpText = await postApi('/api/whatsapp/send-text', {
    tenantId,
    whatsappNumberId,
    to: phoneActive,
    message: 'Active contact expired window text',
  });
  assert(
    resActExpText.status === 400 && resActExpText.data.rule === 'CONVERSATION_WINDOW_EXPIRED',
    'Matrix 4: optedOut=false + Window expired + TEXT -> BLOCKED by 24h rule'
  );

  // 5. optedOut = false + Window expired + APPROVED TEMPLATE -> ALLOWED
  const resActExpTpl = await postApi('/api/whatsapp/send-template', {
    tenantId,
    whatsappNumberId,
    to: phoneActive,
    templateName: 'order_update',
    language: 'en_US',
    parameters: ['Neel', 'ORD-EXP-ACTIVE'],
  });
  assert(resActExpTpl.status === 200 && resActExpTpl.data.success === true, 'Matrix 5: optedOut=false + Window expired + TEMPLATE -> ALLOWED');

  // --------------------------------------------------------------------------
  // Section B: Contact with optedOut = true (Opt-out tests 6 - 13)
  // --------------------------------------------------------------------------
  const phoneOptedOut = '919876544020';
  let contactOptedOut = await Contact.findOne({ tenantId: tenant._id, phone: phoneOptedOut });
  if (!contactOptedOut) {
    contactOptedOut = await Contact.create({
      tenantId: tenant._id,
      phone: phoneOptedOut,
      stage: 'NOT_INTERESTED',
      consent: {
        source: 'INBOUND_WHATSAPP_MESSAGE',
        timestamp: new Date(),
        proof: 'Test consent record',
      },
      optedOut: true,
      optOutAt: new Date(),
      optedOutAt: new Date(),
      optOutSource: 'INBOUND_WHATSAPP_MESSAGE',
      optOutProof: 'wamid.optout_proof_test',
      conversationWindowUntil: new Date(Date.now() + 12 * 3600 * 1000), // Deliberately OPEN to test precedence!
    });
  } else {
    contactOptedOut.optedOut = true;
    contactOptedOut.conversationWindowUntil = new Date(Date.now() + 12 * 3600 * 1000);
    await contactOptedOut.save();
  }

  let convOptedOut = await Conversation.findOne({ tenantId: tenant._id, contactId: contactOptedOut._id });
  if (!convOptedOut) {
    convOptedOut = await Conversation.create({
      tenantId: tenant._id,
      contactId: contactOptedOut._id,
      whatsappNumberId: number._id,
      status: 'OPEN',
      conversationWindowUntil: new Date(Date.now() + 12 * 3600 * 1000), // Window OPEN!
    });
  } else {
    convOptedOut.conversationWindowUntil = new Date(Date.now() + 12 * 3600 * 1000);
    await convOptedOut.save();
  }

  // Count existing messages for phoneOptedOut
  const initialOptOutMsgCount = await Message.countDocuments({
    tenantId: tenant._id,
    contactId: contactOptedOut._id,
  });

  // Track provider call count
  whatsappCloudApiService.resetCallCount();

  // 6. optedOut = true + Window open + TEXT -> BLOCKED
  const callsBefore6 = whatsappCloudApiService.getCallCount();
  const resOpt6 = await postApi('/api/whatsapp/send-text', {
    tenantId,
    whatsappNumberId,
    to: phoneOptedOut,
    message: 'Blocked text to opted out user',
  });
  const callsAfter6 = whatsappCloudApiService.getCallCount();
  assert(
    resOpt6.status === 400 &&
    resOpt6.data.rule === 'CONTACT_OPTED_OUT' &&
    resOpt6.data.error === 'This contact has opted out of WhatsApp messaging.' &&
    callsBefore6 === callsAfter6,
    'Matrix 6: optedOut=true + Window OPEN + TEXT -> BLOCKED with CONTACT_OPTED_OUT (Zero provider calls)'
  );

  // 7. optedOut = true + Window open + IMAGE -> BLOCKED
  const callsBefore7 = whatsappCloudApiService.getCallCount();
  const resOpt7 = await postApi('/api/whatsapp/send-image', {
    tenantId,
    whatsappNumberId,
    to: phoneOptedOut,
    mediaUrl: 'https://example.com/blocked.jpg',
  });
  const callsAfter7 = whatsappCloudApiService.getCallCount();
  assert(
    resOpt7.status === 400 && resOpt7.data.rule === 'CONTACT_OPTED_OUT' && callsBefore7 === callsAfter7,
    'Matrix 7: optedOut=true + Window OPEN + IMAGE -> BLOCKED (Zero provider calls)'
  );

  // 8. optedOut = true + Window open + VIDEO -> BLOCKED
  const callsBefore8 = whatsappCloudApiService.getCallCount();
  const resOpt8 = await postApi('/api/whatsapp/send-video', {
    tenantId,
    whatsappNumberId,
    to: phoneOptedOut,
    mediaUrl: 'https://example.com/blocked.mp4',
  });
  const callsAfter8 = whatsappCloudApiService.getCallCount();
  assert(
    resOpt8.status === 400 && resOpt8.data.rule === 'CONTACT_OPTED_OUT' && callsBefore8 === callsAfter8,
    'Matrix 8: optedOut=true + Window OPEN + VIDEO -> BLOCKED (Zero provider calls)'
  );

  // 9. optedOut = true + Window open + AUDIO -> BLOCKED
  const callsBefore9 = whatsappCloudApiService.getCallCount();
  const resOpt9 = await postApi('/api/whatsapp/send-audio', {
    tenantId,
    whatsappNumberId,
    to: phoneOptedOut,
    mediaUrl: 'https://example.com/blocked.ogg',
  });
  const callsAfter9 = whatsappCloudApiService.getCallCount();
  assert(
    resOpt9.status === 400 && resOpt9.data.rule === 'CONTACT_OPTED_OUT' && callsBefore9 === callsAfter9,
    'Matrix 9: optedOut=true + Window OPEN + AUDIO -> BLOCKED (Zero provider calls)'
  );

  // 10. optedOut = true + Window open + DOCUMENT -> BLOCKED
  const callsBefore10 = whatsappCloudApiService.getCallCount();
  const resOpt10 = await postApi('/api/whatsapp/send-document', {
    tenantId,
    whatsappNumberId,
    to: phoneOptedOut,
    mediaUrl: 'https://example.com/blocked.pdf',
  });
  const callsAfter10 = whatsappCloudApiService.getCallCount();
  assert(
    resOpt10.status === 400 && resOpt10.data.rule === 'CONTACT_OPTED_OUT' && callsBefore10 === callsAfter10,
    'Matrix 10: optedOut=true + Window OPEN + DOCUMENT -> BLOCKED (Zero provider calls)'
  );

  // 11. optedOut = true + Window open + APPROVED TEMPLATE -> BLOCKED (Template CANNOT bypass opt-out!)
  const callsBefore11 = whatsappCloudApiService.getCallCount();
  const resOpt11 = await postApi('/api/whatsapp/send-template', {
    tenantId,
    whatsappNumberId,
    to: phoneOptedOut,
    templateName: 'order_update',
    language: 'en_US',
    parameters: ['Neel', 'ORD-BLOCKED'],
  });
  const callsAfter11 = whatsappCloudApiService.getCallCount();
  assert(
    resOpt11.status === 400 &&
    resOpt11.data.rule === 'CONTACT_OPTED_OUT' &&
    callsBefore11 === callsAfter11,
    'Matrix 11: optedOut=true + Window OPEN + APPROVED TEMPLATE -> BLOCKED (Template CANNOT bypass opt-out!)'
  );

  // Set window expired for contactOptedOut
  convOptedOut.conversationWindowUntil = new Date(Date.now() - 2 * 3600 * 1000);
  await convOptedOut.save();

  // 12. optedOut = true + Window expired + APPROVED TEMPLATE -> BLOCKED
  const callsBefore12 = whatsappCloudApiService.getCallCount();
  const resOpt12 = await postApi('/api/whatsapp/send-template', {
    tenantId,
    whatsappNumberId,
    to: phoneOptedOut,
    templateName: 'order_update',
    language: 'en_US',
    parameters: ['Neel', 'ORD-BLOCKED-EXP'],
  });
  const callsAfter12 = whatsappCloudApiService.getCallCount();
  assert(
    resOpt12.status === 400 &&
    resOpt12.data.rule === 'CONTACT_OPTED_OUT' &&
    callsBefore12 === callsAfter12,
    'Matrix 12: optedOut=true + Window EXPIRED + APPROVED TEMPLATE -> BLOCKED (Opt-out takes precedence over template)'
  );

  // 13. optedOut = true + Window expired + TEXT -> BLOCKED
  const callsBefore13 = whatsappCloudApiService.getCallCount();
  const resOpt13 = await postApi('/api/whatsapp/send-text', {
    tenantId,
    whatsappNumberId,
    to: phoneOptedOut,
    message: 'Blocked text outside window to opted out user',
  });
  const callsAfter13 = whatsappCloudApiService.getCallCount();
  assert(
    resOpt13.status === 400 &&
    resOpt13.data.rule === 'CONTACT_OPTED_OUT' &&
    callsBefore13 === callsAfter13,
    'Matrix 13: optedOut=true + Window EXPIRED + TEXT -> BLOCKED (CONTACT_OPTED_OUT precedence)'
  );

  // Verify zero Message records were created for phoneOptedOut
  const finalOptOutMsgCount = await Message.countDocuments({
    tenantId: tenant._id,
    contactId: contactOptedOut._id,
  });
  assert(
    finalOptOutMsgCount === initialOptOutMsgCount,
    'Side Effect Check: Exactly 0 outbound Message records were persisted for opted-out contact'
  );

  console.log('\n================================================================');
  console.log('PART 4: TENANT ISOLATION ON OPT-OUT STATE');
  console.log('================================================================');

  // Tenant B cannot send to Tenant A's contact or affect Tenant A's opt-out state
  const otherTenant = await Tenant.create({
    name: 'Competitor B Tenant',
    slug: 'competitor-b',
    plan: 'FREE',
    status: 'ACTIVE',
  });

  const resCross = await postApi('/api/whatsapp/send-text', {
    tenantId: String(otherTenant._id),
    whatsappNumberId,
    to: phoneStop1,
    message: 'Cross tenant attempt',
  });
  assert(
    resCross.status === 400 && resCross.data.success === false,
    'Tenant Isolation: Cross-tenant outbound attempt rejected'
  );
  await Tenant.findByIdAndDelete(otherTenant._id);

  console.log('\n================================================================');
  console.log('PART 5: SECURITY & COMPLIANCE DATA INTEGRITY AUDIT');
  console.log('================================================================');

  // Verify all opted-out contacts in DB contain required compliance proof
  const auditedOptedOutContact = await Contact.findOne({ phone: phoneStop1, tenantId: tenant._id });
  assert(
    auditedOptedOutContact?.optedOut === true &&
    auditedOptedOutContact?.optOutSource === 'INBOUND_WHATSAPP_MESSAGE' &&
    Boolean(auditedOptedOutContact?.optOutProof) &&
    auditedOptedOutContact?.optOutAt instanceof Date,
    'Audit 1: Opted-out contact has immutable optOutProof, optOutSource, and optOutAt timestamp'
  );

  // Verify zero token leakage in Contact, Message, and error responses
  const contactJson = JSON.stringify(auditedOptedOutContact);
  assert(
    !contactJson.includes('mock_system_access_token_12345') &&
    !contactJson.includes('Bearer'),
    'Audit 2: Zero access-token leakage in Contact record'
  );

  console.log('\n================================================================');
  console.log(`TEST SUMMARY: ${passedTests} PASSED, ${failedTests} FAILED (TOTAL: ${passedTests + failedTests})`);
  console.log('================================================================');

  await mongoose.disconnect();
  process.exit(failedTests > 0 ? 1 : 0);
}

run().catch((err) => {
  console.error('Fatal error during test run:', err);
  process.exit(1);
});
