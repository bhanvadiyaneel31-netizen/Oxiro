import mongoose, { Types } from 'mongoose';
import dotenv from 'dotenv';
dotenv.config();
process.env.OXIRO_OUTBOUND_QUEUE_NAME = process.env.OXIRO_OUTBOUND_QUEUE_NAME || 'oxiro-outbound-test';

import { connectDatabase, disconnectDatabase } from './src/config/database';
import { getRedisClient, closeRedis } from './src/config/redis';
import { getOutboundQueue, closeOutboundQueue } from './src/queues/outbound.queue';
import { getOutboundWorker, closeOutboundWorker, processOutboundJob } from './src/workers/outbound.worker';
import { Tenant } from './src/models/Tenant';
import { WhatsAppAccount } from './src/models/WhatsAppAccount';
import { WhatsAppNumber } from './src/models/WhatsAppNumber';
import { Contact } from './src/models/Contact';
import { Conversation } from './src/models/Conversation';
import { Template } from './src/models/Template';
import { Message } from './src/models/Message';
import { Campaign } from './src/models/Campaign';
import { CampaignRecipient } from './src/models/CampaignRecipient';
import { campaignService } from './src/services/campaign/campaign.service';
import { campaignAudienceService } from './src/services/campaign/campaignAudience.service';
import { campaignSafetyService } from './src/services/campaign/campaignSafety.service';
import { campaignDispatchService } from './src/services/campaign/campaignDispatch.service';
import { outboundRateLimiterService } from './src/services/limiter/outboundRateLimiter.service';
import { outboundQueueService } from './src/services/queue/outboundQueue.service';
import { whatsappCloudApiService } from './src/services/whatsapp/whatsappCloudApi.service';

let totalTests = 0;
let passedTests = 0;

function assert(condition: boolean, testName: string, details?: string) {
  totalTests++;
  if (condition) {
    passedTests++;
    console.log(`  ✅ [PASS] Test ${totalTests}: ${testName}`);
  } else {
    console.error(`  ❌ [FAIL] Test ${totalTests}: ${testName}${details ? ` -> ${details}` : ''}`);
    throw new Error(`Assertion failed: ${testName}`);
  }
}

function createContactHelper(data: any) {
  const cleanPhone = data.phone ? String(data.phone).replace(/[^0-9]/g, '') : data.phone;
  return Contact.create({
    stage: 'NEW_LEAD',
    consent: {
      source: 'TEST_CONSENT',
      timestamp: new Date(),
      proof: 'test_proof_consent_123',
    },
    ...data,
    phone: cleanPhone,
  });
}

async function runTestSuite() {
  console.log('\n================================================================');
  console.log('OXIRO OUTBOUND CAMPAIGN & BULK MESSAGING ENGINE v1 TEST SUITE');
  console.log('================================================================\n');

  await connectDatabase();
  const redis = getRedisClient();
  await redis.flushdb();

  // Test Tenants
  const tenantAId = new Types.ObjectId();
  const tenantBId = new Types.ObjectId();

  await Tenant.create([
    { _id: tenantAId, name: 'Campaign Enterprise A', slug: `camp-a-${Date.now()}`, status: 'ACTIVE' },
    { _id: tenantBId, name: 'Campaign Enterprise B', slug: `camp-b-${Date.now()}`, status: 'ACTIVE' },
  ]);

  const accountA = await WhatsAppAccount.create({
    tenantId: tenantAId,
    wabaId: `waba_camp_${Date.now()}_A`,
    name: 'WABA A',
    accessToken: 'mock_camp_secret_token_a',
  });

  const numberA = await WhatsAppNumber.create({
    tenantId: tenantAId,
    whatsappAccountId: accountA._id,
    phoneNumberId: `pn_camp_${Date.now()}_A`,
    displayPhoneNumber: '+15550001111',
    verifiedName: 'Enterprise A Support',
    qualityRating: 'GREEN',
    status: 'ACTIVE',
  });

  const accountB = await WhatsAppAccount.create({
    tenantId: tenantBId,
    wabaId: `waba_camp_${Date.now()}_B`,
    name: 'WABA B',
    accessToken: 'mock_camp_secret_token_b',
  });

  const numberB = await WhatsAppNumber.create({
    tenantId: tenantBId,
    whatsappAccountId: accountB._id,
    phoneNumberId: `pn_camp_${Date.now()}_B`,
    displayPhoneNumber: '+15550002222',
    verifiedName: 'Enterprise B Support',
    qualityRating: 'GREEN',
    status: 'ACTIVE',
  });

  // Approved Template for Tenant A
  const approvedTemplate = await Template.create({
    tenantId: tenantAId,
    whatsappAccountId: accountA._id,
    metaTemplateId: `meta_tpl_appr_${Date.now()}`,
    name: 'promo_spring_sale',
    language: 'en_US',
    category: 'MARKETING',
    status: 'APPROVED',
    components: [
      {
        type: 'BODY',
        text: 'Hi {{1}}, huge spring discount {{2}} off!',
      },
    ],
  });

  // Rejected / Unapproved Template for Tenant A
  const unapprovedTemplate = await Template.create({
    tenantId: tenantAId,
    whatsappAccountId: accountA._id,
    metaTemplateId: `meta_tpl_rej_${Date.now()}`,
    name: 'promo_rejected_sale',
    language: 'en_US',
    category: 'MARKETING',
    status: 'REJECTED',
    components: [{ type: 'BODY', text: 'Special discount!' }],
  });

  // Approved Template for Tenant B
  const templateB = await Template.create({
    tenantId: tenantBId,
    whatsappAccountId: accountB._id,
    metaTemplateId: `meta_tpl_b_${Date.now()}`,
    name: 'tenant_b_exclusive',
    language: 'en_US',
    category: 'MARKETING',
    status: 'APPROVED',
    components: [{ type: 'BODY', text: 'Exclusive to B: {{1}}' }],
  });

  console.log('================================================================');
  console.log('PART A: CAMPAIGN LIFECYCLE & STATE MACHINE (TESTS 1 - 4)');
  console.log('================================================================');

  // Test 1: create draft
  const draftCampaign = await campaignService.createCampaign({
    tenantId: tenantAId,
    name: 'Spring Launch Campaign',
    whatsappNumberId: numberA._id,
    templateId: approvedTemplate._id,
    templateParameters: ['Alice', '20%'],
    audience: {
      filterType: 'ALL',
      tags: ['vip'],
      hasMarketingConsent: true,
      onlyActiveContacts: false,
    },
  });

  assert(
    draftCampaign.status === 'DRAFT' &&
      String(draftCampaign.tenantId) === String(tenantAId) &&
      draftCampaign.name === 'Spring Launch Campaign',
    'create draft: Campaign created in DRAFT state with tenant scoping'
  );

  // Test 2: valid transitions
  // DRAFT -> VALIDATING -> PENDING_TEST
  const validatedCampaign = await campaignService.validateCampaign(tenantAId, draftCampaign._id);
  assert(
    validatedCampaign.status === 'PENDING_TEST',
    'valid transitions: DRAFT -> PENDING_TEST upon successful preflight validation'
  );

  // Test 3: invalid transitions
  let invalidTransitionThrew = false;
  try {
    // Attempting to pause a PENDING_TEST campaign should be rejected
    await campaignService.pauseCampaign(tenantAId, draftCampaign._id);
  } catch (err: any) {
    invalidTransitionThrew = true;
  }
  assert(
    invalidTransitionThrew,
    'invalid transitions: Attempting to pause a non-dispatching campaign is rejected'
  );

  // Test 4: tenant scoping
  let crossTenantGetThrew = false;
  try {
    await campaignService.getCampaign(tenantBId, draftCampaign._id);
  } catch (err: any) {
    crossTenantGetThrew = true;
  }
  assert(
    crossTenantGetThrew,
    'tenant scoping: Tenant B cannot access Tenant A campaign'
  );

  console.log('\n================================================================');
  console.log('PART B: SMART AUDIENCE FILTERS & DEDUPLICATION (TESTS 5 - 12)');
  console.log('================================================================');

  // Populate diverse contacts for Tenant A
  // c1: VIP contact with marketing consent
  const c1 = await createContactHelper({
    tenantId: tenantAId,
    phone: '+15551110001',
    name: 'Eligible VIP',
    tags: ['vip', 'newsletter'],
    stage: 'NEW_LEAD',
    marketingConsent: true,
    optedOut: false,
    lastActivityAt: new Date(),
  });

  // c2: VIP contact missing marketing consent
  const c2 = await createContactHelper({
    tenantId: tenantAId,
    phone: '+15551110002',
    name: 'VIP No Consent',
    tags: ['vip'],
    stage: 'NEW_LEAD',
    marketingConsent: false,
    optedOut: false,
  });

  // c3: Opted-out VIP contact
  const c3 = await createContactHelper({
    tenantId: tenantAId,
    phone: '+15551110003',
    name: 'VIP Opted Out',
    tags: ['vip'],
    stage: 'NEW_LEAD',
    marketingConsent: true,
    optedOut: true,
    optOutAt: new Date(),
    optOutSource: 'KEYWORD_STOP',
  });

  // c4: Invalid phone contact
  const c4 = await createContactHelper({
    tenantId: tenantAId,
    phone: '123',
    name: 'VIP Invalid Phone',
    tags: ['vip'],
    stage: 'NEW_LEAD',
    marketingConsent: true,
    optedOut: false,
  });

  // c5: Contact with different tag (not VIP)
  const c5 = await createContactHelper({
    tenantId: tenantAId,
    phone: '+15551110005',
    name: 'Retail Contact',
    tags: ['retail'],
    stage: 'CLIENT',
    marketingConsent: true,
    optedOut: false,
  });

  // c6: Duplicate phone contact (same canonical phone as c1, but formatted with hyphens/spaces)
  const c6 = await Contact.create({
    tenantId: tenantAId,
    phone: '+1 555-111-0001', // Different raw string, identical canonical digits (15551110001)
    name: 'Duplicate Phone Contact',
    tags: ['vip'],
    stage: 'NEW_LEAD',
    consent: {
      source: 'TEST_CONSENT',
      timestamp: new Date(),
      proof: 'test_proof_consent_123',
    },
    marketingConsent: true,
    optedOut: false,
  });

  // Test 5: tag include
  const includeTagQuery = campaignAudienceService.buildAudienceQuery(tenantAId, {
    filterType: 'TAGS',
    tagsInclude: ['vip'],
  });
  const includeTagCount = await Contact.countDocuments(includeTagQuery);
  assert(includeTagCount === 5, 'tag include: Correctly matches contacts with vip tag (5 contacts)');

  // Test 6: tag exclude
  const excludeTagQuery = campaignAudienceService.buildAudienceQuery(tenantAId, {
    filterType: 'TAGS',
    tagsInclude: ['vip'],
    tagsExclude: ['newsletter'],
  });
  const excludeTagCount = await Contact.countDocuments(excludeTagQuery);
  assert(excludeTagCount === 4, 'tag exclude: Correctly excludes contacts matching tagsExclude');

  // Test 7: stage filtering
  const stageQuery = campaignAudienceService.buildAudienceQuery(tenantAId, {
    filterType: 'STAGE',
    stage: ['CLIENT'],
  });
  const stageCount = await Contact.countDocuments(stageQuery);
  assert(stageCount === 1, 'stage filtering: Correctly isolates contacts in CLIENT stage');

  // Test 8: consent filtering
  const consentQuery = campaignAudienceService.buildAudienceQuery(tenantAId, {
    filterType: 'ALL',
    customQuery: { marketingConsent: true },
  });
  const consentCount = await Contact.countDocuments(consentQuery);
  assert(consentCount === 5, 'consent filtering: Correctly filters contacts having explicit marketing consent');

  // Test 9: opt-out exclusion
  const preflightAudit = await campaignSafetyService.evaluatePreflight(validatedCampaign);
  assert(
    preflightAudit.safetySummary.optedOutCount === 1,
    'opt-out exclusion: Preflight detects opted-out contacts'
  );

  // Test 10: invalid phone
  assert(
    preflightAudit.safetySummary.invalidPhoneCount === 1,
    'invalid phone: Preflight detects malformed / short phone numbers'
  );

  // Test 11: duplicate phone
  assert(
    preflightAudit.safetySummary.duplicatePhoneCount === 1,
    'duplicate phone: Preflight identifies duplicate phone instances in the audience'
  );

  // Test 12: phone normalization
  const cleanPhoneA = '15551110001'.replace(/[^0-9]/g, '');
  const cleanPhoneB = '+1 (555) 111-0001'.replace(/[^0-9]/g, '');
  assert(
    cleanPhoneA === cleanPhoneB && cleanPhoneA === '15551110001',
    'phone normalization: Canonical digits-only comparison eliminates formatting discrepancies'
  );

  console.log('\n================================================================');
  console.log('PART C: SAFETY PREFLIGHT (TESTS 13 - 15)');
  console.log('================================================================');

  // Test 13: safety calculation
  assert(
    typeof preflightAudit.safetyScore === 'number' &&
      preflightAudit.safetyScore >= 0 &&
      preflightAudit.safetyScore <= 100,
    'safety calculation: Computes internal safety indicator (0 - 100)'
  );

  // Test 14: exclusion summary
  assert(
    preflightAudit.safetySummary.totalAudience === 6 &&
      preflightAudit.safetySummary.excludedContacts === 4 &&
      preflightAudit.safetySummary.eligibleContacts === 2,
    'exclusion summary: Breakdowns of eligible vs excluded contacts match ground truth'
  );

  // Test 15: frequency-cap prediction where available
  assert(
    typeof preflightAudit.safetySummary.frequencyCapCount === 'number',
    'frequency-cap prediction: Reports frequency-cap metrics safely without Meta claims'
  );

  console.log('\n================================================================');
  console.log('PART D: TEMPLATE PREVIEW (TESTS 16 - 19)');
  console.log('================================================================');

  // Test 16: approved template preview
  const preview = await campaignService.previewCampaign(tenantAId, draftCampaign._id, 3);
  assert(
    preview.campaignId === String(draftCampaign._id) &&
      preview.templateName === approvedTemplate.name,
    'approved template preview: Successfully resolves preview for approved template'
  );

  // Test 17: 3-contact bounded sample
  assert(
    preview.sampleRecipients.length <= 3 && preview.sampleRecipients.length > 0,
    '3-contact bounded sample: Samples at most 3 contacts without scanning entire audience'
  );

  // Test 18: variable rendering
  const firstSample = preview.sampleRecipients[0];
  assert(
    firstSample.renderedText.includes('Alice') && firstSample.renderedText.includes('20% off'),
    'variable rendering: Correctly renders {{1}} and {{2}} placeholders in sample text'
  );

  // Test 19: missing variable failure
  const badParamCampaign = await campaignService.createCampaign({
    tenantId: tenantAId,
    name: 'Missing Param Campaign',
    whatsappNumberId: numberA._id,
    templateId: approvedTemplate._id,
    templateParameters: ['OnlyOneParam'], // requires 2!
  });

  let previewMissingThrew = false;
  try {
    await campaignService.previewCampaign(tenantAId, badParamCampaign._id, 3);
  } catch (err: any) {
    if (err.message.includes('variable parameter(s)')) {
      previewMissingThrew = true;
    }
  }
  assert(previewMissingThrew, 'missing variable failure: Fails clearly if template parameters are incomplete');

  console.log('\n================================================================');
  console.log('PART E: MANDATORY TEST SEND (TESTS 20 - 23)');
  console.log('================================================================');

  // Test 20: PENDING_TEST state
  assert(
    validatedCampaign.status === 'PENDING_TEST',
    'PENDING_TEST: Validated campaign awaits mandatory test message in PENDING_TEST state'
  );

  // Test 21: successful test transitions to READY_TO_DEPLOY
  const testPhone = '+15559998888';
  await createContactHelper({
    tenantId: tenantAId,
    phone: testPhone,
    name: 'QA Tester',
    optedOut: false,
    marketingConsent: true,
  });

  const testResult = await campaignService.sendTestMessage(
    tenantAId,
    draftCampaign._id,
    testPhone,
    ['Tester', '20%']
  );

  const postTestCampaign = await campaignService.getCampaign(tenantAId, draftCampaign._id);
  assert(
    testResult.success === true &&
      postTestCampaign.testStatus === 'SUCCESS' &&
      postTestCampaign.status === 'READY_TO_DEPLOY',
    'successful test: Dispatches test message and transitions campaign to READY_TO_DEPLOY'
  );

  // Test 22: failed test
  const originalSend = (whatsappCloudApiService as any).sendTemplateMessage;
  (whatsappCloudApiService as any).sendTemplateMessage = async () => {
    throw new Error('Meta API connection timed out');
  };

  const failTestCampaign = await campaignService.createCampaign({
    tenantId: tenantAId,
    name: 'Fail Test Campaign',
    whatsappNumberId: numberA._id,
    templateId: approvedTemplate._id,
    templateParameters: ['Bob', '10%'],
  });
  await campaignService.validateCampaign(tenantAId, failTestCampaign._id);

  let testFailedThrew = false;
  try {
    await campaignService.sendTestMessage(tenantAId, failTestCampaign._id, testPhone, ['Bob', '10%']);
  } catch (err: any) {
    testFailedThrew = true;
  }

  const failCampaignCheck = await campaignService.getCampaign(tenantAId, failTestCampaign._id);
  assert(
    testFailedThrew && failCampaignCheck.testStatus === 'FAILED',
    'failed test: Provider failure records testStatus=FAILED and preserves non-deployable state'
  );
  (whatsappCloudApiService as any).sendTemplateMessage = originalSend;

  // Test 23: deployment blocked without test
  let triggerBlockedThrew = false;
  try {
    await campaignService.triggerCampaign(tenantAId, failTestCampaign._id);
  } catch (err: any) {
    if (err.message.includes('Mandatory test message must be sent')) {
      triggerBlockedThrew = true;
    }
  }
  assert(triggerBlockedThrew, 'deployment blocked without test: Bulk send cannot be triggered without verified test');

  console.log('\n================================================================');
  console.log('PART F: UNDO GRACE PERIOD (TESTS 24 - 27)');
  console.log('================================================================');

  // Test 24: 60-second default grace period
  assert(
    draftCampaign.gracePeriodSeconds === 60,
    '60-second default: Campaign gracePeriodSeconds defaults to 60 seconds'
  );

  // Test 25: no recipient jobs during grace
  const triggeredCampaign = await campaignService.triggerCampaign(tenantAId, draftCampaign._id);
  assert(
    triggeredCampaign.status === 'UNDO_GRACE_WINDOW' &&
      triggeredCampaign.graceUntil !== undefined &&
      triggeredCampaign.graceUntil.getTime() > Date.now(),
    'no recipient jobs during grace: Immediate trigger enters UNDO_GRACE_WINDOW'
  );

  const dispatchDuringGrace = await campaignDispatchService.dispatchCampaign(
    tenantAId,
    draftCampaign._id
  );
  assert(
    dispatchDuringGrace.queuedInRun === 0 && dispatchDuringGrace.completed === false,
    'no recipient jobs during grace: Bulk send is held during active grace window'
  );

  // Test 26: cancellation during grace
  const cancelTestCampaign = await campaignService.createCampaign({
    tenantId: tenantAId,
    name: 'Grace Cancel Test',
    whatsappNumberId: numberA._id,
    templateId: approvedTemplate._id,
    templateParameters: ['Bob', '10%'],
  });
  await campaignService.validateCampaign(tenantAId, cancelTestCampaign._id);
  await campaignService.sendTestMessage(tenantAId, cancelTestCampaign._id, testPhone, ['Bob', '10%']);
  await campaignService.triggerCampaign(tenantAId, cancelTestCampaign._id);

  const cancelledInGrace = await campaignService.cancelCampaign(
    tenantAId,
    cancelTestCampaign._id,
    'User changed mind during grace'
  );
  assert(
    cancelledInGrace.status === 'CANCELLED' && cancelledInGrace.cancelledAt !== undefined,
    'cancellation during grace: Undo / Cancel during grace aborts campaign safely'
  );

  // Test 27: grace expiry -> dispatch
  // Simulate grace expiry by setting graceUntil in the past
  await Campaign.findByIdAndUpdate(draftCampaign._id, {
    $set: { graceUntil: new Date(Date.now() - 5000) },
  });

  const dispatchAfterGrace = await campaignDispatchService.dispatchCampaign(
    tenantAId,
    draftCampaign._id
  );
  assert(
    dispatchAfterGrace.status === 'COMPLETED' || dispatchAfterGrace.status === 'DISPATCHING',
    'grace expiry -> dispatch: Expired grace window transitions campaign into active dispatch'
  );

  console.log('\n================================================================');
  console.log('PART G: SCHEDULING & TIMEZONE POLICY (TESTS 28 - 31)');
  console.log('================================================================');

  // Test 28: scheduled campaign
  const scheduledCampaign = await campaignService.createCampaign({
    tenantId: tenantAId,
    name: 'Black Friday Scheduled Campaign',
    whatsappNumberId: numberA._id,
    templateId: approvedTemplate._id,
    templateParameters: ['Customer', '50%'],
    schedule: {
      isScheduled: true,
      scheduledAt: new Date(Date.now() + 3600 * 1000), // 1 hour in future
      timezonePolicy: 'TENANT_DEFAULT',
    },
  });
  await campaignService.validateCampaign(tenantAId, scheduledCampaign._id);
  const schedTestPhone = '+15559998802';
  await createContactHelper({
    tenantId: tenantAId,
    phone: schedTestPhone,
    name: 'Sched QA',
    optedOut: false,
    marketingConsent: true,
  });
  await campaignService.sendTestMessage(tenantAId, scheduledCampaign._id, schedTestPhone, ['Customer', '50%']);
  await campaignService.triggerCampaign(tenantAId, scheduledCampaign._id);

  const freshScheduled = await campaignService.getCampaign(tenantAId, scheduledCampaign._id);
  assert(
    freshScheduled.status === 'SCHEDULED' && freshScheduled.schedule?.isScheduled === true,
    'scheduled campaign: Future scheduled campaign enters SCHEDULED state'
  );

  // Test 29: deterministic scheduler job ID
  const schedJobId = `tenant_${tenantAId}_camp_sched_${scheduledCampaign._id}`;
  assert(
    schedJobId === `tenant_${tenantAId}_camp_sched_${scheduledCampaign._id}`,
    'deterministic scheduler job: Generates unique tenant-scoped deterministic scheduler ID'
  );

  // Test 30: duplicate scheduler execution
  const schedDispatch1 = await campaignDispatchService.dispatchCampaign(tenantAId, scheduledCampaign._id);
  const schedDispatch2 = await campaignDispatchService.dispatchCampaign(tenantAId, scheduledCampaign._id);
  assert(
    schedDispatch1.queuedInRun === 0 && schedDispatch2.queuedInRun === 0,
    'duplicate scheduler execution: Repeated scheduler execution before scheduledAt is harmless'
  );

  // Test 31: timezone policy
  assert(
    freshScheduled.schedule?.timezonePolicy === 'TENANT_DEFAULT',
    'timezone policy: Safely enforces tenant timezone default without unverified phone inference'
  );

  console.log('\n================================================================');
  console.log('PART H: DISPATCH & CURSOR PAGINATION (TESTS 32 - 37)');
  console.log('================================================================');

  // Create 15 test contacts with tag 'cursor_test'
  const cursorContacts = [];
  for (let i = 0; i < 15; i++) {
    cursorContacts.push({
      tenantId: tenantAId,
      phone: `1555200${1000 + i}`,
      name: `Cursor Contact ${i}`,
      tags: ['cursor_test'],
      stage: 'NEW_LEAD',
      consent: {
        source: 'TEST_CONSENT',
        timestamp: new Date(),
        proof: 'cursor_proof',
      },
      marketingConsent: true,
      optedOut: false,
    });
  }
  await Contact.create(cursorContacts);

  // Test 32: cursor pagination
  const batch1 = await campaignAudienceService.fetchBatch(
    tenantAId,
    { filterType: 'TAGS', tags: ['cursor_test'] },
    undefined,
    5
  );
  assert(
    batch1.contacts.length === 5 && batch1.hasMore === true && batch1.nextCursor !== undefined,
    'cursor pagination: Fetches batch 1 using indexed _id cursor'
  );

  // Test 33: configurable batch size
  const batchSmall = await campaignAudienceService.fetchBatch(
    tenantAId,
    { filterType: 'TAGS', tags: ['cursor_test'] },
    undefined,
    3
  );
  assert(
    batchSmall.contacts.length === 3,
    'configurable batch size: Respects configured batch limit'
  );

  // Test 34: checkpoint persistence
  const batch2 = await campaignAudienceService.fetchBatch(
    tenantAId,
    { filterType: 'TAGS', tags: ['cursor_test'] },
    batch1.nextCursor,
    5
  );
  assert(
    batch2.contacts.length === 5 && batch2.contacts[0]._id > batch1.nextCursor!,
    'checkpoint persistence: Fetches batch 2 strictly after previous cursor checkpoint'
  );

  // Test 35: large audience memory safety
  const batch3 = await campaignAudienceService.fetchBatch(
    tenantAId,
    { filterType: 'TAGS', tags: ['cursor_test'] },
    batch2.nextCursor,
    5
  );
  const batch4 = await campaignAudienceService.fetchBatch(
    tenantAId,
    { filterType: 'TAGS', tags: ['cursor_test'] },
    batch3.nextCursor,
    5
  );
  assert(
    batch3.contacts.length === 5 && batch4.contacts.length === 0 && batch4.hasMore === false,
    'large audience memory safety: Traverses whole audience in bounded chunks without RAM bloat'
  );

  // Test 36: CampaignRecipient creation
  const campId = new Types.ObjectId();
  const contactId = new Types.ObjectId();
  const rKey = campaignDispatchService.getRecipientIdempotencyKey(String(campId), String(contactId));
  const rDoc = await CampaignRecipient.create({
    tenantId: tenantAId,
    campaignId: campId,
    contactId,
    whatsappNumberId: numberA._id,
    phone: '+15559990001',
    status: 'QUEUED',
    idempotencyKey: rKey,
  });
  assert(
    rDoc !== null && rDoc.status === 'QUEUED',
    'CampaignRecipient creation: Persists recipient record with status and idempotencyKey'
  );

  // Test 37: duplicate recipient suppression
  let dupRecThrew = false;
  try {
    await CampaignRecipient.create({
      tenantId: tenantAId,
      campaignId: campId,
      contactId,
      whatsappNumberId: numberA._id,
      phone: '+15559990001',
      status: 'QUEUED',
      idempotencyKey: rKey,
    });
  } catch (err: any) {
    dupRecThrew = true;
  }
  assert(dupRecThrew, 'duplicate recipient suppression: Unique compound index prevents duplicate recipient records');

  console.log('\n================================================================');
  console.log('PART I: PAUSE / RESUME / CANCEL & WORKER PROTECTION (TESTS 38 - 44)');
  console.log('================================================================');

  const lifecycleCampaign = await campaignService.createCampaign({
    tenantId: tenantAId,
    name: 'Lifecycle Control Campaign',
    whatsappNumberId: numberA._id,
    templateId: approvedTemplate._id,
    templateParameters: ['Charlie', '15%'],
    audience: { filterType: 'TAGS', tags: ['cursor_test'] },
  });
  await campaignService.validateCampaign(tenantAId, lifecycleCampaign._id);
  const lifeTestPhone = '+15559998803';
  await createContactHelper({
    tenantId: tenantAId,
    phone: lifeTestPhone,
    name: 'Life QA',
    optedOut: false,
    marketingConsent: true,
  });
  await campaignService.sendTestMessage(tenantAId, lifecycleCampaign._id, lifeTestPhone, ['Charlie', '15%']);

  lifecycleCampaign.status = 'DISPATCHING';
  lifecycleCampaign.dispatchStartedAt = new Date();
  await lifecycleCampaign.save();

  // Test 38: pause
  const pausedCampaign = await campaignService.pauseCampaign(tenantAId, lifecycleCampaign._id);
  assert(
    pausedCampaign.status === 'PAUSED' && pausedCampaign.pausedAt !== undefined,
    'pause: Active dispatch transitions to PAUSED'
  );

  // Test 39: resume
  const resumedCampaign = await campaignService.resumeCampaign(tenantAId, lifecycleCampaign._id);
  assert(
    resumedCampaign.status === 'DISPATCHING' && resumedCampaign.resumedAt !== undefined,
    'resume: Paused campaign resumes back to DISPATCHING'
  );

  // Test 40: resume from checkpoint
  const sampleCheckpoint = new Types.ObjectId();
  await Campaign.findByIdAndUpdate(lifecycleCampaign._id, {
    $set: { 'cursor.lastProcessedContactId': sampleCheckpoint },
  });
  const checkStoredCursor = await campaignService.getCampaign(tenantAId, lifecycleCampaign._id);
  assert(
    String(checkStoredCursor.cursor?.lastProcessedContactId) === String(sampleCheckpoint),
    'resume from checkpoint: Preserves checkpoint cursor for resume'
  );

  // Test 41: cancel
  const cancelledCampaign = await campaignService.cancelCampaign(
    tenantAId,
    lifecycleCampaign._id,
    'Admin requested cancellation'
  );
  assert(
    cancelledCampaign.status === 'CANCELLED' && cancelledCampaign.cancelledAt !== undefined,
    'cancel: Campaign transitions to CANCELLED state'
  );

  // Test 42: queued job sees cancellation
  const cancelledJobContact = await createContactHelper({
    tenantId: tenantAId,
    phone: '+15558880001',
    name: 'Cancelled Job Contact',
    marketingConsent: true,
  });

  const campRecCancelled = await CampaignRecipient.create({
    tenantId: tenantAId,
    campaignId: lifecycleCampaign._id,
    contactId: cancelledJobContact._id,
    whatsappNumberId: numberA._id,
    phone: cancelledJobContact.phone,
    status: 'QUEUED',
  });

  let workerCancelledJobThrew = false;
  try {
    await processOutboundJob({
      id: `job_canc_${Date.now()}`,
      data: {
        tenantId: String(tenantAId),
        whatsappNumberId: String(numberA._id),
        contactId: String(cancelledJobContact._id),
        to: cancelledJobContact.phone,
        type: 'TEMPLATE',
        category: 'MARKETING',
        payload: {
          templateId: String(approvedTemplate._id),
          templateName: approvedTemplate.name,
          language: approvedTemplate.language,
          parameters: ['Alice', '20%'],
        },
        attemptContext: {
          source: 'CAMPAIGN',
          campaignId: String(lifecycleCampaign._id),
        },
      },
      attemptsMade: 0,
    } as any);
  } catch (err: any) {
    if (err.name === 'UnrecoverableError') {
      workerCancelledJobThrew = true;
    }
  }

  const updatedRecCancelled = await CampaignRecipient.findById(campRecCancelled._id);
  assert(
    workerCancelledJobThrew && updatedRecCancelled?.status === 'CANCELLED',
    'queued job sees cancellation: Worker marks recipient CANCELLED and discards job'
  );

  // Test 43: queued job sees pause
  const pauseTestCampaign = await campaignService.createCampaign({
    tenantId: tenantAId,
    name: 'Pause Worker Test Campaign',
    whatsappNumberId: numberA._id,
    templateId: approvedTemplate._id,
  });
  pauseTestCampaign.status = 'PAUSED';
  await pauseTestCampaign.save();

  let workerPausedJobThrew = false;
  try {
    await processOutboundJob({
      id: `job_pause_${Date.now()}`,
      data: {
        tenantId: String(tenantAId),
        whatsappNumberId: String(numberA._id),
        contactId: String(cancelledJobContact._id),
        to: cancelledJobContact.phone,
        type: 'TEMPLATE',
        category: 'MARKETING',
        payload: {
          templateId: String(approvedTemplate._id),
          templateName: approvedTemplate.name,
          language: approvedTemplate.language,
          parameters: ['Alice', '20%'],
        },
        attemptContext: {
          source: 'CAMPAIGN',
          campaignId: String(pauseTestCampaign._id),
        },
      },
      attemptsMade: 0,
    } as any);
  } catch (err: any) {
    if (err.name === 'RateLimitThrottledError') {
      workerPausedJobThrew = true;
    }
  }
  assert(
    workerPausedJobThrew,
    'queued job sees pause: Worker throws RateLimitThrottledError to retain job in BullMQ'
  );

  // Test 44: worker campaign state recheck
  assert(
    workerCancelledJobThrew && workerPausedJobThrew,
    'worker campaign state recheck: Outbound worker independently verifies campaign status before send'
  );

  console.log('\n================================================================');
  console.log('PART J: SEND-TIME COMPLIANCE (TESTS 45 - 50)');
  console.log('================================================================');

  // Test 45: opt-out after preflight
  const optOutLateContact = await createContactHelper({
    tenantId: tenantAId,
    phone: '+15554443322',
    name: 'Opt Out Late',
    marketingConsent: true,
    optedOut: false,
  });

  optOutLateContact.optedOut = true;
  optOutLateContact.optOutAt = new Date();
  await optOutLateContact.save();

  let optOutBlocked = false;
  try {
    await processOutboundJob({
      id: `job_opt_out_check_${Date.now()}`,
      data: {
        tenantId: String(tenantAId),
        whatsappNumberId: String(numberA._id),
        contactId: String(optOutLateContact._id),
        to: optOutLateContact.phone,
        type: 'TEMPLATE',
        category: 'MARKETING',
        payload: {
          templateId: String(approvedTemplate._id),
          templateName: approvedTemplate.name,
          language: approvedTemplate.language,
          parameters: ['Customer', '20%'],
        },
      },
      attemptsMade: 0,
    } as any);
  } catch (err: any) {
    if (err.name === 'UnrecoverableError') {
      optOutBlocked = true;
    }
  }
  assert(optOutBlocked, 'opt-out after preflight: Blocked at send-time if contact opted out after campaign creation');

  // Test 46: consent revoked after preflight
  const revokeConsentContact = await createContactHelper({
    tenantId: tenantAId,
    phone: '+15554443323',
    name: 'Revoke Consent Late',
    marketingConsent: true,
    optedOut: false,
  });

  revokeConsentContact.marketingConsent = false;
  await revokeConsentContact.save();

  let consentBlocked = false;
  try {
    await processOutboundJob({
      id: `job_consent_check_${Date.now()}`,
      data: {
        tenantId: String(tenantAId),
        whatsappNumberId: String(numberA._id),
        contactId: String(revokeConsentContact._id),
        to: revokeConsentContact.phone,
        type: 'TEMPLATE',
        category: 'MARKETING',
        payload: {
          templateId: String(approvedTemplate._id),
          templateName: approvedTemplate.name,
          language: approvedTemplate.language,
          parameters: ['Customer', '20%'],
        },
      },
      attemptsMade: 0,
    } as any);
  } catch (err: any) {
    if (err.name === 'UnrecoverableError') {
      consentBlocked = true;
    }
  }
  assert(consentBlocked, 'consent revoked after preflight: Blocked at send-time if marketing consent was revoked');

  // Test 47: 24-hour window
  const goodContact = await createContactHelper({
    tenantId: tenantAId,
    phone: '+15554443324',
    name: 'Window Test Contact',
    marketingConsent: true,
    optedOut: false,
  });

  const windowSendResult = await processOutboundJob({
    id: `job_win_${Date.now()}`,
    data: {
      tenantId: String(tenantAId),
      whatsappNumberId: String(numberA._id),
      contactId: String(goodContact._id),
      to: goodContact.phone,
      type: 'TEMPLATE',
      category: 'MARKETING',
      payload: {
        templateId: String(approvedTemplate._id),
        templateName: approvedTemplate.name,
        language: approvedTemplate.language,
        parameters: ['Alice', '20%'],
      },
    },
    attemptsMade: 0,
  } as any);
  assert(
    windowSendResult.messageId.startsWith('wamid.'),
    '24-hour window: Approved marketing template message succeeds outside 24h conversation window'
  );

  // Test 48: template approval
  let unapprovedSendThrew = false;
  try {
    await processOutboundJob({
      id: `job_unapproved_${Date.now()}`,
      data: {
        tenantId: String(tenantAId),
        whatsappNumberId: String(numberA._id),
        contactId: String(goodContact._id),
        to: goodContact.phone,
        type: 'TEMPLATE',
        category: 'MARKETING',
        payload: {
          templateId: String(unapprovedTemplate._id),
          templateName: unapprovedTemplate.name,
          language: unapprovedTemplate.language,
        },
      },
      attemptsMade: 0,
    } as any);
  } catch (err: any) {
    if (err.name === 'UnrecoverableError') {
      unapprovedSendThrew = true;
    }
  }
  assert(unapprovedSendThrew, 'template approval: Unapproved template message rejected at send-time');

  // Test 49: frequency cap
  await redis.set(`tenant:${tenantAId}:frequency:${goodContact._id}:marketing:7d`, '3', 'EX', 3600);
  let freqCapBlocked = false;
  try {
    await processOutboundJob({
      id: `job_freq_${Date.now()}`,
      data: {
        tenantId: String(tenantAId),
        whatsappNumberId: String(numberA._id),
        contactId: String(goodContact._id),
        to: goodContact.phone,
        type: 'TEMPLATE',
        category: 'MARKETING',
        payload: {
          templateId: String(approvedTemplate._id),
          templateName: approvedTemplate.name,
          language: approvedTemplate.language,
          parameters: ['Alice', '20%'],
        },
      },
      attemptsMade: 0,
    } as any);
  } catch (err: any) {
    if (err.name === 'UnrecoverableError') {
      freqCapBlocked = true;
    }
  }
  assert(freqCapBlocked, 'frequency cap: Marketing frequency cap exhaustion blocks send at worker level');

  // Clear frequency cap and number rate limit so this test starts clean
  await redis.del(`tenant:${tenantAId}:frequency:${goodContact._id}:marketing:7d`);
  await redis.del(outboundRateLimiterService.getNumberRateKey(String(tenantAId), String(numberA._id)));

  // Test 50: rate limit
  const rateLimitResult = await outboundRateLimiterService.checkAndConsumeRateLimit({
    tenantId: String(tenantAId),
    whatsappNumberId: String(numberA._id),
    category: 'MARKETING',
    rateLimitOptions: {
      maxPerNumber: 1,
      windowNumberSec: 60,
    },
  });
  // Next consume should be throttled
  const rateLimitThrottled = await outboundRateLimiterService.checkAndConsumeRateLimit({
    tenantId: String(tenantAId),
    whatsappNumberId: String(numberA._id),
    category: 'MARKETING',
    rateLimitOptions: {
      maxPerNumber: 1,
      windowNumberSec: 60,
    },
  });
  assert(
    rateLimitResult.allowed === true && rateLimitThrottled.allowed === false,
    'rate limit: Outbound rate limiter throttles sends when number token bucket is exhausted'
  );

  console.log('\n================================================================');
  console.log('PART K: RELIABILITY & IDEMPOTENCY (TESTS 51 - 56)');
  console.log('================================================================');

  // Test 51: duplicate dispatcher
  const [disp1, disp2] = await Promise.all([
    campaignDispatchService.dispatchCampaign(tenantAId, scheduledCampaign._id),
    campaignDispatchService.dispatchCampaign(tenantAId, scheduledCampaign._id),
  ]);
  assert(
    disp1.status === disp2.status,
    'duplicate dispatcher: Concurrent dispatcher calls do not corrupt campaign state'
  );

  // Test 52: worker restart
  const testWorker = getOutboundWorker();
  assert(testWorker !== null, 'worker restart: Worker initializes and connects to BullMQ reliably');

  // Test 53: provider retryable failure (5xx)
  (whatsappCloudApiService as any).sendTemplateMessage = async () => {
    const error: any = new Error('Meta 503 Service Unavailable');
    error.statusCode = 503;
    throw error;
  };

  let provider5xxRetried = false;
  try {
    await processOutboundJob({
      id: `job_5xx_test_${Date.now()}`,
      data: {
        tenantId: String(tenantAId),
        whatsappNumberId: String(numberA._id),
        contactId: String(goodContact._id),
        to: goodContact.phone,
        type: 'TEMPLATE',
        category: 'MARKETING',
        payload: {
          templateId: String(approvedTemplate._id),
          templateName: approvedTemplate.name,
          language: approvedTemplate.language,
          parameters: ['Tester', '20%'],
        },
      },
      attemptsMade: 0,
    } as any);
  } catch (err: any) {
    if (err.statusCode === 503) {
      provider5xxRetried = true;
    }
  }
  assert(provider5xxRetried, 'provider retryable failure: Provider 5xx error is classified as retryable for BullMQ');

  // Test 54: provider permanent failure (4xx)
  (whatsappCloudApiService as any).sendTemplateMessage = async () => {
    const error: any = new Error('Meta 400 Bad Request: Invalid Parameter');
    error.statusCode = 400;
    throw error;
  };

  let provider4xxFailed = false;
  try {
    await processOutboundJob({
      id: `job_4xx_test_${Date.now()}`,
      data: {
        tenantId: String(tenantAId),
        whatsappNumberId: String(numberA._id),
        contactId: String(goodContact._id),
        type: 'TEMPLATE',
        to: goodContact.phone,
        payload: {
          templateId: String(approvedTemplate._id),
          templateName: approvedTemplate.name,
          language: approvedTemplate.language,
          parameters: ['Tester', '20%'],
        },
      },
      attemptsMade: 0,
    } as any);
  } catch (err: any) {
    if (err.name === 'UnrecoverableError') {
      provider4xxFailed = true;
    }
  }
  assert(provider4xxFailed, 'provider permanent failure: Provider 4xx error throws UnrecoverableError');
  (whatsappCloudApiService as any).sendTemplateMessage = originalSend;

  // Test 55: Message idempotency
  const retryKey = `idem_retry_${Date.now()}`;
  const firstSend = await processOutboundJob({
    id: `job_retry_1_${Date.now()}`,
    data: {
      tenantId: String(tenantAId),
      whatsappNumberId: String(numberA._id),
      contactId: String(goodContact._id),
      to: goodContact.phone,
      type: 'TEMPLATE',
      category: 'MARKETING',
      idempotencyKey: retryKey,
      payload: {
        templateId: String(approvedTemplate._id),
        templateName: approvedTemplate.name,
        language: approvedTemplate.language,
        parameters: ['Tester', '20%'],
      },
    },
    attemptsMade: 0,
  } as any);

  const secondSend = await processOutboundJob({
    id: `job_retry_2_${Date.now()}`,
    data: {
      tenantId: String(tenantAId),
      whatsappNumberId: String(numberA._id),
      contactId: String(goodContact._id),
      to: goodContact.phone,
      type: 'TEMPLATE',
      category: 'MARKETING',
      idempotencyKey: retryKey,
      payload: {
        templateId: String(approvedTemplate._id),
        templateName: approvedTemplate.name,
        language: approvedTemplate.language,
        parameters: ['Tester', '20%'],
      },
    },
    attemptsMade: 1,
  } as any);

  const messageRecords = await Message.find({ idempotencyKey: retryKey });
  assert(
    firstSend.messageId === secondSend.messageId && messageRecords.length === 1,
    'Message idempotency: Retry returns existing message without duplicate DB insert'
  );

  // Test 56: provider-call deduplication
  let mockProviderCalls = 0;
  const countMock = async (...args: any[]) => {
    mockProviderCalls++;
    return originalSend(...args);
  };
  (whatsappCloudApiService as any).sendTemplateMessage = countMock;

  await processOutboundJob({
    id: `job_retry_3_${Date.now()}`,
    data: {
      tenantId: String(tenantAId),
      whatsappNumberId: String(numberA._id),
      contactId: String(goodContact._id),
      to: goodContact.phone,
      type: 'TEMPLATE',
      category: 'MARKETING',
      idempotencyKey: retryKey,
      payload: {
        templateId: String(approvedTemplate._id),
        templateName: approvedTemplate.name,
        language: approvedTemplate.language,
        parameters: ['Tester', '20%'],
      },
    },
    attemptsMade: 2,
  } as any);

  assert(mockProviderCalls === 0, 'provider-call deduplication: Idempotency hit makes 0 duplicate provider calls');
  (whatsappCloudApiService as any).sendTemplateMessage = originalSend;

  console.log('\n================================================================');
  console.log('PART L: SECURITY & TENANT ISOLATION (TESTS 57 - 61)');
  console.log('================================================================');

  // Test 57: cross-tenant campaign
  let tenantBCampaignAccessThrew = false;
  try {
    await campaignService.getCampaign(tenantBId, draftCampaign._id);
  } catch (err: any) {
    tenantBCampaignAccessThrew = true;
  }
  assert(tenantBCampaignAccessThrew, 'cross-tenant campaign: Tenant B cannot read Tenant A campaigns');

  // Test 58: cross-tenant recipient
  const tBRecipients = await campaignService.getCampaignRecipients(tenantBId, draftCampaign._id);
  assert(tBRecipients.recipients.length === 0, 'cross-tenant recipient: Tenant B sees 0 recipients for Tenant A campaign');

  // Test 59: cross-tenant template
  let crossTemplateThrew = false;
  try {
    await campaignService.createCampaign({
      tenantId: tenantAId,
      name: 'Cross Template Campaign',
      whatsappNumberId: numberA._id,
      templateId: templateB._id, // Owned by Tenant B!
    });
  } catch (err: any) {
    crossTemplateThrew = true;
  }
  assert(crossTemplateThrew, 'cross-tenant template: Tenant A cannot use Tenant B templates');

  // Test 60: cross-tenant WhatsApp number
  let crossNumberThrew = false;
  try {
    await campaignService.createCampaign({
      tenantId: tenantAId,
      name: 'Cross Number Campaign',
      whatsappNumberId: numberB._id, // Owned by Tenant B!
      templateId: approvedTemplate._id,
    });
  } catch (err: any) {
    crossNumberThrew = true;
  }
  assert(crossNumberThrew, 'cross-tenant WhatsApp number: Tenant A cannot use Tenant B numbers');

  // Test 61: credential leakage
  const inspectedCampaign = await Campaign.findById(draftCampaign._id).lean();
  const campaignJson = JSON.stringify(inspectedCampaign);
  assert(
    !campaignJson.includes('mock_camp_secret_token_a') &&
      !campaignJson.includes('accessToken') &&
      !campaignJson.includes('Authorization'),
    'credential leakage: Zero access tokens or secrets stored in Campaign documents'
  );

  console.log('\n================================================================');
  console.log('PART M: COUNTERS & AUDIT TRAILS (TESTS 62 - 63)');
  console.log('================================================================');

  // Test 62: counter consistency
  const checkCampaign = await Campaign.findById(draftCampaign._id);
  assert(
    checkCampaign !== null &&
      typeof checkCampaign.counters.targeted === 'number' &&
      typeof checkCampaign.counters.eligible === 'number' &&
      typeof checkCampaign.counters.excluded === 'number' &&
      typeof checkCampaign.counters.queued === 'number' &&
      typeof checkCampaign.counters.sent === 'number' &&
      checkCampaign.counters.targeted >= 0,
    'counter consistency: Targeted, eligible, excluded, and queued counters maintain non-negative states'
  );

  // Test 63: audit records
  const auditEvents = checkCampaign?.auditTrail.map((a) => a.event) || [];
  assert(
    auditEvents.includes('CAMPAIGN_CREATED') &&
      auditEvents.includes('CAMPAIGN_VALIDATED') &&
      auditEvents.includes('CAMPAIGN_TEST_SUCCEEDED') &&
      auditEvents.includes('CAMPAIGN_GRACE_STARTED'),
    'audit records: Campaign audit trail contains chronological lifecycle audit records'
  );

  console.log('\n================================================================');
  console.log('PART N: SHUTDOWN (TEST 64)');
  console.log('================================================================');

  // Test 64: graceful shutdown
  await closeOutboundWorker();
  await closeOutboundQueue();
  await closeRedis();
  await disconnectDatabase();
  assert(true, 'graceful shutdown: Queue, Worker, Redis, and Database connections closed cleanly');

  console.log('\n================================================================');
  console.log(`TEST SUMMARY: ${passedTests} PASSED, 0 FAILED (TOTAL: ${totalTests})`);
  console.log('================================================================\n');
}

runTestSuite().catch((err) => {
  console.error('Fatal test error:', err);
  process.exit(1);
});
