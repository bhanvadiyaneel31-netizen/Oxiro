import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose, { Types } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

import {
  Tenant,
  User,
  Template,
  TemplateMediaAsset,
  WhatsAppAccount,
  WhatsAppNumber,
  Contact,
  Campaign,
  CampaignRecipient,
} from '../src/models';
import { deriveTemplateDefaults } from '../src/models/Template';
import { getTemplateDefaults, updateTemplateDefaults } from '../src/controllers/template.controller';
import { whatsappOutboundService } from '../src/services/outbound/whatsappOutbound.service';
import { campaignDispatchService } from '../src/services/campaign/campaignDispatch.service';
import { templateMediaStorageService } from '../src/services/templates/templateMediaStorage.service';
import { credentialEncryptionService } from '../src/services/security/credentialEncryption.service';
import { outboundQueueService } from '../src/services/queue/outboundQueue.service';
import { closeRedis } from '../src/config/redis';

function createMockContext(options: {
  tenantId?: string;
  role?: string;
  userId?: string;
  params?: Record<string, string>;
  query?: Record<string, string>;
  body?: any;
}) {
  const req: any = {
    tenantId: options.tenantId,
    user: {
      _id: options.userId ? new Types.ObjectId(options.userId) : new Types.ObjectId(),
      role: options.role || 'ADMIN',
    },
    params: options.params || {},
    query: options.query || {},
    body: options.body || {},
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

function createDummyJpegBuffer(): Buffer {
  const buf = Buffer.alloc(512, 0xaa);
  buf[0] = 0xff;
  buf[1] = 0xd8;
  buf[2] = 0xff;
  buf[3] = 0xe0;
  buf[510] = 0xff;
  buf[511] = 0xd9;
  return buf;
}

test('▶ Template Defaults & Persistent Media Pipeline Suite', async (suite) => {
  let mongod: MongoMemoryServer;
  let tenantAId: Types.ObjectId;
  let tenantBId: Types.ObjectId;
  let adminUserAId: Types.ObjectId;
  let waAccountA: any;
  let waNumberA: any;

  suite.before(async () => {
    process.env.NODE_ENV = 'test';
    process.env.WHATSAPP_MOCK_OUTBOUND = 'true';

    mongod = await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri());

    tenantAId = new Types.ObjectId();
    tenantBId = new Types.ObjectId();
    adminUserAId = new Types.ObjectId();

    await Tenant.create([
      { _id: tenantAId, name: 'Tenant Alpha', slug: 'tenant-alpha', status: 'ACTIVE' },
      { _id: tenantBId, name: 'Tenant Beta', slug: 'tenant-beta', status: 'ACTIVE' },
    ]);

    await User.create({
      _id: adminUserAId,
      tenantId: tenantAId,
      email: 'admin@alpha.io',
      password: 'Password123!',
      displayName: 'Alpha Admin',
      role: 'ADMIN',
    });

    waAccountA = await WhatsAppAccount.create({
      tenantId: tenantAId,
      name: 'Alpha WhatsApp Main',
      wabaId: 'waba_alpha_001',
      appId: 'meta_app_alpha',
      accessToken: credentialEncryptionService.encrypt('EAA_mock_valid_token_alpha', tenantAId.toString()),
      systemUserAccessToken: 'EAA_test_mock_token_alpha',
      status: 'CONNECTED',
    });

    waNumberA = await WhatsAppNumber.create({
      tenantId: tenantAId,
      whatsappAccountId: waAccountA._id,
      phoneNumberId: 'phone_num_alpha_001',
      displayPhoneNumber: '+15551112233',
      verifiedName: 'Alpha Store',
      qualityRating: 'GREEN',
      status: 'ACTIVE',
    });
  });

  suite.after(async () => {
    await mongoose.disconnect();
    if (mongod) await mongod.stop();
    await closeRedis();
  });

  await suite.test('1. deriveTemplateDefaults: synthesizes defaults from components and mediaAsset', async () => {
    const assetId = new Types.ObjectId().toString();
    const derived = deriveTemplateDefaults({
      name: 'order_status_v1',
      mediaAssetId: assetId,
      mediaAsset: {
        mediaAssetId: assetId,
        originalFilename: 'hero_banner.jpg',
        detectedMimeType: 'image/jpeg',
        headerFormat: 'IMAGE',
        sizeBytes: 2048,
        url: `/api/templates/media/${assetId}`,
      },
      components: [
        {
          type: 'HEADER',
          format: 'IMAGE',
        },
        {
          type: 'BODY',
          text: 'Hello {{1}}, your order {{2}} has shipped!',
          example: {
            body_text: [['Jane Doe', 'ORD-9876']],
          },
        },
      ],
    });

    assert.equal(derived.variables?.['1'], 'Jane Doe');
    assert.equal(derived.variables?.['2'], 'ORD-9876');
    assert.equal(derived.headerMedia?.type, 'IMAGE');
    assert.equal(derived.headerMedia?.mediaAssetId, assetId);
    assert.equal(derived.headerMedia?.originalFilename, 'hero_banner.jpg');
  });

  await suite.test('2. GET & PUT /api/templates/:id/defaults enforces tenant isolation and saves on APPROVED templates', async () => {
    const templateDoc = await Template.create({
      tenantId: tenantAId,
      name: 'winter_sale_promo',
      language: 'en_US',
      category: 'MARKETING',
      status: 'APPROVED',
      variableCount: 2,
      components: [
        {
          type: 'BODY',
          text: 'Hi {{1}}, use code {{2}} for 20% off!',
          example: { body_text: [['Customer', 'WINTER20']] },
        },
      ],
      defaults: {
        variables: { '1': 'Customer', '2': 'WINTER20' },
      },
    });

    // Tenant B cannot get Tenant A's template defaults
    const { req: getReqB, res: getResB } = createMockContext({
      tenantId: tenantBId.toString(),
      params: { id: templateDoc._id.toString() },
    });
    await getTemplateDefaults(getReqB, getResB);
    assert.equal(getResB.statusCode, 404);

    // Tenant A can get template defaults
    const { req: getReqA, res: getResA } = createMockContext({
      tenantId: tenantAId.toString(),
      params: { id: templateDoc._id.toString() },
    });
    await getTemplateDefaults(getReqA, getResA);
    assert.equal(getResA.statusCode, 200);
    assert.equal(getResA.body.defaults.variables['1'], 'Customer');

    // Tenant A updates defaults with new values (even though status is APPROVED)
    const { req: putReqA, res: putResA } = createMockContext({
      tenantId: tenantAId.toString(),
      params: { id: templateDoc._id.toString() },
      body: {
        defaults: {
          variables: { '1': 'VIP Member', '2': 'EXCLUSIVE50' },
        },
      },
    });
    await updateTemplateDefaults(putReqA, putResA);
    assert.equal(putResA.statusCode, 200);
    assert.equal(putResA.body.defaults.variables['1'], 'VIP Member');
    assert.equal(putResA.body.defaults.variables['2'], 'EXCLUSIVE50');

    // Verify persisted in database
    const fresh = await Template.findById(templateDoc._id);
    assert.equal(fresh?.defaults?.variables?.['1'], 'VIP Member');
    assert.equal(fresh?.defaults?.variables?.['2'], 'EXCLUSIVE50');
  });

  await suite.test('3. updateTemplateDefaults rejects mediaAssetId owned by a different tenant', async () => {
    // Store asset for Tenant B
    const assetB = await templateMediaStorageService.storeMedia({
      tenantId: tenantBId.toString(),
      uploadedByUserId: new Types.ObjectId().toString(),
      buffer: createDummyJpegBuffer(),
      originalFilename: 'tenant_b_private.jpg',
      headerFormat: 'IMAGE',
    });

    const templateA = await Template.create({
      tenantId: tenantAId,
      name: 'spring_catalog',
      language: 'en_US',
      category: 'MARKETING',
      status: 'APPROVED',
      variableCount: 0,
      components: [{ type: 'HEADER', format: 'IMAGE' }, { type: 'BODY', text: 'Spring catalog' }],
    });

    const { req, res } = createMockContext({
      tenantId: tenantAId.toString(),
      params: { id: templateA._id.toString() },
      body: {
        defaults: {
          headerMedia: {
            type: 'IMAGE',
            mediaAssetId: assetB._id.toString(),
          },
        },
      },
    });

    await updateTemplateDefaults(req, res);
    assert.equal(res.statusCode, 403);
    assert.match(res.body.error, /does not belong to tenant/i);
  });

  await suite.test('4. whatsappOutboundService.sendTemplateMessage falls back to template defaults', async () => {
    // Store asset for Tenant A
    const assetA = await templateMediaStorageService.storeMedia({
      tenantId: tenantAId.toString(),
      uploadedByUserId: adminUserAId.toString(),
      buffer: createDummyJpegBuffer(),
      originalFilename: 'default_header.jpg',
      headerFormat: 'IMAGE',
    });

    const template = await Template.create({
      tenantId: tenantAId,
      name: 'welcome_package',
      language: 'en_US',
      category: 'MARKETING',
      status: 'APPROVED',
      variableCount: 2,
      components: [
        { type: 'HEADER', format: 'IMAGE' },
        { type: 'BODY', text: 'Welcome {{1}} to {{2}}!' },
      ],
      defaults: {
        variables: { '1': 'New Customer', '2': 'Oxiro Platform' },
        headerMedia: {
          type: 'IMAGE',
          mediaAssetId: assetA._id.toString(),
          url: 'https://cdn.example.com/default_header.jpg',
          originalFilename: 'default_header.jpg',
        },
      },
    });

    // Call sendTemplateMessage without parameters and without headerImage
    // It should automatically populate from template.defaults without throwing missing parameter/image error!
    const result = await whatsappOutboundService.sendTemplateMessage({
      tenantId: tenantAId.toString(),
      whatsappNumberId: waNumberA._id.toString(),
      to: '+15559876543',
      templateId: template._id.toString(),
    });

    assert.equal(result.success, true);
    assert.ok(result.messageId);
  });

  await suite.test('5. campaignDispatchService 4-tier variable resolution and media defaults', async () => {
    // Clear any previous contacts from prior tests for strict test isolation
    await Contact.deleteMany({ tenantId: tenantAId });

    // Create contacts for Campaign
    const contact1 = await Contact.create({
      tenantId: tenantAId,
      phone: '+15551000001',
      name: 'Sarah Connor',
      email: 'sarah@resistance.org',
      marketingConsent: true,
      optedOut: false,
    });

    const contact2 = await Contact.create({
      tenantId: tenantAId,
      phone: '+15551000002',
      name: '', // Empty name to test template default fallback
      email: '',
      marketingConsent: true,
      optedOut: false,
    });

    const template = await Template.create({
      tenantId: tenantAId,
      name: 'vip_announcement',
      language: 'en_US',
      category: 'MARKETING',
      status: 'APPROVED',
      variableCount: 2,
      components: [
        { type: 'HEADER', format: 'IMAGE' },
        { type: 'BODY', text: 'Hello {{1}}, your reward {{2}} is ready!' },
      ],
      defaults: {
        variables: { '1': 'Valued Member', '2': 'GOLD100' },
        headerMedia: {
          type: 'IMAGE',
          url: 'https://images.example.com/banner.jpg',
        },
      },
    });

    // Campaign with token {{first_name}} on var 1, and literal override on var 2
    const campaign = await Campaign.create({
      tenantId: tenantAId,
      name: 'VIP Reward Dispatch',
      templateId: template._id,
      templateName: template.name,
      language: 'en_US',
      whatsappNumberId: waNumberA._id,
      templateParameters: ['{{first_name}}', 'SPECIAL50'],
      audience: { filterType: 'ALL', hasMarketingConsent: true },
      status: 'DISPATCHING',
      testStatus: 'SUCCESS',
      gracePeriodSeconds: 0,
      counters: { targeted: 2, eligible: 2, excluded: 0, queued: 0, sent: 0, failed: 0, cancelled: 0 },
    });

    // Mock BullMQ enqueue to prevent Redis hang in memory test
    const enqueuedJobs: any[] = [];
    const origEnqueue = outboundQueueService.enqueueTemplate.bind(outboundQueueService);
    outboundQueueService.enqueueTemplate = async (params: any) => {
      enqueuedJobs.push(params);
      return { jobId: 'mock_job_' + enqueuedJobs.length, queueName: 'oxiro-outbound' };
    };

    try {
      const result = await campaignDispatchService.dispatchCampaign(tenantAId.toString(), campaign._id.toString(), 10);
      assert.equal(result.processedInRun, 2);
      assert.equal(result.queuedInRun, 2);

      // Verify contact 1 received tokenized "Sarah"
      const recipient1 = await CampaignRecipient.findOne({ campaignId: campaign._id, contactId: contact1._id });
      assert.equal(recipient1?.status, 'QUEUED');
      const job1 = enqueuedJobs.find((j) => j.to === contact1.phone);
      assert.deepEqual(job1.parameters, ['Sarah', 'SPECIAL50']);

      // Verify contact 2 (empty name) resolved via fallback to template default "Valued Member"
      const recipient2 = await CampaignRecipient.findOne({ campaignId: campaign._id, contactId: contact2._id });
      assert.equal(recipient2?.status, 'QUEUED');
      const job2 = enqueuedJobs.find((j) => j.to === contact2.phone);
      assert.deepEqual(job2.parameters, ['Valued Member', 'SPECIAL50']);
    } finally {
      outboundQueueService.enqueueTemplate = origEnqueue;
    }
  });
});
