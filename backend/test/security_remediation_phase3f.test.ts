import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose, { Types } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { User } from '../src/models/User';
import { Tenant } from '../src/models/Tenant';
import { Agent } from '../src/models/Agent';
import { Campaign } from '../src/models/Campaign';
import { WebhookEvent } from '../src/models/WebhookEvent';
import { WhatsAppNumber } from '../src/models/WhatsAppNumber';
import { Template } from '../src/models/Template';
import { register, login, provisionUser } from '../src/controllers/auth.controller';
import { createCampaign, triggerCampaign, cancelCampaign, rescheduleCampaign, listCampaigns } from '../src/controllers/campaign.controller';
import { createAgent } from '../src/controllers/inbox.controller';
import { getCorsOptions } from '../src/config/cors';
import { validateEnvironment, ConfigurationError } from '../src/config/env';
import { whatsappWebhookService } from '../src/services/whatsappWebhook.service';
import { hashPassword, createJwt } from '../src/utils/crypto';

/**
 * ============================================================================
 * PHASE 3F REGRESSION TEST SUITE: SECURITY REMEDIATION VERIFICATION
 * ============================================================================
 * Tests verified fixes for:
 * 1. Finding A: Cross-tenant login ambiguity disambiguation
 * 2. Finding B: Separate public signup and authenticated admin user provisioning
 * 3. Finding C: Campaign RBAC authorization guards
 * 4. Finding D: Agent creation RBAC and mass-assignment protection
 * 5. Finding E: Production CORS origin allowlist & preflight validation
 * 6. Webhook Candidates: Awaited message persistence & cluster deduplication
 * ============================================================================
 */

test('▶ Phase 3F: Security Remediation, Verification & Regression Testing', async (suite) => {
  let mongod: MongoMemoryServer | null = null;
  const originalEnv = { ...process.env };
  const jwtSecret = 'test_jwt_secret_phase3f_remediation_32chars!';
  process.env.JWT_SECRET = jwtSecret;
  process.env.NODE_ENV = 'test';

  let tenantA: any;
  let tenantB: any;
  let adminA: any;
  let agentA: any;

  suite.before(async () => {
    if (mongoose.connection.readyState !== 1) {
      if (mongoose.connection.readyState !== 0) {
        await mongoose.disconnect();
      }
      mongod = await MongoMemoryServer.create();
      await mongoose.connect(mongod.getUri());
    }

    // Seed Tenant A and Tenant B
    tenantA = await Tenant.create({
      name: 'Acme Corp',
      slug: 'acme-corp',
      status: 'ACTIVE',
    });

    tenantB = await Tenant.create({
      name: 'Beta LLC',
      slug: 'beta-llc',
      status: 'ACTIVE',
    });

    // Seed Admin and Agent in Tenant A
    adminA = await User.create({
      tenantId: tenantA._id,
      email: 'admin@acme.com',
      displayName: 'Acme Admin',
      passwordHash: await hashPassword('AdminPass123!'),
      role: 'ADMIN',
      status: 'ACTIVE',
    });

    agentA = await User.create({
      tenantId: tenantA._id,
      email: 'agent@acme.com',
      displayName: 'Acme Agent',
      passwordHash: await hashPassword('AgentPass123!'),
      role: 'AGENT',
      status: 'ACTIVE',
    });
  });

  suite.after(async () => {
    process.env = originalEnv;
    if (mongod) {
      await mongoose.disconnect();
      await mongod.stop();
    }
  });

  // Helper to construct mock Express request/response objects
  function createMockContext(options: {
    body?: any;
    query?: any;
    params?: any;
    headers?: any;
    user?: any;
    tenantId?: any;
  }) {
    let statusCode = 200;
    let responseBody: any = null;
    let headersSent = false;
    const resHeaders: Record<string, string> = {};

    const req: any = {
      body: options.body || {},
      query: options.query || {},
      params: options.params || {},
      headers: options.headers || {},
      user: options.user || null,
      tenantId: options.tenantId || null,
    };

    const res: any = {
      status(code: number) {
        statusCode = code;
        return this;
      },
      json(data: any) {
        responseBody = data;
        headersSent = true;
        return this;
      },
      send(data: any) {
        responseBody = data;
        headersSent = true;
        return this;
      },
      setHeader(name: string, val: string) {
        resHeaders[name.toLowerCase()] = val;
      },
      get headersSent() {
        return headersSent;
      },
    };

    return {
      req,
      res,
      getStatus: () => statusCode,
      getBody: () => responseBody,
      getHeaders: () => resHeaders,
    };
  }

  // --------------------------------------------------------------------------
  // FINDING A: CROSS-TENANT LOGIN AMBIGUITY
  // --------------------------------------------------------------------------
  await suite.test('Finding A: Cross-tenant login ambiguity disambiguation', async (t) => {
    const sharedEmail = 'shared.consultant@example.com';
    const passwordTenantA = 'ConsultantAcme123!';
    const passwordTenantB = 'ConsultantBeta456!';

    // Register same email in Tenant A and Tenant B
    await User.create({
      tenantId: tenantA._id,
      email: sharedEmail,
      displayName: 'Shared User (Acme)',
      passwordHash: await hashPassword(passwordTenantA),
      role: 'AGENT',
      status: 'ACTIVE',
    });

    await User.create({
      tenantId: tenantB._id,
      email: sharedEmail,
      displayName: 'Shared User (Beta)',
      passwordHash: await hashPassword(passwordTenantB),
      role: 'ADMIN',
      status: 'ACTIVE',
    });

    await t.test('1. Rejects login without tenantSlug when email exists across multiple workspaces (400)', async () => {
      const ctx = createMockContext({
        body: { email: sharedEmail, password: passwordTenantA },
      });

      await login(ctx.req, ctx.res);

      assert.strictEqual(ctx.getStatus(), 400);
      assert.strictEqual(ctx.getBody().success, false);
      assert.strictEqual(ctx.getBody().code, 'WORKSPACE_REQUIRED');
      assert.strictEqual(
        ctx.getBody().error.includes('workspace slug (tenantSlug) to sign in'),
        true
      );
    });

    await t.test('2. Successfully logs into Tenant A when correct tenantSlug is provided', async () => {
      const ctx = createMockContext({
        body: {
          email: sharedEmail,
          password: passwordTenantA,
          tenantSlug: 'acme-corp',
        },
      });

      await login(ctx.req, ctx.res);

      assert.strictEqual(ctx.getStatus(), 200);
      assert.strictEqual(ctx.getBody().success, true);
      assert.strictEqual(ctx.getBody().user.tenantId.toString(), tenantA._id.toString());
      assert.strictEqual(ctx.getBody().user.role, 'AGENT');
      assert.ok(ctx.getBody().token);
    });

    await t.test('3. Successfully logs into Tenant B when correct tenantSlug is provided', async () => {
      const ctx = createMockContext({
        body: {
          email: sharedEmail,
          password: passwordTenantB,
          tenantSlug: 'beta-llc',
        },
      });

      await login(ctx.req, ctx.res);

      assert.strictEqual(ctx.getStatus(), 200);
      assert.strictEqual(ctx.getBody().success, true);
      assert.strictEqual(ctx.getBody().user.tenantId.toString(), tenantB._id.toString());
      assert.strictEqual(ctx.getBody().user.role, 'ADMIN');
      assert.ok(ctx.getBody().token);
    });

    await t.test('4. Rejects login with wrong password for specified tenant (401)', async () => {
      const ctx = createMockContext({
        body: {
          email: sharedEmail,
          password: 'WrongPassword!',
          tenantSlug: 'acme-corp',
        },
      });

      await login(ctx.req, ctx.res);

      assert.strictEqual(ctx.getStatus(), 401);
      assert.strictEqual(ctx.getBody().success, false);
      assert.strictEqual(ctx.getBody().error, 'Invalid email, password, or workspace');
    });

    await t.test('5. Rejects login when tenantSlug does not exist or workspace mismatch (401)', async () => {
      const ctx = createMockContext({
        body: {
          email: sharedEmail,
          password: passwordTenantA,
          tenantSlug: 'nonexistent-workspace',
        },
      });

      await login(ctx.req, ctx.res);

      assert.strictEqual(ctx.getStatus(), 401);
      assert.strictEqual(ctx.getBody().success, false);
      assert.strictEqual(ctx.getBody().error, 'Invalid email, password, or workspace');
    });

    await t.test('6. Allows login without tenantSlug when email is completely unique in system', async () => {
      const ctx = createMockContext({
        body: {
          email: 'admin@acme.com',
          password: 'AdminPass123!',
        },
      });

      await login(ctx.req, ctx.res);

      assert.strictEqual(ctx.getStatus(), 200);
      assert.strictEqual(ctx.getBody().success, true);
      assert.strictEqual(ctx.getBody().user.email, 'admin@acme.com');
      assert.strictEqual(ctx.getBody().user.tenantId.toString(), tenantA._id.toString());
    });
  });

  // --------------------------------------------------------------------------
  // FINDING B: USER PROVISIONING & TENANT REGISTRATION
  // --------------------------------------------------------------------------
  await suite.test('Finding B: Public signup vs. authenticated admin user provisioning', async (t) => {
    await t.test('1. Public POST /api/auth/register creates new Tenant and founding Admin', async () => {
      const ctx = createMockContext({
        body: {
          email: 'founder@newstartup.io',
          password: 'FounderSecure123!',
          displayName: 'Founder User',
          tenantName: 'New Startup HQ',
        },
      });

      await register(ctx.req, ctx.res);

      assert.strictEqual(ctx.getStatus(), 201);
      assert.strictEqual(ctx.getBody().success, true);
      assert.strictEqual(ctx.getBody().user.role, 'ADMIN');
      assert.strictEqual(ctx.getBody().tenant.name, 'New Startup HQ');

      // Verify DB record
      const createdTenant = await Tenant.findById(ctx.getBody().tenant.id);
      assert.ok(createdTenant);
      assert.strictEqual(createdTenant.name, 'New Startup HQ');
    });

    await t.test('2. POST /api/auth/users rejects unauthenticated request (401)', async () => {
      const ctx = createMockContext({
        body: {
          email: 'newagent@acme.com',
          password: 'AgentPassword123!',
          displayName: 'New Agent',
        },
      });

      await provisionUser(ctx.req, ctx.res);

      assert.strictEqual(ctx.getStatus(), 401);
      assert.strictEqual(ctx.getBody().success, false);
    });

    await t.test('3. POST /api/auth/users rejects non-ADMIN role user (403)', async () => {
      const ctx = createMockContext({
        user: { id: agentA._id, role: 'AGENT', tenantId: tenantA._id },
        tenantId: tenantA._id,
        body: {
          email: 'newagent@acme.com',
          password: 'AgentPassword123!',
          displayName: 'New Agent',
        },
      });

      await provisionUser(ctx.req, ctx.res);

      assert.strictEqual(ctx.getStatus(), 403);
      assert.strictEqual(ctx.getBody().error.includes('Only ADMIN users'), true);
    });

    await t.test('4. POST /api/auth/users provisions agent into authenticated tenant', async () => {
      const ctx = createMockContext({
        user: { id: adminA._id, role: 'ADMIN', tenantId: tenantA._id },
        tenantId: tenantA._id,
        body: {
          email: 'provisioned.agent@acme.com',
          password: 'AgentPassword123!',
          displayName: 'Provisioned Agent',
          role: 'AGENT',
        },
      });

      await provisionUser(ctx.req, ctx.res);

      assert.strictEqual(ctx.getStatus(), 201);
      assert.strictEqual(ctx.getBody().success, true);
      assert.strictEqual(ctx.getBody().user.email, 'provisioned.agent@acme.com');
      assert.strictEqual(ctx.getBody().user.tenantId.toString(), tenantA._id.toString());
      assert.strictEqual(ctx.getBody().user.role, 'AGENT');
    });

    await t.test('5. POST /api/auth/users rejects duplicate email in same tenant (409)', async () => {
      const ctx = createMockContext({
        user: { id: adminA._id, role: 'ADMIN', tenantId: tenantA._id },
        tenantId: tenantA._id,
        body: {
          email: 'provisioned.agent@acme.com', // Already created
          password: 'AnotherPassword123!',
          displayName: 'Duplicate Agent',
        },
      });

      await provisionUser(ctx.req, ctx.res);

      assert.strictEqual(ctx.getStatus(), 409);
      assert.strictEqual(ctx.getBody().error.includes('already exists in this workspace'), true);
    });
  });

  // --------------------------------------------------------------------------
  // FINDING C: CAMPAIGN ROLE AUTHORIZATION
  // --------------------------------------------------------------------------
  await suite.test('Finding C: Campaign role-based access control (RBAC)', async (t) => {
    let testCampaign: any;

    const templateForAdmin = await Template.create({
      tenantId: tenantA._id,
      name: 'admin_test_template',
      language: 'en_US',
      category: 'MARKETING',
      status: 'APPROVED',
      components: [{ type: 'BODY', text: 'Hello from test' }],
      variableCount: 0,
    });

    const numberForAdmin = await WhatsAppNumber.create({
      tenantId: tenantA._id,
      whatsappAccountId: new Types.ObjectId(),
      phoneNumberId: `pn_admin_test_${Date.now()}`,
      displayPhoneNumber: '+15551234567',
      verifiedName: 'Test Admin Store',
      status: 'ACTIVE',
    });

    // Seed campaign directly for testing mutation endpoints
    testCampaign = await Campaign.create({
      tenantId: tenantA._id,
      name: 'Black Friday Broadcast',
      status: 'DRAFT',
      templateId: templateForAdmin._id,
      templateName: templateForAdmin.name,
      language: 'en_US',
      whatsappNumberId: numberForAdmin._id,
      audience: { filterType: 'ALL' },
    });

    await t.test('1. AGENT role is forbidden from creating campaigns (403)', async () => {
      const ctx = createMockContext({
        user: { id: agentA._id, role: 'AGENT', tenantId: tenantA._id },
        tenantId: tenantA._id,
        body: { name: 'Unauthorized Campaign' },
      });

      await createCampaign(ctx.req, ctx.res);

      assert.strictEqual(ctx.getStatus(), 403);
      assert.strictEqual(ctx.getBody().error.includes('Action requires ADMIN role'), true);
    });

    await t.test('2. AGENT role is forbidden from triggering/sending campaigns (403)', async () => {
      const ctx = createMockContext({
        user: { id: agentA._id, role: 'AGENT', tenantId: tenantA._id },
        tenantId: tenantA._id,
        params: { id: testCampaign._id.toString() },
      });

      await triggerCampaign(ctx.req, ctx.res);

      assert.strictEqual(ctx.getStatus(), 403);
      assert.strictEqual(ctx.getBody().error.includes('Action requires ADMIN role'), true);
    });

    await t.test('3. AGENT role is permitted to read/list campaigns (200)', async () => {
      const ctx = createMockContext({
        user: { id: agentA._id, role: 'AGENT', tenantId: tenantA._id },
        tenantId: tenantA._id,
      });

      await listCampaigns(ctx.req, ctx.res);

      assert.strictEqual(ctx.getStatus(), 200);
      assert.strictEqual(ctx.getBody().success, true);
      assert.ok(Array.isArray(ctx.getBody().campaigns));
    });

    await t.test('4. ADMIN role is permitted to create campaigns', async () => {
      const ctx = createMockContext({
        user: { id: adminA._id, role: 'ADMIN', tenantId: tenantA._id },
        tenantId: tenantA._id,
        body: {
          name: 'Admin Authorized Campaign',
          templateId: templateForAdmin._id.toString(),
          whatsappNumberId: numberForAdmin._id.toString(),
        },
      });

      await createCampaign(ctx.req, ctx.res);

      assert.strictEqual(ctx.getStatus(), 201);
      assert.strictEqual(ctx.getBody().success, true);
      assert.strictEqual(ctx.getBody().campaign.name, 'Admin Authorized Campaign');
    });
  });

  // --------------------------------------------------------------------------
  // FINDING D: AGENT CREATION AUTHORIZATION & MASS ASSIGNMENT
  // --------------------------------------------------------------------------
  await suite.test('Finding D: Agent creation RBAC and mass-assignment protection', async (t) => {
    await t.test('1. AGENT role cannot create agent records (403)', async () => {
      const ctx = createMockContext({
        user: { id: agentA._id, role: 'AGENT', tenantId: tenantA._id },
        tenantId: tenantA._id,
        body: { displayName: 'Hacker Agent' },
      });

      await createAgent(ctx.req, ctx.res);

      assert.strictEqual(ctx.getStatus(), 403);
      assert.strictEqual(ctx.getBody().error.includes('Only ADMIN users'), true);
    });

    await t.test('2. Missing displayName returns 400 Bad Request', async () => {
      const ctx = createMockContext({
        user: { id: adminA._id, role: 'ADMIN', tenantId: tenantA._id },
        tenantId: tenantA._id,
        body: { email: 'noname@acme.com' },
      });

      await createAgent(ctx.req, ctx.res);

      assert.strictEqual(ctx.getStatus(), 400);
      assert.strictEqual(ctx.getBody().error, 'displayName is required');
    });

    await t.test('3. Strips injected mass-assignment properties and binds to authenticated tenantId', async () => {
      const rogueTenantId = new Types.ObjectId();
      const ctx = createMockContext({
        user: { id: adminA._id, role: 'ADMIN', tenantId: tenantA._id },
        tenantId: tenantA._id,
        body: {
          displayName: 'Valid Agent Name',
          email: 'valid.agent@acme.com',
          role: 'ADMIN',
          maxOpenConversations: 15,
          tenantId: rogueTenantId, // Attempted tenant override
          __v: 99,
          maliciousField: 'exploit',
        },
      });

      await createAgent(ctx.req, ctx.res);

      assert.strictEqual(ctx.getStatus(), 201);
      const created = ctx.getBody().agent;
      assert.strictEqual(created.tenantId.toString(), tenantA._id.toString());
      assert.notStrictEqual(created.tenantId.toString(), rogueTenantId.toString());
      assert.strictEqual(created.displayName, 'Valid Agent Name');
      assert.strictEqual(created.role, 'ADMIN');
      assert.strictEqual(created.maxOpenConversations, 15);
      assert.strictEqual((created as any).maliciousField, undefined);
    });
  });

  // --------------------------------------------------------------------------
  // FINDING E: PRODUCTION CORS CONFIGURATION
  // --------------------------------------------------------------------------
  await suite.test('Finding E: Production CORS origin allowlist enforcement', async (t) => {
    await t.test('1. Production mode allows configured frontend origins', (done) => {
      const options = getCorsOptions('production', 'https://app.oxiro.com,https://admin.oxiro.com');
      const originValidator = options.origin as (origin: string | undefined, callback: (err: any, allow?: boolean) => void) => void;

      originValidator('https://app.oxiro.com', (err, allow) => {
        assert.strictEqual(err, null);
        assert.strictEqual(allow, true);
      });

      originValidator('https://admin.oxiro.com', (err, allow) => {
        assert.strictEqual(err, null);
        assert.strictEqual(allow, true);
      });

      // No origin (e.g. mobile app, curl, server-to-server)
      originValidator(undefined, (err, allow) => {
        assert.strictEqual(err, null);
        assert.strictEqual(allow, true);
      });
    });

    await t.test('2. Production mode rejects untrusted origins with CORS policy error', (done) => {
      const options = getCorsOptions('production', 'https://app.oxiro.com');
      const originValidator = options.origin as (origin: string | undefined, callback: (err: any, allow?: boolean) => void) => void;

      originValidator('https://evil-hacker.com', (err, allow) => {
        assert.ok(err instanceof Error);
        assert.strictEqual(err.message.includes('CORS policy violation'), true);
        assert.strictEqual(allow, undefined);
      });
    });

    await t.test('3. Development mode defaults to permissive wildcard origin', () => {
      const options = getCorsOptions('development', undefined);
      assert.strictEqual(options.origin, '*');
    });

    await t.test('4. validateEnvironment throws ConfigurationError if FRONTEND_URL is missing in production', () => {
      const savedEnv = process.env.NODE_ENV;
      const savedFrontendUrl = process.env.FRONTEND_URL;
      const savedMongo = process.env.MONGODB_URI;
      const savedJwt = process.env.JWT_SECRET;
      const savedMeta = process.env.META_APP_SECRET;
      const savedVerify = process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN;
      const savedCred = process.env.CREDENTIAL_ENCRYPTION_KEY;

      try {
        process.env.NODE_ENV = 'production';
        process.env.MONGODB_URI = 'mongodb://localhost:27017/prod';
        process.env.JWT_SECRET = 'super_secret_jwt_key_at_least_32_characters!';
        process.env.META_APP_SECRET = 'meta_secret_16chars!';
        process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN = 'verify_token_123';
        process.env.CREDENTIAL_ENCRYPTION_KEY = 'cred_key_123';
        delete process.env.FRONTEND_URL;

        assert.throws(() => {
          validateEnvironment();
        }, ConfigurationError);
      } finally {
        process.env.NODE_ENV = savedEnv;
        if (savedFrontendUrl) process.env.FRONTEND_URL = savedFrontendUrl;
        else delete process.env.FRONTEND_URL;
        if (savedMongo) process.env.MONGODB_URI = savedMongo;
        if (savedJwt) process.env.JWT_SECRET = savedJwt;
        if (savedMeta) process.env.META_APP_SECRET = savedMeta;
        if (savedVerify) process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN = savedVerify;
        if (savedCred) process.env.CREDENTIAL_ENCRYPTION_KEY = savedCred;
      }
    });
  });

  // --------------------------------------------------------------------------
  // WEBHOOK CANDIDATES: ASYNC PERSISTENCE & DEDUPLICATION
  // --------------------------------------------------------------------------
  await suite.test('Webhook Candidates: Awaited message persistence and cluster deduplication', async (t) => {
    const testMessageId = `wamid.HBgLMTIzNDU2Nzg5MDE_${Date.now()}`;
    const testPayload = {
      object: 'whatsapp_business_account',
      entry: [
        {
          id: 'waba_test_99999',
          changes: [
            {
              field: 'messages',
              value: {
                messaging_product: 'whatsapp',
                metadata: {
                  display_phone_number: '15551234567',
                  phone_number_id: 'phone_test_99999',
                },
                contacts: [
                  {
                    profile: { name: 'Webhook Customer' },
                    wa_id: '15559876543',
                  },
                ],
                messages: [
                  {
                    from: '15559876543',
                    id: testMessageId,
                    timestamp: String(Math.floor(Date.now() / 1000)),
                    type: 'text',
                    text: { body: 'Hello Oxiro Security Test' },
                  },
                ],
              },
            },
          ],
        },
      ],
    };

    await t.test('1. processWebhookPayload awaits and persists incoming message to WebhookEvent', async () => {
      await whatsappWebhookService.processWebhookPayload(testPayload as any);

      // Verify WebhookEvent was created before function resolved
      const eventRecord = await WebhookEvent.findOne({
        provider: 'WHATSAPP',
        providerEventId: testMessageId,
      });

      assert.ok(eventRecord, 'WebhookEvent must be persisted in MongoDB before processWebhookPayload completes');
      assert.strictEqual(eventRecord.providerEventId, testMessageId);
    });

    await t.test('2. Re-delivering same webhook payload does not duplicate WebhookEvent or throw unhandled error', async () => {
      // Re-delivery of exact same payload
      await whatsappWebhookService.processWebhookPayload(testPayload as any);

      const count = await WebhookEvent.countDocuments({
        provider: 'WHATSAPP',
        providerEventId: testMessageId,
      });

      assert.strictEqual(count, 1, 'WebhookEvent count must remain exactly 1 (idempotent duplicate rejection)');
    });
  });
});
