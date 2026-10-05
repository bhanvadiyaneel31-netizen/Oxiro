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
} from './src/models';
import { getRedisClient, closeRedis } from './src/config/redis';
import { outboundRateLimiterService } from './src/services/limiter/outboundRateLimiter.service';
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

async function ensureOpenConversation(
  tenantId: Types.ObjectId,
  whatsappNumberId: Types.ObjectId,
  phone: string
) {
  let contact = await Contact.findOne({ tenantId, phone });
  if (!contact) {
    contact = await Contact.create({
      tenantId,
      phone,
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
  console.log('Connected to MongoDB Atlas for Outbound Rate Limiting & Frequency Capping Tests\n');

  const redis = getRedisClient();

  // Resolve or create Tenant, WABA, WhatsAppNumbers for testing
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
  const phoneNumberId1 = '105579245240212';
  const phoneNumberId2 = '105579245240213';

  let account = await WhatsAppAccount.findOne({ tenantId: tenant._id });
  if (!account) {
    account = await WhatsAppAccount.create({
      tenantId: tenant._id,
      wabaId,
      name: 'Oxiro Main WABA',
      status: 'ACTIVE',
      accessToken: 'mock_system_access_token_12345',
    });
  }

  let number1 = await WhatsAppNumber.findOne({ tenantId: tenant._id, phoneNumberId: phoneNumberId1 });
  if (!number1) {
    number1 = await WhatsAppNumber.create({
      tenantId: tenant._id,
      whatsappAccountId: account._id,
      phoneNumberId: phoneNumberId1,
      displayPhoneNumber: '+15550234567',
      verifiedName: 'Oxiro Support 1',
      qualityRating: 'GREEN',
      status: 'ACTIVE',
    });
  }
  const whatsappNumberId1 = String(number1._id);

  let number2 = await WhatsAppNumber.findOne({ tenantId: tenant._id, phoneNumberId: phoneNumberId2 });
  if (!number2) {
    number2 = await WhatsAppNumber.create({
      tenantId: tenant._id,
      whatsappAccountId: account._id,
      phoneNumberId: phoneNumberId2,
      displayPhoneNumber: '+15550234568',
      verifiedName: 'Oxiro Support 2',
      qualityRating: 'GREEN',
      status: 'ACTIVE',
    });
  }
  const whatsappNumberId2 = String(number2._id);

  // Marketing and Utility templates
  let marketingTemplate = await Template.findOne({ tenantId: tenant._id, name: 'special_offer' });
  if (!marketingTemplate) {
    marketingTemplate = await Template.create({
      tenantId: tenant._id,
      whatsappAccountId: account._id,
      name: 'special_offer',
      category: 'MARKETING',
      language: 'en_US',
      status: 'APPROVED',
      variableCount: 2,
      components: [
        {
          type: 'BODY',
          text: 'Exclusive deal for {{1}}: {{2}} off today!',
        },
      ],
    });
  } else {
    marketingTemplate.variableCount = 2;
    marketingTemplate.status = 'APPROVED';
    await marketingTemplate.save();
  }

  let utilityTemplate = await Template.findOne({ tenantId: tenant._id, name: 'account_alert' });
  if (!utilityTemplate) {
    utilityTemplate = await Template.create({
      tenantId: tenant._id,
      whatsappAccountId: account._id,
      name: 'account_alert',
      category: 'UTILITY',
      language: 'en_US',
      status: 'APPROVED',
      variableCount: 2,
      components: [
        {
          type: 'BODY',
          text: 'Security alert for account {{1}}: {{2}}',
        },
      ],
    });
  } else {
    utilityTemplate.components = [
      {
        type: 'BODY',
        text: 'Security alert for account {{1}}: {{2}}',
      },
    ];
    utilityTemplate.status = 'APPROVED';
    await utilityTemplate.save();
  }

  console.log('================================================================');
  console.log('PART 1: PER-NUMBER ATOMIC RATE LIMITING TESTS');
  console.log('================================================================');

  const phoneRL1 = `1888${Date.now().toString().slice(-7)}`;
  await ensureOpenConversation(tenant._id, number1._id, phoneRL1);
  await ensureOpenConversation(tenant._id, number2._id, phoneRL1);
  await outboundRateLimiterService.resetRateLimits(tenant._id, number1._id);

  // Set tight limits for testing: 3 msgs per 2 seconds
  const tightNumberRateOpts = {
    maxPerNumber: 3,
    windowNumberSec: 2,
    maxPerTenant: 100,
    windowTenantSec: 2,
  };

  // 1. Below limit: 1st send -> ALLOWED
  const resN1 = await postApi('/api/whatsapp/send-text', {
    tenantId,
    whatsappNumberId: whatsappNumberId1,
    to: phoneRL1,
    message: 'Test send 1',
    rateLimitOptions: tightNumberRateOpts,
  });
  assert(resN1.status === 200 && resN1.data.success === true, 'Test 1: Below limit (1/3) -> ALLOWED');

  // 2. Below limit: 2nd send -> ALLOWED
  const resN2 = await postApi('/api/whatsapp/send-text', {
    tenantId,
    whatsappNumberId: whatsappNumberId1,
    to: phoneRL1,
    message: 'Test send 2',
    rateLimitOptions: tightNumberRateOpts,
  });
  assert(resN2.status === 200 && resN2.data.success === true, 'Test 2: Below limit (2/3) -> ALLOWED');

  // 3. Exactly at limit: 3rd send -> ALLOWED
  const resN3 = await postApi('/api/whatsapp/send-text', {
    tenantId,
    whatsappNumberId: whatsappNumberId1,
    to: phoneRL1,
    message: 'Test send 3',
    rateLimitOptions: tightNumberRateOpts,
  });
  assert(resN3.status === 200 && resN3.data.success === true, 'Test 3: At limit (3/3) -> ALLOWED');

  // 4. Exceeds limit: 4th send -> THROTTLED (HTTP 429, NUMBER_RATE_LIMIT_EXCEEDED)
  whatsappCloudApiService.resetCallCount();
  const resN4 = await postApi('/api/whatsapp/send-text', {
    tenantId,
    whatsappNumberId: whatsappNumberId1,
    to: phoneRL1,
    message: 'Test send 4 (exceeded)',
    rateLimitOptions: tightNumberRateOpts,
  });
  assert(
    resN4.status === 429 &&
    resN4.data.rule === 'NUMBER_RATE_LIMIT_EXCEEDED' &&
    whatsappCloudApiService.getCallCount() === 0,
    'Test 4: Exceeding limit (4/3) -> THROTTLED (HTTP 429, rule=NUMBER_RATE_LIMIT_EXCEEDED, 0 provider calls)'
  );

  // 5. Expiration reset: wait 2 seconds for window to clear
  await sleep(2100);
  const resN5 = await postApi('/api/whatsapp/send-text', {
    tenantId,
    whatsappNumberId: whatsappNumberId1,
    to: phoneRL1,
    message: 'Test send 5 after reset',
    rateLimitOptions: tightNumberRateOpts,
  });
  assert(
    resN5.status === 200 && resN5.data.success === true,
    'Test 5: Window expiration automatically resets counter -> ALLOWED'
  );

  // 6. Number isolation: Number 2 has independent counter
  const resNum2 = await postApi('/api/whatsapp/send-text', {
    tenantId,
    whatsappNumberId: whatsappNumberId2,
    to: phoneRL1,
    message: 'Test send on Number 2',
    rateLimitOptions: tightNumberRateOpts,
  });
  assert(
    resNum2.status === 200 && resNum2.data.success === true,
    'Test 6: Number 2 operates on an independent rate limit bucket'
  );

  console.log('\n================================================================');
  console.log('PART 2: PER-TENANT GLOBAL OUTBOUND RATE LIMITING');
  console.log('================================================================');

  await outboundRateLimiterService.resetRateLimits(tenant._id);
  const tightTenantRateOpts = {
    maxPerNumber: 10,
    windowNumberSec: 2,
    maxPerTenant: 3, // Tenant limited to 3 total
    windowTenantSec: 2,
  };

  const phoneRL2 = `1887${Date.now().toString().slice(-7)}`;
  await ensureOpenConversation(tenant._id, number1._id, phoneRL2);
  await ensureOpenConversation(tenant._id, number2._id, phoneRL2);

  // Send 3 across numbers
  await postApi('/api/whatsapp/send-text', {
    tenantId,
    whatsappNumberId: whatsappNumberId1,
    to: phoneRL2,
    message: 'Tenant msg 1',
    rateLimitOptions: tightTenantRateOpts,
  });
  await postApi('/api/whatsapp/send-text', {
    tenantId,
    whatsappNumberId: whatsappNumberId2,
    to: phoneRL2,
    message: 'Tenant msg 2',
    rateLimitOptions: tightTenantRateOpts,
  });
  await postApi('/api/whatsapp/send-text', {
    tenantId,
    whatsappNumberId: whatsappNumberId1,
    to: phoneRL2,
    message: 'Tenant msg 3',
    rateLimitOptions: tightTenantRateOpts,
  });

  // 4th message from tenant must be throttled by TENANT_RATE_LIMIT_EXCEEDED
  whatsappCloudApiService.resetCallCount();
  const resTenantExceeded = await postApi('/api/whatsapp/send-text', {
    tenantId,
    whatsappNumberId: whatsappNumberId2,
    to: phoneRL2,
    message: 'Tenant msg 4 (exceeded)',
    rateLimitOptions: tightTenantRateOpts,
  });
  assert(
    resTenantExceeded.status === 429 &&
    resTenantExceeded.data.rule === 'TENANT_RATE_LIMIT_EXCEEDED' &&
    whatsappCloudApiService.getCallCount() === 0,
    'Test 7: Tenant global limit exceeded -> THROTTLED (rule=TENANT_RATE_LIMIT_EXCEEDED, 0 provider calls)'
  );

  console.log('\n================================================================');
  console.log('PART 3: ATOMIC CONCURRENCY & RACE-CONDITION PROTECTION');
  console.log('================================================================');

  await outboundRateLimiterService.resetRateLimits(tenant._id, number1._id);
  const concurrentLimitOpts = {
    maxPerNumber: 5,
    windowNumberSec: 3,
    maxPerTenant: 100,
    windowTenantSec: 3,
  };

  // Launch 10 concurrent sends simultaneously with Promise.all
  const concurrentPromises = Array.from({ length: 10 }).map((_, idx) =>
    postApi('/api/whatsapp/send-text', {
      tenantId,
      whatsappNumberId: whatsappNumberId1,
      to: phoneRL1,
      message: `Concurrent batch msg ${idx + 1}`,
      rateLimitOptions: concurrentLimitOpts,
    })
  );

  const concurrentResults = await Promise.all(concurrentPromises);
  const allowedCount = concurrentResults.filter((r) => r.status === 200).length;
  const throttledCount = concurrentResults.filter((r) => r.status === 429).length;

  assert(
    allowedCount === 5 && throttledCount === 5,
    `Test 8: 10 concurrent requests with limit 5 -> Exactly 5 allowed, exactly 5 throttled (Atomic Redis Lua script prevents race conditions)`
  );

  console.log('\n================================================================');
  console.log('PART 4: CROSS-TENANT SECURITY & RATE BUCKET ISOLATION');
  console.log('================================================================');

  // Create isolated Tenant B
  const tenantB = await Tenant.create({
    name: 'Competitor B Tenant',
    slug: `comp-rl-${Date.now()}`,
    plan: 'PRO',
    status: 'ACTIVE',
  });

  const accountB = await WhatsAppAccount.create({
    tenantId: tenantB._id,
    wabaId: '209988776655443',
    name: 'Tenant B WABA',
    status: 'ACTIVE',
    accessToken: 'mock_system_access_token_tenantB',
  });

  const numberB = await WhatsAppNumber.create({
    tenantId: tenantB._id,
    whatsappAccountId: accountB._id,
    phoneNumberId: `999${Date.now().toString().slice(-7)}`,
    displayPhoneNumber: '+15559998888',
    status: 'ACTIVE',
  });

  await ensureOpenConversation(tenantB._id, numberB._id, phoneRL1);

  // Tenant A is currently at limit, but Tenant B sending to the same or different recipient must succeed
  const resTenantB = await postApi('/api/whatsapp/send-text', {
    tenantId: String(tenantB._id),
    whatsappNumberId: String(numberB._id),
    to: phoneRL1,
    message: 'Tenant B independent message',
    rateLimitOptions: { maxPerTenant: 10, maxPerNumber: 10 },
  });
  assert(
    resTenantB.status === 200 && resTenantB.data.success === true,
    'Test 9: Tenant B rate limit bucket is strictly isolated from Tenant A'
  );

  // Cross-tenant attempt: Tenant B attempts to use Tenant A's whatsappNumberId -> REJECTED
  const resCrossNumber = await postApi('/api/whatsapp/send-text', {
    tenantId: String(tenantB._id),
    whatsappNumberId: whatsappNumberId1,
    to: phoneRL1,
    message: 'Cross-tenant probe',
  });
  assert(
    resCrossNumber.status === 400 && resCrossNumber.data.success === false,
    'Test 10: Server rejects cross-tenant use of whatsappNumberId'
  );

  console.log('\n================================================================');
  console.log('PART 5: IDEMPOTENCY & SAFE RETRIES');
  console.log('================================================================');

  await outboundRateLimiterService.resetRateLimits(tenant._id, number1._id);
  const idempOpts = {
    maxPerNumber: 2,
    windowNumberSec: 5,
    maxPerTenant: 100,
    windowTenantSec: 5,
  };

  const idempKey1 = `job-retry-${Date.now()}`;

  // Send 1 with idempotencyKey
  const resIdemp1 = await postApi('/api/whatsapp/send-text', {
    tenantId,
    whatsappNumberId: whatsappNumberId1,
    to: phoneRL1,
    message: 'Idempotent msg 1',
    idempotencyKey: idempKey1,
    rateLimitOptions: idempOpts,
  });
  assert(resIdemp1.status === 200, 'Test 11a: Initial send with idempotencyKey -> ALLOWED');

  // Retry exact same send with same idempotencyKey
  const resIdempRetry = await postApi('/api/whatsapp/send-text', {
    tenantId,
    whatsappNumberId: whatsappNumberId1,
    to: phoneRL1,
    message: 'Idempotent msg 1 retry',
    idempotencyKey: idempKey1,
    rateLimitOptions: idempOpts,
  });
  assert(
    resIdempRetry.status === 200,
    'Test 11b: Retry with same idempotencyKey does NOT double-increment bucket -> ALLOWED'
  );

  // Send distinct 2nd message (consumes remaining bucket of 2)
  const resIdemp2 = await postApi('/api/whatsapp/send-text', {
    tenantId,
    whatsappNumberId: whatsappNumberId1,
    to: phoneRL1,
    message: 'Idempotent msg 2',
    idempotencyKey: `job-other-${Date.now()}`,
    rateLimitOptions: idempOpts,
  });
  assert(resIdemp2.status === 200, 'Test 11c: 2nd distinct send consumes remaining token -> ALLOWED');

  // 3rd distinct send exceeds limit of 2 -> THROTTLED
  const resIdemp3 = await postApi('/api/whatsapp/send-text', {
    tenantId,
    whatsappNumberId: whatsappNumberId1,
    to: phoneRL1,
    message: 'Idempotent msg 3',
    idempotencyKey: `job-third-${Date.now()}`,
    rateLimitOptions: idempOpts,
  });
  assert(resIdemp3.status === 429, 'Test 11d: 3rd distinct send is THROTTLED');

  // Retrying the first job-retry-xxx STILL passes because it was already counted
  const resIdempRetryPass = await postApi('/api/whatsapp/send-text', {
    tenantId,
    whatsappNumberId: whatsappNumberId1,
    to: phoneRL1,
    message: 'Idempotent msg 1 retry while throttled',
    idempotencyKey: idempKey1,
    rateLimitOptions: idempOpts,
  });
  assert(
    resIdempRetryPass.status === 200,
    'Test 11e: Retry of already-counted job passes even when bucket is full'
  );

  console.log('\n================================================================');
  console.log('PART 6: RECIPIENT MARKETING FREQUENCY CAPPING & CATEGORY AWARENESS');
  console.log('================================================================');

  const phoneFreq1 = `1886${Date.now().toString().slice(-7)}`;
  const phoneFreq2 = `1885${Date.now().toString().slice(-7)}`;
  await outboundRateLimiterService.resetRateLimits(tenant._id);

  const freqCapOpts = {
    maxPerNumber: 100,
    windowNumberSec: 5,
    maxPerTenant: 100,
    windowTenantSec: 5,
    maxMarketingPerPeriod: 2, // Maximum 2 marketing messages per period
    periodMarketingSec: 10,
    periodLabel: '10s',
  };

  // 1. Marketing Template Send 1 to Contact 1 -> ALLOWED
  const resM1 = await postApi('/api/whatsapp/send-template', {
    tenantId,
    whatsappNumberId: whatsappNumberId1,
    to: phoneFreq1,
    templateName: 'special_offer',
    language: 'en_US',
    parameters: ['Neel', '20%'],
    rateLimitOptions: freqCapOpts,
  });
  assert(resM1.status === 200, 'Test 12: Marketing template send 1/2 -> ALLOWED');

  // 2. Marketing Template Send 2 to Contact 1 -> ALLOWED
  const resM2 = await postApi('/api/whatsapp/send-template', {
    tenantId,
    whatsappNumberId: whatsappNumberId1,
    to: phoneFreq1,
    templateName: 'special_offer',
    language: 'en_US',
    parameters: ['Neel', '30%'],
    rateLimitOptions: freqCapOpts,
  });
  assert(resM2.status === 200, 'Test 13: Marketing template send 2/2 -> ALLOWED');

  // 3. Marketing Template Send 3 to Contact 1 -> BLOCKED with FREQUENCY_CAP_EXCEEDED
  whatsappCloudApiService.resetCallCount();
  const resM3 = await postApi('/api/whatsapp/send-template', {
    tenantId,
    whatsappNumberId: whatsappNumberId1,
    to: phoneFreq1,
    templateName: 'special_offer',
    language: 'en_US',
    parameters: ['Neel', '50%'],
    rateLimitOptions: freqCapOpts,
  });
  assert(
    resM3.status === 429 &&
    resM3.data.rule === 'FREQUENCY_CAP_EXCEEDED' &&
    whatsappCloudApiService.getCallCount() === 0,
    'Test 14: Marketing send 3/2 -> BLOCKED with FREQUENCY_CAP_EXCEEDED (0 provider calls)'
  );

  // 4. Category Awareness: UTILITY template to the same Contact 1 is NOT blocked
  const resUtil = await postApi('/api/whatsapp/send-template', {
    tenantId,
    whatsappNumberId: whatsappNumberId1,
    to: phoneFreq1,
    templateName: 'account_alert',
    language: 'en_US',
    parameters: ['ACC-123', 'Password changed'],
    rateLimitOptions: freqCapOpts,
  });
  assert(
    resUtil.status === 200 && resUtil.data.success === true,
    'Test 15: UTILITY message to the same recipient is ALLOWED (Marketing frequency cap does not block utility)',
    resUtil
  );

  // 5. Contact Independence: Marketing template to Contact 2 -> ALLOWED
  const resMContact2 = await postApi('/api/whatsapp/send-template', {
    tenantId,
    whatsappNumberId: whatsappNumberId1,
    to: phoneFreq2,
    templateName: 'special_offer',
    language: 'en_US',
    parameters: ['Alice', '20%'],
    rateLimitOptions: freqCapOpts,
  });
  assert(
    resMContact2.status === 200 && resMContact2.data.success === true,
    'Test 16: Marketing frequency cap is recipient-scoped (Contact 2 has independent cap)'
  );

  console.log('\n================================================================');
  console.log('PART 7: FAIL-CLOSED RESILIENCE & PROVIDER-PREVENTION VERIFICATION');
  console.log('================================================================');

  // Direct service evaluation simulating Redis failure
  const failClosedResult = await outboundRateLimiterService.checkAndConsumeRateLimit({
    tenantId: 'invalid-non-existent-tenant-for-fail-closed',
    whatsappNumberId: 'invalid-number',
    rateLimitOptions: {
      maxPerNumber: -1, // causes invalid state in Redis command
    },
  });
  assert(
    failClosedResult.allowed === false,
    'Test 17: Malformed or unconfirmable rate limit state FAILS CLOSED (allowed = false)'
  );

  // Verify side effects: exactly 0 Message records were created for phoneFreq1 on blocked marketing send
  const blockedMessageDocs = await Message.countDocuments({
    tenantId: tenant._id,
    'content.parameters': '50%',
  });
  assert(
    blockedMessageDocs === 0,
    'Test 18: Throttled / frequency-capped messages create exactly 0 Message records in MongoDB'
  );

  console.log('\n================================================================');
  console.log('PART 8: SECURITY AUDIT & REDIS KEY DESIGN VERIFICATION');
  console.log('================================================================');

  const numberKeySample = outboundRateLimiterService.getNumberRateKey(tenantId, whatsappNumberId1);
  const tenantKeySample = outboundRateLimiterService.getTenantRateKey(tenantId);
  const freqKeySample = outboundRateLimiterService.getFrequencyKey(tenantId, 'contact123', '7d');
  const idempKeySample = outboundRateLimiterService.getIdempotencyKey(tenantId, 'job123');

  assert(
    numberKeySample.startsWith(`tenant:${tenantId}:rate:number:`) &&
    tenantKeySample === `tenant:${tenantId}:rate:outbound` &&
    freqKeySample === `tenant:${tenantId}:frequency:contact123:marketing:7d` &&
    idempKeySample === `tenant:${tenantId}:idemp:job123`,
    'Test 19: All Redis keys follow predictable, strictly tenant-scoped architecture'
  );

  assert(
    !numberKeySample.includes('mock_system_access_token') &&
    !tenantKeySample.includes('Bearer') &&
    !freqKeySample.includes('token'),
    'Test 20: Redis keys never expose access tokens or authorization credentials'
  );

  // Cleanup Tenant B
  await WhatsAppNumber.deleteMany({ tenantId: tenantB._id });
  await WhatsAppAccount.deleteMany({ tenantId: tenantB._id });
  await Tenant.findByIdAndDelete(tenantB._id);

  console.log('\n================================================================');
  console.log(`TEST SUMMARY: ${passedTests} PASSED, ${failedTests} FAILED (TOTAL: ${passedTests + failedTests})`);
  console.log('================================================================');

  await mongoose.disconnect();
  await closeRedis();
  process.exit(failedTests > 0 ? 1 : 0);
}

run().catch((err) => {
  console.error('Fatal error during test run:', err);
  process.exit(1);
});
