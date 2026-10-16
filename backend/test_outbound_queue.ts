import mongoose, { Types } from 'mongoose';
import dotenv from 'dotenv';
import path from 'path';

// Load .env
dotenv.config({ path: path.resolve(__dirname, '.env') });
process.env.OXIRO_OUTBOUND_QUEUE_NAME = process.env.OXIRO_OUTBOUND_QUEUE_NAME || 'oxiro-outbound-test';

import {
  Tenant,
  WhatsAppAccount,
  WhatsAppNumber,
  Contact,
  Conversation,
  Message,
  Template,
} from './src/models';
import { getRedisClient, closeRedis, getBullMQRedisConfig } from './src/config/redis';
import {
  getOutboundQueue,
  closeOutboundQueue,
  OutboundJobPayload,
} from './src/queues/outbound.queue';
import {
  outboundQueueService,
} from './src/services/queue/outboundQueue.service';
import {
  processOutboundJob,
  RateLimitThrottledError,
} from './src/workers/outbound.worker';
import { outboundRateLimiterService } from './src/services/limiter/outboundRateLimiter.service';
import { whatsappCloudApiService, WhatsAppCloudApiError } from './src/services/whatsapp/whatsappCloudApi.service';
import { UnrecoverableError } from 'bullmq';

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

async function ensureOpenConversation(
  tenantId: Types.ObjectId,
  whatsappNumberId: Types.ObjectId,
  phone: string
) {
  const normalizedPhone = phone.replace(/[^0-9]/g, '');
  let contact = await Contact.findOne({ tenantId, phone: normalizedPhone });
  if (!contact) {
    contact = await Contact.create({
      tenantId,
      phone: normalizedPhone,
      stage: 'NEW_LEAD',
      consent: { source: 'TEST', timestamp: new Date(), proof: 'test_proof' },
      optedOut: false,
      lastInboundAt: new Date(),
      conversationWindowUntil: new Date(Date.now() + 24 * 3600 * 1000),
    });
  } else {
    contact.optedOut = false;
    contact.conversationWindowUntil = new Date(Date.now() + 24 * 3600 * 1000);
    await contact.save();
  }

  let conv = await Conversation.findOne({ tenantId, contactId: contact._id, whatsappNumberId });
  if (!conv) {
    conv = await Conversation.create({
      tenantId,
      contactId: contact._id,
      whatsappNumberId,
      status: 'OPEN',
      conversationWindowUntil: new Date(Date.now() + 24 * 3600 * 1000),
    });
  } else {
    conv.status = 'OPEN';
    conv.conversationWindowUntil = new Date(Date.now() + 24 * 3600 * 1000);
    await conv.save();
  }
  return { contact, conv };
}

let passedTests = 0;
let failedTests = 0;

function assert(condition: boolean, testName: string, detail?: string) {
  if (condition) {
    console.log(`  ✅ [PASS] ${testName}`);
    passedTests++;
  } else {
    console.error(`  ❌ [FAIL] ${testName}`);
    if (detail) console.error(`     Detail: ${detail}`);
    failedTests++;
  }
}

async function runTests() {
  console.log('Connecting to MongoDB Atlas for Outbound Send Queue & Worker Tests\n');
  const mongoUri = process.env.MONGODB_URI;
  if (!mongoUri) throw new Error('MONGODB_URI missing in .env');

  await mongoose.connect(mongoUri);

  // Setup Test Tenants
  const tenantA = await Tenant.findOneAndUpdate(
    { slug: 'queue-tenant-a' },
    { name: 'Queue Tenant A', slug: 'queue-tenant-a', status: 'ACTIVE' },
    { upsert: true, returnDocument: 'after' }
  );

  const tenantB = await Tenant.findOneAndUpdate(
    { slug: 'queue-tenant-b' },
    { name: 'Queue Tenant B', slug: 'queue-tenant-b', status: 'ACTIVE' },
    { upsert: true, returnDocument: 'after' }
  );

  // Setup WhatsApp Accounts with mock access tokens
  const accountA = await WhatsAppAccount.findOneAndUpdate(
    { tenantId: tenantA._id, wabaId: 'waba_queue_tenant_a' },
    {
      tenantId: tenantA._id,
      wabaId: 'waba_queue_tenant_a',
      name: 'Account Queue A',
      accessToken: 'mock_token_queue_tenant_a',
      status: 'ACTIVE',
    },
    { upsert: true, new: true }
  );

  const accountB = await WhatsAppAccount.findOneAndUpdate(
    { tenantId: tenantB._id, wabaId: 'waba_queue_tenant_b' },
    {
      tenantId: tenantB._id,
      wabaId: 'waba_queue_tenant_b',
      name: 'Account Queue B',
      accessToken: 'mock_token_queue_tenant_b',
      status: 'ACTIVE',
    },
    { upsert: true, new: true }
  );

  // Setup WhatsApp Numbers
  const numberA = await WhatsAppNumber.findOneAndUpdate(
    { tenantId: tenantA._id, phoneNumberId: 'phone_queue_a1' },
    {
      tenantId: tenantA._id,
      whatsappAccountId: accountA._id,
      phoneNumberId: 'phone_queue_a1',
      displayPhoneNumber: '+15550000001',
      status: 'ACTIVE',
    },
    { upsert: true, new: true }
  );

  const numberB = await WhatsAppNumber.findOneAndUpdate(
    { tenantId: tenantB._id, phoneNumberId: 'phone_queue_b1' },
    {
      tenantId: tenantB._id,
      whatsappAccountId: accountB._id,
      phoneNumberId: 'phone_queue_b1',
      displayPhoneNumber: '+15550000002',
      status: 'ACTIVE',
    },
    { upsert: true, new: true }
  );

  // Setup Templates
  const templateApprovedA = await Template.findOneAndUpdate(
    { tenantId: tenantA._id, name: 'queue_shipping_update' },
    {
      tenantId: tenantA._id,
      name: 'queue_shipping_update',
      category: 'UTILITY',
      language: 'en_US',
      status: 'APPROVED',
      variableCount: 1,
      components: [
        { type: 'BODY', text: 'Your package {{1}} is on the way.' },
      ],
    },
    { upsert: true, new: true }
  );

  const templateMarketingA = await Template.findOneAndUpdate(
    { tenantId: tenantA._id, name: 'queue_promo_weekend' },
    {
      tenantId: tenantA._id,
      name: 'queue_promo_weekend',
      category: 'MARKETING',
      language: 'en_US',
      status: 'APPROVED',
      variableCount: 1,
      components: [
        { type: 'BODY', text: 'Weekend offer code: {{1}}' },
      ],
    },
    { upsert: true, new: true }
  );

  const templateDraftA = await Template.findOneAndUpdate(
    { tenantId: tenantA._id, name: 'queue_draft_template' },
    {
      tenantId: tenantA._id,
      name: 'queue_draft_template',
      category: 'UTILITY',
      language: 'en_US',
      status: 'DRAFT',
      variableCount: 0,
      components: [{ type: 'BODY', text: 'Draft template content' }],
    },
    { upsert: true, new: true }
  );

  const recipient1 = '+15551112222';
  const recipient2 = '+15553334444';
  const recipientOptOut = '+15559990000';

  await ensureOpenConversation(tenantA._id, numberA._id, recipient1);
  await ensureOpenConversation(tenantA._id, numberA._id, recipient2);

  // Clear rate limit keys for fresh test run
  await outboundRateLimiterService.resetRateLimits(tenantA._id, numberA._id);
  await outboundRateLimiterService.resetRateLimits(tenantB._id, numberB._id);

  console.log('================================================================');
  console.log('PART 1: JOB ENQUEUEING & PAYLOAD VALIDATION');
  console.log('================================================================');

  // Test 1: HTTP API queuing returns 202 Accepted with jobId and idempotencyKey
  const res1 = await postApi('/api/whatsapp/queue-text', {
    tenantId: tenantA._id.toString(),
    whatsappNumberId: numberA._id.toString(),
    to: recipient1,
    message: 'Hello via BullMQ Outbound Queue',
  });
  assert(
    res1.status === 202 && res1.data.success === true && res1.data.queued === true && !!res1.data.jobId,
    'Test 1: HTTP POST /api/whatsapp/queue-text returns 202 Accepted with jobId',
    `Status: ${res1.status}, Data: ${JSON.stringify(res1.data)}`
  );

  // Test 2: HTTP POST /api/whatsapp/send-text with queue: true returns 202 Accepted
  const res2 = await postApi('/api/whatsapp/send-text', {
    tenantId: tenantA._id.toString(),
    whatsappNumberId: numberA._id.toString(),
    to: recipient1,
    message: 'Hello via send-text with queue flag',
    queue: true,
  });
  assert(
    res2.status === 202 && res2.data.queued === true && !!res2.data.jobId,
    'Test 2: HTTP POST /api/whatsapp/send-text with queue: true returns 202 Accepted',
    `Status: ${res2.status}, Data: ${JSON.stringify(res2.data)}`
  );

  // Test 3: Missing required fields rejected with 400
  const res3 = await postApi('/api/whatsapp/queue-text', {
    tenantId: tenantA._id.toString(),
    // missing whatsappNumberId
    to: recipient1,
    message: 'Missing number',
  });
  assert(
    res3.status === 400 && res3.data.success === false,
    'Test 3: Missing required fields rejected with HTTP 400',
    `Status: ${res3.status}`
  );

  // Test 4: Payload structural validation in OutboundQueueService
  let threwInvalidType = false;
  try {
    await outboundQueueService.enqueueSend({
      tenantId: tenantA._id.toString(),
      whatsappNumberId: numberA._id.toString(),
      to: recipient1,
      type: 'INVALID_TYPE' as any,
      payload: { text: 'Test' },
    });
  } catch (err: any) {
    threwInvalidType = err.message.includes('Invalid message type');
  }
  assert(threwInvalidType, 'Test 4: Invalid job type rejected by OutboundQueueService payload validation');

  console.log('\n================================================================');
  console.log('PART 2: WORKER JOB PROCESSING & OUTBOUND GATEWAY DISPATCH');
  console.log('================================================================');

  // Test 5: Worker processes valid TEXT job
  const idemp5 = `test_idemp_text_${Date.now()}`;
  const mockJob5: any = {
    id: `job_test_text_${Date.now()}`,
    attemptsMade: 0,
    data: {
      tenantId: tenantA._id.toString(),
      whatsappNumberId: numberA._id.toString(),
      to: recipient1,
      type: 'TEXT',
      category: 'UTILITY',
      idempotencyKey: idemp5,
      payload: { text: 'Direct worker processed text message' },
    },
  };
  const result5 = await processOutboundJob(mockJob5);
  const msgDoc5 = await Message.findOne({ tenantId: tenantA._id, idempotencyKey: idemp5 });
  assert(
    result5.success === true && !!result5.messageId && !!msgDoc5 && msgDoc5.content?.text === 'Direct worker processed text message',
    'Test 5: Worker processes TEXT job -> Dispatched via gateway, Message saved with provider messageId',
    `Result: ${JSON.stringify(result5)}`
  );

  // Test 6: Worker processes valid MEDIA (IMAGE) job
  const idemp6 = `test_idemp_image_${Date.now()}`;
  const mockJob6: any = {
    id: `job_test_img_${Date.now()}`,
    attemptsMade: 0,
    data: {
      tenantId: tenantA._id.toString(),
      whatsappNumberId: numberA._id.toString(),
      to: recipient1,
      type: 'IMAGE',
      category: 'UTILITY',
      idempotencyKey: idemp6,
      payload: {
        mediaUrl: 'https://example.com/invoice.jpg',
        caption: 'Here is your receipt',
      },
    },
  };
  const result6 = await processOutboundJob(mockJob6);
  const msgDoc6 = await Message.findOne({ tenantId: tenantA._id, idempotencyKey: idemp6 });
  assert(
    result6.success === true && !!msgDoc6 && msgDoc6.type === 'IMAGE' && msgDoc6.content?.caption === 'Here is your receipt',
    'Test 6: Worker processes IMAGE job -> Dispatched via gateway, Message saved with type IMAGE',
    `Result: ${JSON.stringify(result6)}`
  );

  // Test 7: Worker processes valid TEMPLATE job
  const idemp7 = `test_idemp_tmpl_${Date.now()}`;
  const mockJob7: any = {
    id: `job_test_tmpl_${Date.now()}`,
    attemptsMade: 0,
    data: {
      tenantId: tenantA._id.toString(),
      whatsappNumberId: numberA._id.toString(),
      to: recipient1,
      type: 'TEMPLATE',
      category: 'UTILITY',
      idempotencyKey: idemp7,
      payload: {
        templateId: templateApprovedA._id.toString(),
        templateName: templateApprovedA.name,
        language: 'en_US',
        parameters: ['TRACK12345'],
      },
    },
  };
  const result7 = await processOutboundJob(mockJob7);
  const msgDoc7 = await Message.findOne({ tenantId: tenantA._id, idempotencyKey: idemp7 });
  assert(
    result7.success === true && !!msgDoc7 && msgDoc7.type === 'TEMPLATE' && msgDoc7.content?.template?.name === 'queue_shipping_update',
    'Test 7: Worker processes APPROVED TEMPLATE job -> Message saved with type TEMPLATE and parameters',
    `Result: ${JSON.stringify(result7)}`
  );

  console.log('\n================================================================');
  console.log('PART 3: SECURITY, TENANT ISOLATION & CREDENTIAL LEAKAGE AUDIT');
  console.log('================================================================');

  // Test 8: Tenant Isolation - Tenant A cannot send through Tenant B's WhatsAppNumber
  let threwCrossTenantNumber = false;
  try {
    const mockJob8: any = {
      id: `job_cross_num_${Date.now()}`,
      attemptsMade: 0,
      data: {
        tenantId: tenantA._id.toString(),
        whatsappNumberId: numberB._id.toString(), // Belongs to Tenant B!
        to: recipient1,
        type: 'TEXT',
        payload: { text: 'Cross tenant attack' },
      },
    };
    await processOutboundJob(mockJob8);
  } catch (err: any) {
    threwCrossTenantNumber = err instanceof UnrecoverableError && err.message.includes('Validation failed');
  }
  assert(
    threwCrossTenantNumber,
    'Test 8: Cross-tenant number hijack rejected and marked UnrecoverableError'
  );

  // Test 9: Zero access tokens or secrets stored in BullMQ job data
  const enqueueResult9 = await outboundQueueService.enqueueText({
    tenantId: tenantA._id.toString(),
    whatsappNumberId: numberA._id.toString(),
    to: recipient1,
    message: 'Secret verification message',
  });
  const queue = getOutboundQueue();
  const storedJob9 = await queue.getJob(enqueueResult9.jobId);
  const jobDataStr = JSON.stringify(storedJob9?.data || {});
  const containsToken = jobDataStr.includes('mock_token') || jobDataStr.includes('accessToken') || jobDataStr.includes('Bearer');
  assert(
    !containsToken,
    'Test 9: Security Audit: BullMQ job data contains zero access tokens or secrets',
    `Job data keys: ${Object.keys(storedJob9?.data || {})}`
  );

  // Test 10: Zero access tokens in persisted Message documents
  const msgDocTokenCheck = await Message.findOne({ tenantId: tenantA._id, idempotencyKey: idemp5 });
  const docStr = JSON.stringify(msgDocTokenCheck?.toJSON() || {});
  assert(
    !docStr.includes('mock_token') && !docStr.includes('accessToken'),
    'Test 10: Security Audit: Persisted Message document contains zero access tokens'
  );

  console.log('\n================================================================');
  console.log('PART 4: COMPLIANCE INTEGRATION & PROVIDER-PREVENTION IN WORKER');
  console.log('================================================================');

  // Setup Opted-out contact
  await Contact.findOneAndUpdate(
    { tenantId: tenantA._id, phone: recipientOptOut.replace(/[^0-9]/g, '') },
    {
      tenantId: tenantA._id,
      phone: recipientOptOut.replace(/[^0-9]/g, ''),
      optedOut: true,
      optOutAt: new Date(),
      optOutSource: 'INBOUND_KEYWORD',
      optOutProof: 'msg_stop_test',
    },
    { upsert: true, new: true }
  );

  // Test 11: Opted-out contact blocks queued send -> Marked UnrecoverableError (0 provider calls)
  whatsappCloudApiService.resetCallCount();
  let threwOptOutUnrecoverable = false;
  try {
    const mockJob11: any = {
      id: `job_optout_${Date.now()}`,
      attemptsMade: 0,
      data: {
        tenantId: tenantA._id.toString(),
        whatsappNumberId: numberA._id.toString(),
        to: recipientOptOut,
        type: 'TEXT',
        payload: { text: 'Spam to opted-out user' },
      },
    };
    await processOutboundJob(mockJob11);
  } catch (err: any) {
    threwOptOutUnrecoverable =
      err instanceof UnrecoverableError && err.message.includes('CONTACT_OPTED_OUT');
  }
  const providerCalls11 = whatsappCloudApiService.getCallCount();
  assert(
    threwOptOutUnrecoverable && providerCalls11 === 0,
    'Test 11: Opt-out blocks queued send: throws UnrecoverableError with CONTACT_OPTED_OUT (Zero provider calls)',
    `Provider calls: ${providerCalls11}`
  );

  // Setup contact with expired 24h window
  const recipientExpired = '+15557778888';
  let contactExpired = await Contact.findOne({ tenantId: tenantA._id, phone: recipientExpired.replace(/[^0-9]/g, '') });
  if (!contactExpired) {
    contactExpired = await Contact.create({
      tenantId: tenantA._id,
      phone: recipientExpired.replace(/[^0-9]/g, ''),
      optedOut: false,
      consent: { source: 'TEST', timestamp: new Date(), proof: 'test_proof' },
      lastInboundAt: new Date(Date.now() - 30 * 3600 * 1000),
      conversationWindowUntil: new Date(Date.now() - 6 * 3600 * 1000),
    });
  } else {
    contactExpired.optedOut = false;
    contactExpired.conversationWindowUntil = new Date(Date.now() - 6 * 3600 * 1000);
    await contactExpired.save();
  }

  // Test 12: Expired 24-hour window blocks non-template TEXT message
  whatsappCloudApiService.resetCallCount();
  let threwWindowExpired = false;
  try {
    const mockJob12: any = {
      id: `job_expired_text_${Date.now()}`,
      attemptsMade: 0,
      data: {
        tenantId: tenantA._id.toString(),
        whatsappNumberId: numberA._id.toString(),
        to: recipientExpired,
        type: 'TEXT',
        payload: { text: 'Out of window text message' },
      },
    };
    await processOutboundJob(mockJob12);
  } catch (err: any) {
    threwWindowExpired =
      err instanceof UnrecoverableError &&
      (err.message.includes('CONVERSATION_WINDOW_EXPIRED') ||
       err.message.includes('CONVERSATION_WINDOW_NOT_AVAILABLE') ||
       err.message.includes('TEMPLATE_REQUIRED'));
  }
  const providerCalls12 = whatsappCloudApiService.getCallCount();
  assert(
    threwWindowExpired && providerCalls12 === 0,
    'Test 12: Expired window blocks non-template send: throws UnrecoverableError (Zero provider calls)',
    `Provider calls: ${providerCalls12}`
  );

  // Test 13: Approved template ALLOWED outside 24-hour window
  const mockJob13: any = {
    id: `job_expired_template_allowed_${Date.now()}`,
    attemptsMade: 0,
    data: {
      tenantId: tenantA._id.toString(),
      whatsappNumberId: numberA._id.toString(),
      to: recipientExpired,
      type: 'TEMPLATE',
      category: 'UTILITY',
      payload: {
        templateId: templateApprovedA._id.toString(),
        templateName: templateApprovedA.name,
        language: 'en_US',
        parameters: ['ORDER_EXP_999'],
      },
    },
  };
  const result13 = await processOutboundJob(mockJob13);
  assert(
    result13.success === true && !!result13.messageId,
    'Test 13: Approved template ALLOWED outside 24-hour window'
  );

  // Test 14: Non-approved template (DRAFT) blocked as UnrecoverableError
  whatsappCloudApiService.resetCallCount();
  let threwDraftTemplate = false;
  try {
    const mockJob14: any = {
      id: `job_draft_template_${Date.now()}`,
      attemptsMade: 0,
      data: {
        tenantId: tenantA._id.toString(),
        whatsappNumberId: numberA._id.toString(),
        to: recipient1,
        type: 'TEMPLATE',
        category: 'UTILITY',
        payload: {
          templateId: templateDraftA._id.toString(),
          templateName: templateDraftA.name,
          language: 'en_US',
        },
      },
    };
    await processOutboundJob(mockJob14);
  } catch (err: any) {
    threwDraftTemplate =
      err instanceof UnrecoverableError && err.message.includes('TEMPLATE_NOT_APPROVED');
  }
  assert(
    threwDraftTemplate && whatsappCloudApiService.getCallCount() === 0,
    'Test 14: DRAFT template blocked before dispatch: throws UnrecoverableError (Zero provider calls)'
  );

  // Test 15: Database audit: blocked jobs created ZERO Message records
  const blockedMsgCheck = await Message.findOne({
    tenantId: tenantA._id,
    'content.text': 'Spam to opted-out user',
  });
  assert(
    !blockedMsgCheck,
    'Test 15: Database Audit: Blocked compliance jobs created exactly 0 Message records in MongoDB'
  );

  console.log('\n================================================================');
  console.log('PART 5: RATE LIMITING & FREQUENCY CAPPING IN QUEUE WORKER');
  console.log('================================================================');

  // Test 16: Per-number rate limit throws RateLimitThrottledError with retryAfterSec
  await outboundRateLimiterService.resetRateLimits(tenantA._id, numberA._id);
  const strictRateOpts = {
    maxPerNumber: 1,
    windowNumberSec: 2,
    maxPerTenant: 10,
    windowTenantSec: 10,
  };

  // First send consumes the 1 token
  await processOutboundJob({
    id: `job_rate_1_${Date.now()}`,
    attemptsMade: 0,
    data: {
      tenantId: tenantA._id.toString(),
      whatsappNumberId: numberA._id.toString(),
      to: recipient1,
      type: 'TEXT',
      rateLimitOptions: strictRateOpts,
      payload: { text: 'Rate limit token 1' },
    },
  } as any);

  // Second send exceeds the limit
  let threwThrottledError = false;
  let retryAfterCaptured = 0;
  try {
    await processOutboundJob({
      id: `job_rate_2_${Date.now()}`,
      attemptsMade: 0,
      data: {
        tenantId: tenantA._id.toString(),
        whatsappNumberId: numberA._id.toString(),
        to: recipient1,
        type: 'TEXT',
        rateLimitOptions: strictRateOpts,
        payload: { text: 'Rate limit token 2 (exceeds)' },
      },
    } as any);
  } catch (err: any) {
    if (err instanceof RateLimitThrottledError) {
      threwThrottledError = true;
      retryAfterCaptured = err.retryAfterSec;
    }
  }
  assert(
    threwThrottledError && retryAfterCaptured > 0,
    'Test 16: Number rate limit exceeded: worker throws RateLimitThrottledError with exact retryAfterSec',
    `Throttled: ${threwThrottledError}, retryAfterSec: ${retryAfterCaptured}`
  );

  // Test 17: Marketing frequency cap exceeded throws UnrecoverableError
  const recipientMktg = '+15556667777';
  await ensureOpenConversation(tenantA._id, numberA._id, recipientMktg);
  await outboundRateLimiterService.resetRateLimits(tenantA._id, numberA._id);
  const strictFreqOpts = {
    maxMarketingPerPeriod: 1,
    periodMarketingSec: 60,
    periodLabel: `TEST-PERIOD-${Date.now()}`,
  };

  // Send 1: consumes the 1 marketing token
  await processOutboundJob({
    id: `job_mktg_1_${Date.now()}`,
    attemptsMade: 0,
    data: {
      tenantId: tenantA._id.toString(),
      whatsappNumberId: numberA._id.toString(),
      to: recipientMktg,
      type: 'TEMPLATE',
      category: 'MARKETING',
      rateLimitOptions: strictFreqOpts,
      payload: {
        templateId: templateMarketingA._id.toString(),
        templateName: templateMarketingA.name,
        language: 'en_US',
        parameters: ['PROMO1'],
      },
    },
  } as any);

  // Send 2: exceeds marketing frequency cap -> UnrecoverableError
  let threwFreqCapUnrecoverable = false;
  try {
    await processOutboundJob({
      id: `job_mktg_2_${Date.now()}`,
      attemptsMade: 0,
      data: {
        tenantId: tenantA._id.toString(),
        whatsappNumberId: numberA._id.toString(),
        to: recipientMktg,
        type: 'TEMPLATE',
        category: 'MARKETING',
        rateLimitOptions: strictFreqOpts,
        payload: {
          templateId: templateMarketingA._id.toString(),
          templateName: templateMarketingA.name,
          language: 'en_US',
          parameters: ['PROMO2'],
        },
      },
    } as any);
  } catch (err: any) {
    threwFreqCapUnrecoverable =
      err instanceof UnrecoverableError && err.message.includes('FREQUENCY_CAP_EXCEEDED');
  }
  assert(
    threwFreqCapUnrecoverable,
    'Test 17: Marketing frequency cap exceeded: worker throws UnrecoverableError (not retried endlessly)'
  );

  // Test 18: UTILITY message to the same recipient is NOT blocked by marketing frequency cap
  const resultUtility18 = await processOutboundJob({
    id: `job_util_after_mktg_${Date.now()}`,
    attemptsMade: 0,
    data: {
      tenantId: tenantA._id.toString(),
      whatsappNumberId: numberA._id.toString(),
      to: recipientMktg,
      type: 'TEXT',
      category: 'UTILITY',
      payload: { text: 'Transactional update after marketing cap reached' },
    },
  } as any);
  assert(
    resultUtility18.success === true,
    'Test 18: Category awareness: UTILITY message passes freely even when marketing frequency cap is exhausted'
  );

  console.log('\n================================================================');
  console.log('PART 6: PROVIDER ERROR HANDLING & RETRY CLASSIFICATION');
  console.log('================================================================');

  // Test 19: Provider 5xx error is classified as RETRYABLE (standard Error thrown for BullMQ retry)
  const origSendText = whatsappCloudApiService.sendTextMessage;
  (whatsappCloudApiService as any).sendTextMessage = async () => {
    throw new WhatsAppCloudApiError('Meta Graph API 503 Service Unavailable', 503);
  };

  let threwRetryable503 = false;
  try {
    await processOutboundJob({
      id: `job_503_${Date.now()}`,
      attemptsMade: 0,
      data: {
        tenantId: tenantA._id.toString(),
        whatsappNumberId: numberA._id.toString(),
        to: recipient1,
        type: 'TEXT',
        payload: { text: 'Transient 503 test' },
      },
    } as any);
  } catch (err: any) {
    // Must NOT be UnrecoverableError
    threwRetryable503 = !(err instanceof UnrecoverableError) && err.statusCode === 503;
  }
  assert(
    threwRetryable503,
    'Test 19: Provider 503 error is classified as RETRYABLE (BullMQ backoff retry scheduled)'
  );

  // Test 20: Provider 400 error is classified as NON-RETRYABLE (UnrecoverableError)
  (whatsappCloudApiService as any).sendTextMessage = async () => {
    throw new WhatsAppCloudApiError('Meta Graph API 400 Bad Request: Invalid phone number format', 400);
  };

  let threwUnrecoverable400 = false;
  try {
    await processOutboundJob({
      id: `job_400_${Date.now()}`,
      attemptsMade: 0,
      data: {
        tenantId: tenantA._id.toString(),
        whatsappNumberId: numberA._id.toString(),
        to: recipient1,
        type: 'TEXT',
        payload: { text: 'Permanent 400 test' },
      },
    } as any);
  } catch (err: any) {
    threwUnrecoverable400 = err instanceof UnrecoverableError && err.message.includes('Provider rejected request');
  }
  assert(
    threwUnrecoverable400,
    'Test 20: Provider 400 client error is classified as NON-RETRYABLE (UnrecoverableError thrown)'
  );

  // Restore provider method
  whatsappCloudApiService.sendTextMessage = origSendText;

  console.log('\n================================================================');
  console.log('PART 7: IDEMPOTENCY, CRASH RECOVERY & SAFE RETRIES');
  console.log('================================================================');

  // Test 21: BullMQ Job Deduplication - Identical jobId is deduplicated
  const idempKey21 = `job_dedup_${Date.now()}`;
  const enq1 = await outboundQueueService.enqueueText({
    tenantId: tenantA._id.toString(),
    whatsappNumberId: numberA._id.toString(),
    to: recipient1,
    message: 'Deduplication test',
    idempotencyKey: idempKey21,
  });

  const enq2 = await outboundQueueService.enqueueText({
    tenantId: tenantA._id.toString(),
    whatsappNumberId: numberA._id.toString(),
    to: recipient1,
    message: 'Deduplication test duplicate',
    idempotencyKey: idempKey21,
  });
  assert(
    enq1.jobId === enq2.jobId,
    'Test 21: BullMQ Job Deduplication: Identical idempotencyKey produces identical deterministic jobId',
    `Job 1: ${enq1.jobId}, Job 2: ${enq2.jobId}`
  );

  // Test 22: Crash Recovery Simulation:
  // Initial run succeeds and saves to MongoDB.
  // Worker retry with same idempotencyKey returns existing result without calling provider again!
  whatsappCloudApiService.resetCallCount();
  const crashIdempKey = `crash_sim_${Date.now()}`;
  const initialJob: any = {
    id: `job_crash_${Date.now()}`,
    attemptsMade: 0,
    data: {
      tenantId: tenantA._id.toString(),
      whatsappNumberId: numberA._id.toString(),
      to: recipient1,
      type: 'TEXT',
      idempotencyKey: crashIdempKey,
      payload: { text: 'Crash recovery simulation test' },
    },
  };

  const initialResult = await processOutboundJob(initialJob);
  const providerCallCountAfterFirst = whatsappCloudApiService.getCallCount();

  // Simulated retry (attemptsMade = 1, same idempotencyKey)
  const retryJob: any = {
    ...initialJob,
    attemptsMade: 1,
  };
  const retryResult = await processOutboundJob(retryJob);
  const providerCallCountAfterRetry = whatsappCloudApiService.getCallCount();

  const totalCreatedMessages = await Message.countDocuments({
    tenantId: tenantA._id,
    idempotencyKey: crashIdempKey,
  });

  assert(
    initialResult.messageId === retryResult.messageId &&
      providerCallCountAfterRetry === providerCallCountAfterFirst &&
      totalCreatedMessages === 1,
    'Test 22: Crash Recovery: Worker retry returns existing message without dispatching duplicate to Meta',
    `Initial msgId: ${initialResult.messageId}, Retry msgId: ${retryResult.messageId}, DB messages: ${totalCreatedMessages}`
  );

  // Test 23: Concurrent jobs from multiple tenants process safely in parallel
  await outboundRateLimiterService.resetRateLimits(tenantA._id, numberA._id);
  await outboundRateLimiterService.resetRateLimits(tenantB._id, numberB._id);
  await ensureOpenConversation(tenantB._id, numberB._id, recipient1);

  const concurrentJobs = [
    processOutboundJob({
      id: `job_conc_A1_${Date.now()}`,
      attemptsMade: 0,
      data: {
        tenantId: tenantA._id.toString(),
        whatsappNumberId: numberA._id.toString(),
        to: recipient1,
        type: 'TEXT',
        idempotencyKey: `conc_A1_${Date.now()}`,
        payload: { text: 'Concurrent message A1' },
      },
    } as any),
    processOutboundJob({
      id: `job_conc_A2_${Date.now()}`,
      attemptsMade: 0,
      data: {
        tenantId: tenantA._id.toString(),
        whatsappNumberId: numberA._id.toString(),
        to: recipient2,
        type: 'TEXT',
        idempotencyKey: `conc_A2_${Date.now()}`,
        payload: { text: 'Concurrent message A2' },
      },
    } as any),
    processOutboundJob({
      id: `job_conc_B1_${Date.now()}`,
      attemptsMade: 0,
      data: {
        tenantId: tenantB._id.toString(),
        whatsappNumberId: numberB._id.toString(),
        to: recipient1,
        type: 'TEXT',
        idempotencyKey: `conc_B1_${Date.now()}`,
        payload: { text: 'Concurrent message B1' },
      },
    } as any),
  ];

  const concurrentResults = await Promise.all(concurrentJobs);
  const allSucceeded = concurrentResults.every((r) => r.success === true && !!r.messageId);
  assert(
    allSucceeded,
    'Test 23: Concurrent jobs across multiple tenants process safely in parallel'
  );

  // Test 24: Graceful shutdown of queue
  let queueClosedCleanly = false;
  try {
    await closeOutboundQueue();
    queueClosedCleanly = true;
  } catch {
    queueClosedCleanly = false;
  }
  assert(queueClosedCleanly, 'Test 24: BullMQ Outbound Queue gracefully closes without connection errors');

  console.log('\n================================================================');
  console.log(`TEST SUMMARY: ${passedTests} PASSED, ${failedTests} FAILED (TOTAL: ${passedTests + failedTests})`);
  console.log('================================================================\n');

  await mongoose.disconnect();
  await closeRedis();

  if (failedTests > 0) {
    process.exit(1);
  }
}

runTests().catch((err) => {
  console.error('Fatal test error:', err);
  process.exit(1);
});
