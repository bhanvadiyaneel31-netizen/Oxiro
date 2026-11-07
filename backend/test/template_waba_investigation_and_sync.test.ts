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
import { templateSubmissionService, TemplateSubmissionError } from '../src/services/templates/templateSubmission.service';
import { whatsappCloudApiService, WhatsAppCloudApiError } from '../src/services/whatsapp/whatsappCloudApi.service';
import { getTemplateSubmissionState, syncTemplates } from '../src/controllers/template.controller';

function createMockContext(options: {
  tenantId?: string;
  role?: string;
  userId?: string;
  body?: any;
  params?: any;
  query?: any;
}) {
  const req: any = {
    tenantId: options.tenantId,
    user: {
      _id: options.userId ? new Types.ObjectId(options.userId) : new Types.ObjectId(),
      role: options.role || 'ADMIN',
      tenantId: options.tenantId,
    },
    body: options.body || {},
    query: options.query || {},
    params: options.params || {},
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

test('▶ Template WABA Investigation, Live Status & Synchronization Suite', async (suite) => {
  let mongod: MongoMemoryServer;
  let tenantId: Types.ObjectId;
  let otherTenantId: Types.ObjectId;
  let wabaId: string;
  let account: any;

  let mockTemplates: any[] = [];
  const origGetMessageTemplates = whatsappCloudApiService.getMessageTemplates;
  const origCreateMessageTemplate = whatsappCloudApiService.createMessageTemplate;

  suite.before(async () => {
    mongod = await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri());

    tenantId = new Types.ObjectId();
    otherTenantId = new Types.ObjectId();
    wabaId = '2051657052221590';

    await Tenant.create({ _id: tenantId, name: 'Apex Commerce', slug: 'apex' });
    await Tenant.create({ _id: otherTenantId, name: 'Other Corp', slug: 'other' });

    account = await WhatsAppAccount.create({
      tenantId,
      wabaId,
      name: 'Test WhatsApp Business Account',
      status: 'CONNECTED',
      accessToken: 'mock_valid_token_for_test',
    });

    whatsappCloudApiService.getMessageTemplates = async (params: any) => {
      if (params.wabaId !== wabaId) {
        return [];
      }
      return [...mockTemplates];
    };
  });

  suite.after(async () => {
    whatsappCloudApiService.getMessageTemplates = origGetMessageTemplates;
    whatsappCloudApiService.createMessageTemplate = origCreateMessageTemplate;
    await mongoose.disconnect();
    if (mongod) await mongod.stop();
  });

  suite.beforeEach(async () => {
    mockTemplates = [];
    await Template.deleteMany({});
  });

  await suite.test('1. Successful submission marks template PENDING with providerTemplateId', async () => {
    const tpl = await Template.create({
      tenantId,
      name: 'welcome_message',
      language: 'en_US',
      category: 'MARKETING',
      status: 'DRAFT',
      wabaId,
      components: [
        { type: 'BODY', text: 'Hello {{1}}, welcome!', example: { body_text: [['John']] } },
      ],
    });

    whatsappCloudApiService.createMessageTemplate = async () => ({
      id: '1690306012708028',
      status: 'PENDING',
      category: 'MARKETING',
    });

    const result = await templateSubmissionService.submitTemplate({
      tenantId,
      templateId: tpl._id,
      wabaId,
    });

    assert.equal(result.success, true);
    assert.equal(result.providerTemplateId, '1690306012708028');
    assert.equal(result.status, 'PENDING');

    const updated = await Template.findById(tpl._id);
    assert.equal(updated?.status, 'PENDING');
    assert.equal(updated?.providerTemplateId, '1690306012708028');
  });

  await suite.test('2. Ambiguous timeout leaves SUBMISSION_PENDING without claiming successful submission', async () => {
    const tpl = await Template.create({
      tenantId,
      name: 'promo_blast',
      language: 'en_US',
      category: 'MARKETING',
      status: 'DRAFT',
      wabaId,
      components: [{ type: 'BODY', text: 'Special promotion' }],
    });

    whatsappCloudApiService.createMessageTemplate = async () => {
      const timeoutErr: any = new Error('Gateway Timeout');
      timeoutErr.statusCode = 504;
      throw timeoutErr;
    };

    await assert.rejects(
      async () => {
        await templateSubmissionService.submitTemplate({
          tenantId,
          templateId: tpl._id,
          wabaId,
        });
      },
      (err: any) => {
        assert.equal(err.code, 'SUBMISSION_TIMEOUT_UNCERTAIN');
        return true;
      }
    );

    const updated = await Template.findById(tpl._id);
    assert.equal(updated?.status, 'SUBMISSION_PENDING');
    assert.match(updated?.submissionError || '', /timed out/i);
  });

  await suite.test('3. Sync reflects PENDING and APPROVED templates returned by Meta', async () => {
    mockTemplates = [
      {
        id: '1690306012708028',
        name: 'welcome_message',
        language: 'en_US',
        status: 'PENDING',
        category: 'MARKETING',
        components: [{ type: 'BODY', text: 'Hello {{1}}, welcome!' }],
      },
      {
        id: '1962195644457708',
        name: 'hello_world',
        language: 'en_US',
        status: 'APPROVED',
        category: 'UTILITY',
        components: [{ type: 'BODY', text: 'Hello World' }],
      },
    ];

    const syncRes = await templateSyncService.syncTemplates({ tenantId, wabaId });
    assert.equal(syncRes.success, true);
    assert.equal(syncRes.syncedCount, 2);

    const welcome = await Template.findOne({ tenantId, name: 'welcome_message' });
    assert.ok(welcome);
    assert.equal(welcome.status, 'PENDING');
    assert.equal(welcome.providerTemplateId, '1690306012708028');
    assert.equal(welcome.category, 'MARKETING');

    const hello = await Template.findOne({ tenantId, name: 'hello_world' });
    assert.ok(hello);
    assert.equal(hello.status, 'APPROVED');
    assert.equal(hello.providerTemplateId, '1962195644457708');
    assert.equal(hello.category, 'UTILITY');
  });

  await suite.test('4. Repeated synchronization is idempotent and updates existing records', async () => {
    mockTemplates = [
      {
        id: '1690306012708028',
        name: 'welcome_message',
        language: 'en_US',
        status: 'PENDING',
        category: 'MARKETING',
        components: [{ type: 'BODY', text: 'Hello {{1}}, welcome!' }],
      },
    ];

    await templateSyncService.syncTemplates({ tenantId, wabaId });
    const countAfterFirst = await Template.countDocuments({ tenantId });
    assert.equal(countAfterFirst, 1);

    // Meta now approves the template
    mockTemplates[0].status = 'APPROVED';
    await templateSyncService.syncTemplates({ tenantId, wabaId });
    const countAfterSecond = await Template.countDocuments({ tenantId });
    assert.equal(countAfterSecond, 1); // No duplicates!

    const doc = await Template.findOne({ tenantId, name: 'welcome_message' });
    assert.equal(doc?.status, 'APPROVED');
  });

  await suite.test('5. Sync preserves local DRAFT and SUBMISSION_PENDING templates', async () => {
    await Template.create({
      tenantId,
      name: 'unsubmitted_draft',
      language: 'en_US',
      category: 'UTILITY',
      status: 'DRAFT',
      wabaId,
      components: [{ type: 'BODY', text: 'Draft text' }],
    });

    await Template.create({
      tenantId,
      name: 'in_flight_timeout',
      language: 'en_US',
      category: 'UTILITY',
      status: 'SUBMISSION_PENDING',
      wabaId,
      components: [{ type: 'BODY', text: 'In flight text' }],
    });

    mockTemplates = [
      {
        id: '1962195644457708',
        name: 'hello_world',
        language: 'en_US',
        status: 'APPROVED',
        category: 'UTILITY',
        components: [{ type: 'BODY', text: 'Hello World' }],
      },
    ];

    await templateSyncService.syncTemplates({ tenantId, wabaId });

    const draft = await Template.findOne({ tenantId, name: 'unsubmitted_draft' });
    assert.equal(draft?.status, 'DRAFT');

    const inFlight = await Template.findOne({ tenantId, name: 'in_flight_timeout' });
    assert.equal(inFlight?.status, 'SUBMISSION_PENDING');
  });

  await suite.test('6. getTemplateSubmissionState live check returns live Meta details and updates status', async () => {
    const tpl = await Template.create({
      tenantId,
      name: 'welcome_message',
      language: 'en_US',
      category: 'MARKETING',
      status: 'PENDING',
      providerTemplateId: '1690306012708028',
      wabaId,
      components: [{ type: 'BODY', text: 'Welcome' }],
    });

    mockTemplates = [
      {
        id: '1690306012708028',
        name: 'welcome_message',
        language: 'en_US',
        status: 'APPROVED', // Meta has now approved it
        category: 'MARKETING',
      },
    ];

    const { req, res } = createMockContext({
      tenantId: tenantId.toString(),
      params: { id: tpl._id.toString() },
      query: { live: 'true' },
    });

    await getTemplateSubmissionState(req, res);

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.success, true);
    assert.equal(res.body.status, 'APPROVED');
    assert.equal(res.body.submissionState.liveMeta?.status, 'APPROVED');
    assert.equal(res.body.submissionState.wabaId, wabaId);

    const updated = await Template.findById(tpl._id);
    assert.equal(updated?.status, 'APPROVED');
  });

  await suite.test('7. Cross-tenant isolation blocks accessing templates of another tenant', async () => {
    const otherTpl = await Template.create({
      tenantId: otherTenantId,
      name: 'secret_template',
      language: 'en_US',
      category: 'UTILITY',
      status: 'DRAFT',
      wabaId: 'waba_other',
      components: [{ type: 'BODY', text: 'Secret' }],
    });

    const { req, res } = createMockContext({
      tenantId: tenantId.toString(), // Tenant A requesting Tenant B's template
      params: { id: otherTpl._id.toString() },
    });

    await getTemplateSubmissionState(req, res);
    assert.equal(res.statusCode, 404);
  });
});
