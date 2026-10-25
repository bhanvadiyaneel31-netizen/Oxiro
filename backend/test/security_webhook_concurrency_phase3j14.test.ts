import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'http';
import mongoose, { Types } from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { app } from '../src/server';
import {
  processOutboundJob,
  setOutboundWorkerTestHooks,
} from '../src/workers/outbound.worker';
import { whatsappOutboundService } from '../src/services/outbound/whatsappOutbound.service';
import { createJwt } from '../src/utils/crypto';
import {
  Tenant,
  User,
  WhatsAppAccount,
  WhatsAppNumber,
  Contact,
  Campaign,
  CampaignRecipient,
  WebhookEvent,
  InboundMessageLedger,
} from '../src/models';

/**
 * ============================================================================
 * PHASE 3J.14 OUTBOUND TRANSACTION ENFORCEMENT & HTTP INTEGRATION TEST SUITE
 * ============================================================================
 * Comprehensive verification of:
 * 1. Outbound Worker Multi-Document Transaction Enforcement:
 *    - Fails job before business writes if transactions are unsupported.
 *    - Propagates retryable error if startSession() or startTransaction() fails;
 *      never continues with undefined session.
 *    - Aborts transaction and rolls back partial state if any operation fails.
 *    - Commits recipient status and campaign counters atomically.
 *    - Prevents double-counting counters on retries.
 *    - Prevents overwriting DELIVERED/READ or reviving terminal states.
 *    - Guarantees session cleanup in finally block.
 *
 * 2. Campaign Reconciliation HTTP Integration Tests (Real Routing & Middleware):
 *    - 401 on unauthenticated requests.
 *    - 403 on authenticated non-admin (AGENT) requests.
 *    - 404 / boundary rejection on cross-tenant access attempts.
 *    - 200 on valid ADMIN requests for tenant's own campaign.
 *    - 400 on invalid campaign ID / 404 on nonexistent campaign.
 *    - Ignores forged request body/query tenantId (enforces authenticated token tenantId).
 *
 * 3. Health Endpoint HTTP Integration Tests:
 *    - /health/live returns 200 process liveness even during DB disconnection.
 *    - /health/ready returns 200 when DB connected, 503 when DB disconnected.
 *    - /health returns 200 with metrics when DB connected, 503 when DB disconnected.
 * ============================================================================
 */

test('▶ Phase 3J.14: Outbound Transaction Enforcement & HTTP Integration Suite', async (t) => {
  let replSet: MongoMemoryReplSet | null = null;
  let httpServer: http.Server | null = null;
  let baseUrl = '';

  const tenantAId = new Types.ObjectId();
  const tenantBId = new Types.ObjectId();
  const phoneNumberId = 'phone-num-3j14';
  const displayPhone = '+15558883314';
  let whatsappNumberDoc: any = null;

  const jwtSecret = process.env.JWT_SECRET || 'test_only_jwt_secret_change_me_32_chars';
  let adminUserA: any = null;
  let agentUserA: any = null;
  let adminUserB: any = null;
  let adminTokenA = '';
  let agentTokenA = '';
  let adminTokenB = '';

  const originalSendTemplate = whatsappOutboundService.sendTemplateMessage;

  const setupEnvironment = async () => {
    replSet = await MongoMemoryReplSet.create({
      replSet: { count: 1, storageEngine: 'wiredTiger' },
    });
    const uri = replSet.getUri();
    await mongoose.connect(uri);

    await Promise.all([
      Tenant.init(),
      User.init(),
      WhatsAppAccount.init(),
      WhatsAppNumber.init(),
      Contact.init(),
      Campaign.init(),
      CampaignRecipient.init(),
      WebhookEvent.init(),
      InboundMessageLedger.init(),
    ]);

    // Create Tenants
    await Tenant.create([
      {
        _id: tenantAId,
        name: 'Tenant A',
        slug: 'tenant-a-3j14',
        plan: 'ENTERPRISE',
        status: 'ACTIVE',
      },
      {
        _id: tenantBId,
        name: 'Tenant B',
        slug: 'tenant-b-3j14',
        plan: 'ENTERPRISE',
        status: 'ACTIVE',
      },
    ]);

    // Create Users
    adminUserA = await User.create({
      tenantId: tenantAId,
      email: 'admin.a@oxiro.test',
      displayName: 'Admin User A',
      role: 'ADMIN',
      status: 'ACTIVE',
    });

    agentUserA = await User.create({
      tenantId: tenantAId,
      email: 'agent.a@oxiro.test',
      displayName: 'Agent User A',
      role: 'AGENT',
      status: 'ACTIVE',
    });

    adminUserB = await User.create({
      tenantId: tenantBId,
      email: 'admin.b@oxiro.test',
      displayName: 'Admin User B',
      role: 'ADMIN',
      status: 'ACTIVE',
    });

    // Create JWT Tokens
    adminTokenA = createJwt({ userId: adminUserA._id.toString(), tenantId: tenantAId.toString(), role: 'ADMIN' }, jwtSecret, 3600);
    agentTokenA = createJwt({ userId: agentUserA._id.toString(), tenantId: tenantAId.toString(), role: 'AGENT' }, jwtSecret, 3600);
    adminTokenB = createJwt({ userId: adminUserB._id.toString(), tenantId: tenantBId.toString(), role: 'ADMIN' }, jwtSecret, 3600);

    const account = await WhatsAppAccount.create({
      tenantId: tenantAId,
      wabaId: 'waba-3j14',
      name: 'WABA 3J.14',
      accessTokenEncrypted: 'mock-encrypted-token',
    });

    whatsappNumberDoc = await WhatsAppNumber.create({
      tenantId: tenantAId,
      whatsappAccountId: account._id,
      phoneNumberId,
      displayPhoneNumber: displayPhone,
      verifiedName: 'Oxiro Support',
      qualityRating: 'GREEN',
      status: 'CONNECTED',
    });

    // Start ephemeral HTTP server on random free port
    httpServer = http.createServer(app);
    await new Promise<void>((resolve) => httpServer!.listen(0, resolve));
    const address = httpServer.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    baseUrl = `http://127.0.0.1:${port}`;
  };

  const defaultTemplateId = new Types.ObjectId();
  const createTestCampaign = async (tenant: Types.ObjectId, name: string, counters: any, status: any = 'DISPATCHING') => {
    return Campaign.create({
      tenantId: tenant,
      name,
      status,
      whatsappNumberId: whatsappNumberDoc._id,
      templateId: defaultTemplateId,
      templateName: 'sample_template',
      counters,
    });
  };

  t.after(async () => {
    whatsappOutboundService.sendTemplateMessage = originalSendTemplate;
    setOutboundWorkerTestHooks(undefined);

    if (httpServer) {
      await new Promise<void>((resolve) => httpServer!.close(() => resolve()));
    }
    await mongoose.disconnect();
    if (replSet) {
      await replSet.stop();
    }
  });

  await setupEnvironment();

  // ==========================================================================
  // SUITE 1: OUTBOUND TRANSACTION ENFORCEMENT & SAFETY
  // ==========================================================================

  await t.test('1. Unsupported transactions topology: job fails immediately before recipient or campaign writes', async () => {
    const contact = await Contact.create({
      tenantId: tenantAId,
      phone: `+1555100${Date.now().toString().slice(-4)}`,
      optedOut: false,
      marketingConsent: true,
    });

    const campaign = await createTestCampaign(tenantAId, 'Unsupported Tx Campaign', {
      queued: 1,
      sent: 0,
      delivered: 0,
      read: 0,
      failed: 0,
    });

    const recipient = await CampaignRecipient.create({
      tenantId: tenantAId,
      campaignId: campaign._id,
      contactId: contact._id,
      whatsappNumberId: whatsappNumberDoc._id,
      phone: contact.phone,
      status: 'QUEUED',
    });

    whatsappOutboundService.sendTemplateMessage = async () => ({
      messageId: new Types.ObjectId().toString(),
      providerMessageId: `wamid.unsupported_${Date.now()}`,
      status: 'accepted',
      contactId: contact._id.toString(),
      conversationId: new Types.ObjectId().toString(),
    });

    const mockJob = {
      data: {
        tenantId: tenantAId.toString(),
        whatsappNumberId: whatsappNumberDoc._id.toString(),
        to: contact.phone,
        type: 'TEMPLATE',
        payload: { templateId: 'tpl-1', templateName: 'test_tpl', language: 'en' },
        contactId: contact._id.toString(),
        attemptContext: { campaignId: campaign._id.toString(), source: 'CAMPAIGN' },
      },
    } as any;

    setOutboundWorkerTestHooks({ simulateUnsupportedTransactions: true });
    try {
      await assert.rejects(
        async () => {
          await processOutboundJob(mockJob);
        },
        /Transactions are not supported by the database topology/
      );

      // INVARIANT: No recipient or campaign writes committed
      const unchangedRecipient = await CampaignRecipient.findById(recipient._id);
      assert.strictEqual(unchangedRecipient?.status, 'QUEUED', 'Recipient must remain QUEUED');
      assert.strictEqual(unchangedRecipient?.providerMessageId, undefined);

      const unchangedCampaign = await Campaign.findById(campaign._id);
      assert.strictEqual(unchangedCampaign?.counters?.sent, 0);
      assert.strictEqual(unchangedCampaign?.counters?.queued, 1);
    } finally {
      setOutboundWorkerTestHooks(undefined);
    }
  });

  await t.test('2. Session creation failure: fails safely without performing business writes', async () => {
    const contact = await Contact.create({
      tenantId: tenantAId,
      phone: `+1555101${Date.now().toString().slice(-4)}`,
      optedOut: false,
      marketingConsent: true,
    });

    const campaign = await createTestCampaign(tenantAId, 'StartSession Fail Campaign', {
      queued: 1,
      sent: 0,
      delivered: 0,
      read: 0,
      failed: 0,
    });

    const recipient = await CampaignRecipient.create({
      tenantId: tenantAId,
      campaignId: campaign._id,
      contactId: contact._id,
      whatsappNumberId: whatsappNumberDoc._id,
      phone: contact.phone,
      status: 'QUEUED',
    });

    whatsappOutboundService.sendTemplateMessage = async () => ({
      messageId: new Types.ObjectId().toString(),
      providerMessageId: `wamid.startsession_${Date.now()}`,
      status: 'accepted',
      contactId: contact._id.toString(),
      conversationId: new Types.ObjectId().toString(),
    });

    const mockJob = {
      data: {
        tenantId: tenantAId.toString(),
        whatsappNumberId: whatsappNumberDoc._id.toString(),
        to: contact.phone,
        type: 'TEMPLATE',
        payload: { templateId: 'tpl-1', templateName: 'test_tpl', language: 'en' },
        contactId: contact._id.toString(),
        attemptContext: { campaignId: campaign._id.toString(), source: 'CAMPAIGN' },
      },
    } as any;

    setOutboundWorkerTestHooks({ simulateStartSessionFailure: true });
    try {
      await assert.rejects(
        async () => {
          await processOutboundJob(mockJob);
        },
        /Outbound transaction initialization failed/
      );

      // INVARIANT: Business writes blocked
      const r = await CampaignRecipient.findById(recipient._id);
      assert.strictEqual(r?.status, 'QUEUED');
      const c = await Campaign.findById(campaign._id);
      assert.strictEqual(c?.counters?.sent, 0);
    } finally {
      setOutboundWorkerTestHooks(undefined);
    }
  });

  await t.test('3. Transaction initialization failure: fails safely and does not continue with undefined session', async () => {
    const contact = await Contact.create({
      tenantId: tenantAId,
      phone: `+1555102${Date.now().toString().slice(-4)}`,
      optedOut: false,
      marketingConsent: true,
    });

    const campaign = await createTestCampaign(tenantAId, 'StartTransaction Fail Campaign', {
      queued: 1,
      sent: 0,
      delivered: 0,
      read: 0,
      failed: 0,
    });

    const recipient = await CampaignRecipient.create({
      tenantId: tenantAId,
      campaignId: campaign._id,
      contactId: contact._id,
      whatsappNumberId: whatsappNumberDoc._id,
      phone: contact.phone,
      status: 'QUEUED',
    });

    whatsappOutboundService.sendTemplateMessage = async () => ({
      messageId: new Types.ObjectId().toString(),
      providerMessageId: `wamid.starttx_${Date.now()}`,
      status: 'accepted',
      contactId: contact._id.toString(),
      conversationId: new Types.ObjectId().toString(),
    });

    const mockJob = {
      data: {
        tenantId: tenantAId.toString(),
        whatsappNumberId: whatsappNumberDoc._id.toString(),
        to: contact.phone,
        type: 'TEMPLATE',
        payload: { templateId: 'tpl-1', templateName: 'test_tpl', language: 'en' },
        contactId: contact._id.toString(),
        attemptContext: { campaignId: campaign._id.toString(), source: 'CAMPAIGN' },
      },
    } as any;

    setOutboundWorkerTestHooks({ simulateStartTransactionFailure: true });
    try {
      await assert.rejects(
        async () => {
          await processOutboundJob(mockJob);
        },
        /Outbound transaction initialization failed/
      );

      // INVARIANT: Zero state modified
      const r = await CampaignRecipient.findById(recipient._id);
      assert.strictEqual(r?.status, 'QUEUED');
      const c = await Campaign.findById(campaign._id);
      assert.strictEqual(c?.counters?.sent, 0);
    } finally {
      setOutboundWorkerTestHooks(undefined);
    }
  });

  await t.test('4. Transaction operation failure: aborts transaction and commits no partial multi-document state', async () => {
    const contact = await Contact.create({
      tenantId: tenantAId,
      phone: `+1555103${Date.now().toString().slice(-4)}`,
      optedOut: false,
      marketingConsent: true,
    });

    const campaign = await createTestCampaign(tenantAId, 'Operation Fail Campaign', {
      queued: 1,
      sent: 0,
      delivered: 0,
      read: 0,
      failed: 0,
    });

    const recipient = await CampaignRecipient.create({
      tenantId: tenantAId,
      campaignId: campaign._id,
      contactId: contact._id,
      whatsappNumberId: whatsappNumberDoc._id,
      phone: contact.phone,
      status: 'QUEUED',
    });

    whatsappOutboundService.sendTemplateMessage = async () => ({
      messageId: new Types.ObjectId().toString(),
      providerMessageId: `wamid.opfail_${Date.now()}`,
      status: 'accepted',
      contactId: contact._id.toString(),
      conversationId: new Types.ObjectId().toString(),
    });

    const mockJob = {
      data: {
        tenantId: tenantAId.toString(),
        whatsappNumberId: whatsappNumberDoc._id.toString(),
        to: contact.phone,
        type: 'TEMPLATE',
        payload: { templateId: 'tpl-1', templateName: 'test_tpl', language: 'en' },
        contactId: contact._id.toString(),
        attemptContext: { campaignId: campaign._id.toString(), source: 'CAMPAIGN' },
      },
    } as any;

    setOutboundWorkerTestHooks({ simulateOperationFailure: true });
    try {
      await assert.rejects(
        async () => {
          await processOutboundJob(mockJob);
        },
        /Simulated transaction operation failure/
      );

      // INVARIANT: Recipient update was rolled back atomically!
      const rolledBackRecipient = await CampaignRecipient.findById(recipient._id);
      assert.strictEqual(rolledBackRecipient?.status, 'QUEUED', 'Recipient write must be rolled back');
      assert.strictEqual(rolledBackRecipient?.providerMessageId, undefined);

      const rolledBackCampaign = await Campaign.findById(campaign._id);
      assert.strictEqual(rolledBackCampaign?.counters?.sent, 0);
      assert.strictEqual(rolledBackCampaign?.counters?.queued, 1);
    } finally {
      setOutboundWorkerTestHooks(undefined);
    }
  });

  await t.test('5. Successful dispatch commits recipient and counter changes atomically', async () => {
    const contact = await Contact.create({
      tenantId: tenantAId,
      phone: `+1555104${Date.now().toString().slice(-4)}`,
      optedOut: false,
      marketingConsent: true,
    });

    const campaign = await createTestCampaign(tenantAId, 'Atomic Success Campaign', {
      queued: 1,
      sent: 0,
      delivered: 0,
      read: 0,
      failed: 0,
    });

    const recipient = await CampaignRecipient.create({
      tenantId: tenantAId,
      campaignId: campaign._id,
      contactId: contact._id,
      whatsappNumberId: whatsappNumberDoc._id,
      phone: contact.phone,
      status: 'QUEUED',
    });

    const providerMessageId = `wamid.atomicsuccess_${Date.now()}`;
    whatsappOutboundService.sendTemplateMessage = async () => ({
      messageId: new Types.ObjectId().toString(),
      providerMessageId,
      status: 'accepted',
      contactId: contact._id.toString(),
      conversationId: new Types.ObjectId().toString(),
    });

    const mockJob = {
      data: {
        tenantId: tenantAId.toString(),
        whatsappNumberId: whatsappNumberDoc._id.toString(),
        to: contact.phone,
        type: 'TEMPLATE',
        payload: { templateId: 'tpl-1', templateName: 'test_tpl', language: 'en' },
        contactId: contact._id.toString(),
        attemptContext: { campaignId: campaign._id.toString(), source: 'CAMPAIGN' },
      },
    } as any;

    await processOutboundJob(mockJob);

    const updatedRecipient = await CampaignRecipient.findById(recipient._id);
    assert.strictEqual(updatedRecipient?.status, 'SENT');
    assert.strictEqual(updatedRecipient?.providerMessageId, providerMessageId);
    assert.strictEqual(updatedRecipient?.countersIncremented?.sent, true);

    const updatedCampaign = await Campaign.findById(campaign._id);
    assert.strictEqual(updatedCampaign?.counters?.sent, 1);
    assert.strictEqual(updatedCampaign?.counters?.queued, 0);
  });

  await t.test('6. Retry does not double-increment campaign counters', async () => {
    const contact = await Contact.create({
      tenantId: tenantAId,
      phone: `+1555105${Date.now().toString().slice(-4)}`,
      optedOut: false,
      marketingConsent: true,
    });

    const campaign = await createTestCampaign(tenantAId, 'Retry Idempotency Campaign', {
      queued: 1,
      sent: 0,
      delivered: 0,
      read: 0,
      failed: 0,
    });

    const recipient = await CampaignRecipient.create({
      tenantId: tenantAId,
      campaignId: campaign._id,
      contactId: contact._id,
      whatsappNumberId: whatsappNumberDoc._id,
      phone: contact.phone,
      status: 'QUEUED',
    });

    const providerMessageId = `wamid.retry_${Date.now()}`;
    whatsappOutboundService.sendTemplateMessage = async () => ({
      messageId: new Types.ObjectId().toString(),
      providerMessageId,
      status: 'accepted',
      contactId: contact._id.toString(),
      conversationId: new Types.ObjectId().toString(),
    });

    const mockJob = {
      data: {
        tenantId: tenantAId.toString(),
        whatsappNumberId: whatsappNumberDoc._id.toString(),
        to: contact.phone,
        type: 'TEMPLATE',
        payload: { templateId: 'tpl-1', templateName: 'test_tpl', language: 'en' },
        contactId: contact._id.toString(),
        attemptContext: { campaignId: campaign._id.toString(), source: 'CAMPAIGN' },
      },
    } as any;

    // First attempt succeeds
    await processOutboundJob(mockJob);

    // Second attempt (simulating BullMQ retry after uncertain crash)
    await processOutboundJob(mockJob);

    // INVARIANT: Counters must be incremented exactly once!
    const finalCampaign = await Campaign.findById(campaign._id);
    assert.strictEqual(finalCampaign?.counters?.sent, 1, 'Sent counter must remain 1 after retry');
    assert.strictEqual(finalCampaign?.counters?.queued, 0, 'Queued counter must remain 0 after retry');
  });

  await t.test('7. Delayed worker cannot overwrite DELIVERED or READ or revive terminal states', async () => {
    const contact = await Contact.create({
      tenantId: tenantAId,
      phone: `+1555106${Date.now().toString().slice(-4)}`,
      optedOut: false,
      marketingConsent: true,
    });

    const campaign = await createTestCampaign(tenantAId, 'No Overwrite Campaign', {
      queued: 0,
      sent: 1,
      delivered: 1,
      read: 0,
      failed: 0,
    });

    // Recipient was already marked DELIVERED by an early status webhook
    const deliveredRecipient = await CampaignRecipient.create({
      tenantId: tenantAId,
      campaignId: campaign._id,
      contactId: contact._id,
      whatsappNumberId: whatsappNumberDoc._id,
      phone: contact.phone,
      status: 'DELIVERED',
      deliveredAt: new Date(),
      countersIncremented: { sent: true, delivered: true, read: false, replied: false },
    });

    const providerMessageId = `wamid.delayed_${Date.now()}`;
    whatsappOutboundService.sendTemplateMessage = async () => ({
      messageId: new Types.ObjectId().toString(),
      providerMessageId,
      status: 'accepted',
      contactId: contact._id.toString(),
      conversationId: new Types.ObjectId().toString(),
    });

    const mockJob = {
      data: {
        tenantId: tenantAId.toString(),
        whatsappNumberId: whatsappNumberDoc._id.toString(),
        to: contact.phone,
        type: 'TEMPLATE',
        payload: { templateId: 'tpl-1', templateName: 'test_tpl', language: 'en' },
        contactId: contact._id.toString(),
        attemptContext: { campaignId: campaign._id.toString(), source: 'CAMPAIGN' },
      },
    } as any;

    // Slow worker completes
    await processOutboundJob(mockJob);

    // INVARIANT: Status must remain DELIVERED
    const finalRecipient = await CampaignRecipient.findById(deliveredRecipient._id);
    assert.strictEqual(finalRecipient?.status, 'DELIVERED', 'Status must not regress to SENT');
    assert.strictEqual(finalRecipient?.providerMessageId, providerMessageId);

    // INVARIANT: Counters must not double-increment
    const finalCampaign = await Campaign.findById(campaign._id);
    assert.strictEqual(finalCampaign?.counters?.sent, 1);
    assert.strictEqual(finalCampaign?.counters?.delivered, 1);
  });

  await t.test('8. Session cleanup runs after success and failure', async () => {
    let sessionEndedCount = 0;
    setOutboundWorkerTestHooks({
      onSessionEnded: () => {
        sessionEndedCount++;
      },
    });

    const contact = await Contact.create({
      tenantId: tenantAId,
      phone: `+1555107${Date.now().toString().slice(-4)}`,
      optedOut: false,
      marketingConsent: true,
    });

    const campaign = await createTestCampaign(tenantAId, 'Session Cleanup Campaign', {
      queued: 1,
      sent: 0,
      delivered: 0,
      read: 0,
      failed: 0,
    });

    await CampaignRecipient.create({
      tenantId: tenantAId,
      campaignId: campaign._id,
      contactId: contact._id,
      whatsappNumberId: whatsappNumberDoc._id,
      phone: contact.phone,
      status: 'QUEUED',
    });

    whatsappOutboundService.sendTemplateMessage = async () => ({
      messageId: new Types.ObjectId().toString(),
      providerMessageId: `wamid.cleanup_${Date.now()}`,
      status: 'accepted',
      contactId: contact._id.toString(),
      conversationId: new Types.ObjectId().toString(),
    });

    const mockJob = {
      data: {
        tenantId: tenantAId.toString(),
        whatsappNumberId: whatsappNumberDoc._id.toString(),
        to: contact.phone,
        type: 'TEMPLATE',
        payload: { templateId: 'tpl-1', templateName: 'test_tpl', language: 'en' },
        contactId: contact._id.toString(),
        attemptContext: { campaignId: campaign._id.toString(), source: 'CAMPAIGN' },
      },
    } as any;

    try {
      // 1. Success path
      await processOutboundJob(mockJob);
      assert.strictEqual(sessionEndedCount, 1, 'Session cleanup must run on success');

      // 2. Failure path with fresh recipient
      const contactFail = await Contact.create({
        tenantId: tenantAId,
        phone: `+1555108${Date.now().toString().slice(-4)}`,
        optedOut: false,
        marketingConsent: true,
      });

      await CampaignRecipient.create({
        tenantId: tenantAId,
        campaignId: campaign._id,
        contactId: contactFail._id,
        whatsappNumberId: whatsappNumberDoc._id,
        phone: contactFail.phone,
        status: 'QUEUED',
      });

      const mockJobFail = {
        data: {
          tenantId: tenantAId.toString(),
          whatsappNumberId: whatsappNumberDoc._id.toString(),
          to: contactFail.phone,
          type: 'TEMPLATE',
          payload: { templateId: 'tpl-1', templateName: 'test_tpl', language: 'en' },
          contactId: contactFail._id.toString(),
          attemptContext: { campaignId: campaign._id.toString(), source: 'CAMPAIGN' },
        },
      } as any;

      setOutboundWorkerTestHooks({
        simulateOperationFailure: true,
        onSessionEnded: () => {
          sessionEndedCount++;
        },
      });

      await assert.rejects(async () => {
        await processOutboundJob(mockJobFail);
      });
      assert.strictEqual(sessionEndedCount, 2, 'Session cleanup must run on failure');
    } finally {
      setOutboundWorkerTestHooks(undefined);
    }
  });

  // ==========================================================================
  // SUITE 2: CAMPAIGN RECONCILIATION HTTP INTEGRATION TESTS
  // ==========================================================================

  await t.test('9. POST /api/campaigns/:id/reconcile without auth token returns 401 Unauthorized', async () => {
    const dummyId = new Types.ObjectId().toString();
    const res = await fetch(`${baseUrl}/api/campaigns/${dummyId}/reconcile`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
    });

    assert.strictEqual(res.status, 401, 'Must reject unauthenticated request with 401');
    const body: any = await res.json();
    assert.strictEqual(body.success, false);
    assert.ok(body.error?.includes('Authentication required'));
  });

  await t.test('10. POST /api/campaigns/:id/reconcile with AGENT role returns 403 Forbidden', async () => {
    const dummyId = new Types.ObjectId().toString();
    const res = await fetch(`${baseUrl}/api/campaigns/${dummyId}/reconcile`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${agentTokenA}`,
      },
    });

    assert.strictEqual(res.status, 403, 'Must reject non-admin user with 403');
    const body: any = await res.json();
    assert.strictEqual(body.success, false);
    assert.ok(body.error?.includes('Forbidden') || body.error?.includes('roles'));
  });

  await t.test('11. Cross-tenant isolation: Tenant B admin attempting to reconcile Tenant A campaign returns 404', async () => {
    const campaignA = await createTestCampaign(tenantAId, 'Tenant A Secret Campaign', {
      targeted: 10,
      eligible: 10,
      queued: 5,
      sent: 5,
      delivered: 0,
      read: 0,
      failed: 0,
    });

    // Admin of Tenant B sends request targeting Tenant A's campaign
    const res = await fetch(`${baseUrl}/api/campaigns/${campaignA._id}/reconcile`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminTokenB}`,
      },
    });

    assert.strictEqual(res.status, 404, 'Must return 404 for campaign belonging to another tenant');
    const body: any = await res.json();
    assert.strictEqual(body.success, false);

    // INVARIANT: Tenant A's campaign was NOT modified
    const unchangedA = await Campaign.findById(campaignA._id);
    assert.strictEqual(unchangedA?.counters?.queued, 5);
    assert.strictEqual(unchangedA?.counters?.sent, 5);
  });

  await t.test('12. Valid ADMIN request reconciles campaign within same tenant and returns 200', async () => {
    const campaignA = await createTestCampaign(tenantAId, 'Tenant A Reconcile Campaign', {
      targeted: 999, // Corrupted counter
      eligible: 999,
      queued: 999,
      sent: 0,
      delivered: 0,
      read: 0,
      failed: 0,
    });

    const contact = await Contact.create({
      tenantId: tenantAId,
      phone: `+1555201${Date.now().toString().slice(-4)}`,
      optedOut: false,
      marketingConsent: true,
    });

    // Create 1 canonical SENT recipient
    await CampaignRecipient.create({
      tenantId: tenantAId,
      campaignId: campaignA._id,
      contactId: contact._id,
      whatsappNumberId: whatsappNumberDoc._id,
      phone: contact.phone,
      status: 'SENT',
      sentAt: new Date(),
    });

    const res = await fetch(`${baseUrl}/api/campaigns/${campaignA._id}/reconcile`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminTokenA}`,
      },
    });

    assert.strictEqual(res.status, 200, 'Valid admin request must return 200 OK');
    const body: any = await res.json();
    assert.strictEqual(body.success, true);
    assert.strictEqual(body.message, 'Campaign reconciled successfully');
    assert.strictEqual(body.counters.targeted, 1);
    assert.strictEqual(body.counters.eligible, 1);
    assert.strictEqual(body.counters.sent, 1);
    assert.strictEqual(body.counters.queued, 0);

    // Verify persisted in DB
    const persisted = await Campaign.findById(campaignA._id);
    assert.strictEqual(persisted?.counters?.targeted, 1);
    assert.strictEqual(persisted?.counters?.sent, 1);
  });

  await t.test('13. Invalid campaign ID returns 400 Bad Request', async () => {
    const res = await fetch(`${baseUrl}/api/campaigns/not-a-valid-id/reconcile`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminTokenA}`,
      },
    });

    assert.strictEqual(res.status, 400, 'Invalid ObjectId must return 400');
    const body: any = await res.json();
    assert.strictEqual(body.success, false);
    assert.ok(body.error?.includes('Valid campaign ID is required'));
  });

  await t.test('14. Nonexistent campaign ID returns 404 Not Found', async () => {
    const nonexistentId = new Types.ObjectId().toString();
    const res = await fetch(`${baseUrl}/api/campaigns/${nonexistentId}/reconcile`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminTokenA}`,
      },
    });

    assert.strictEqual(res.status, 404, 'Nonexistent campaign must return 404');
    const body: any = await res.json();
    assert.strictEqual(body.success, false);
    assert.ok(body.error?.includes('not found'));
  });

  await t.test('15. Tenant ID forgery defense: request passing forged tenantId in body is ignored', async () => {
    const campaignA = await createTestCampaign(tenantAId, 'Tenant A Tamper Defense Campaign', {
      targeted: 1,
      eligible: 1,
      queued: 0,
      sent: 1,
      delivered: 0,
      read: 0,
      failed: 0,
    });

    // Attacker passes tenantId: tenantBId in body, but token belongs to Tenant A
    const res = await fetch(`${baseUrl}/api/campaigns/${campaignA._id}/reconcile`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminTokenA}`,
      },
      body: JSON.stringify({
        tenantId: tenantBId.toString(),
      }),
    });

    // The auth middleware rejects body/header tenant forgery with 403 Forbidden
    assert.strictEqual(res.status, 403, 'Must reject tenant parameter forgery with 403');
    const body: any = await res.json();
    assert.strictEqual(body.success, false);
  });

  // ==========================================================================
  // SUITE 3: HEALTH ENDPOINT HTTP INTEGRATION TESTS
  // ==========================================================================

  await t.test('16. GET /health/live returns 200 OK process liveness', async () => {
    const res = await fetch(`${baseUrl}/health/live`);
    assert.strictEqual(res.status, 200);
    const body: any = await res.json();
    assert.strictEqual(body.status, 'ok');
    assert.strictEqual(body.service, 'wababa-whatsapp-webhook');
    assert.ok(typeof body.uptime === 'number');
  });

  await t.test('17. GET /health/ready returns 200 OK when database is connected', async () => {
    const res = await fetch(`${baseUrl}/health/ready`);
    assert.strictEqual(res.status, 200);
    const body: any = await res.json();
    assert.strictEqual(body.status, 'ready');
    assert.strictEqual(body.database?.connected, true);
  });

  await t.test('18. GET /health/ready returns 503 Service Unavailable when database is disconnected', async () => {
    const origReadyState = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState') ||
      Object.getOwnPropertyDescriptor(mongoose.Connection.prototype, 'readyState');

    try {
      Object.defineProperty(mongoose.connection, 'readyState', {
        value: 0, // Disconnected
        configurable: true,
        writable: true,
      });

      const res = await fetch(`${baseUrl}/health/ready`);
      assert.strictEqual(res.status, 503, 'Must return 503 when DB is disconnected');
      const body: any = await res.json();
      assert.strictEqual(body.status, 'unready');
      assert.strictEqual(body.database?.connected, false);
      assert.strictEqual(body.error, 'Database is not connected');
    } finally {
      if (origReadyState) {
        Object.defineProperty(mongoose.connection, 'readyState', origReadyState);
      } else {
        delete (mongoose.connection as any).readyState;
      }
    }
  });

  await t.test('19. GET /health returns 200 OK with metrics when connected', async () => {
    const res = await fetch(`${baseUrl}/health`);
    assert.strictEqual(res.status, 200);
    const body: any = await res.json();
    assert.strictEqual(body.status, 'ok');
    assert.strictEqual(body.database?.connected, true);
    assert.ok(typeof body.metrics === 'object');
  });

  await t.test('20. GET /health returns 503 Service Unavailable when database is disconnected', async () => {
    const origReadyState = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState') ||
      Object.getOwnPropertyDescriptor(mongoose.Connection.prototype, 'readyState');

    try {
      Object.defineProperty(mongoose.connection, 'readyState', {
        value: 0, // Disconnected
        configurable: true,
        writable: true,
      });

      const res = await fetch(`${baseUrl}/health`);
      assert.strictEqual(res.status, 503, 'Must return 503 when DB is disconnected');
      const body: any = await res.json();
      assert.strictEqual(body.status, 'degraded');
      assert.strictEqual(body.database?.connected, false);
      assert.strictEqual(body.metrics, null);
    } finally {
      if (origReadyState) {
        Object.defineProperty(mongoose.connection, 'readyState', origReadyState);
      } else {
        delete (mongoose.connection as any).readyState;
      }
    }
  });
});
