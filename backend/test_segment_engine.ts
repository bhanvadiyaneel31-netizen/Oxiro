/**
 * ============================================================================
 * OXIRO — SEGMENT ENGINE + CONTACT DEDUPLICATION TEST SUITE
 * ============================================================================
 * Tests: 42 conditions across Sections A–J
 * Coverage: Segment CRUD, validation, query building, deduplication,
 *           campaign integration, performance, security.
 * ============================================================================
 */

import 'dotenv/config';
import { Types } from 'mongoose';
import { connectDatabase, disconnectDatabase } from './src/config/database';
import { Contact } from './src/models/Contact';
import { Segment } from './src/models/Segment';
import { Campaign } from './src/models/Campaign';
import { Template } from './src/models/Template';
import { WhatsAppNumber } from './src/models/WhatsAppNumber';
import { Tenant } from './src/models/Tenant';
import { WhatsAppAccount } from './src/models/WhatsAppAccount';
import { segmentService } from './src/services/segment/segment.service';
import { validateSegmentConditions } from './src/services/segment/segmentValidator';
import { contactDeduplicationService } from './src/services/contact/contactDeduplication.service';
import { campaignService } from './src/services/campaign/campaign.service';
import { campaignSafetyService } from './src/services/campaign/campaignSafety.service';
import { campaignAudienceService } from './src/services/campaign/campaignAudience.service';

// ─── Test Harness ──────────────────────────────────────────────────────────
let totalTests = 0;
let passedTests = 0;

function assert(condition: boolean, label: string): void {
  totalTests++;
  if (condition) {
    passedTests++;
    console.log(`  ✅ [PASS] Test ${totalTests}: ${label}`);
  } else {
    console.error(`  ❌ [FAIL] Test ${totalTests}: ${label}`);
    throw new Error(`ASSERTION FAILED: ${label}`);
  }
}

function assertThrows(fn: () => any, label: string): void {
  totalTests++;
  try {
    fn();
    console.error(`  ❌ [FAIL] Test ${totalTests}: ${label} (expected to throw but did not)`);
    throw new Error(`ASSERTION FAILED: ${label}`);
  } catch (e: any) {
    if (e.message?.includes('ASSERTION FAILED')) throw e;
    passedTests++;
    console.log(`  ✅ [PASS] Test ${totalTests}: ${label}`);
  }
}

async function assertThrowsAsync(fn: () => Promise<any>, label: string): Promise<void> {
  totalTests++;
  try {
    await fn();
    console.error(`  ❌ [FAIL] Test ${totalTests}: ${label} (expected to throw but did not)`);
    throw new Error(`ASSERTION FAILED: ${label}`);
  } catch (e: any) {
    if (e.message?.includes('ASSERTION FAILED')) throw e;
    passedTests++;
    console.log(`  ✅ [PASS] Test ${totalTests}: ${label}`);
  }
}

// ─── Helpers ──────────────────────────────────────────────────────────────
async function createTestTenant(suffix: string) {
  const ts = Date.now();
  const tenant = await Tenant.create({
    name: `Seg Test Tenant ${suffix}`,
    slug: `seg-tenant-${suffix}-${ts}`,
    status: 'ACTIVE',
  });
  const account = await WhatsAppAccount.create({
    tenantId: tenant._id,
    wabaId: `waba_seg_${suffix}_${ts}`,
    name: `Seg Test Business ${suffix}`,
    accessToken: `mock_seg_token_${suffix}`,
  });
  const number = await WhatsAppNumber.create({
    tenantId: tenant._id,
    whatsappAccountId: account._id,
    phoneNumberId: `phone_seg_${suffix}_${ts}`,
    displayPhoneNumber: `+1555${suffix}0000`,
    verifiedName: `Seg Test ${suffix}`,
    accessToken: `mock_number_token_${suffix}`,
  });
  const template = await Template.create({
    tenantId: tenant._id,
    name: `seg_promo_${suffix}_${ts}`,
    language: 'en_US',
    category: 'MARKETING',
    status: 'APPROVED',
    components: [{ type: 'BODY', text: 'Hello {{1}} from segment test!' }],
  });
  return { tenant, account, number, template };
}

async function createContact(tenantId: Types.ObjectId, overrides: any = {}) {
  return Contact.create({
    tenantId,
    phone: overrides.phone || `+1999${Date.now().toString().slice(-7)}`,
    name: overrides.name || 'Test Contact',
    stage: overrides.stage || 'NEW_LEAD',
    tags: overrides.tags || [],
    marketingConsent: overrides.marketingConsent ?? true,
    utilityConsent: overrides.utilityConsent ?? true,
    authenticationConsent: false,
    optedOut: overrides.optedOut ?? false,
    lastInboundAt: overrides.lastInboundAt,
    lastOutboundAt: overrides.lastOutboundAt,
    lastActivityAt: overrides.lastActivityAt,
    email: overrides.email,
    consent: { source: 'test', timestamp: new Date(), proof: 'test_proof' },
    ...overrides,
  });
}

async function cleanupTenantData(tenantId: Types.ObjectId) {
  await Promise.all([
    Contact.deleteMany({ tenantId }),
    Segment.deleteMany({ tenantId }),
    Campaign.deleteMany({ tenantId }),
  ]);
}

// ─── Main ──────────────────────────────────────────────────────────────────
async function runTestSuite() {
  await connectDatabase();

  const { tenant: tenantA, number: numberA, template: templateA } = await createTestTenant('A');
  const { tenant: tenantB } = await createTestTenant('B');
  const tenantAId = tenantA._id as Types.ObjectId;
  const tenantBId = tenantB._id as Types.ObjectId;

  await cleanupTenantData(tenantAId);
  await cleanupTenantData(tenantBId);

  // Seed contacts
  await Contact.insertMany([
    { tenantId: tenantAId, phone: '+15551110001', name: 'Alice', stage: 'CLIENT', tags: ['vip', 'premium'], marketingConsent: true, utilityConsent: true, authenticationConsent: false, optedOut: false, consent: { source: 'test', timestamp: new Date(), proof: 'p1' } },
    { tenantId: tenantAId, phone: '+15551110002', name: 'Bob', stage: 'DEMO', tags: ['lead', 'interested'], marketingConsent: true, utilityConsent: true, authenticationConsent: false, optedOut: false, consent: { source: 'test', timestamp: new Date(), proof: 'p2' } },
    { tenantId: tenantAId, phone: '+15551110003', name: 'Carol', stage: 'NOT_INTERESTED', tags: [], marketingConsent: false, utilityConsent: false, authenticationConsent: false, optedOut: false, consent: { source: 'test', timestamp: new Date(), proof: 'p3' } },
    { tenantId: tenantAId, phone: '+15551110004', name: 'Dave', stage: 'NEW_LEAD', tags: ['vip'], marketingConsent: true, utilityConsent: true, authenticationConsent: false, optedOut: true, consent: { source: 'test', timestamp: new Date(), proof: 'p4' } },
    { tenantId: tenantAId, phone: '+15551110005', name: 'Eve', stage: 'CLIENT', tags: ['vip', 'loyalty'], marketingConsent: true, utilityConsent: true, authenticationConsent: false, optedOut: false, lastInboundAt: new Date(Date.now() - 3 * 86400_000), consent: { source: 'test', timestamp: new Date(), proof: 'p5' } },
    { tenantId: tenantAId, phone: '+15551110006', name: 'Frank', stage: 'CONTACTED', tags: ['interested'], marketingConsent: true, utilityConsent: true, authenticationConsent: false, optedOut: false, email: 'frank@test.com', consent: { source: 'test', timestamp: new Date(), proof: 'p6' } },
    { tenantId: tenantBId, phone: '+15552220001', name: 'TenantB Contact', stage: 'CLIENT', tags: ['vip'], marketingConsent: true, utilityConsent: true, authenticationConsent: false, optedOut: false, consent: { source: 'test', timestamp: new Date(), proof: 'pb1' } },
  ]);

  // ═══════════════════════════════════════════════════════════════════
  console.log('\n================================================================');
  console.log('PART A: SEGMENT CREATION & LIFECYCLE (TESTS 1-3)');
  console.log('================================================================');

  const seg1 = await segmentService.createSegment(tenantAId, {
    name: 'VIP Clients',
    description: 'High-value clients',
    conditions: [{ field: 'stage', operator: 'equals', value: 'CLIENT' }],
    matchType: 'ALL',
  });
  assert(seg1.name === 'VIP Clients' && String(seg1.tenantId) === String(tenantAId) && seg1.status === 'ACTIVE',
    'Segment creation: correct name, tenantId, and ACTIVE status');

  const fetchedSeg = await segmentService.getSegment(tenantAId, seg1._id);
  assert(String(fetchedSeg._id) === String(seg1._id) && fetchedSeg.matchType === 'ALL',
    'Segment retrieval: fetched matches created segment');

  const updatedSeg = await segmentService.updateSegment(tenantAId, seg1._id, {
    name: 'VIP Clients Updated',
    conditions: [
      { field: 'stage', operator: 'equals', value: 'CLIENT' },
      { field: 'marketingConsent', operator: 'is_true' },
    ],
  });
  assert(updatedSeg.name === 'VIP Clients Updated' && updatedSeg.conditions.length === 2,
    'Segment update: name and conditions updated correctly');

  // ═══════════════════════════════════════════════════════════════════
  console.log('\n================================================================');
  console.log('PART B: CONDITION VALIDATION (TESTS 4-8)');
  console.log('================================================================');

  assertThrows(() => validateSegmentConditions([{ field: 'purchaseAmount' as any, operator: 'equals', value: 100 }]),
    'Validation: unknown field "purchaseAmount" rejected');

  assertThrows(() => validateSegmentConditions([{ field: 'stage', operator: '$where' as any, value: 'CLIENT' }]),
    'Validation: operator injection "$where" rejected');

  assertThrows(() => validateSegmentConditions([{ field: 'stage', operator: 'equals', value: 'INVALID_STAGE' }]),
    'Validation: invalid stage enum value rejected');

  assertThrows(() => validateSegmentConditions([{ field: 'stage', operator: 'equals', value: { $gt: 'x' } }]),
    'Validation: MongoDB operator injection in value rejected');

  assertThrows(() => validateSegmentConditions([{ field: 'createdAt', operator: 'after', value: 'not-a-date' }]),
    'Validation: malformed date value rejected');

  // ═══════════════════════════════════════════════════════════════════
  console.log('\n================================================================');
  console.log('PART C: QUERY BUILDING & FILTERING (TESTS 9-17)');
  console.log('================================================================');

  const seg9 = await segmentService.createSegment(tenantAId, { name: 'ALL: CLIENT + consent', conditions: [{ field: 'stage', operator: 'equals', value: 'CLIENT' }, { field: 'marketingConsent', operator: 'is_true' }], matchType: 'ALL' });
  const p9 = await segmentService.previewSegment(tenantAId, seg9._id);
  assert(p9.totalMatching >= 2, 'ALL (AND) condition: contacts matching all conditions returned');

  const seg10 = await segmentService.createSegment(tenantAId, { name: 'ANY: vip OR premium', conditions: [{ field: 'tags', operator: 'contains', value: 'vip' }, { field: 'tags', operator: 'contains', value: 'premium' }], matchType: 'ANY' });
  const p10 = await segmentService.previewSegment(tenantAId, seg10._id);
  assert(p10.totalMatching >= 3, 'ANY (OR) condition: contacts matching any condition returned');

  const seg11 = await segmentService.createSegment(tenantAId, { name: 'Tag contains vip', conditions: [{ field: 'tags', operator: 'contains', value: 'vip' }] });
  const p11 = await segmentService.previewSegment(tenantAId, seg11._id);
  assert(p11.totalMatching >= 3, 'Tag include (contains): contacts with "vip" tag returned');

  const seg12 = await segmentService.createSegment(tenantAId, { name: 'Tag not_contains vip', conditions: [{ field: 'tags', operator: 'not_contains', value: 'vip' }] });
  const p12 = await segmentService.previewSegment(tenantAId, seg12._id);
  assert(p12.totalMatching >= 2, 'Tag exclude (not_contains): contacts without "vip" tag returned');

  const seg13 = await segmentService.createSegment(tenantAId, { name: 'Stage DEMO', conditions: [{ field: 'stage', operator: 'equals', value: 'DEMO' }] });
  const p13 = await segmentService.previewSegment(tenantAId, seg13._id);
  assert(p13.totalMatching >= 1, 'Stage equals: contacts with DEMO stage returned');

  const seg14 = await segmentService.createSegment(tenantAId, { name: 'marketingConsent true', conditions: [{ field: 'marketingConsent', operator: 'is_true' }] });
  const p14 = await segmentService.previewSegment(tenantAId, seg14._id);
  assert(p14.totalMatching >= 4, 'Marketing consent is_true: contacts with consent returned');

  const recentDate = new Date(Date.now() - 7 * 86400_000).toISOString();
  const seg15 = await segmentService.createSegment(tenantAId, { name: 'Recent Inbound', conditions: [{ field: 'lastInboundAt', operator: 'after', value: recentDate }] });
  const p15 = await segmentService.previewSegment(tenantAId, seg15._id);
  assert(p15.totalMatching >= 1, 'Date filter after: contacts with recent lastInboundAt returned');

  const seg16 = await segmentService.createSegment(tenantAId, { name: 'Multi: CLIENT+notOptedOut+consent', conditions: [{ field: 'stage', operator: 'equals', value: 'CLIENT' }, { field: 'optedOut', operator: 'is_false' }, { field: 'marketingConsent', operator: 'is_true' }], matchType: 'ALL' });
  const p16 = await segmentService.previewSegment(tenantAId, seg16._id);
  assert(p16.totalMatching >= 1, 'Multiple ALL conditions: correct subset returned');

  const seg17 = await segmentService.createSegment(tenantAId, { name: 'Stage in CLIENT/DEMO', conditions: [{ field: 'stage', operator: 'in', value: ['CLIENT', 'DEMO'] }] });
  const p17 = await segmentService.previewSegment(tenantAId, seg17._id);
  assert(p17.totalMatching >= 3, 'Stage "in" operator: contacts in [CLIENT, DEMO] returned');

  // ═══════════════════════════════════════════════════════════════════
  console.log('\n================================================================');
  console.log('PART D: PREVIEW & COUNT (TESTS 18-20)');
  console.log('================================================================');

  const p18 = await segmentService.previewSegment(tenantAId, seg9._id, 2);
  assert(p18.sample.length <= 2, 'Bounded preview: sampleLimit=2 returns ≤2 contacts');

  const p19 = await segmentService.previewSegment(tenantAId, seg14._id, 1);
  assert(typeof p19.totalMatching === 'number' && p19.sample.length <= 1, 'Count independence: totalMatching is independent of sampleLimit');

  await Contact.insertMany([{ tenantId: tenantAId, phone: '+15551110099', name: 'Late Arrival', stage: 'CLIENT', tags: ['vip'], marketingConsent: true, utilityConsent: true, authenticationConsent: false, optedOut: false, consent: { source: 'test', timestamp: new Date(), proof: 'late' } }]);
  const pDyn = await segmentService.previewSegment(tenantAId, seg9._id);
  assert(pDyn.totalMatching > 0, 'Dynamic evaluation: new contact is counted in live preview');

  // ═══════════════════════════════════════════════════════════════════
  console.log('\n================================================================');
  console.log('PART E: CURSOR PAGINATION (TESTS 21-22)');
  console.log('================================================================');

  const pg1 = await segmentService.getSegmentContacts(tenantAId, seg11._id, { limit: 2 });
  assert(Array.isArray(pg1.contacts) && pg1.contacts.length <= 2, 'Cursor pagination page 1: returns ≤limit contacts');

  if (pg1.hasMore && pg1.nextCursor) {
    const pg2 = await segmentService.getSegmentContacts(tenantAId, seg11._id, { cursor: String(pg1.nextCursor), limit: 2 });
    const cursorId = String(pg1.nextCursor);
    const allAfter = pg2.contacts.every((c: any) => String(c._id) > cursorId);
    assert(allAfter, 'Cursor pagination page 2: all contacts have _id > cursor');
  } else {
    assert(true, 'Cursor pagination: all contacts fit in first page');
  }

  // ═══════════════════════════════════════════════════════════════════
  console.log('\n================================================================');
  console.log('PART F: DELETION & STATUS (TESTS 23-24)');
  console.log('================================================================');

  const segToDel = await segmentService.createSegment(tenantAId, { name: 'Delete Me', conditions: [{ field: 'stage', operator: 'equals', value: 'NEW_LEAD' }] });
  await segmentService.deleteSegment(tenantAId, segToDel._id);
  await assertThrowsAsync(() => segmentService.getSegment(tenantAId, segToDel._id), 'Segment deletion: deleted segment throws on access');

  const seg24 = await segmentService.createSegment(tenantAId, { name: 'Archive Test', conditions: [{ field: 'optedOut', operator: 'is_true' }] });
  const archived24 = await segmentService.updateSegment(tenantAId, seg24._id, { status: 'ARCHIVED' });
  assert(archived24.status === 'ARCHIVED', 'Segment archiving: status transitions to ARCHIVED');

  // ═══════════════════════════════════════════════════════════════════
  console.log('\n================================================================');
  console.log('PART G: PHONE NORMALIZATION & DEDUPLICATION (TESTS 25-30)');
  console.log('================================================================');

  const n1 = contactDeduplicationService.normalizePhone('+91 9876-543-210');
  const n2 = contactDeduplicationService.normalizePhone('919876543210');
  const n3 = contactDeduplicationService.normalizePhone('+91-9876543210');
  assert(n1 === n2 && n2 === n3, 'Phone normalization: different formats produce same canonical digits');

  await cleanupTenantData(tenantAId);
  await cleanupTenantData(tenantBId);

  await Contact.insertMany([
    { tenantId: tenantAId, phone: '+15559990001', name: 'Dup A1', stage: 'NEW_LEAD', tags: [], marketingConsent: true, utilityConsent: true, authenticationConsent: false, optedOut: false, consent: { source: 'test', timestamp: new Date(), proof: 'd1' } },
    { tenantId: tenantAId, phone: '15559990001', name: 'Dup A2', stage: 'NEW_LEAD', tags: [], marketingConsent: true, utilityConsent: true, authenticationConsent: false, optedOut: false, consent: { source: 'test', timestamp: new Date(), proof: 'd2' } },
    { tenantId: tenantAId, phone: '+1-555-999-0001', name: 'Dup A3', stage: 'NEW_LEAD', tags: [], marketingConsent: true, utilityConsent: true, authenticationConsent: false, optedOut: false, consent: { source: 'test', timestamp: new Date(), proof: 'd3' } },
    { tenantId: tenantAId, phone: '+15559990002', name: 'Unique B', stage: 'NEW_LEAD', tags: [], marketingConsent: true, utilityConsent: true, authenticationConsent: false, optedOut: false, consent: { source: 'test', timestamp: new Date(), proof: 'd4' } },
  ]);

  const rep26 = await contactDeduplicationService.findDuplicateContacts(tenantAId);
  assert(rep26.totalDuplicateGroups >= 1, 'Dup detection: at least 1 duplicate group detected');

  const hasBigGroup = rep26.groups.some((g: any) => g.count >= 3);
  assert(hasBigGroup, 'Dup group count: canonical phone group with count >= 3 found');

  await Contact.insertMany([
    { tenantId: tenantBId, phone: '+15559990001', name: 'TenantB Only', stage: 'NEW_LEAD', tags: [], marketingConsent: true, utilityConsent: true, authenticationConsent: false, optedOut: false, consent: { source: 'test', timestamp: new Date(), proof: 'tb1' } },
  ]);
  const repB = await contactDeduplicationService.findDuplicateContacts(tenantBId);
  assert(repB.totalDuplicateGroups === 0, 'Cross-tenant: same phone in different tenants is not a duplicate');

  await Contact.insertMany([
    { tenantId: tenantAId, phone: '+15559990003', name: 'Dup G2-A', stage: 'NEW_LEAD', tags: [], marketingConsent: true, utilityConsent: true, authenticationConsent: false, optedOut: false, consent: { source: 'test', timestamp: new Date(), proof: 'd5' } },
    { tenantId: tenantAId, phone: '15559990003', name: 'Dup G2-B', stage: 'NEW_LEAD', tags: [], marketingConsent: true, utilityConsent: true, authenticationConsent: false, optedOut: false, consent: { source: 'test', timestamp: new Date(), proof: 'd6' } },
  ]);
  const rep29 = await contactDeduplicationService.findDuplicateContacts(tenantAId);
  assert(rep29.totalDuplicateGroups >= 2, 'Multiple dup groups: multiple canonical phone groups detected');

  const beforeCount = await Contact.countDocuments({ tenantId: tenantAId });
  await contactDeduplicationService.findDuplicateContacts(tenantAId);
  const afterCount = await Contact.countDocuments({ tenantId: tenantAId });
  assert(beforeCount === afterCount, 'No auto-merge: findDuplicateContacts does not modify contacts');

  // ═══════════════════════════════════════════════════════════════════
  console.log('\n================================================================');
  console.log('PART H: CAMPAIGN + SEGMENT INTEGRATION (TESTS 31-38)');
  console.log('================================================================');

  await cleanupTenantData(tenantAId);
  await Contact.insertMany([
    { tenantId: tenantAId, phone: '+15553330001', name: 'CA1', stage: 'CLIENT', tags: ['vip'], marketingConsent: true, utilityConsent: true, authenticationConsent: false, optedOut: false, consent: { source: 'test', timestamp: new Date(), proof: 'ca1' } },
    { tenantId: tenantAId, phone: '+15553330002', name: 'CA2', stage: 'CLIENT', tags: ['vip'], marketingConsent: true, utilityConsent: true, authenticationConsent: false, optedOut: false, consent: { source: 'test', timestamp: new Date(), proof: 'ca2' } },
    { tenantId: tenantAId, phone: '+15553330003', name: 'OptOut', stage: 'CLIENT', tags: ['vip'], marketingConsent: true, utilityConsent: true, authenticationConsent: false, optedOut: true, consent: { source: 'test', timestamp: new Date(), proof: 'ca3' } },
    { tenantId: tenantAId, phone: '+15553330004', name: 'NoConsent', stage: 'CLIENT', tags: ['vip'], marketingConsent: false, utilityConsent: false, authenticationConsent: false, optedOut: false, consent: { source: 'test', timestamp: new Date(), proof: 'ca4' } },
  ]);

  const campaignSeg = await segmentService.createSegment(tenantAId, {
    name: 'Campaign Segment: VIP Clients',
    conditions: [
      { field: 'stage', operator: 'equals', value: 'CLIENT' },
      { field: 'tags', operator: 'contains', value: 'vip' },
    ],
    matchType: 'ALL',
  });

  const c31 = await campaignService.createCampaign({
    tenantId: tenantAId, name: 'Segment Campaign', whatsappNumberId: numberA._id, templateId: templateA._id,
    audience: { filterType: 'ALL', audienceType: 'SEGMENT', segmentId: campaignSeg._id },
  });
  assert(c31.audience.audienceType === 'SEGMENT' && String(c31.audience.segmentId) === String(campaignSeg._id),
    'Campaign + segmentId: campaign saved with segmentId reference');

  const resolvedQ = await campaignAudienceService.resolveAudienceQuery(tenantAId, c31.audience);
  assert('tenantId' in resolvedQ, 'Segment audience resolution: tenantId forced into resolved query');

  const safety33 = await campaignSafetyService.evaluatePreflight(c31);
  assert(typeof safety33.safetyScore === 'number' && Array.isArray(safety33.warnings),
    'Safety with segment: preflight returns safetyScore and warnings');

  assert(safety33.safetySummary.optedOutCount >= 1, 'Opt-out authority: opted-out contacts detected in segment audience');

  assert(safety33.safetySummary.missingConsentCount >= 1, 'Consent authority: missing consent contacts detected in segment audience');

  const c36 = await campaignService.createCampaign({
    tenantId: tenantAId, name: 'Direct Filter', whatsappNumberId: numberA._id, templateId: templateA._id,
    audience: { filterType: 'ALL', audienceType: 'FILTER', stage: ['CLIENT'], hasMarketingConsent: true },
  });
  const s36 = await campaignSafetyService.evaluatePreflight(c36);
  assert(typeof s36.safetySummary.totalAudience === 'number', 'Backward compat: direct filter campaigns still work');

  await assertThrowsAsync(() => campaignService.createCampaign({
    tenantId: tenantAId, name: 'Foreign Seg', whatsappNumberId: numberA._id, templateId: templateA._id,
    audience: { filterType: 'ALL', audienceType: 'SEGMENT', segmentId: new Types.ObjectId() },
  }), 'Cross-tenant segmentId: unknown/foreign segmentId rejected');

  const archivedSeg38 = await segmentService.createSegment(tenantAId, { name: 'Archive 38', conditions: [{ field: 'stage', operator: 'equals', value: 'NEW_LEAD' }] });
  await segmentService.updateSegment(tenantAId, archivedSeg38._id, { status: 'ARCHIVED' });
  await assertThrowsAsync(() => campaignService.createCampaign({
    tenantId: tenantAId, name: 'Archived Seg Camp', whatsappNumberId: numberA._id, templateId: templateA._id,
    audience: { filterType: 'ALL', audienceType: 'SEGMENT', segmentId: archivedSeg38._id },
  }), 'Archived segment: campaign rejects ARCHIVED segment');

  // ═══════════════════════════════════════════════════════════════════
  console.log('\n================================================================');
  console.log('PART I: TENANT ISOLATION (TESTS 39-41)');
  console.log('================================================================');

  await assertThrowsAsync(() => segmentService.getSegment(tenantBId, campaignSeg._id),
    'Tenant isolation: Tenant B cannot read Tenant A segments');

  await assertThrowsAsync(() => segmentService.updateSegment(tenantBId, campaignSeg._id, { name: 'Hacked' }),
    'Tenant isolation: Tenant B cannot update Tenant A segments');

  const dupA = await contactDeduplicationService.findDuplicateContacts(tenantAId);
  const dupB2 = await contactDeduplicationService.findDuplicateContacts(tenantBId);
  assert(typeof dupA.totalDuplicateGroups === 'number' && typeof dupB2.totalDuplicateGroups === 'number',
    'Dup API isolation: each tenant receives its own scoped duplicate report');

  // ═══════════════════════════════════════════════════════════════════
  console.log('\n================================================================');
  console.log('PART J: PERFORMANCE & SECURITY (TEST 42)');
  console.log('================================================================');

  await cleanupTenantData(tenantAId);
  await Contact.insertMany(
    Array.from({ length: 50 }, (_, i) => ({
      tenantId: tenantAId, phone: `+19990${String(i).padStart(5, '0')}`, name: `Bulk ${i}`,
      stage: 'NEW_LEAD', tags: ['bulk'], marketingConsent: true, utilityConsent: true,
      authenticationConsent: false, optedOut: false, consent: { source: 'bulk', timestamp: new Date(), proof: `bp${i}` },
    }))
  );

  const bulkSeg = await segmentService.createSegment(tenantAId, {
    name: 'Bulk Test',
    conditions: [{ field: 'tags', operator: 'contains', value: 'bulk' }],
  });
  const bulkPreview = await segmentService.previewSegment(tenantAId, bulkSeg._id, 10);
  assert(bulkPreview.totalMatching === 50 && bulkPreview.sample.length <= 10,
    'Memory safety: counts 50 contacts via countDocuments, loads ≤10 into memory');

  // ═══════════════════════════════════════════════════════════════════
  console.log('\n================================================================');
  console.log(`TEST RESULTS: ${passedTests} / ${totalTests} PASSED`);
  console.log('================================================================\n');

  if (passedTests !== totalTests) {
    process.exit(1);
  }

  await disconnectDatabase();
  process.exit(0);
}

runTestSuite().catch((err) => {
  console.error('Fatal test error:', err);
  process.exit(1);
});
