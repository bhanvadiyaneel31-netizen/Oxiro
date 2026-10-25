import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose, { Types } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

import {
  Tenant,
  User,
  Contact,
  CampaignRecipient,
  Subscription,
  Invoice,
  UpgradeInquiry,
} from '../src/models';

import { billingService } from '../src/services/billing/billing.service';
import { quotaService } from '../src/services/billing/quota.service';
import {
  getOverview,
  getPlans,
  getInvoices,
  submitUpgradeInquiry,
} from '../src/controllers/billing.controller';
import { requireRole } from '../src/middleware/auth.middleware';
import { getTrialDurationDays, PLANS_CATALOG } from '../src/config/plans.config';

/**
 * ============================================================================
 * BILLING & SUBSCRIPTION MANAGEMENT VERIFICATION SUITE
 * ============================================================================
 */
test('▶ Billing & Subscription Management Verification Suite', async (suite) => {
  let mongod: MongoMemoryServer | null = null;

  let tenantAId: Types.ObjectId;
  let tenantBId: Types.ObjectId;
  let suspendedTenantId: Types.ObjectId;
  let adminUserA: any;
  let agentUserA: any;

  const mockReqRes = (options: {
    user?: any;
    query?: any;
    body?: any;
    headers?: any;
  }) => {
    let statusCode = 200;
    let jsonBody: any = null;

    const req: any = {
      user: options.user,
      query: options.query || {},
      body: options.body || {},
      headers: options.headers || {},
      params: {},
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
    process.env.JWT_SECRET = 'test_jwt_secret_billing_suite_secure_1234567890';
    delete process.env.ENFORCE_TRANSACTIONS;

    if (mongoose.connection.readyState !== 1) {
      if (mongoose.connection.readyState !== 0) {
        await mongoose.disconnect();
      }
      mongod = await MongoMemoryServer.create();
      await mongoose.connect(mongod.getUri());
    }

    await Subscription.syncIndexes();
    await Invoice.syncIndexes();
    await UpgradeInquiry.syncIndexes();

    tenantAId = new Types.ObjectId();
    tenantBId = new Types.ObjectId();
    suspendedTenantId = new Types.ObjectId();

    await Tenant.create([
      {
        _id: tenantAId,
        name: 'Tenant Alpha Billing',
        slug: `tenant-alpha-${Date.now()}`,
        status: 'ACTIVE',
      },
      {
        _id: tenantBId,
        name: 'Tenant Beta Billing',
        slug: `tenant-beta-${Date.now()}`,
        status: 'ACTIVE',
      },
      {
        _id: suspendedTenantId,
        name: 'Tenant Suspended Billing',
        slug: `tenant-suspended-${Date.now()}`,
        status: 'SUSPENDED',
      },
    ]);

    adminUserA = {
      userId: new Types.ObjectId().toString(),
      tenantId: tenantAId.toString(),
      role: 'ADMIN',
      email: 'admin@alpha.com',
    };

    agentUserA = {
      userId: new Types.ObjectId().toString(),
      tenantId: tenantAId.toString(),
      role: 'AGENT',
      email: 'agent@alpha.com',
    };

    await User.create([
      {
        _id: new Types.ObjectId(adminUserA.userId),
        tenantId: tenantAId,
        email: adminUserA.email,
        displayName: 'Admin Alpha',
        role: 'ADMIN',
        status: 'ACTIVE',
      },
      {
        _id: new Types.ObjectId(agentUserA.userId),
        tenantId: tenantAId,
        email: agentUserA.email,
        displayName: 'Agent Alpha',
        role: 'AGENT',
        status: 'ACTIVE',
      },
    ]);
  });

  suite.after(async () => {
    await Subscription.deleteMany({});
    await Invoice.deleteMany({});
    await UpgradeInquiry.deleteMany({});
    await Contact.deleteMany({});
    await CampaignRecipient.deleteMany({});
    await User.deleteMany({});
    await Tenant.deleteMany({});

    if (mongod) {
      await mongoose.disconnect();
      await mongod.stop();
    }
  });

  // 1. A new tenant receives one valid 14-day trial subscription
  await suite.test('1. A new tenant receives one valid 14-day trial subscription', async () => {
    const sub = await billingService.provisionTrialSubscription(tenantAId);
    assert.ok(sub);
    assert.equal(sub.tenantId.toString(), tenantAId.toString());
    assert.equal(sub.planId, 'free_trial');
    assert.equal(sub.status, 'TRIALING');
    assert.ok(sub.trialEndsAt);

    const durationDays = Math.round(
      (sub.trialEndsAt.getTime() - sub.currentPeriodStart.getTime()) / (1000 * 60 * 60 * 24)
    );
    assert.equal(durationDays, 14);
  });

  // 2. Trial duration is configurable
  await suite.test('2. Trial duration is configurable via environment setting', async () => {
    const originalEnv = process.env.TRIAL_DURATION_DAYS;
    try {
      process.env.TRIAL_DURATION_DAYS = '30';
      assert.equal(getTrialDurationDays(), 30);

      const customTenantId = new Types.ObjectId();
      await Tenant.create({
        _id: customTenantId,
        name: 'Tenant Custom Trial',
        slug: `tenant-custom-${Date.now()}`,
        status: 'ACTIVE',
      });

      const sub = await billingService.provisionTrialSubscription(customTenantId);
      const durationDays = Math.round(
        (sub.trialEndsAt!.getTime() - sub.currentPeriodStart.getTime()) / (1000 * 60 * 60 * 24)
      );
      assert.equal(durationDays, 30);
    } finally {
      if (originalEnv !== undefined) {
        process.env.TRIAL_DURATION_DAYS = originalEnv;
      } else {
        delete process.env.TRIAL_DURATION_DAYS;
      }
    }
  });

  // 3. Repeated provisioning is idempotent
  await suite.test('3. Repeated provisioning is idempotent', async () => {
    const sub1 = await billingService.provisionTrialSubscription(tenantAId);
    const sub2 = await billingService.provisionTrialSubscription(tenantAId);

    assert.equal(sub1._id.toString(), sub2._id.toString());
    const count = await Subscription.countDocuments({ tenantId: tenantAId });
    assert.equal(count, 1);
  });

  // 4. Concurrent subscription provisioning does not create duplicate records
  await suite.test('4. Concurrent subscription provisioning does not create duplicate records', async () => {
    const testTenantId = new Types.ObjectId();
    await Tenant.create({
      _id: testTenantId,
      name: 'Tenant Concurrent Test',
      slug: `tenant-concurrent-${Date.now()}`,
      status: 'ACTIVE',
    });

    const results = await Promise.all([
      billingService.provisionTrialSubscription(testTenantId),
      billingService.provisionTrialSubscription(testTenantId),
      billingService.provisionTrialSubscription(testTenantId),
      billingService.provisionTrialSubscription(testTenantId),
      billingService.provisionTrialSubscription(testTenantId),
    ]);

    const firstId = results[0]._id.toString();
    for (const r of results) {
      assert.equal(r._id.toString(), firstId);
    }

    const count = await Subscription.countDocuments({ tenantId: testTenantId });
    assert.equal(count, 1);
  });

  // 5. Provisioning recovery when the tenant exists but the subscription does not
  await suite.test('5. Provisioning recovery when tenant exists but subscription does not', async () => {
    const unprovisionedTenantId = new Types.ObjectId();
    await Tenant.create({
      _id: unprovisionedTenantId,
      name: 'Tenant Recovery Test',
      slug: `tenant-recovery-${Date.now()}`,
      status: 'ACTIVE',
    });

    // Verify subscription does not exist yet
    const beforeSub = await Subscription.findOne({ tenantId: unprovisionedTenantId });
    assert.equal(beforeSub, null);

    // Calling getOrCreateSubscription recovers automatically
    const recoveredSub = await billingService.getOrCreateSubscription(unprovisionedTenantId);
    assert.ok(recoveredSub);
    assert.equal(recoveredSub.tenantId.toString(), unprovisionedTenantId.toString());
    assert.equal(recoveredSub.status, 'TRIALING');
  });

  // 6. Legacy tenants do not receive an unintended fresh trial
  await suite.test('6. Legacy tenants do not receive an unintended fresh trial', async () => {
    const legacyTenantId = new Types.ObjectId();
    // Tenant created 30 days ago
    const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    await Tenant.create({
      _id: legacyTenantId,
      name: 'Legacy Tenant 30 Days Ago',
      slug: `tenant-legacy-${Date.now()}`,
      status: 'ACTIVE',
      createdAt: thirtyDaysAgo,
    });

    const sub = await billingService.provisionTrialSubscription(legacyTenantId, thirtyDaysAgo);
    assert.ok(sub);
    // Because 30 days > 14 days, trial has already lapsed
    assert.equal(sub.status, 'EXPIRED');
    assert.ok(sub.trialEndsAt!.getTime() < Date.now());
  });

  // 7. Suspended tenants remain suspended
  await suite.test('7. Suspended tenants remain suspended after billing operations', async () => {
    const sub = await billingService.getOrCreateSubscription(suspendedTenantId);
    assert.ok(sub);

    const tenant = await Tenant.findById(suspendedTenantId);
    assert.equal(tenant?.status, 'SUSPENDED');
  });

  // 8. ADMIN can access billing endpoints
  await suite.test('8. ADMIN can access billing endpoints', async () => {
    const { req, res, getStatusCode, getBody } = mockReqRes({ user: adminUserA });
    await getOverview(req, res);

    assert.equal(getStatusCode(), 200);
    assert.equal(getBody().success, true);
    assert.ok(getBody().data.subscription);
    assert.ok(getBody().data.plan);
    assert.ok(getBody().data.usage);
  });

  // 9. AGENT receives 403 Forbidden
  await suite.test('9. AGENT receives 403 Forbidden', async () => {
    let nextCalled = false;
    const { req, res, getStatusCode, getBody } = mockReqRes({ user: agentUserA });

    const middleware = requireRole('ADMIN');
    await middleware(req, res, () => {
      nextCalled = true;
    });

    assert.equal(nextCalled, false);
    assert.equal(getStatusCode(), 403);
    assert.equal(getBody().success, false);
    assert.match(getBody().error, /Forbidden/i);
  });

  // 10. Unauthenticated requests receive 401 Unauthorized
  await suite.test('10. Unauthenticated requests receive 401 Unauthorized', async () => {
    const { req, res, getStatusCode, getBody } = mockReqRes({ user: null });
    await getOverview(req, res);

    assert.equal(getStatusCode(), 401);
    assert.equal(getBody().success, false);
  });

  // 11. Tenant ID forgery and cross-tenant access are rejected
  await suite.test('11. Tenant ID forgery and cross-tenant access are rejected', async () => {
    // Admin A tries to pass query or header for Tenant B
    const { req, res, getStatusCode, getBody } = mockReqRes({
      user: adminUserA,
      query: { tenantId: tenantBId.toString() },
    });
    await getOverview(req, res);

    assert.equal(getStatusCode(), 200);
    // Data must belong exclusively to tenantAId
    assert.equal(getBody().data.subscription.tenantId.toString(), tenantAId.toString());
  });

  // 12. Contact and active-seat usage calculations are correct
  await suite.test('12. Contact and active-seat usage calculations are correct', async () => {
    await Contact.create([
      { tenantId: tenantAId, phone: '+12345678901' },
      { tenantId: tenantAId, phone: '+12345678902' },
      { tenantId: tenantAId, phone: '+12345678903' },
    ]);

    // Add an inactive user to Tenant A to verify inactive users are not counted as active seats
    await User.create({
      tenantId: tenantAId,
      email: 'inactive@alpha.com',
      displayName: 'Inactive User',
      role: 'AGENT',
      status: 'INACTIVE',
    });

    const usage = await quotaService.getTenantUsage(tenantAId, PLANS_CATALOG.free_trial);
    assert.equal(usage.contacts.current, 3);
    assert.equal(usage.contacts.limit, 500);
    assert.equal(usage.contacts.remainingCapacity, 497);

    // Active seats: adminUserA + agentUserA = 2
    assert.equal(usage.activeSeats.current, 2);
    assert.equal(usage.activeSeats.limit, 2);
    assert.equal(usage.activeSeats.remainingCapacity, 0);
    assert.equal(usage.activeSeats.warning, true); // 100% used triggers informational warning
  });

  // 13. Monthly campaign-message usage uses valid persisted timestamps and does not double-count status transitions
  await suite.test('13. Monthly campaign-message usage uses valid persisted timestamps and does not double count', async () => {
    const now = new Date();
    const defaultWhatsAppNumberId = new Types.ObjectId();
    const defaultCampaignId = new Types.ObjectId();

    // Recipient 1: Sent this month, transitioned to DELIVERED
    await CampaignRecipient.create({
      tenantId: tenantAId,
      campaignId: defaultCampaignId,
      contactId: new Types.ObjectId(),
      whatsappNumberId: defaultWhatsAppNumberId,
      phone: '+12345678911',
      status: 'DELIVERED',
      sentAt: new Date(now.getTime() - 2000),
      deliveredAt: new Date(now.getTime() - 1000),
    });

    // Recipient 2: Sent this month, transitioned to READ
    await CampaignRecipient.create({
      tenantId: tenantAId,
      campaignId: defaultCampaignId,
      contactId: new Types.ObjectId(),
      whatsappNumberId: defaultWhatsAppNumberId,
      phone: '+12345678912',
      status: 'READ',
      sentAt: new Date(now.getTime() - 4000),
      readAt: new Date(now.getTime() - 1000),
    });

    // Recipient 3: Sent last month (should NOT be counted in current month)
    const lastMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 15));
    await CampaignRecipient.create({
      tenantId: tenantAId,
      campaignId: defaultCampaignId,
      contactId: new Types.ObjectId(),
      whatsappNumberId: defaultWhatsAppNumberId,
      phone: '+12345678913',
      status: 'SENT',
      sentAt: lastMonth,
    });

    // Recipient 4: Failed before dispatch (no sentAt)
    await CampaignRecipient.create({
      tenantId: tenantAId,
      campaignId: defaultCampaignId,
      contactId: new Types.ObjectId(),
      whatsappNumberId: defaultWhatsAppNumberId,
      phone: '+12345678914',
      status: 'FAILED',
      failedAt: now,
    });

    const usage = await quotaService.getTenantUsage(tenantAId, PLANS_CATALOG.free_trial);
    assert.equal(usage.monthlyCampaignMessages.current, 2);
    assert.equal(usage.monthlyCampaignMessages.limit, 1000);
    assert.equal(usage.monthlyCampaignMessages.remainingCapacity, 998);
  });

  // 14. Missing or unconfigured quotas are represented correctly
  await suite.test('14. Missing or unconfigured quotas are represented correctly', async () => {
    const usage = await quotaService.getTenantUsage(tenantAId, PLANS_CATALOG.enterprise);

    assert.equal(usage.contacts.isConfigured, false);
    assert.equal(usage.contacts.limit, null);
    assert.equal(usage.contacts.remainingCapacity, null);
    assert.equal(usage.contacts.warning, false);

    assert.equal(usage.activeSeats.isConfigured, false);
    assert.equal(usage.monthlyCampaignMessages.isConfigured, false);
  });

  // 15. Invoice history is empty without genuine invoice records
  await suite.test('15. Invoice history is empty without genuine invoice records', async () => {
    const { req, res, getStatusCode, getBody } = mockReqRes({ user: adminUserA });
    await getInvoices(req, res);

    assert.equal(getStatusCode(), 200);
    assert.equal(getBody().success, true);
    assert.deepEqual(getBody().data, []);
    assert.equal(getBody().meta.total, 0);
  });

  // 16. Invoice queries cannot expose another tenant's records
  await suite.test('16. Invoice queries cannot expose another tenant records', async () => {
    await Invoice.create([
      {
        tenantId: tenantAId,
        invoiceNumber: 'INV-ALPHA-001',
        amountMinorUnits: 2500,
        currency: 'USD',
        status: 'PAID',
        issuedAt: new Date(),
      },
      {
        tenantId: tenantBId,
        invoiceNumber: 'INV-BETA-001',
        amountMinorUnits: 9900,
        currency: 'USD',
        status: 'OPEN',
        issuedAt: new Date(),
      },
    ]);

    const { req, res, getStatusCode, getBody } = mockReqRes({ user: adminUserA });
    await getInvoices(req, res);

    assert.equal(getStatusCode(), 200);
    assert.equal(getBody().data.length, 1);
    assert.equal(getBody().data[0].invoiceNumber, 'INV-ALPHA-001');
    assert.equal(getBody().data[0].tenantId.toString(), tenantAId.toString());
  });

  // 17. Invalid pagination and malformed inputs are rejected
  await suite.test('17. Invalid pagination and malformed inputs are rejected', async () => {
    const { req, res, getStatusCode, getBody } = mockReqRes({
      user: adminUserA,
      query: { page: -1, limit: 0 },
    });
    await getInvoices(req, res);

    assert.equal(getStatusCode(), 400);
    assert.equal(getBody().success, false);
    assert.match(getBody().error, /Invalid pagination/i);
  });

  // 18. Subscription and usage read failures produce meaningful errors rather than fabricated data
  await suite.test('18. Subscription read failures produce meaningful errors rather than fabricated data', async () => {
    const nonexistentTenantId = new Types.ObjectId();
    await assert.rejects(
      async () => {
        await billingService.getOrCreateSubscription(nonexistentTenantId);
      },
      { message: 'Tenant not found' }
    );
  });

  // 19. Billing services cannot suspend a tenant or block webhook processing as a side effect
  await suite.test('19. Billing services cannot suspend a tenant or block webhooks as a side effect', async () => {
    const tenantBefore = await Tenant.findById(tenantAId);
    assert.equal(tenantBefore?.status, 'ACTIVE');

    // Simulate an expired trial
    await Subscription.updateOne(
      { tenantId: tenantAId },
      { $set: { status: 'EXPIRED', trialEndsAt: new Date(Date.now() - 1000) } }
    );

    const overview = await billingService.getBillingOverview(tenantAId);
    assert.equal(overview.subscription.status, 'EXPIRED');

    // Verify tenant status is STILL 'ACTIVE'
    const tenantAfter = await Tenant.findById(tenantAId);
    assert.equal(tenantAfter?.status, 'ACTIVE');
  });

  // 20. Upgrade inquiries do not create subscriptions or claim payments occurred
  await suite.test('20. Upgrade inquiries do not create subscriptions or claim payments occurred', async () => {
    const { req, res, getStatusCode, getBody } = mockReqRes({
      user: adminUserA,
      body: {
        requestedPlanId: 'growth',
        contactEmail: 'admin@alpha.com',
        companyName: 'Alpha Corp',
        contactPhone: '+1234567890',
        notes: 'Interested in growth plan features.',
      },
    });

    await submitUpgradeInquiry(req, res);

    assert.equal(getStatusCode(), 200);
    assert.equal(getBody().success, true);
    assert.ok(getBody().data.inquiryId);
    assert.match(getBody().data.message, /Growth Plan/i);

    // Verify an inquiry record was created with status PENDING
    const inquiry = await UpgradeInquiry.findById(getBody().data.inquiryId);
    assert.ok(inquiry);
    assert.equal(inquiry.status, 'PENDING');
    assert.equal(inquiry.requestedPlanId, 'growth');

    // Verify subscription plan was NOT mutated
    const sub = await Subscription.findOne({ tenantId: tenantAId });
    assert.equal(sub?.planId, 'free_trial');

    // Verify NO paid invoices were created
    const paidInvoices = await Invoice.countDocuments({
      tenantId: tenantAId,
      status: 'PAID',
    });
    // Alpha only has the 1 genuine invoice from test 16
    assert.equal(paidInvoices, 1);

    // Test debouncing duplicate inquiry within 24h
    const { req: req2, res: res2, getStatusCode: getCode2, getBody: getBody2 } = mockReqRes({
      user: adminUserA,
      body: {
        requestedPlanId: 'growth',
        contactEmail: 'admin@alpha.com',
      },
    });
    await submitUpgradeInquiry(req2, res2);
    assert.equal(getCode2(), 200);
    assert.equal(getBody2().data.isDuplicate, true);
  });
});
