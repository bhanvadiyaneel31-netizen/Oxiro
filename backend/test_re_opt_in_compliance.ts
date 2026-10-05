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
import { reOptInService } from './src/services/compliance/reOptIn.service';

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
              contacts: [{ profile: { name: 'ReOptIn Test User' }, wa_id: from }],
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

async function waitForContact(tenantId: Types.ObjectId, phone: string, expectedCondition: (c: any) => boolean, maxWaitMs = 3000) {
  const start = Date.now();
  while (Date.now() - start < maxWaitMs) {
    const contact = await Contact.findOne({ tenantId, phone });
    if (contact && expectedCondition(contact)) {
      return contact;
    }
    await sleep(150);
  }
  return await Contact.findOne({ tenantId, phone });
}

let passedTests = 0;
let failedTests = 0;

function assert(condition: boolean, testName: string, details?: any) {
  if (condition) {
    console.log(`  ✅ [PASS] ${testName}`);
    passedTests++;
  } else {
    console.error(`  ❌ [FAIL] ${testName}`);
    if (details) {
      console.error('     Details:', JSON.stringify(details, null, 2));
    }
    failedTests++;
  }
}

async function run() {
  const mongoUri = process.env.MONGODB_URI;
  if (!mongoUri) {
    console.error('Missing MONGODB_URI');
    process.exit(1);
  }

  await mongoose.connect(mongoUri);
  console.log('Connected to MongoDB Atlas for Re-Opt-In & Consent Compliance Tests\n');

  // Resolve or create Tenant, WABA, and WhatsAppNumber for testing
  let tenant = await Tenant.findOne({ slug: 'dev-tenant' });
  if (!tenant) {
    tenant = await Tenant.create({
      name: 'Oxiro Dev Tenant',
      slug: 'dev-tenant',
      plan: 'PRO',
      status: 'ACTIVE',
    });
  }

  const tenantId = String(tenant._id);
  const wabaId = '109988776655443';
  const phoneNumberId = '105579245240212';

  let account = await WhatsAppAccount.findOne({ tenantId: tenant._id });
  if (!account) {
    account = await WhatsAppAccount.create({
      tenantId: tenant._id,
      wabaId,
      name: 'Oxiro Main WABA',
      status: 'CONNECTED',
      accessToken: 'mock_system_access_token_12345',
    });
  }

  let number = await WhatsAppNumber.findOne({ tenantId: tenant._id, phoneNumberId });
  if (!number) {
    number = await WhatsAppNumber.create({
      tenantId: tenant._id,
      whatsappAccountId: account._id,
      phoneNumberId,
      displayPhoneNumber: '+15550234567',
      verifiedName: 'Oxiro Support',
      qualityRating: 'GREEN',
      status: 'CONNECTED',
    });
  }
  const whatsappNumberId = String(number._id);

  // Ensure test template exists
  let template = await Template.findOne({ tenantId: tenant._id, name: 'order_update' });
  if (!template) {
    template = await Template.create({
      tenantId: tenant._id,
      whatsappAccountId: account._id,
      name: 'order_update',
      category: 'UTILITY',
      language: 'en_US',
      status: 'APPROVED',
      components: [
        {
          type: 'BODY',
          text: 'Hello {{1}}, your order {{2}} has been confirmed.',
        },
      ],
    });
  }

  console.log('================================================================');
  console.log('PART 1: RE-OPT-IN DIRECTIVE DETECTION & NORMALIZATION UNIT TESTS');
  console.log('================================================================');

  // Directives
  const dStart = reOptInService.detectReOptIn('START');
  assert(dStart.isReOptIn === true && dStart.directive === 'START', 'Detection: "START"');

  const dUnstop = reOptInService.detectReOptIn('UNSTOP');
  assert(dUnstop.isReOptIn === true && dUnstop.directive === 'UNSTOP', 'Detection: "UNSTOP"');

  // Case normalization
  const dLowerStart = reOptInService.detectReOptIn('start');
  assert(dLowerStart.isReOptIn === true && dLowerStart.directive === 'START', 'Case normalization: "start"');

  const dTitleStart = reOptInService.detectReOptIn('Start');
  assert(dTitleStart.isReOptIn === true && dTitleStart.directive === 'START', 'Case normalization: "Start"');

  const dLowerUnstop = reOptInService.detectReOptIn('unstop');
  assert(dLowerUnstop.isReOptIn === true && dLowerUnstop.directive === 'UNSTOP', 'Case normalization: "unstop"');

  const dTitleUnstop = reOptInService.detectReOptIn('Unstop');
  assert(dTitleUnstop.isReOptIn === true && dTitleUnstop.directive === 'UNSTOP', 'Case normalization: "Unstop"');

  // Punctuation normalization
  const dPunct1 = reOptInService.detectReOptIn('START!');
  assert(dPunct1.isReOptIn === true && dPunct1.directive === 'START', 'Punctuation normalization: "START!"');

  const dPunct2 = reOptInService.detectReOptIn('start.');
  assert(dPunct2.isReOptIn === true && dPunct2.directive === 'START', 'Punctuation normalization: "start."');

  const dPunct3 = reOptInService.detectReOptIn('UNSTOP!');
  assert(dPunct3.isReOptIn === true && dPunct3.directive === 'UNSTOP', 'Punctuation normalization: "UNSTOP!"');

  const dPunct4 = reOptInService.detectReOptIn('!START');
  assert(dPunct4.isReOptIn === true && dPunct4.directive === 'START', 'Punctuation normalization: "!START"');

  const dPunct5 = reOptInService.detectReOptIn('"START"');
  assert(dPunct5.isReOptIn === true && dPunct5.directive === 'START', 'Punctuation normalization: \'"START"\'');

  // Whitespace normalization
  const dSpace = reOptInService.detectReOptIn('   start   ');
  assert(dSpace.isReOptIn === true && dSpace.directive === 'START', 'Whitespace normalization: "   start   "');

  // False positive protections: Conversational sentences
  const fp1 = reOptInService.detectReOptIn('start the order');
  assert(fp1.isReOptIn === false, 'False Positive Protection: "start the order" -> false');

  const fp2 = reOptInService.detectReOptIn('start my delivery');
  assert(fp2.isReOptIn === false, 'False Positive Protection: "start my delivery" -> false');

  const fp3 = reOptInService.detectReOptIn('please start processing');
  assert(fp3.isReOptIn === false, 'False Positive Protection: "please start processing" -> false');

  const fp4 = reOptInService.detectReOptIn('unstop the campaign');
  assert(fp4.isReOptIn === false, 'False Positive Protection: "unstop the campaign" -> false');

  const fp5 = reOptInService.detectReOptIn('Hello');
  assert(fp5.isReOptIn === false, 'False Positive Protection: "Hello" -> false');

  const fp6 = reOptInService.detectReOptIn('Yes');
  assert(fp6.isReOptIn === false, 'False Positive Protection: "Yes" -> false');

  const fp7 = reOptInService.detectReOptIn('I need help');
  assert(fp7.isReOptIn === false, 'False Positive Protection: "I need help" -> false');

  const fp8 = reOptInService.detectReOptIn('Please send my invoice');
  assert(fp8.isReOptIn === false, 'False Positive Protection: "Please send my invoice" -> false');

  console.log('\n================================================================');
  console.log('PART 2: INBOUND WEBHOOK RE-OPT-IN STATE TRANSITIONS');
  console.log('================================================================');

  const phoneReOpt1 = `1999${Date.now().toString().slice(-7)}`;

  // TEST 1: Inbound STOP -> optedOut = true
  const msgStop1 = `wamid.stop.${Date.now()}`;
  const payloadStop1 = buildInboundPayload(wabaId, phoneNumberId, msgStop1, phoneReOpt1, 'STOP');
  await postApi('/webhooks/whatsapp', payloadStop1);
  const contactStop1 = await waitForContact(tenant._id, phoneReOpt1, (c) => c.optedOut === true);
  assert(
    contactStop1?.optedOut === true && contactStop1?.optOutProof === msgStop1,
    'TEST 1: Inbound STOP sets contact optedOut=true with valid optOutProof'
  );

  // TEST 2: Inbound START after STOP -> optedOut = false
  const msgStart1 = `wamid.start.${Date.now()}`;
  const payloadStart1 = buildInboundPayload(wabaId, phoneNumberId, msgStart1, phoneReOpt1, 'START');
  await postApi('/webhooks/whatsapp', payloadStart1);
  const contactStart1 = await waitForContact(tenant._id, phoneReOpt1, (c) => c.optedOut === false);
  assert(
    contactStart1?.optedOut === false &&
    contactStart1?.reOptInProof === msgStart1 &&
    contactStart1?.reOptInDirective === 'START' &&
    contactStart1?.reOptInAt instanceof Date,
    'TEST 2: Inbound START restores optedOut=false with reOptInProof and reOptInDirective'
  );

  // TEST 3: Inbound UNSTOP after STOP -> optedOut = false
  const phoneReOpt2 = `1998${Date.now().toString().slice(-7)}`;
  const msgStop2 = `wamid.stop2.${Date.now()}`;
  await postApi('/webhooks/whatsapp', buildInboundPayload(wabaId, phoneNumberId, msgStop2, phoneReOpt2, 'STOP'));
  await waitForContact(tenant._id, phoneReOpt2, (c) => c.optedOut === true);

  const msgUnstop1 = `wamid.unstop.${Date.now()}`;
  await postApi('/webhooks/whatsapp', buildInboundPayload(wabaId, phoneNumberId, msgUnstop1, phoneReOpt2, 'UNSTOP'));
  const contactUnstop1 = await waitForContact(tenant._id, phoneReOpt2, (c) => c.optedOut === false);
  assert(
    contactUnstop1?.optedOut === false &&
    contactUnstop1?.reOptInProof === msgUnstop1 &&
    contactUnstop1?.reOptInDirective === 'UNSTOP',
    'TEST 3: Inbound UNSTOP restores optedOut=false with reOptInProof'
  );

  // TEST 4: START when contact is already opted in (safe / idempotent)
  const msgStartAlreadyIn = `wamid.start.alreadyin.${Date.now()}`;
  await postApi('/webhooks/whatsapp', buildInboundPayload(wabaId, phoneNumberId, msgStartAlreadyIn, phoneReOpt2, 'START'));
  const contactAlreadyIn = await waitForContact(tenant._id, phoneReOpt2, (c) => c.reOptInProof === msgStartAlreadyIn);
  assert(
    contactAlreadyIn?.optedOut === false,
    'TEST 4: START when contact is already opted in behaves safely without contradictory state'
  );

  // TEST 5 & 6 & 7 & 8: Normal messages after STOP do NOT reverse opt-out!
  const phoneNormalTest = `1997${Date.now().toString().slice(-7)}`;
  const msgStopNormal = `wamid.stop.normal.${Date.now()}`;
  await postApi('/webhooks/whatsapp', buildInboundPayload(wabaId, phoneNumberId, msgStopNormal, phoneNormalTest, 'STOP'));
  await waitForContact(tenant._id, phoneNormalTest, (c) => c.optedOut === true);

  // Send "Hello"
  await postApi('/webhooks/whatsapp', buildInboundPayload(wabaId, phoneNumberId, `wamid.hello.${Date.now()}`, phoneNormalTest, 'Hello'));
  await sleep(400);
  const contactAfterHello = await Contact.findOne({ tenantId: tenant._id, phone: phoneNormalTest });
  assert(
    contactAfterHello?.optedOut === true,
    'TEST 5: Normal message "Hello" after STOP keeps contact optedOut=true'
  );

  // Send "Yes"
  await postApi('/webhooks/whatsapp', buildInboundPayload(wabaId, phoneNumberId, `wamid.yes.${Date.now()}`, phoneNormalTest, 'Yes'));
  await sleep(400);
  const contactAfterYes = await Contact.findOne({ tenantId: tenant._id, phone: phoneNormalTest });
  assert(
    contactAfterYes?.optedOut === true,
    'TEST 6: Normal message "Yes" after STOP keeps contact optedOut=true'
  );

  // Send "I need help"
  await postApi('/webhooks/whatsapp', buildInboundPayload(wabaId, phoneNumberId, `wamid.help.${Date.now()}`, phoneNormalTest, 'I need help'));
  await sleep(400);
  const contactAfterHelp = await Contact.findOne({ tenantId: tenant._id, phone: phoneNormalTest });
  assert(
    contactAfterHelp?.optedOut === true,
    'TEST 7: Normal message "I need help" after STOP keeps contact optedOut=true'
  );

  // Send "Please send my invoice"
  await postApi('/webhooks/whatsapp', buildInboundPayload(wabaId, phoneNumberId, `wamid.inv.${Date.now()}`, phoneNormalTest, 'Please send my invoice'));
  await sleep(400);
  const contactAfterInv = await Contact.findOne({ tenantId: tenant._id, phone: phoneNormalTest });
  assert(
    contactAfterInv?.optedOut === true,
    'TEST 8: Normal message "Please send my invoice" after STOP keeps contact optedOut=true'
  );

  // TEST 9 & 10: False-positive sentences after STOP do NOT reverse opt-out!
  await postApi('/webhooks/whatsapp', buildInboundPayload(wabaId, phoneNumberId, `wamid.fp1.${Date.now()}`, phoneNormalTest, 'start the order'));
  await sleep(400);
  const contactAfterFp1 = await Contact.findOne({ tenantId: tenant._id, phone: phoneNormalTest });
  assert(
    contactAfterFp1?.optedOut === true,
    'TEST 9: False-positive sentence "start the order" after STOP keeps contact optedOut=true'
  );

  await postApi('/webhooks/whatsapp', buildInboundPayload(wabaId, phoneNumberId, `wamid.fp2.${Date.now()}`, phoneNormalTest, 'please start processing'));
  await sleep(400);
  const contactAfterFp2 = await Contact.findOne({ tenantId: tenant._id, phone: phoneNormalTest });
  assert(
    contactAfterFp2?.optedOut === true,
    'TEST 10: False-positive sentence "please start processing" after STOP keeps contact optedOut=true'
  );

  // TEST 11: Duplicate START webhook idempotency
  const phoneDupTest = `1990${Date.now().toString().slice(-7)}`;
  // First send STOP to establish optedOut state on phoneDupTest
  await postApi('/webhooks/whatsapp', buildInboundPayload(wabaId, phoneNumberId, `wamid.dup.stop.${Date.now()}`, phoneDupTest, 'STOP'));
  await waitForContact(tenant._id, phoneDupTest, (c) => c.optedOut === true);

  const dupStartMsgId = `wamid.dupstart.${Date.now()}`;
  const dupPayload = buildInboundPayload(wabaId, phoneNumberId, dupStartMsgId, phoneDupTest, 'START');
  const resDup1 = await postApi('/webhooks/whatsapp', dupPayload);
  await sleep(300);
  const resDup2 = await postApi('/webhooks/whatsapp', dupPayload);
  assert(
    resDup1.status === 200 && resDup2.status === 200,
    'TEST 11a: Duplicate START webhook returns 200 without error'
  );

  let dupMsgCount = 0;
  for (let i = 0; i < 15; i++) {
    dupMsgCount = await Message.countDocuments({
      tenantId: tenant._id,
      'provider.messageId': dupStartMsgId,
    });
    if (dupMsgCount === 1) break;
    await sleep(150);
  }
  assert(dupMsgCount === 1, 'TEST 11b: Duplicate START webhook stored exactly 1 Message record (idempotency preserved)');

  // TEST 12: Sequence STOP -> START -> STOP preserves all history
  const phoneSeq1 = `1996${Date.now().toString().slice(-7)}`;
  const msgSeqStop1 = `wamid.seq.stop1.${Date.now()}`;
  await postApi('/webhooks/whatsapp', buildInboundPayload(wabaId, phoneNumberId, msgSeqStop1, phoneSeq1, 'STOP'));
  await waitForContact(tenant._id, phoneSeq1, (c) => c.optedOut === true);

  const msgSeqStart = `wamid.seq.start.${Date.now()}`;
  await postApi('/webhooks/whatsapp', buildInboundPayload(wabaId, phoneNumberId, msgSeqStart, phoneSeq1, 'START'));
  await waitForContact(tenant._id, phoneSeq1, (c) => c.optedOut === false);

  const msgSeqStop2 = `wamid.seq.stop2.${Date.now()}`;
  await postApi('/webhooks/whatsapp', buildInboundPayload(wabaId, phoneNumberId, msgSeqStop2, phoneSeq1, 'STOP'));
  const contactSeqFinal = await waitForContact(tenant._id, phoneSeq1, (c) => c.optedOut === true && c.optOutProof === msgSeqStop2);
  assert(
    contactSeqFinal?.optedOut === true &&
    contactSeqFinal?.optOutProof === msgSeqStop2 &&
    contactSeqFinal?.reOptInProof === msgSeqStart &&
    contactSeqFinal?.consentHistory?.length === 3,
    'TEST 12: STOP -> START -> STOP sequence ends with optedOut=true and preserves 3 chronological consent events'
  );

  // TEST 13: STOP -> START -> Hello
  const phoneSeq2 = `1995${Date.now().toString().slice(-7)}`;
  await postApi('/webhooks/whatsapp', buildInboundPayload(wabaId, phoneNumberId, `wamid.seq2.stop.${Date.now()}`, phoneSeq2, 'STOP'));
  await waitForContact(tenant._id, phoneSeq2, (c) => c.optedOut === true);
  await postApi('/webhooks/whatsapp', buildInboundPayload(wabaId, phoneNumberId, `wamid.seq2.start.${Date.now()}`, phoneSeq2, 'START'));
  await waitForContact(tenant._id, phoneSeq2, (c) => c.optedOut === false);
  await postApi('/webhooks/whatsapp', buildInboundPayload(wabaId, phoneNumberId, `wamid.seq2.hello.${Date.now()}`, phoneSeq2, 'Hello'));
  await sleep(400);
  const contactSeq2 = await Contact.findOne({ tenantId: tenant._id, phone: phoneSeq2 });
  assert(
    contactSeq2?.optedOut === false,
    'TEST 13: STOP -> START -> Hello ends in optedOut=false'
  );

  // TEST 14: STOP -> Hello -> START
  const phoneSeq3 = `1994${Date.now().toString().slice(-7)}`;
  await postApi('/webhooks/whatsapp', buildInboundPayload(wabaId, phoneNumberId, `wamid.seq3.stop.${Date.now()}`, phoneSeq3, 'STOP'));
  await waitForContact(tenant._id, phoneSeq3, (c) => c.optedOut === true);
  await postApi('/webhooks/whatsapp', buildInboundPayload(wabaId, phoneNumberId, `wamid.seq3.hello.${Date.now()}`, phoneSeq3, 'Hello'));
  await sleep(400);
  const contactSeq3Mid = await Contact.findOne({ tenantId: tenant._id, phone: phoneSeq3 });
  assert(contactSeq3Mid?.optedOut === true, 'TEST 14a: Hello after STOP did not alter optedOut=true');

  await postApi('/webhooks/whatsapp', buildInboundPayload(wabaId, phoneNumberId, `wamid.seq3.start.${Date.now()}`, phoneSeq3, 'START'));
  const contactSeq3Final = await waitForContact(tenant._id, phoneSeq3, (c) => c.optedOut === false);
  assert(
    contactSeq3Final?.optedOut === false,
    'TEST 14b: STOP -> Hello -> START: Only the explicit START directive restores optedOut=false'
  );

  // TEST 15: Case normalization via webhook ("start", "Unstop")
  const phoneCase = `1993${Date.now().toString().slice(-7)}`;
  await postApi('/webhooks/whatsapp', buildInboundPayload(wabaId, phoneNumberId, `wamid.case.stop.${Date.now()}`, phoneCase, 'STOP'));
  await waitForContact(tenant._id, phoneCase, (c) => c.optedOut === true);
  await postApi('/webhooks/whatsapp', buildInboundPayload(wabaId, phoneNumberId, `wamid.case.start.${Date.now()}`, phoneCase, 'start'));
  const contactCase = await waitForContact(tenant._id, phoneCase, (c) => c.optedOut === false);
  assert(
    contactCase?.optedOut === false && contactCase?.reOptInDirective === 'START',
    'TEST 15: Lowercase "start" via webhook triggers re-opt-in'
  );

  // TEST 16: Punctuation via webhook ("START!", "unstop.")
  const phonePunct = `1992${Date.now().toString().slice(-7)}`;
  await postApi('/webhooks/whatsapp', buildInboundPayload(wabaId, phoneNumberId, `wamid.punct.stop.${Date.now()}`, phonePunct, 'STOP'));
  await waitForContact(tenant._id, phonePunct, (c) => c.optedOut === true);
  await postApi('/webhooks/whatsapp', buildInboundPayload(wabaId, phoneNumberId, `wamid.punct.start.${Date.now()}`, phonePunct, 'START!'));
  const contactPunct = await waitForContact(tenant._id, phonePunct, (c) => c.optedOut === false);
  assert(
    contactPunct?.optedOut === false && contactPunct?.reOptInDirective === 'START',
    'TEST 16: Punctuated "START!" via webhook triggers re-opt-in'
  );

  console.log('\n================================================================');
  console.log('PART 3: CATEGORY CONSENT SEPARATION & CONSENT PRESERVATION AUDIT');
  console.log('================================================================');

  // Verify that START did NOT grant marketing consent
  const auditedContact = await Contact.findOne({ tenantId: tenant._id, phone: phoneReOpt1 });
  assert(
    auditedContact?.marketingConsent === false &&
    auditedContact?.utilityConsent === false &&
    auditedContact?.authenticationConsent === false,
    'Audit 1: START does NOT automatically grant blanket marketingConsent, utilityConsent, or authConsent'
  );

  // Verify historical opt-out fields were preserved
  assert(
    auditedContact?.optOutProof === msgStop1 &&
    auditedContact?.optOutSource === 'INBOUND_WHATSAPP_MESSAGE' &&
    auditedContact?.optOutAt instanceof Date &&
    auditedContact?.reOptInProof === msgStart1 &&
    auditedContact?.reOptInSource === 'INBOUND_WHATSAPP_MESSAGE' &&
    auditedContact?.reOptInAt instanceof Date,
    'Audit 2: Historical optOutAt/optOutProof preserved alongside reOptInAt/reOptInProof'
  );

  // Verify consentHistory contains both events
  const history = auditedContact?.consentHistory || [];
  const hasStopEvent = history.some((h) => h.type === 'OPT_OUT' && h.proof === msgStop1);
  const hasStartEvent = history.some((h) => h.type === 'RE_OPT_IN' && h.proof === msgStart1);
  assert(
    hasStopEvent && hasStartEvent,
    'Audit 3: consentHistory array contains both OPT_OUT and RE_OPT_IN with exact provider message IDs'
  );

  console.log('\n================================================================');
  console.log('PART 4: OUTBOUND ELIGIBILITY & 24-HOUR WINDOW INTERACTION MATRIX');
  console.log('================================================================');

  const phoneMatrix = `1991${Date.now().toString().slice(-7)}`;

  // Step A: Mark contact optedOut = true
  const msgMatrixStop = `wamid.matrix.stop.${Date.now()}`;
  await postApi('/webhooks/whatsapp', buildInboundPayload(wabaId, phoneNumberId, msgMatrixStop, phoneMatrix, 'STOP'));
  await waitForContact(tenant._id, phoneMatrix, (c) => c.optedOut === true);

  // Ensure conversation window is open
  const convMatrix = await Conversation.findOne({ tenantId: tenant._id, whatsappNumberId: number._id });
  if (convMatrix) {
    convMatrix.conversationWindowUntil = new Date(Date.now() + 24 * 3600 * 1000);
    await convMatrix.save();
  }

  // 1. Before START: TEXT -> BLOCKED (0 provider calls)
  whatsappCloudApiService.resetCallCount();
  const resBefore1 = await postApi('/api/whatsapp/send-text', {
    tenantId,
    whatsappNumberId,
    to: phoneMatrix,
    message: 'Test before START',
  });
  assert(
    resBefore1.status === 400 &&
    resBefore1.data.rule === 'CONTACT_OPTED_OUT' &&
    whatsappCloudApiService.getCallCount() === 0,
    'Matrix 1: Before START -> TEXT is BLOCKED with CONTACT_OPTED_OUT (Zero provider calls)'
  );

  // 2. Before START: APPROVED TEMPLATE -> BLOCKED (0 provider calls)
  const resBefore2 = await postApi('/api/whatsapp/send-template', {
    tenantId,
    whatsappNumberId,
    to: phoneMatrix,
    templateName: 'order_update',
    language: 'en_US',
    parameters: ['Neel', 'ORD-OPTED-OUT'],
  });
  assert(
    resBefore2.status === 400 &&
    resBefore2.data.rule === 'CONTACT_OPTED_OUT' &&
    whatsappCloudApiService.getCallCount() === 0,
    'Matrix 2: Before START -> APPROVED TEMPLATE is BLOCKED with CONTACT_OPTED_OUT (Zero provider calls)'
  );

  // 3. Before START: MEDIA -> BLOCKED (0 provider calls)
  const resBefore3 = await postApi('/api/whatsapp/send-image', {
    tenantId,
    whatsappNumberId,
    to: phoneMatrix,
    mediaUrl: 'https://images.unsplash.com/photo-1546776310-eef45dd6d63c',
    caption: 'Blocked media',
  });
  assert(
    resBefore3.status === 400 &&
    resBefore3.data.rule === 'CONTACT_OPTED_OUT' &&
    whatsappCloudApiService.getCallCount() === 0,
    'Matrix 3a: Before START -> IMAGE is BLOCKED with CONTACT_OPTED_OUT (Zero provider calls)'
  );

  const resBeforeVideo = await postApi('/api/whatsapp/send-video', {
    tenantId,
    whatsappNumberId,
    to: phoneMatrix,
    mediaUrl: 'https://example.com/blocked.mp4',
  });
  assert(
    resBeforeVideo.status === 400 &&
    resBeforeVideo.data.rule === 'CONTACT_OPTED_OUT' &&
    whatsappCloudApiService.getCallCount() === 0,
    'Matrix 3b: Before START -> VIDEO is BLOCKED with CONTACT_OPTED_OUT (Zero provider calls)'
  );

  const resBeforeAudio = await postApi('/api/whatsapp/send-audio', {
    tenantId,
    whatsappNumberId,
    to: phoneMatrix,
    mediaUrl: 'https://example.com/blocked.ogg',
  });
  assert(
    resBeforeAudio.status === 400 &&
    resBeforeAudio.data.rule === 'CONTACT_OPTED_OUT' &&
    whatsappCloudApiService.getCallCount() === 0,
    'Matrix 3c: Before START -> AUDIO is BLOCKED with CONTACT_OPTED_OUT (Zero provider calls)'
  );

  const resBeforeDoc = await postApi('/api/whatsapp/send-document', {
    tenantId,
    whatsappNumberId,
    to: phoneMatrix,
    mediaUrl: 'https://example.com/blocked.pdf',
  });
  assert(
    resBeforeDoc.status === 400 &&
    resBeforeDoc.data.rule === 'CONTACT_OPTED_OUT' &&
    whatsappCloudApiService.getCallCount() === 0,
    'Matrix 3d: Before START -> DOCUMENT is BLOCKED with CONTACT_OPTED_OUT (Zero provider calls)'
  );

  // Step B: Send explicit START to re-opt-in
  const msgMatrixStart = `wamid.matrix.start.${Date.now()}`;
  await postApi('/webhooks/whatsapp', buildInboundPayload(wabaId, phoneNumberId, msgMatrixStart, phoneMatrix, 'START'));
  await waitForContact(tenant._id, phoneMatrix, (c) => c.optedOut === false);

  // 4. After START: Window is active (opened by inbound START message) -> TEXT is ALLOWED
  const resAfter1 = await postApi('/api/whatsapp/send-text', {
    tenantId,
    whatsappNumberId,
    to: phoneMatrix,
    message: 'Welcome back! Your request is active.',
  });
  assert(
    resAfter1.status === 200 && resAfter1.data.success === true,
    'Matrix 4: After START (window active) -> TEXT is ALLOWED'
  );

  // 5. After START: APPROVED TEMPLATE -> ALLOWED
  const resAfter2 = await postApi('/api/whatsapp/send-template', {
    tenantId,
    whatsappNumberId,
    to: phoneMatrix,
    templateName: 'order_update',
    language: 'en_US',
    parameters: ['Neel', 'ORD-WELCOME'],
  });
  assert(
    resAfter2.status === 200 && resAfter2.data.success === true,
    'Matrix 5: After START (window active) -> APPROVED TEMPLATE is ALLOWED'
  );

  // 6. After START: IMAGE -> ALLOWED
  const resAfter3 = await postApi('/api/whatsapp/send-image', {
    tenantId,
    whatsappNumberId,
    to: phoneMatrix,
    mediaUrl: 'https://images.unsplash.com/photo-1546776310-eef45dd6d63c',
    caption: 'Welcome image',
  });
  assert(
    resAfter3.status === 200 && resAfter3.data.success === true,
    'Matrix 6: After START (window active) -> IMAGE is ALLOWED'
  );

  // Step C: Test window expiration interaction
  // Set conversation window to expired (2 hours ago)
  const convMatrixExpired = await Conversation.findOne({
    tenantId: tenant._id,
    contactId: (await Contact.findOne({ tenantId: tenant._id, phone: phoneMatrix }))?._id,
  });
  if (convMatrixExpired) {
    convMatrixExpired.conversationWindowUntil = new Date(Date.now() - 2 * 3600 * 1000);
    await convMatrixExpired.save();
  }

  // 7. After START + Window EXPIRED: TEXT -> BLOCKED by 24h window rule (NOT CONTACT_OPTED_OUT!)
  const callsBeforeExpText = whatsappCloudApiService.getCallCount();
  const resAfterExpText = await postApi('/api/whatsapp/send-text', {
    tenantId,
    whatsappNumberId,
    to: phoneMatrix,
    message: 'This text should fail because window expired',
  });
  assert(
    resAfterExpText.status === 400 &&
    resAfterExpText.data.rule === 'CONVERSATION_WINDOW_EXPIRED' &&
    whatsappCloudApiService.getCallCount() === callsBeforeExpText,
    'Matrix 7: After START + Window EXPIRED -> TEXT blocked by CONVERSATION_WINDOW_EXPIRED (NOT CONTACT_OPTED_OUT)'
  );

  // 8. After START + Window EXPIRED: APPROVED TEMPLATE -> ALLOWED
  const resAfterExpTpl = await postApi('/api/whatsapp/send-template', {
    tenantId,
    whatsappNumberId,
    to: phoneMatrix,
    templateName: 'order_update',
    language: 'en_US',
    parameters: ['Neel', 'ORD-EXPIRED-WINDOW'],
  });
  assert(
    resAfterExpTpl.status === 200 && resAfterExpTpl.data.success === true,
    'Matrix 8: After START + Window EXPIRED -> APPROVED TEMPLATE is ALLOWED (Opt-out block successfully lifted)'
  );

  console.log('\n================================================================');
  console.log('PART 5: TENANT ISOLATION ON RE-OPT-IN');
  console.log('================================================================');

  // Create isolated Tenant B
  const tenantB = await Tenant.create({
    name: 'Competitor B Tenant',
    slug: `comp-b-${Date.now()}`,
    plan: 'FREE',
    status: 'ACTIVE',
  });

  // Cross-tenant attempt from Tenant B to Tenant A's contact
  const resCross = await postApi('/api/whatsapp/send-text', {
    tenantId: String(tenantB._id),
    whatsappNumberId,
    to: phoneMatrix,
    message: 'Cross-tenant probe',
  });
  assert(
    resCross.status === 400 && resCross.data.success === false,
    'Tenant Isolation: Cross-tenant outbound attempt rejected'
  );
  await Tenant.findByIdAndDelete(tenantB._id);

  console.log('\n================================================================');
  console.log('PART 6: SECURITY & AUDIT CREDENTIAL LEAKAGE AUDIT');
  console.log('================================================================');

  const finalContact = await Contact.findOne({ tenantId: tenant._id, phone: phoneMatrix });
  const finalContactStr = JSON.stringify(finalContact);
  assert(
    !finalContactStr.includes('mock_system_access_token_12345') &&
    !finalContactStr.includes('Bearer'),
    'Security Audit: Zero access-token leakage in Contact document'
  );

  assert(
    finalContact?.reOptInProof?.startsWith('wamid.') === true,
    'Security Audit: reOptInProof is authentic provider message ID, not credentials'
  );

  console.log('\n================================================================');
  console.log(`TEST SUMMARY: ${passedTests} PASSED, ${failedTests} FAILED (TOTAL: ${passedTests + failedTests})`);
  console.log('================================================================');

  await mongoose.disconnect();
  process.exit(failedTests > 0 ? 1 : 0);
}

run().catch((err) => {
  console.error('Fatal error in test runner:', err);
  process.exit(1);
});
