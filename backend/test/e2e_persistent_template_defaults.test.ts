import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose, { Types } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

import {
  Tenant,
  User,
  Contact,
  Conversation,
  WhatsAppNumber,
  WhatsAppAccount,
  Template,
  TemplateMediaAsset,
  Campaign,
  CampaignRecipient,
} from '../src/models';

import { whatsappOutboundService } from '../src/services/outbound/whatsappOutbound.service';
import { whatsappCloudApiService } from '../src/services/whatsapp/whatsappCloudApi.service';
import { inboxService } from '../src/services/inbox/inbox.service';
import { campaignService } from '../src/services/campaign/campaign.service';
import { campaignDispatchService } from '../src/services/campaign/campaignDispatch.service';
import { templateMediaStorageService } from '../src/services/templates/templateMediaStorage.service';
import { templateSyncService } from '../src/services/templates/templateSync.service';
import { outboundRateLimiterService } from '../src/services/limiter/outboundRateLimiter.service';
import { outboundQueueService } from '../src/services/queue/outboundQueue.service';
import { credentialEncryptionService } from '../src/services/security/credentialEncryption.service';
import { closeRedis } from '../src/config/redis';
import {
  getTemplateById,
  getTemplateDefaults,
  updateTemplateDefaults,
  getTemplateMedia,
} from '../src/controllers/template.controller';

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
      tenantId: options.tenantId ? new Types.ObjectId(options.tenantId) : undefined,
    },
    params: options.params || {},
    query: options.query || {},
    body: options.body || {},
  };

  const headers: Record<string, string> = {};
  const res: any = {
    statusCode: 200,
    body: null,
    headers,
    setHeader(name: string, value: string) {
      headers[name.toLowerCase()] = value;
      return this;
    },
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

function createDummyJpegBuffer(byteMarker = 0xaa): Buffer {
  const buf = Buffer.alloc(1024, byteMarker);
  buf[0] = 0xff;
  buf[1] = 0xd8; // JPEG SOI
  buf[2] = 0xff;
  buf[3] = 0xe0; // APP0
  buf[1022] = 0xff;
  buf[1023] = 0xd9; // JPEG EOI
  return buf;
}

test('▶ Complete E2E Persistent Template Defaults Across Team Inbox & Campaigns Suite', async (suite) => {
  let mongod: MongoMemoryServer;
  let originalAssertRateLimit: any;
  let originalSendTemplateProvider: any;
  let originalUploadMediaProvider: any;
  let originalEnqueueTemplate: any;

  let tenantAId: Types.ObjectId;
  let tenantBId: Types.ObjectId;
  let adminUserAId: Types.ObjectId;
  let adminUserBId: Types.ObjectId;

  let waAccountA: any;
  let waNumberA: any;
  let contactA: any;
  let conversationA: any;

  let waAccountB: any;
  let waNumberB: any;

  let assetA: any;
  let templateA: any;

  const providerDispatches: any[] = [];
  const providerUploads: any[] = [];
  const enqueuedCampaignJobs: any[] = [];

  suite.before(async () => {
    process.env.NODE_ENV = 'test';
    process.env.WHATSAPP_MOCK_OUTBOUND = 'true';

    originalAssertRateLimit = outboundRateLimiterService.assertOutboundRateLimit;
    outboundRateLimiterService.assertOutboundRateLimit = async () => {};

    originalSendTemplateProvider = whatsappCloudApiService.sendTemplateMessage;
    (whatsappCloudApiService as any).sendTemplateMessage = async (params: any) => {
      providerDispatches.push(params);
      return {
        messageId: `wamid.mock_dispatch_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        status: 'accepted',
        recipientId: params.to,
      };
    };

    originalUploadMediaProvider = whatsappCloudApiService.uploadMedia;
    (whatsappCloudApiService as any).uploadMedia = async (params: any) => {
      providerUploads.push(params);
      return {
        mediaId: `wamid.meta_media_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      };
    };

    originalEnqueueTemplate = outboundQueueService.enqueueTemplate.bind(outboundQueueService);
    outboundQueueService.enqueueTemplate = async (params: any) => {
      enqueuedCampaignJobs.push(params);
      return { jobId: 'mock_campaign_job_' + enqueuedCampaignJobs.length, queueName: 'oxiro-outbound' };
    };

    mongod = await MongoMemoryServer.create({
      instance: { launchTimeout: 60000 },
    });
    await mongoose.connect(mongod.getUri());

    tenantAId = new Types.ObjectId();
    tenantBId = new Types.ObjectId();
    adminUserAId = new Types.ObjectId();
    adminUserBId = new Types.ObjectId();

    await Tenant.create([
      { _id: tenantAId, name: 'Tenant Alpha', slug: 'tenant-alpha', status: 'ACTIVE' },
      { _id: tenantBId, name: 'Tenant Beta', slug: 'tenant-beta', status: 'ACTIVE' },
    ]);

    await User.create([
      {
        _id: adminUserAId,
        tenantId: tenantAId,
        email: 'admin@alpha.io',
        password: 'Password123!',
        displayName: 'Alpha Admin',
        role: 'ADMIN',
      },
      {
        _id: adminUserBId,
        tenantId: tenantBId,
        email: 'admin@beta.io',
        password: 'Password123!',
        displayName: 'Beta Admin',
        role: 'ADMIN',
      },
    ]);

    waAccountA = await WhatsAppAccount.create({
      tenantId: tenantAId,
      name: 'Alpha WhatsApp Main',
      wabaId: 'waba_alpha_100',
      appId: 'meta_app_alpha',
      accessToken: credentialEncryptionService.encrypt('EAA_mock_token_alpha', tenantAId.toString()),
      systemUserAccessToken: 'EAA_test_token_alpha',
      status: 'CONNECTED',
    });

    waNumberA = await WhatsAppNumber.create({
      tenantId: tenantAId,
      whatsappAccountId: waAccountA._id,
      phoneNumberId: 'phone_num_alpha_100',
      displayPhoneNumber: '+15551110001',
      verifiedName: 'Alpha Store',
      qualityRating: 'GREEN',
      status: 'ACTIVE',
    });

    waAccountB = await WhatsAppAccount.create({
      tenantId: tenantBId,
      name: 'Beta WhatsApp Main',
      wabaId: 'waba_beta_200',
      appId: 'meta_app_beta',
      accessToken: credentialEncryptionService.encrypt('EAA_mock_token_beta', tenantBId.toString()),
      systemUserAccessToken: 'EAA_test_token_beta',
      status: 'CONNECTED',
    });

    waNumberB = await WhatsAppNumber.create({
      tenantId: tenantBId,
      whatsappAccountId: waAccountB._id,
      phoneNumberId: 'phone_num_beta_200',
      displayPhoneNumber: '+15552220002',
      verifiedName: 'Beta Store',
      qualityRating: 'GREEN',
      status: 'ACTIVE',
    });

    contactA = await Contact.create({
      tenantId: tenantAId,
      phone: '+15553334444',
      name: 'John Alpha',
      email: 'john@alpha.test',
      stage: 'CLIENT',
      marketingConsent: true,
      optedOut: false,
    });

    conversationA = await Conversation.create({
      tenantId: tenantAId,
      contactId: contactA._id,
      whatsappNumberId: waNumberA._id,
      channel: 'WHATSAPP',
      status: 'OPEN',
      unreadCount: 0,
      metadata: { lastInboundMessageAt: new Date() },
    });
  });

  suite.after(async () => {
    outboundRateLimiterService.assertOutboundRateLimit = originalAssertRateLimit;
    (whatsappCloudApiService as any).sendTemplateMessage = originalSendTemplateProvider;
    (whatsappCloudApiService as any).uploadMedia = originalUploadMediaProvider;
    outboundQueueService.enqueueTemplate = originalEnqueueTemplate;

    await mongoose.disconnect();
    if (mongod) await mongod.stop();
    await closeRedis();
  });

  // --------------------------------------------------------------------------
  // SCENARIO 1: Create template with variable and image defaults
  // --------------------------------------------------------------------------
  await suite.test('Scenario 1: Create template with variable & image defaults (GridFS storage & no inline binary)', async () => {
    const rawJpeg = createDummyJpegBuffer(0x42);

    assetA = await templateMediaStorageService.storeMedia({
      tenantId: tenantAId.toString(),
      uploadedByUserId: adminUserAId.toString(),
      buffer: rawJpeg,
      originalFilename: 'welcome_hero.jpg',
      headerFormat: 'IMAGE',
    });

    assert.ok(assetA._id, 'Media asset should have an ObjectId');
    assert.equal(assetA.storageStatus, 'STORED', 'Storage status must be STORED');
    assert.ok(assetA.gridFsFileId, 'Must have gridFsFileId');
    assert.equal(assetA.headerFormat, 'IMAGE');
    assert.equal(assetA.sizeBytes, 1024);

    // Verify binary is stored in GridFS and retrievable via stream
    const { stream, asset } = await templateMediaStorageService.getMediaStream(assetA._id.toString(), tenantAId.toString());
    assert.equal(asset.originalFilename, 'welcome_hero.jpg');

    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      chunks.push(chunk as Buffer);
    }
    const retrievedBuffer = Buffer.concat(chunks);
    assert.deepEqual(retrievedBuffer, rawJpeg, 'GridFS binary must match original uploaded buffer');

    // Create Template document referencing assetA in defaults
    templateA = await Template.create({
      tenantId: tenantAId,
      name: 'welcome_message',
      language: 'en_US',
      category: 'MARKETING',
      status: 'APPROVED',
      variableCount: 2,
      mediaAssetId: assetA._id,
      components: [
        {
          type: 'HEADER',
          format: 'IMAGE',
          example: { header_handle: ['https://example.com/placeholder.jpg'] },
        },
        {
          type: 'BODY',
          text: 'Welcome {{1}} to {{2}}!',
          example: { body_text: [['Alex', 'Oxiro Support']] },
        },
      ],
      defaults: {
        variables: { '1': 'Alex', '2': 'Oxiro Support' },
        headerMedia: {
          type: 'IMAGE',
          mediaAssetId: assetA._id.toString(),
          url: `/api/templates/media/${assetA._id.toString()}`,
          originalFilename: 'welcome_hero.jpg',
        },
      },
    });

    assert.ok(templateA._id);

    // Verify absence of binary data in Template document
    const rawDoc = templateA.toObject();
    const docString = JSON.stringify(rawDoc);
    assert.equal(docString.includes(rawJpeg.toString('base64')), false, 'Template document must not contain inline base64');
    assert.equal(rawDoc.defaults.headerMedia.mediaAssetId, assetA._id.toString());
    assert.equal(rawDoc.defaults.variables['1'], 'Alex');
    assert.equal(rawDoc.defaults.variables['2'], 'Oxiro Support');
  });

  // --------------------------------------------------------------------------
  // SCENARIO 2: Save and reopen template
  // --------------------------------------------------------------------------
  await suite.test('Scenario 2: Save and reopen template (defaults persist & GridFS intact)', async () => {
    const { req, res } = createMockContext({
      tenantId: tenantAId.toString(),
      params: { id: templateA._id.toString() },
    });

    await getTemplateById(req, res);

    assert.equal(res.statusCode, 200);
    assert.ok(res.body.success);
    const retrievedTemplate = res.body.template;

    assert.equal(retrievedTemplate.defaults.variables['1'], 'Alex');
    assert.equal(retrievedTemplate.defaults.variables['2'], 'Oxiro Support');
    assert.equal(retrievedTemplate.defaults.headerMedia.type, 'IMAGE');
    assert.equal(retrievedTemplate.defaults.headerMedia.mediaAssetId, assetA._id.toString());
    assert.equal(retrievedTemplate.defaults.headerMedia.url, `/api/templates/media/${assetA._id.toString()}`);

    // Verify GridFS stream remains accessible upon reopening
    const { stream, asset } = await templateMediaStorageService.getMediaStream(assetA._id.toString(), tenantAId.toString());
    assert.ok(stream);
    assert.equal(asset.sizeBytes, 1024);
  });

  // --------------------------------------------------------------------------
  // SCENARIO 3: Select template in Team Inbox
  // --------------------------------------------------------------------------
  await suite.test('Scenario 3: Select template in Team Inbox (auto-populates defaults and dispatches)', async () => {
    providerDispatches.length = 0;
    providerUploads.length = 0;

    // Send template without explicit parameters or headerImage - must use defaults!
    const sendResult = await inboxService.sendHumanMessage(tenantAId, conversationA._id, adminUserAId, {
      type: 'TEMPLATE',
      templateId: templateA._id.toString(),
      templateName: templateA.name,
      language: 'en_US',
    });

    assert.ok(sendResult.success, 'Inbox template send must succeed');
    assert.equal(providerDispatches.length, 1, 'Provider sendTemplateMessage must be called once');

    const dispatched = providerDispatches[0];
    assert.equal(dispatched.templateName, 'welcome_message');
    assert.deepEqual(dispatched.parameters, ['Alex', 'Oxiro Support'], 'Must auto-populate saved variable defaults');
    assert.ok(dispatched.headerImage, 'Must resolve saved header image default');
    assert.ok(dispatched.headerImage.id || dispatched.headerImage.mediaUrl, 'Header image must have resolved media ID or URL');
  });

  // --------------------------------------------------------------------------
  // SCENARIO 4: Select template in Campaigns
  // --------------------------------------------------------------------------
  await suite.test('Scenario 4: Select template in Campaigns (auto-populates defaults, preview & dispatch)', async () => {
    enqueuedCampaignJobs.length = 0;

    // Create campaign without explicitly specifying headerImage or parameters
    const campaign = await campaignService.createCampaign({
      tenantId: tenantAId,
      name: 'Alpha Welcome Blast',
      templateId: templateA._id.toString(),
      whatsappNumberId: waNumberA._id.toString(),
      audience: { filterType: 'ALL', hasMarketingConsent: true },
    });

    assert.ok(campaign._id);
    assert.equal(
      campaign.templateHeaderImage,
      `/api/templates/media/${assetA._id.toString()}`,
      'Campaign must auto-populate templateHeaderImage from defaults'
    );

    // Verify previewCampaign resolves template defaults
    const preview = await campaignService.previewCampaign(tenantAId.toString(), campaign._id.toString());
    assert.ok(
      preview.sampleRecipients[0]?.renderedText.includes('Welcome Alex to Oxiro Support!'),
      'Preview must render default variables'
    );

    // Run campaign dispatch
    campaign.status = 'DISPATCHING';
    campaign.testStatus = 'SUCCESS';
    campaign.gracePeriodSeconds = 0;
    await campaign.save();

    const dispatchResult = await campaignDispatchService.dispatchCampaign(tenantAId.toString(), campaign._id.toString(), 10);
    assert.ok(dispatchResult.processedInRun >= 1);
    assert.ok(dispatchResult.queuedInRun >= 1);

    assert.ok(enqueuedCampaignJobs.length >= 1);
    const enqueuedJob = enqueuedCampaignJobs[0];
    assert.deepEqual(enqueuedJob.parameters, ['Alex', 'Oxiro Support'], 'Campaign dispatch must resolve default variables');
    assert.equal(enqueuedJob.headerImage?.mediaUrl, `/api/templates/media/${assetA._id.toString()}`);
  });

  // --------------------------------------------------------------------------
  // SCENARIO 5: Confirm saved defaults appear and match in both workflows
  // --------------------------------------------------------------------------
  await suite.test('Scenario 5: Confirm saved defaults appear & match identically across Inbox and Campaigns', async () => {
    assert.ok(providerDispatches.length >= 1, 'Provider dispatches must have recorded Inbox dispatch');
    assert.ok(enqueuedCampaignJobs.length >= 1, 'Campaign jobs must have recorded Campaign dispatch');
    const inboxResolvedParams = providerDispatches[0].parameters;
    const campaignResolvedParams = enqueuedCampaignJobs[0].parameters;

    assert.deepEqual(
      inboxResolvedParams,
      campaignResolvedParams,
      'Both Team Inbox and Campaigns must resolve identical parameters from MongoDB defaults'
    );
    assert.deepEqual(inboxResolvedParams, ['Alex', 'Oxiro Support']);

    // Check media reference consistency
    const freshTemplate = await Template.findById(templateA._id);
    assert.equal(freshTemplate?.defaults?.headerMedia?.mediaAssetId, assetA._id.toString());
  });

  // --------------------------------------------------------------------------
  // SCENARIO 6: Override a variable and media value in Team Inbox and Campaigns
  // --------------------------------------------------------------------------
  await suite.test('Scenario 6: Override values in Inbox & Campaigns without mutating saved template defaults', async () => {
    // 1. Create a second media asset for override
    const overrideJpeg = createDummyJpegBuffer(0x99);
    const assetOverride = await templateMediaStorageService.storeMedia({
      tenantId: tenantAId.toString(),
      uploadedByUserId: adminUserAId.toString(),
      buffer: overrideJpeg,
      originalFilename: 'override_special.jpg',
      headerFormat: 'IMAGE',
    });

    // 2. Team Inbox send with overrides
    providerDispatches.length = 0;
    const inboxOverrideResult = await inboxService.sendHumanMessage(tenantAId, conversationA._id, adminUserAId, {
      type: 'TEMPLATE',
      templateId: templateA._id.toString(),
      templateName: templateA.name,
      language: 'en_US',
      parameters: ['Override Agent', 'Priority Desk'],
      headerImage: {
        mediaId: assetOverride._id.toString(),
      },
    });

    assert.ok(inboxOverrideResult.success);
    assert.equal(providerDispatches.length, 1);
    assert.deepEqual(
      providerDispatches[0].parameters,
      ['Override Agent', 'Priority Desk'],
      'Inbox must dispatch with user overrides'
    );

    // Verify Template document defaults were NOT mutated
    let templateCheck = await Template.findById(templateA._id);
    assert.equal(templateCheck?.defaults?.variables?.['1'], 'Alex');
    assert.equal(templateCheck?.defaults?.variables?.['2'], 'Oxiro Support');
    assert.equal(templateCheck?.defaults?.headerMedia?.mediaAssetId, assetA._id.toString());

    // 3. Campaigns dispatch with overrides
    enqueuedCampaignJobs.length = 0;
    const campaignWithOverride = await Campaign.create({
      tenantId: tenantAId,
      name: 'Alpha Holiday Blast',
      templateId: templateA._id,
      templateName: templateA.name,
      language: 'en_US',
      whatsappNumberId: waNumberA._id,
      templateParameters: ['VIP Member', 'Black Friday Deal'],
      templateHeaderImage: `/api/templates/media/${assetOverride._id.toString()}`,
      audience: { filterType: 'ALL', hasMarketingConsent: true },
      status: 'DISPATCHING',
      testStatus: 'SUCCESS',
      gracePeriodSeconds: 0,
      counters: { targeted: 1, eligible: 1, excluded: 0, queued: 0, sent: 0, failed: 0, cancelled: 0 },
    });

    await campaignDispatchService.dispatchCampaign(tenantAId.toString(), campaignWithOverride._id.toString(), 10);
    assert.equal(enqueuedCampaignJobs.length, 1);
    assert.deepEqual(
      enqueuedCampaignJobs[0].parameters,
      ['VIP Member', 'Black Friday Deal'],
      'Campaign must dispatch with campaign overrides'
    );
    assert.equal(enqueuedCampaignJobs[0].headerImage?.mediaUrl, `/api/templates/media/${assetOverride._id.toString()}`);

    // Verify Template document defaults STILL remain untouched in MongoDB
    templateCheck = await Template.findById(templateA._id);
    assert.equal(templateCheck?.defaults?.variables?.['1'], 'Alex');
    assert.equal(templateCheck?.defaults?.variables?.['2'], 'Oxiro Support');
    assert.equal(templateCheck?.defaults?.headerMedia?.mediaAssetId, assetA._id.toString());
  });

  // --------------------------------------------------------------------------
  // SCENARIO 7: Change saved default via PUT /api/templates/:id/defaults
  // --------------------------------------------------------------------------
  await suite.test('Scenario 7: Update saved default via API; both workflows immediately use new values', async () => {
    const { req: putReq, res: putRes } = createMockContext({
      tenantId: tenantAId.toString(),
      params: { id: templateA._id.toString() },
      body: {
        defaults: {
          variables: { '1': 'Valued Member', '2': 'Premier Concierge' },
        },
      },
    });

    await updateTemplateDefaults(putReq, putRes);
    assert.equal(putRes.statusCode, 200);
    assert.equal(putRes.body.defaults.variables['1'], 'Valued Member');
    assert.equal(putRes.body.defaults.variables['2'], 'Premier Concierge');

    // Verify Team Inbox uses newly saved defaults when no overrides are passed
    providerDispatches.length = 0;
    await inboxService.sendHumanMessage(tenantAId, conversationA._id, adminUserAId, {
      type: 'TEMPLATE',
      templateId: templateA._id.toString(),
      templateName: templateA.name,
      language: 'en_US',
    });

    assert.equal(providerDispatches.length, 1);
    assert.deepEqual(
      providerDispatches[0].parameters,
      ['Valued Member', 'Premier Concierge'],
      'Team Inbox must use updated template defaults'
    );

    // Verify Campaigns uses newly saved defaults
    enqueuedCampaignJobs.length = 0;
    const newCampaign = await campaignService.createCampaign({
      tenantId: tenantAId,
      name: 'Updated Default Campaign',
      templateId: templateA._id.toString(),
      whatsappNumberId: waNumberA._id.toString(),
      audience: { filterType: 'ALL', hasMarketingConsent: true },
    });

    const preview = await campaignService.previewCampaign(tenantAId.toString(), newCampaign._id.toString());
    assert.ok(
      preview.sampleRecipients[0]?.renderedText.includes('Welcome Valued Member to Premier Concierge!'),
      'Campaign preview must use updated template defaults'
    );

    newCampaign.status = 'DISPATCHING';
    newCampaign.testStatus = 'SUCCESS';
    newCampaign.gracePeriodSeconds = 0;
    await newCampaign.save();

    await campaignDispatchService.dispatchCampaign(tenantAId.toString(), newCampaign._id.toString(), 10);
    assert.equal(enqueuedCampaignJobs.length, 1);
    assert.deepEqual(
      enqueuedCampaignJobs[0].parameters,
      ['Valued Member', 'Premier Concierge'],
      'Campaign dispatch must use updated template defaults'
    );
  });

  // --------------------------------------------------------------------------
  // SCENARIO 8: Recipient-specific personalization
  // --------------------------------------------------------------------------
  await suite.test('Scenario 8: Recipient personalization (tokens, fallback to default, and missing requirement exclusion)', async () => {
    await Contact.deleteMany({ tenantId: tenantAId });

    // Contact 1 with name
    const contactWithFirst = await Contact.create({
      tenantId: tenantAId,
      phone: '+15558880001',
      name: 'Bruce Wayne',
      email: 'bruce@waynecorp.com',
      marketingConsent: true,
      optedOut: false,
    });

    // Contact 2 with empty name (tests fallback to default)
    const contactWithoutName = await Contact.create({
      tenantId: tenantAId,
      phone: '+15558880002',
      name: '',
      email: '',
      marketingConsent: true,
      optedOut: false,
    });

    // Campaign: 1st parameter is {{first_name}}, 2nd parameter is empty (fallback to template default)
    enqueuedCampaignJobs.length = 0;
    const personalCampaign = await Campaign.create({
      tenantId: tenantAId,
      name: 'Personalized VIP Outreach',
      templateId: templateA._id,
      templateName: templateA.name,
      language: 'en_US',
      whatsappNumberId: waNumberA._id,
      templateParameters: ['{{first_name}}', ''],
      audience: { filterType: 'ALL', hasMarketingConsent: true },
      status: 'DISPATCHING',
      testStatus: 'SUCCESS',
      gracePeriodSeconds: 0,
      counters: { targeted: 2, eligible: 2, excluded: 0, queued: 0, sent: 0, failed: 0, cancelled: 0 },
    });

    const dispatchResult = await campaignDispatchService.dispatchCampaign(tenantAId.toString(), personalCampaign._id.toString(), 10);
    assert.equal(dispatchResult.processedInRun, 2);
    assert.equal(dispatchResult.queuedInRun, 2);

    // Contact 1: Bruce Wayne -> first name "Bruce", var 2 falls back to default "Premier Concierge"
    const job1 = enqueuedCampaignJobs.find((j) => j.to === contactWithFirst.phone);
    assert.ok(job1, 'Job 1 should exist');
    assert.deepEqual(job1.parameters, ['Bruce', 'Premier Concierge']);

    // Contact 2: empty name -> var 1 falls back to default "Valued Member", var 2 falls back to "Premier Concierge"
    const job2 = enqueuedCampaignJobs.find((j) => j.to === contactWithoutName.phone);
    assert.ok(job2, 'Job 2 should exist');
    assert.deepEqual(job2.parameters, ['Valued Member', 'Premier Concierge']);

    // Sub-case: Missing required parameter with no template default and no campaign override
    const strictTemplate = await Template.create({
      tenantId: tenantAId,
      name: 'strict_notification',
      language: 'en_US',
      category: 'UTILITY',
      status: 'APPROVED',
      variableCount: 1,
      components: [{ type: 'BODY', text: 'Alert code: {{1}}' }],
      defaults: {}, // NO defaults configured
    });

    const strictCampaign = await Campaign.create({
      tenantId: tenantAId,
      name: 'Strict Missing Var Campaign',
      templateId: strictTemplate._id,
      templateName: strictTemplate.name,
      language: 'en_US',
      whatsappNumberId: waNumberA._id,
      templateParameters: [], // No parameters supplied
      audience: { filterType: 'ALL', hasMarketingConsent: true },
      status: 'DISPATCHING',
      testStatus: 'SUCCESS',
      gracePeriodSeconds: 0,
      counters: { targeted: 1, eligible: 1, excluded: 0, queued: 0, sent: 0, failed: 0, cancelled: 0 },
    });

    // Dispatching should exclude recipient rather than sending empty/broken variable
    const strictDispatchResult = await campaignDispatchService.dispatchCampaign(tenantAId.toString(), strictCampaign._id.toString(), 10);
    assert.equal(strictDispatchResult.excludedInRun, 2, 'Recipients with unresolvable variables must be excluded safely');
  });

  // --------------------------------------------------------------------------
  // SCENARIO 9: Verify cross-tenant isolation
  // --------------------------------------------------------------------------
  await suite.test('Scenario 9: Strict cross-tenant isolation enforcement', async () => {
    // 1. Tenant B cannot get Tenant A's template defaults
    const { req: getReqB, res: getResB } = createMockContext({
      tenantId: tenantBId.toString(),
      params: { id: templateA._id.toString() },
    });
    await getTemplateDefaults(getReqB, getResB);
    assert.equal(getResB.statusCode, 404, 'Tenant B getting Tenant A defaults must return 404');

    // 2. Tenant B cannot update Tenant A's template defaults
    const { req: putReqB, res: putResB } = createMockContext({
      tenantId: tenantBId.toString(),
      params: { id: templateA._id.toString() },
      body: { defaults: { variables: { '1': 'Hacked' } } },
    });
    await updateTemplateDefaults(putReqB, putResB);
    assert.equal(putResB.statusCode, 404, 'Tenant B updating Tenant A defaults must return 404');

    // 3. Tenant B cannot hijack Tenant A's mediaAssetId in its own template defaults
    const templateB = await Template.create({
      tenantId: tenantBId,
      name: 'beta_promo',
      language: 'en_US',
      category: 'MARKETING',
      status: 'APPROVED',
      variableCount: 0,
      components: [{ type: 'HEADER', format: 'IMAGE' }, { type: 'BODY', text: 'Beta text' }],
    });

    const { req: hijackReq, res: hijackRes } = createMockContext({
      tenantId: tenantBId.toString(),
      params: { id: templateB._id.toString() },
      body: {
        defaults: {
          headerMedia: {
            type: 'IMAGE',
            mediaAssetId: assetA._id.toString(), // Tenant A's asset!
          },
        },
      },
    });
    await updateTemplateDefaults(hijackReq, hijackRes);
    assert.equal(hijackRes.statusCode, 403, 'Cross-tenant mediaAssetId assignment must return 403');
    assert.match(hijackRes.body.error, /does not belong to tenant/i);

    // 4. Tenant B cannot stream Tenant A's media asset
    const { req: streamReqB, res: streamResB } = createMockContext({
      tenantId: tenantBId.toString(),
      params: { assetId: assetA._id.toString() },
    });
    await getTemplateMedia(streamReqB, streamResB);
    assert.equal(streamResB.statusCode, 404, 'Tenant B streaming Tenant A media must be rejected (404)');

    // 5. Tenant B cannot create a campaign with Tenant A's template
    await assert.rejects(
      async () => {
        await campaignService.createCampaign({
          tenantId: tenantBId.toString(),
          name: 'Cross Tenant Exploit Campaign',
          templateId: templateA._id.toString(),
          whatsappNumberId: waNumberB._id.toString(),
          audience: { filterType: 'ALL' },
        });
      },
      /Template .* not found for tenant/i,
      'Tenant B must not create campaign with Tenant A template'
    );
  });

  // --------------------------------------------------------------------------
  // SCENARIO 10: Verify persistence after restart and Meta synchronization
  // --------------------------------------------------------------------------
  await suite.test('Scenario 10: Persistence after application restart and Meta synchronization', async () => {
    // 1. Simulate server restart: verify freshly queried template retains defaults
    const restartedQueryTemplate = await Template.findOne({
      _id: templateA._id,
      tenantId: tenantAId,
    }).lean();

    assert.ok(restartedQueryTemplate);
    assert.equal(restartedQueryTemplate.defaults.variables['1'], 'Valued Member');
    assert.equal(restartedQueryTemplate.defaults.variables['2'], 'Premier Concierge');
    assert.equal(restartedQueryTemplate.defaults.headerMedia.mediaAssetId, assetA._id.toString());

    // 2. Simulate Meta synchronization
    whatsappCloudApiService.setMockTemplateHandler(async () => [
      {
        id: 'meta_remote_welcome_001',
        name: 'welcome_message',
        status: 'APPROVED',
        category: 'MARKETING',
        language: 'en_US',
        components: [
          {
            type: 'HEADER',
            format: 'IMAGE',
          },
          {
            type: 'BODY',
            text: 'Welcome {{1}} to {{2}}!',
            example: { body_text: [['MetaExampleUser', 'MetaExampleBrand']] },
          },
        ],
      },
    ]);

    const syncResult = await templateSyncService.syncTemplates({
      tenantId: tenantAId.toString(),
      wabaId: waAccountA.wabaId,
    });

    assert.equal(syncResult.success, true);

    // 3. Verify defaults and GridFS media survive Meta synchronization untouched!
    const postSyncTemplate = await Template.findById(templateA._id);
    assert.ok(postSyncTemplate);
    assert.equal(
      postSyncTemplate.defaults?.variables?.['1'],
      'Valued Member',
      'Meta sync must not overwrite custom saved variable 1 default'
    );
    assert.equal(
      postSyncTemplate.defaults?.variables?.['2'],
      'Premier Concierge',
      'Meta sync must not overwrite custom saved variable 2 default'
    );
    assert.equal(
      postSyncTemplate.defaults?.headerMedia?.mediaAssetId,
      assetA._id.toString(),
      'Meta sync must not unlink saved headerMedia mediaAssetId'
    );

    // Verify GridFS stream remains byte-for-byte intact after restart + sync
    const { stream, asset } = await templateMediaStorageService.getMediaStream(assetA._id.toString(), tenantAId.toString());
    assert.equal(asset.storageStatus, 'STORED');
    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      chunks.push(chunk as Buffer);
    }
    const finalBuffer = Buffer.concat(chunks);
    assert.equal(finalBuffer.length, 1024);
    assert.equal(finalBuffer[0], 0xff);
    assert.equal(finalBuffer[1], 0xd8);
    assert.equal(finalBuffer[1023], 0xd9);
  });
});

