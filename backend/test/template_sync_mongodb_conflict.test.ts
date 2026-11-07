import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose, { Types } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

import {
  Tenant,
  User,
  Template,
  WhatsAppAccount,
} from '../src/models';

import { templateSyncService } from '../src/services/templates/templateSync.service';
import { whatsappCloudApiService, WhatsAppCloudApiError } from '../src/services/whatsapp/whatsappCloudApi.service';
import { syncTemplates } from '../src/controllers/template.controller';
import { closeRedis } from '../src/config/redis';

function createMockContext(options: {
  tenantId?: string;
  role?: string;
  userId?: string;
  body?: any;
}) {
  const req: any = {
    tenantId: options.tenantId,
    user: {
      _id: options.userId ? new Types.ObjectId(options.userId) : new Types.ObjectId(),
      role: options.role || 'ADMIN',
      tenantId: options.tenantId,
    },
    body: options.body || {},
    query: {},
    params: {},
  };

  const res: any = {
    statusCode: 200,
    body: null,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(data: any) {
      this.body = data;
      return this;
    },
  };

  return { req, res };
}

test('▶ Template Sync MongoDB Path Conflict & Real DB Persistence Suite', async (suite) => {
  let mongod: MongoMemoryServer;
  let tenantAId: Types.ObjectId;
  let tenantBId: Types.ObjectId;
  let adminUserAId: Types.ObjectId;
  let wabaAId: string;
  let waAccountA: any;

  const mockMetaTemplates: any[] = [];
  const origGetMessageTemplates = whatsappCloudApiService.getMessageTemplates;

  suite.before(async () => {
    mongod = await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri());

    whatsappCloudApiService.getMessageTemplates = async (params: any) => {
      if (params.wabaId === 'waba_meta_fail') {
        throw new WhatsAppCloudApiError('Meta API temporarily unavailable (#500)', 500, 500);
      }
      return [...mockMetaTemplates];
    };

    tenantAId = new Types.ObjectId();
    await Tenant.create({
      _id: tenantAId,
      name: 'Tenant A',
      slug: 'tenant-a',
    });

    tenantBId = new Types.ObjectId();
    await Tenant.create({
      _id: tenantBId,
      name: 'Tenant B',
      slug: 'tenant-b',
    });

    adminUserAId = new Types.ObjectId();
    await User.create({
      _id: adminUserAId,
      email: 'admin@tenant-a.com',
      passwordHash: 'hashed123',
      name: 'Admin A',
      displayName: 'Admin A',
      role: 'ADMIN',
      tenantId: tenantAId,
    });

    wabaAId = 'waba_sync_conflict_123';
    waAccountA = await WhatsAppAccount.create({
      tenantId: tenantAId,
      wabaId: wabaAId,
      name: 'Tenant A Primary WABA',
      phoneNumberId: 'phone_sync_conflict_123',
      displayPhoneNumber: '+15551239999',
      accessToken: 'EAAG_mock_token_sync_conflict',
      status: 'CONNECTED',
    });
  });

  suite.after(async () => {
    whatsappCloudApiService.getMessageTemplates = origGetMessageTemplates;
    await mongoose.disconnect();
    if (mongod) await mongod.stop();
    await closeRedis();
  });

  await suite.test('1. Sync succeeds against real MongoDB without wabaId path conflict', async () => {
    mockMetaTemplates.length = 0;
    mockMetaTemplates.push({
      id: 'meta_tpl_welcome_1',
      name: 'welcome_customer',
      status: 'APPROVED',
      category: 'UTILITY',
      language: 'en_US',
      components: [
        { type: 'BODY', text: 'Welcome to our platform!' },
        {
          type: 'BUTTONS',
          buttons: [
            {
              type: 'PHONE_NUMBER',
              text: 'Support',
              phone_number: '+919426722427',
            },
          ],
        },
      ],
    });

    // Run synchronization via controller endpoint handler
    const { req, res } = createMockContext({
      tenantId: tenantAId.toString(),
      role: 'ADMIN',
    });

    await syncTemplates(req, res);

    assert.strictEqual(res.statusCode, 200, `Expected 200, got ${res.statusCode}: ${JSON.stringify(res.body)}`);
    assert.strictEqual(res.body.success, true);
    assert.strictEqual(res.body.synced, 1);
    assert.strictEqual(res.body.wabaId, wabaAId);

    // Verify stored document in MongoDB
    const stored = await Template.findOne({
      tenantId: tenantAId,
      name: 'welcome_customer',
      language: 'en_US',
    });
    assert.ok(stored, 'Template must be persisted in MongoDB');
    assert.strictEqual(stored.wabaId, wabaAId);
    assert.strictEqual(stored.status, 'APPROVED');
    assert.strictEqual(stored.providerTemplateId, 'meta_tpl_welcome_1');
    assert.strictEqual(stored.components[1].buttons[0].phone_number, '+919426722427');
  });

  await suite.test('2. Repeated synchronization does not create duplicate templates and remains idempotent', async () => {
    // Run second sync with identical template
    const { req, res } = createMockContext({
      tenantId: tenantAId.toString(),
      role: 'ADMIN',
    });

    await syncTemplates(req, res);

    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(res.body.synced, 1);

    // Verify only ONE document exists in MongoDB
    const count = await Template.countDocuments({
      tenantId: tenantAId,
      name: 'welcome_customer',
      language: 'en_US',
    });
    assert.strictEqual(count, 1, 'Repeated sync must be idempotent and not create duplicate records');
  });

  await suite.test('3. Templates remain strictly associated with the correct tenant and WABA', async () => {
    const stored = await Template.findOne({
      tenantId: tenantAId,
      name: 'welcome_customer',
    });
    assert.ok(stored);
    assert.strictEqual(stored.tenantId.toString(), tenantAId.toString());
    assert.strictEqual(stored.wabaId, wabaAId);

    // Verify Tenant B has 0 templates
    const tenantBCount = await Template.countDocuments({
      tenantId: tenantBId,
    });
    assert.strictEqual(tenantBCount, 0, 'Tenant B must not see or own Tenant A templates');
  });

  await suite.test('4. Existing local drafts are preserved and not deleted or overwritten', async () => {
    // Create a local draft template that does not exist in Meta
    const localDraft = await Template.create({
      tenantId: tenantAId,
      name: 'local_scratch_draft',
      language: 'en_US',
      category: 'MARKETING',
      status: 'DRAFT',
      wabaId: wabaAId,
      components: [{ type: 'BODY', text: 'Work in progress draft' }],
    });

    // Run sync from Meta (where local_scratch_draft is NOT present in mockMetaTemplates)
    const { req, res } = createMockContext({
      tenantId: tenantAId.toString(),
      role: 'ADMIN',
    });

    await syncTemplates(req, res);
    assert.strictEqual(res.statusCode, 200);

    // Verify local draft is untouched and still DRAFT
    const reloadedDraft = await Template.findById(localDraft._id);
    assert.ok(reloadedDraft);
    assert.strictEqual(reloadedDraft.status, 'DRAFT', 'Local draft status must remain DRAFT');
    assert.strictEqual(reloadedDraft.rejectionReason, undefined);
  });

  await suite.test('5. Invalid or unauthorized account associations are rejected', async () => {
    // 5a. Cross-tenant requested WABA
    const { req: crossReq, res: crossRes } = createMockContext({
      tenantId: tenantBId.toString(),
      role: 'ADMIN',
      body: { wabaId: wabaAId }, // Tenant B tries to sync Tenant A's WABA
    });

    await syncTemplates(crossReq, crossRes);
    assert.strictEqual(crossRes.statusCode, 403);
    assert.strictEqual(crossRes.body.code, 'CROSS_TENANT_WABA_FORBIDDEN');

    // 5b. Non-existent WABA
    const { req: notFoundReq, res: notFoundRes } = createMockContext({
      tenantId: tenantAId.toString(),
      role: 'ADMIN',
      body: { wabaId: 'waba_does_not_exist_999' },
    });

    await syncTemplates(notFoundReq, notFoundRes);
    assert.strictEqual(notFoundRes.statusCode, 404);
    assert.strictEqual(notFoundRes.body.code, 'ACCOUNT_NOT_FOUND');
  });

  await suite.test('6. Meta API failures are handled safely without falsely reporting success', async () => {
    // Create a temporary account with waba_meta_fail
    await WhatsAppAccount.create({
      tenantId: tenantAId,
      wabaId: 'waba_meta_fail',
      name: 'Failing WABA Account',
      phoneNumberId: 'phone_fail_123',
      displayPhoneNumber: '+15551238888',
      accessToken: 'EAAG_mock_token_fail',
      status: 'CONNECTED',
    });

    const { req, res } = createMockContext({
      tenantId: tenantAId.toString(),
      role: 'ADMIN',
      body: { wabaId: 'waba_meta_fail' },
    });

    await syncTemplates(req, res);
    assert.strictEqual(res.statusCode, 500);
    assert.strictEqual(res.body.success, false);
    assert.match(res.body.error, /Meta API temporarily unavailable/i);
  });

  await suite.test('7. Webhook status update with real MongoDB does not produce path conflict at wabaId or category', async () => {
    const webhookRes = await templateSyncService.processTemplateStatusWebhook(wabaAId, {
      message_template_id: 'meta_tpl_welcome_1',
      message_template_name: 'welcome_customer',
      message_template_language: 'en_US',
      message_template_category: 'UTILITY',
      event: 'APPROVED',
    });

    assert.ok(webhookRes);
    assert.strictEqual(webhookRes.status, 'APPROVED');
    assert.strictEqual(webhookRes.wabaId, wabaAId);
    assert.strictEqual(webhookRes.category, 'UTILITY');
  });
});
