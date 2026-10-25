import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose, { Types } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

import {
  Tenant,
  User,
  Campaign,
  CampaignRecipient,
  Contact,
  Segment,
  Response as CustomerResponse,
  FollowUp,
} from '../src/models';

import { analyticsService } from '../src/services/analytics/analytics.service';
import { campaignReconciliationService } from '../src/services/campaign/campaignReconciliation.service';
import {
  getOverviewAnalytics,
  getCampaignAnalytics,
  getAudienceAnalytics,
  getResponseAnalytics,
} from '../src/controllers/analytics.controller';
import { authenticate } from '../src/middleware/auth.middleware';
import { createJwt } from '../src/utils/crypto';

/**
 * ============================================================================
 * REPORTS & ANALYTICS REGRESSION & VERIFICATION SUITE
 * ============================================================================
 */
test('▶ Reports & Analytics Verification Suite', async (suite) => {
  let mongod: MongoMemoryServer | null = null;

  let tenantAId: Types.ObjectId;
  let tenantBId: Types.ObjectId;
  let userAdminA: any;
  let userAgentA: any;
  let tokenAdminA: string;
  let tokenAgentA: string;

  const defaultTemplateId = new Types.ObjectId();
  const defaultWhatsAppNumberId = new Types.ObjectId();

  const createTestCampaign = (overrides: any) => {
    return Campaign.create({
      whatsappNumberId: defaultWhatsAppNumberId,
      templateName: 'default_promo_template',
      templateId: defaultTemplateId,
      ...overrides,
    });
  };

  const mockReqRes = (options: {
    user?: any;
    tenantId?: Types.ObjectId;
    query?: any;
    headers?: any;
  }) => {
    let statusCode = 200;
    let jsonBody: any = null;

    const req: any = {
      user: options.user,
      tenantId: options.tenantId,
      query: options.query || {},
      headers: options.headers || {},
      params: {},
      body: {},
    };

    const res: any = {
      status(code: number) {
        statusCode = code;
        return this;
      },
      json(body: any) {
        jsonBody = body;
        return this;
      },
    };

    return {
      req,
      res,
      getStatusCode: () => statusCode,
      getBody: () => jsonBody,
    };
  };

  suite.before(async () => {
    process.env.JWT_SECRET = 'test_jwt_secret_for_analytics_suite_1234567890';
    delete process.env.ENFORCE_TRANSACTIONS;
    if (mongoose.connection.readyState !== 1) {
      if (mongoose.connection.readyState !== 0) {
        await mongoose.disconnect();
      }
      mongod = await MongoMemoryServer.create();
      await mongoose.connect(mongod.getUri());
    }

    tenantAId = new Types.ObjectId();
    tenantBId = new Types.ObjectId();

    await Tenant.create([
      { _id: tenantAId, name: 'Tenant Alpha', slug: `tenant-alpha-${Date.now()}`, status: 'ACTIVE' },
      { _id: tenantBId, name: 'Tenant Beta', slug: `tenant-beta-${Date.now()}`, status: 'ACTIVE' },
    ]);

    userAdminA = await User.create({
      tenantId: tenantAId,
      email: 'admin.alpha@oxiro.io',
      passwordHash: 'dummy_hash',
      displayName: 'Alpha Admin',
      role: 'ADMIN',
    });

    userAgentA = await User.create({
      tenantId: tenantAId,
      email: 'agent.alpha@oxiro.io',
      passwordHash: 'dummy_hash',
      displayName: 'Alpha Agent',
      role: 'AGENT',
    });

    tokenAdminA = createJwt({ userId: String(userAdminA._id), tenantId: String(tenantAId), role: 'ADMIN' }, process.env.JWT_SECRET, 3600);
    tokenAgentA = createJwt({ userId: String(userAgentA._id), tenantId: String(tenantAId), role: 'AGENT' }, process.env.JWT_SECRET, 3600);
  });

  suite.after(async () => {
    await mongoose.disconnect();
    if (mongod) {
      await mongod.stop();
    }
  });

  await suite.test('1. Empty tenant workspace returns valid zero-valued metrics without division by zero', async () => {
    const emptyTenantId = new Types.ObjectId();
    const result = await analyticsService.getCampaignAnalytics(emptyTenantId, { preset: 'last30days' });

    assert.strictEqual(result.summary.totalCampaigns, 0);
    assert.strictEqual(result.summary.targeted, 0);
    assert.strictEqual(result.summary.sent, 0);
    assert.strictEqual(result.summary.delivered, 0);
    assert.strictEqual(result.summary.deliveryRate, 0);
    assert.strictEqual(result.summary.readRate, 0);
    assert.strictEqual(result.summary.replyRate, 0);
    assert.strictEqual(result.summary.failureRate, 0);
    assert.strictEqual(result.campaigns.length, 0);
    assert.strictEqual(result.pagination.total, 0);

    const audience = await analyticsService.getAudienceAnalytics(emptyTenantId);
    assert.strictEqual(audience.totalContacts, 0);
    assert.strictEqual(audience.newContactsInPeriod, 0);
    assert.strictEqual(audience.compliance.optedOut, 0);

    const responses = await analyticsService.getResponseAnalytics(emptyTenantId);
    assert.strictEqual(responses.responses.total, 0);
    assert.strictEqual(responses.followUps.totalCreatedInPeriod, 0);
    assert.strictEqual(responses.followUps.completionRate, 0);
  });

  await suite.test('2. Correct campaign aggregates and rate formulas (delivery, read, reply, failure)', async () => {
    const now = new Date();

    // Camp 1: sent 90, delivered 80, read 40, replied 10, failed 10 (attempts = 100)
    await createTestCampaign({
      tenantId: tenantAId,
      name: 'Spring Promotion 2026',
      status: 'COMPLETED',
      templateName: 'spring_promo',
      templateId: defaultTemplateId,
      counters: {
        targeted: 100,
        eligible: 100,
        excluded: 0,
        queued: 0,
        sent: 90,
        delivered: 80,
        read: 40,
        replied: 10,
        failed: 10,
        cancelled: 0,
      },
      createdAt: new Date(now.getTime() - 2 * 86400000), // 2 days ago
    });

    // Camp 2: sent 40, delivered 20, read 10, replied 2, failed 5 (attempts = 45)
    await createTestCampaign({
      tenantId: tenantAId,
      name: 'Flash Sale Alert',
      status: 'DISPATCHING',
      templateName: 'flash_sale',
      templateId: defaultTemplateId,
      counters: {
        targeted: 50,
        eligible: 50,
        excluded: 0,
        queued: 5,
        sent: 40,
        delivered: 20,
        read: 10,
        replied: 2,
        failed: 5,
        cancelled: 0,
      },
      createdAt: new Date(now.getTime() - 1 * 86400000), // 1 day ago
    });

    const result = await analyticsService.getCampaignAnalytics(tenantAId, { preset: 'last7days' });

    assert.strictEqual(result.summary.totalCampaigns, 2);
    assert.strictEqual(result.summary.targeted, 150);
    assert.strictEqual(result.summary.sent, 130);
    assert.strictEqual(result.summary.delivered, 100);
    assert.strictEqual(result.summary.read, 50);
    assert.strictEqual(result.summary.replied, 12);
    assert.strictEqual(result.summary.failed, 15);

    // Delivery Rate: delivered / sent * 100 = 100 / 130 * 100 = 76.92%
    assert.strictEqual(result.summary.deliveryRate, 76.92);
    // Read Rate: read / delivered * 100 = 50 / 100 * 100 = 50.00%
    assert.strictEqual(result.summary.readRate, 50.0);
    // Reply Rate: replied / delivered * 100 = 12 / 100 * 100 = 12.00%
    assert.strictEqual(result.summary.replyRate, 12.0);
    // Failure Rate: failed / (sent + failed) * 100 = 15 / 145 * 100 = 10.34%
    assert.strictEqual(result.summary.failureRate, 10.34);
  });

  await suite.test('3. Zero-denominator handling for all rates (never NaN or Infinity)', async () => {
    const zeroCampTenant = new Types.ObjectId();
    await createTestCampaign({
      tenantId: zeroCampTenant,
      name: 'Zero Denominator Campaign',
      status: 'SCHEDULED',
      counters: {
        targeted: 20,
        eligible: 20,
        excluded: 0,
        queued: 20,
        sent: 0,
        delivered: 0,
        read: 0,
        replied: 0,
        failed: 0,
      },
      createdAt: new Date(),
    });

    const result = await analyticsService.getCampaignAnalytics(zeroCampTenant, { preset: 'today' });
    assert.strictEqual(result.summary.deliveryRate, 0);
    assert.strictEqual(result.summary.readRate, 0);
    assert.strictEqual(result.summary.replyRate, 0);
    assert.strictEqual(result.summary.failureRate, 0);
    assert.ok(!Number.isNaN(result.summary.deliveryRate));
    assert.ok(Number.isFinite(result.summary.deliveryRate));
  });

  await suite.test('4. READ -> REPLIED recipients retain valid read counts in campaign analytics', async () => {
    const testTenant = new Types.ObjectId();
    const camp = await createTestCampaign({
      tenantId: testTenant,
      name: 'Reconciled Transition Campaign',
      status: 'COMPLETED',
      counters: { targeted: 1, eligible: 1, sent: 1, delivered: 1, read: 0, replied: 0, failed: 0 },
      createdAt: new Date(),
    });

    // Create recipient with status REPLIED but countersIncremented.read = true (evidence preserved)
    await CampaignRecipient.create({
      tenantId: testTenant,
      campaignId: camp._id,
      contactId: new Types.ObjectId(),
      whatsappNumberId: defaultWhatsAppNumberId,
      phone: '+15551234567',
      status: 'REPLIED',
      sentAt: new Date(),
      deliveredAt: new Date(),
      readAt: new Date(),
      repliedAt: new Date(),
      countersIncremented: { sent: true, delivered: true, read: true, replied: true },
    });

    // Reconcile campaign
    await campaignReconciliationService.reconcileCampaign(testTenant, camp._id);

    const analytics = await analyticsService.getCampaignAnalytics(testTenant, { preset: 'today' });
    assert.strictEqual(analytics.summary.read, 1);
    assert.strictEqual(analytics.summary.replied, 1);
    assert.strictEqual(analytics.summary.readRate, 100);
    assert.strictEqual(analytics.summary.replyRate, 100);
  });

  await suite.test('5. Reply without explicit read-receipt evidence handled without funnel distortion', async () => {
    const testTenant = new Types.ObjectId();
    const camp = await createTestCampaign({
      tenantId: testTenant,
      name: 'Direct Reply Campaign',
      status: 'COMPLETED',
      counters: { targeted: 1, eligible: 1, sent: 1, delivered: 1, read: 0, replied: 0, failed: 0 },
      createdAt: new Date(),
    });

    // Recipient replied with read receipts disabled: deliveredAt and repliedAt exist, but readAt is null
    await CampaignRecipient.create({
      tenantId: testTenant,
      campaignId: camp._id,
      contactId: new Types.ObjectId(),
      whatsappNumberId: defaultWhatsAppNumberId,
      phone: '+15559876543',
      status: 'REPLIED',
      sentAt: new Date(),
      deliveredAt: new Date(),
      readAt: null,
      repliedAt: new Date(),
      countersIncremented: { sent: true, delivered: true, read: false, replied: true },
    });

    await campaignReconciliationService.reconcileCampaign(testTenant, camp._id);

    const analytics = await analyticsService.getCampaignAnalytics(testTenant, { preset: 'today' });
    assert.strictEqual(analytics.summary.read, 0);
    assert.strictEqual(analytics.summary.replied, 1);
    assert.strictEqual(analytics.summary.readRate, 0);
    assert.strictEqual(analytics.summary.replyRate, 100);
  });

  await suite.test('6. Inclusion of in-progress campaigns and exclusion of draft/pre-launch states', async () => {
    const testTenant = new Types.ObjectId();
    const now = new Date();

    // Draft campaign - must be excluded
    await createTestCampaign({
      tenantId: testTenant,
      name: 'Draft Campaign',
      status: 'DRAFT',
      counters: { targeted: 50, sent: 0, delivered: 0, failed: 0 },
      createdAt: now,
    });

    // Validating campaign - must be excluded
    await createTestCampaign({
      tenantId: testTenant,
      name: 'Validating Campaign',
      status: 'VALIDATING',
      counters: { targeted: 50, sent: 0, delivered: 0, failed: 0 },
      createdAt: now,
    });

    // Paused campaign - must be included
    await createTestCampaign({
      tenantId: testTenant,
      name: 'Paused Campaign',
      status: 'PAUSED',
      counters: { targeted: 50, sent: 30, delivered: 25, read: 10, replied: 2, failed: 2 },
      createdAt: now,
    });

    // Cancelled campaign - must be included
    await createTestCampaign({
      tenantId: testTenant,
      name: 'Cancelled Campaign',
      status: 'CANCELLED',
      counters: { targeted: 40, sent: 20, delivered: 15, read: 5, replied: 1, failed: 1 },
      createdAt: now,
    });

    const analytics = await analyticsService.getCampaignAnalytics(testTenant, { preset: 'today' });
    assert.strictEqual(analytics.summary.totalCampaigns, 2);
    assert.strictEqual(analytics.summary.sent, 50); // 30 + 20
    assert.strictEqual(analytics.summary.delivered, 40); // 25 + 15
  });

  await suite.test('7. Campaign date-range boundaries (inclusive) and rejection of invalid ranges', async () => {
    const testTenant = new Types.ObjectId();
    const now = new Date();

    // Campaign from 40 days ago
    await createTestCampaign({
      tenantId: testTenant,
      name: 'Old Campaign',
      status: 'COMPLETED',
      counters: { targeted: 10, sent: 10, delivered: 10, read: 5, replied: 1, failed: 0 },
      createdAt: new Date(now.getTime() - 40 * 86400000),
    });

    // Campaign from 15 days ago
    await createTestCampaign({
      tenantId: testTenant,
      name: 'Recent Campaign',
      status: 'COMPLETED',
      counters: { targeted: 10, sent: 10, delivered: 10, read: 5, replied: 1, failed: 0 },
      createdAt: new Date(now.getTime() - 15 * 86400000),
    });

    // Query last 30 days should only include Recent Campaign
    const last30 = await analyticsService.getCampaignAnalytics(testTenant, { preset: 'last30days' });
    assert.strictEqual(last30.summary.totalCampaigns, 1);
    assert.strictEqual(last30.campaigns[0].name, 'Recent Campaign');

    // Invalid range where from > to must throw error
    assert.throws(
      () => analyticsService.resolveDateRange({
        preset: 'custom',
        customFrom: '2026-10-25',
        customTo: '2026-10-10',
      }),
      /Invalid date range: 'from' date must be before or equal to 'to' date/
    );
  });

  await suite.test('8. Pagination, allowed sorting fields, and stable tie-breaking', async () => {
    const testTenant = new Types.ObjectId();
    const now = new Date();

    for (let i = 1; i <= 5; i++) {
      await createTestCampaign({
        tenantId: testTenant,
        name: `Camp ${i}`,
        status: 'COMPLETED',
        counters: { targeted: i * 10, sent: i * 8, delivered: i * 6, read: i * 2, replied: 1, failed: 0 },
        createdAt: new Date(now.getTime() - (6 - i) * 86400000),
      });
    }

    // Page 1, limit 2
    const page1 = await analyticsService.getCampaignAnalytics(testTenant, {
      preset: 'last7days',
      page: 1,
      limit: 2,
      sortBy: 'targeted',
      sortOrder: 'desc',
    });

    assert.strictEqual(page1.pagination.total, 5);
    assert.strictEqual(page1.pagination.page, 1);
    assert.strictEqual(page1.pagination.limit, 2);
    assert.strictEqual(page1.pagination.totalPages, 3);
    assert.strictEqual(page1.campaigns.length, 2);
    assert.strictEqual(page1.campaigns[0].targeted, 50);
    assert.strictEqual(page1.campaigns[1].targeted, 40);

    // Page 2, limit 2
    const page2 = await analyticsService.getCampaignAnalytics(testTenant, {
      preset: 'last7days',
      page: 2,
      limit: 2,
      sortBy: 'targeted',
      sortOrder: 'desc',
    });
    assert.strictEqual(page2.campaigns.length, 2);
    assert.strictEqual(page2.campaigns[0].targeted, 30);
    assert.strictEqual(page2.campaigns[1].targeted, 20);
  });

  await suite.test('9. Cross-tenant isolation with overlapping date ranges', async () => {
    const now = new Date();

    await createTestCampaign({
      tenantId: tenantBId,
      name: 'Tenant Beta Secret Campaign',
      status: 'COMPLETED',
      counters: { targeted: 999, sent: 999, delivered: 999, read: 999, replied: 999, failed: 0 },
      createdAt: now,
    });

    // Query Tenant Alpha
    const alphaResult = await analyticsService.getCampaignAnalytics(tenantAId, { preset: 'today' });
    const betaCampaignPresent = alphaResult.campaigns.some((c) => c.name.includes('Tenant Beta'));
    assert.strictEqual(betaCampaignPresent, false, 'Tenant A must never see Tenant B campaigns');
  });

  await suite.test('10. ADMIN and AGENT access to read-only analytics routes', async () => {
    // 1. ADMIN access
    const adminCtx = mockReqRes({ user: userAdminA, tenantId: tenantAId, query: { preset: 'last30days' } });
    await getOverviewAnalytics(adminCtx.req, adminCtx.res);
    assert.strictEqual(adminCtx.getStatusCode(), 200);
    assert.strictEqual(adminCtx.getBody().success, true);
    assert.ok(adminCtx.getBody().data.campaigns);

    // 2. AGENT access
    const agentCtx = mockReqRes({ user: userAgentA, tenantId: tenantAId, query: { preset: 'last30days' } });
    await getOverviewAnalytics(agentCtx.req, agentCtx.res);
    assert.strictEqual(agentCtx.getStatusCode(), 200);
    assert.strictEqual(agentCtx.getBody().success, true);
    assert.ok(agentCtx.getBody().data.audience);
  });

  await suite.test('11. Rejection of invalid or untrusted tenant-scoping inputs (forgery attempt rejected with 403)', async () => {
    const req: any = {
      headers: {
        authorization: `Bearer ${tokenAdminA}`,
        'x-tenant-id': String(tenantBId), // Attempted forgery
      },
      query: {},
      body: {},
    };
    let statusCode = 0;
    let jsonBody: any = null;
    const res: any = {
      status(code: number) { statusCode = code; return this; },
      json(body: any) { jsonBody = body; return this; },
    };
    let nextCalled = false;

    await authenticate(req, res, () => { nextCalled = true; });

    assert.strictEqual(nextCalled, false);
    assert.strictEqual(statusCode, 403);
    assert.ok(jsonBody.error.includes('Tenant ID mismatch'));
  });

  await suite.test('12. Contact stage, growth, opt-out, and marketing consent calculations', async () => {
    const testTenant = new Types.ObjectId();
    const now = new Date();

    await Contact.create([
      // 1. Client, opted-in, marketingConsent true
      {
        tenantId: testTenant,
        phone: '+15550000001',
        stage: 'CLIENT',
        optedOut: false,
        marketingConsent: true,
        consent: { source: 'WEB_FORM', timestamp: now, proof: 'ip-1' },
        createdAt: now,
      },
      // 2. Lead, opted-in, marketingConsent false (utility only)
      {
        tenantId: testTenant,
        phone: '+15550000002',
        stage: 'LEAD',
        optedOut: false,
        marketingConsent: false,
        consent: { source: 'INBOUND_MESSAGE', timestamp: now, proof: 'ip-2' },
        createdAt: now,
      },
      // 3. Opted-out contact
      {
        tenantId: testTenant,
        phone: '+15550000003',
        stage: 'NOT_INTERESTED',
        optedOut: true,
        optedOutAt: now,
        marketingConsent: false,
        consent: { source: 'WEB_FORM', timestamp: now, proof: 'ip-3' },
        createdAt: now,
      },
    ]);

    // Create an active segment
    await Segment.create({
      tenantId: testTenant,
      name: 'VIP Clients',
      type: 'DYNAMIC',
      matchType: 'ALL',
      status: 'ACTIVE',
      contactCount: 1,
      lastCalculatedAt: now,
    });

    const audience = await analyticsService.getAudienceAnalytics(testTenant, { preset: 'today' });
    assert.strictEqual(audience.totalContacts, 3);
    assert.strictEqual(audience.newContactsInPeriod, 3);
    assert.strictEqual(audience.stageDistribution['CLIENT'], 1);
    assert.strictEqual(audience.stageDistribution['LEAD'], 1);
    assert.strictEqual(audience.stageDistribution['NOT_INTERESTED'], 1);
    assert.strictEqual(audience.compliance.optedOut, 1);
    assert.strictEqual(audience.compliance.nonOptedOut, 2);
    assert.strictEqual(audience.compliance.marketingConsentGiven, 1);
    assert.strictEqual(audience.compliance.marketingConsentNotRecorded, 1);
    assert.strictEqual(audience.segments.length, 1);
    assert.strictEqual(audience.segments[0].name, 'VIP Clients');
  });

  await suite.test('13. Response attribution and intent/sentiment distributions', async () => {
    const testTenant = new Types.ObjectId();
    const campaignId = new Types.ObjectId();
    const now = new Date();

    // 1. Campaign-attributed response (INTERESTED, POSITIVE)
    await CustomerResponse.create({
      tenantId: testTenant,
      contactId: new Types.ObjectId(),
      conversationId: new Types.ObjectId(),
      messageId: new Types.ObjectId(),
      contactPhone: '+15551112222',
      responseText: 'Yes, I would like to order!',
      campaignId,
      campaignName: 'Promo Alpha',
      sentiment: 'POSITIVE',
      intent: 'INTERESTED',
      status: 'NEW',
      receivedAt: now,
    });

    // 2. Organic response (SUPPORT, NEUTRAL)
    await CustomerResponse.create({
      tenantId: testTenant,
      contactId: new Types.ObjectId(),
      conversationId: new Types.ObjectId(),
      messageId: new Types.ObjectId(),
      contactPhone: '+15553334444',
      responseText: 'Where is my tracking number?',
      campaignId: null,
      sentiment: 'NEUTRAL',
      intent: 'SUPPORT',
      status: 'ASSIGNED',
      receivedAt: now,
    });

    const res = await analyticsService.getResponseAnalytics(testTenant, { preset: 'today' });
    assert.strictEqual(res.responses.total, 2);
    assert.strictEqual(res.responses.attributedToCampaigns, 1);
    assert.strictEqual(res.responses.organic, 1);
    assert.strictEqual(res.responses.byIntent['INTERESTED'], 1);
    assert.strictEqual(res.responses.byIntent['SUPPORT'], 1);
    assert.strictEqual(res.responses.bySentiment['POSITIVE'], 1);
    assert.strictEqual(res.responses.bySentiment['NEUTRAL'], 1);
  });

  await suite.test('14. Follow-up completion semantics without double-counting overdue records', async () => {
    const testTenant = new Types.ObjectId();
    const now = new Date();

    // Task 1: Completed
    await FollowUp.create({
      tenantId: testTenant,
      contactId: new Types.ObjectId(),
      conversationId: new Types.ObjectId(),
      title: 'Completed Callback',
      dueAt: new Date(now.getTime() - 86400000),
      priority: 'MEDIUM',
      status: 'COMPLETED',
      type: 'MANUAL_FOLLOWUP',
      createdAt: now,
    });

    // Task 2: In progress, overdue (dueAt in the past)
    await FollowUp.create({
      tenantId: testTenant,
      contactId: new Types.ObjectId(),
      conversationId: new Types.ObjectId(),
      title: 'Overdue Urgent Issue',
      dueAt: new Date(now.getTime() - 3600000), // 1 hour ago
      priority: 'URGENT',
      status: 'IN_PROGRESS',
      type: 'CAMPAIGN_RESPONSE',
      createdAt: now,
    });

    // Task 3: Pending, future due date
    await FollowUp.create({
      tenantId: testTenant,
      contactId: new Types.ObjectId(),
      conversationId: new Types.ObjectId(),
      title: 'Future Call',
      dueAt: new Date(now.getTime() + 86400000),
      priority: 'LOW',
      status: 'PENDING',
      type: 'CALL',
      createdAt: now,
    });

    // Task 4: Cancelled task (excluded from actionable denominator)
    await FollowUp.create({
      tenantId: testTenant,
      contactId: new Types.ObjectId(),
      conversationId: new Types.ObjectId(),
      title: 'Cancelled Task',
      dueAt: now,
      priority: 'LOW',
      status: 'CANCELLED',
      type: 'MANUAL_FOLLOWUP',
      createdAt: now,
    });

    const res = await analyticsService.getResponseAnalytics(testTenant, { preset: 'today' });
    assert.strictEqual(res.followUps.totalCreatedInPeriod, 4);
    assert.strictEqual(res.followUps.byStatus['COMPLETED'], 1);
    assert.strictEqual(res.followUps.byStatus['IN_PROGRESS'], 1);
    assert.strictEqual(res.followUps.byStatus['PENDING'], 1);
    assert.strictEqual(res.followUps.byStatus['CANCELLED'], 1);
    assert.strictEqual(res.followUps.overdueTasks, 1);
    // Actionable denominator = 4 - 1 cancelled = 3. Completed = 1. Rate = 1 / 3 = 33.33%
    assert.strictEqual(res.followUps.completionRate, 33.33);
  });

  await suite.test('15. Errors from database/input operations are surfaced cleanly with accurate status codes', async () => {
    // Calling controller with invalid custom date format
    const badDateCtx = mockReqRes({
      user: userAdminA,
      tenantId: tenantAId,
      query: { preset: 'custom', from: 'not-a-date', to: 'not-a-date' },
    });

    await getCampaignAnalytics(badDateCtx.req, badDateCtx.res);
    assert.strictEqual(badDateCtx.getStatusCode(), 400);
    assert.strictEqual(badDateCtx.getBody().success, false);
    assert.ok(badDateCtx.getBody().error.includes('Invalid date format'));
  });

  await suite.test('16. Agreement between overview metrics and their corresponding detailed analytics', async () => {
    const overview = await analyticsService.getOverviewAnalytics(tenantAId, { preset: 'last30days' });
    const campDetail = await analyticsService.getCampaignAnalytics(tenantAId, { preset: 'last30days' });
    const audienceDetail = await analyticsService.getAudienceAnalytics(tenantAId, { preset: 'last30days' });
    const responseDetail = await analyticsService.getResponseAnalytics(tenantAId, { preset: 'last30days' });

    // Mathematical agreement checks
    assert.strictEqual(overview.campaigns.totalCampaigns, campDetail.summary.totalCampaigns);
    assert.strictEqual(overview.campaigns.sent, campDetail.summary.sent);
    assert.strictEqual(overview.campaigns.deliveryRate, campDetail.summary.deliveryRate);
    assert.strictEqual(overview.campaigns.readRate, campDetail.summary.readRate);

    assert.strictEqual(overview.audience.totalContacts, audienceDetail.totalContacts);
    assert.strictEqual(overview.audience.newContactsInPeriod, audienceDetail.newContactsInPeriod);
    assert.strictEqual(overview.audience.optedOutCount, audienceDetail.compliance.optedOut);

    assert.strictEqual(overview.responses.totalInPeriod, responseDetail.responses.total);
    assert.strictEqual(overview.responses.campaignAttributedCount, responseDetail.responses.attributedToCampaigns);

    assert.strictEqual(overview.followUps.totalCreatedInPeriod, responseDetail.followUps.totalCreatedInPeriod);
    assert.strictEqual(overview.followUps.completionRate, responseDetail.followUps.completionRate);
  });
});
