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
} from '../src/models';
import { Campaign } from '../src/models/Campaign';
import { templateMediaStorageService } from '../src/services/templates/templateMediaStorage.service';
import {
  whatsappCloudApiService,
  WhatsAppCloudApiError,
} from '../src/services/whatsapp/whatsappCloudApi.service';
import { deleteTemplate } from '../src/controllers/template.controller';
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

test('▶ Meta WhatsApp Cloud API Template Deletion & Resolution Suite', async (suite) => {
  let mongod: MongoMemoryServer;
  let tenantAId: Types.ObjectId;
  let tenantBId: Types.ObjectId;
  let adminUserAId: Types.ObjectId;
  let agentUserAId: Types.ObjectId;
  let wabaAId: string;
  let wabaBId: string;
  let waAccountA: any;
  let waAccountB: any;

  const mockMetaDeletes: any[] = [];
  let mockTemplateListProvider: ((params: any) => Promise<any[]>) | null = null;

  suite.before(async () => {
    process.env.NODE_ENV = 'test';
    process.env.WHATSAPP_MOCK_OUTBOUND = 'true';

    mongod = await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri());

    tenantAId = new Types.ObjectId();
    tenantBId = new Types.ObjectId();
    adminUserAId = new Types.ObjectId();
    agentUserAId = new Types.ObjectId();
    wabaAId = 'waba_meta_deletion_test_001';
    wabaBId = 'waba_meta_deletion_test_002';

    await Tenant.create([
      { _id: tenantAId, name: 'Acme Global', slug: 'acme-global', status: 'ACTIVE' },
      { _id: tenantBId, name: 'Beta Retail', slug: 'beta-retail', status: 'ACTIVE' },
    ]);

    await User.create([
      {
        _id: adminUserAId,
        tenantId: tenantAId,
        email: 'admin@acmeglobal.com',
        password: 'Password123!',
        displayName: 'Acme Admin',
        role: 'ADMIN',
      },
      {
        _id: agentUserAId,
        tenantId: tenantAId,
        email: 'agent@acmeglobal.com',
        password: 'Password123!',
        displayName: 'Acme Agent',
        role: 'AGENT',
      },
    ]);

    waAccountA = await WhatsAppAccount.create({
      tenantId: tenantAId,
      wabaId: wabaAId,
      name: 'Acme Primary WABA',
      businessId: 'biz_acme_001',
      accessToken: 'EAAG_mock_token_acme',
      status: 'CONNECTED',
    });

    waAccountB = await WhatsAppAccount.create({
      tenantId: tenantBId,
      wabaId: wabaBId,
      name: 'Beta Primary WABA',
      businessId: 'biz_beta_002',
      accessToken: 'EAAG_mock_token_beta',
      status: 'CONNECTED',
    });

    whatsappCloudApiService.setMockTemplateDeletionHandler(async (params) => {
      mockMetaDeletes.push(params);
      if (params.name.includes('err_waba_perm')) {
        throw new WhatsAppCloudApiError(
          'Meta WhatsApp Cloud API error: (#100) Need permission on either WhatsApp Business Account or owner/shared business.',
          403,
          100
        );
      }
      if (params.name.includes('err_perm_200')) {
        throw new WhatsAppCloudApiError(
          'Meta API error: Permission denied (#200)',
          403,
          200
        );
      }
      if (params.name.includes('err_expired_190')) {
        throw new WhatsAppCloudApiError(
          'Meta WhatsApp Cloud API error: (#190) Error validating access token: Session has expired.',
          401,
          190,
          undefined,
          463
        );
      }
      if (params.name.includes('err_not_found_100')) {
        throw new WhatsAppCloudApiError(
          'Meta API error: Template not found (#100)',
          404,
          100,
          undefined,
          33,
          true
        );
      }
      if (params.name.includes('err_generic_fail')) {
        throw new WhatsAppCloudApiError(
          'Meta Graph API returned HTTP 500: Internal server error',
          500,
          500
        );
      }
      return { success: true };
    });

    whatsappCloudApiService.setMockTemplateHandler(async (params) => {
      if (mockTemplateListProvider) {
        return await mockTemplateListProvider(params);
      }
      return [];
    });
  });

  suite.after(async () => {
    whatsappCloudApiService.setMockTemplateDeletionHandler(null);
    whatsappCloudApiService.setMockTemplateHandler(null);
    await closeRedis();
    await mongoose.disconnect();
    if (mongod) {
      await mongod.stop();
    }
  });

  suite.beforeEach(() => {
    mockMetaDeletes.length = 0;
    mockTemplateListProvider = null;
  });

  // --------------------------------------------------------------------------
  // Scenario 1: Valid Meta template deletion with hsm_id and name
  // --------------------------------------------------------------------------
  await suite.test('1. Valid Meta template deletion transmits name and hsm_id to Meta API', async () => {
    const template = await Template.create({
      tenantId: tenantAId,
      name: 'summer_promo_v1',
      language: 'en_US',
      category: 'MARKETING',
      status: 'APPROVED',
      providerTemplateId: 'meta_hsm_summer_101',
      wabaId: wabaAId,
      components: [{ type: 'BODY', text: 'Summer discount' }],
      variableCount: 0,
    });

    const { req, res } = createMockContext({
      tenantId: tenantAId.toString(),
      role: 'ADMIN',
      userId: adminUserAId.toString(),
      params: { id: template._id.toString() },
      query: { deleteFromMeta: 'true' },
    });

    await deleteTemplate(req, res);

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.success, true);
    assert.equal(res.body.deletedLocal, true);
    assert.equal(res.body.deletedMeta, true);

    // Meta API called with exact hsm_id and name
    assert.equal(mockMetaDeletes.length, 1);
    assert.equal(mockMetaDeletes[0].wabaId, wabaAId);
    assert.equal(mockMetaDeletes[0].name, 'summer_promo_v1');
    assert.equal(mockMetaDeletes[0].templateId, 'meta_hsm_summer_101');

    // Local record removed
    assert.equal(await Template.findById(template._id), null);
  });

  // --------------------------------------------------------------------------
  // Scenario 2: Missing whatsapp_business_management permission (code 200)
  // --------------------------------------------------------------------------
  await suite.test('2. Missing whatsapp_business_management permission (code 200) returns 403 and resolution steps', async () => {
    const template = await Template.create({
      tenantId: tenantAId,
      name: 'err_perm_200_test',
      language: 'en_US',
      category: 'MARKETING',
      status: 'APPROVED',
      providerTemplateId: 'meta_hsm_perm_200',
      wabaId: wabaAId,
      components: [{ type: 'BODY', text: 'Permission test' }],
      variableCount: 0,
    });

    const { req, res } = createMockContext({
      tenantId: tenantAId.toString(),
      role: 'ADMIN',
      userId: adminUserAId.toString(),
      params: { id: template._id.toString() },
      query: { deleteFromMeta: 'true' },
    });

    await deleteTemplate(req, res);

    assert.equal(res.statusCode, 403);
    assert.equal(res.body.success, false);
    assert.equal(res.body.code, 'META_PERMISSION_DENIED');
    assert.ok(Array.isArray(res.body.resolutionSteps));
    assert.ok(res.body.resolutionSteps.some((s: string) => s.includes('whatsapp_business_management')));

    // INVARIANT: Local record must NOT be deleted when remote deletion fails
    const found = await Template.findById(template._id);
    assert.ok(found, 'Local record must be preserved on Meta permission failure');
  });

  // --------------------------------------------------------------------------
  // Scenario 3: Missing WABA asset access (#100 Need permission on either WhatsApp Business Account...)
  // --------------------------------------------------------------------------
  await suite.test('3. Missing WABA asset access (#100 Need permission...) returns 403 and WABA assignment guidance', async () => {
    const template = await Template.create({
      tenantId: tenantAId,
      name: 'err_waba_perm_test',
      language: 'en_US',
      category: 'MARKETING',
      status: 'APPROVED',
      providerTemplateId: 'meta_hsm_waba_perm_300',
      wabaId: wabaAId,
      components: [{ type: 'BODY', text: 'WABA asset permission test' }],
      variableCount: 0,
    });

    const { req, res } = createMockContext({
      tenantId: tenantAId.toString(),
      role: 'ADMIN',
      userId: adminUserAId.toString(),
      params: { id: template._id.toString() },
      query: { deleteFromMeta: 'true' },
    });

    await deleteTemplate(req, res);

    assert.equal(res.statusCode, 403);
    assert.equal(res.body.success, false);
    assert.equal(res.body.code, 'META_WABA_PERMISSION_DENIED');
    assert.ok(res.body.error.includes('Need permission on either WhatsApp Business Account or owner/shared business'));
    assert.ok(Array.isArray(res.body.resolutionSteps));
    assert.ok(res.body.resolutionSteps.some((s: string) => s.includes('Assign People') || s.includes('Assign System Users')));

    // Local record preserved
    const found = await Template.findById(template._id);
    assert.ok(found, 'Local record must be preserved on WABA asset permission failure');
  });

  // --------------------------------------------------------------------------
  // Scenario 4: Wrong WABA ID / cross-tenant WABA rejection
  // --------------------------------------------------------------------------
  await suite.test('4. Cross-tenant WABA deletion attempt is rejected with 403', async () => {
    // Template belongs to Tenant A, but falsely points to Tenant B's WABA
    const template = await Template.create({
      tenantId: tenantAId,
      name: 'cross_tenant_waba_template',
      language: 'en_US',
      category: 'MARKETING',
      status: 'APPROVED',
      providerTemplateId: 'meta_hsm_cross_waba',
      wabaId: wabaBId, // Belongs to Tenant B!
      components: [{ type: 'BODY', text: 'Cross WABA spoof' }],
      variableCount: 0,
    });

    const { req, res } = createMockContext({
      tenantId: tenantAId.toString(),
      role: 'ADMIN',
      userId: adminUserAId.toString(),
      params: { id: template._id.toString() },
      query: { deleteFromMeta: 'true' },
    });

    await deleteTemplate(req, res);

    assert.equal(res.statusCode, 403);
    assert.equal(res.body.success, false);
    assert.equal(res.body.code, 'CROSS_TENANT_WABA_FORBIDDEN');

    // No Meta delete call made
    assert.equal(mockMetaDeletes.length, 0);

    // Local record preserved
    const found = await Template.findById(template._id);
    assert.ok(found);
  });

  // --------------------------------------------------------------------------
  // Scenario 5: Expired token (code 190 subcode 463)
  // --------------------------------------------------------------------------
  await suite.test('5. Expired token (code 190 subcode 463) returns 401 and reconnect instructions', async () => {
    const template = await Template.create({
      tenantId: tenantAId,
      name: 'err_expired_190_test',
      language: 'en_US',
      category: 'MARKETING',
      status: 'APPROVED',
      providerTemplateId: 'meta_hsm_expired',
      wabaId: wabaAId,
      components: [{ type: 'BODY', text: 'Token expired test' }],
      variableCount: 0,
    });

    const { req, res } = createMockContext({
      tenantId: tenantAId.toString(),
      role: 'ADMIN',
      userId: adminUserAId.toString(),
      params: { id: template._id.toString() },
      query: { deleteFromMeta: 'true' },
    });

    await deleteTemplate(req, res);

    assert.equal(res.statusCode, 401);
    assert.equal(res.body.success, false);
    assert.equal(res.body.code, 'META_TOKEN_EXPIRED');
    assert.ok(res.body.resolutionSteps.some((s: string) => s.includes('reconnect') || s.includes('Embedded Signup') || s.includes('token')));

    // Local record preserved
    const found = await Template.findById(template._id);
    assert.ok(found);
  });

  // --------------------------------------------------------------------------
  // Scenario 6: Missing Meta template ID resolved automatically via Meta template listing
  // --------------------------------------------------------------------------
  await suite.test('6. Missing Meta template ID resolves automatically from Meta before deletion', async () => {
    // Template has status APPROVED but providerTemplateId is null ("Meta Provider ID: N/A")
    const template = await Template.create({
      tenantId: tenantAId,
      name: 'resolve_me_on_meta',
      language: 'en_US',
      category: 'MARKETING',
      status: 'APPROVED',
      providerTemplateId: undefined,
      wabaId: wabaAId,
      components: [{ type: 'BODY', text: 'Missing provider id initially' }],
      variableCount: 0,
    });

    mockTemplateListProvider = async (params) => {
      assert.equal(params.wabaId, wabaAId);
      return [
        {
          id: 'meta_auto_resolved_hsm_888',
          name: 'resolve_me_on_meta',
          status: 'APPROVED',
          category: 'MARKETING',
          language: 'en_US',
          components: [{ type: 'BODY', text: 'Missing provider id initially' }],
        },
      ];
    };

    const { req, res } = createMockContext({
      tenantId: tenantAId.toString(),
      role: 'ADMIN',
      userId: adminUserAId.toString(),
      params: { id: template._id.toString() },
      query: { deleteFromMeta: 'true' },
    });

    await deleteTemplate(req, res);

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.success, true);
    assert.equal(res.body.deletedMeta, true);
    assert.equal(res.body.deletedLocal, true);

    // Verify Meta deletion was called with the resolved template ID!
    assert.equal(mockMetaDeletes.length, 1);
    assert.equal(mockMetaDeletes[0].name, 'resolve_me_on_meta');
    assert.equal(mockMetaDeletes[0].templateId, 'meta_auto_resolved_hsm_888');

    // Local record deleted
    assert.equal(await Template.findById(template._id), null);
  });

  // --------------------------------------------------------------------------
  // Scenario 7: Precise deletion of one language version protecting other languages
  // --------------------------------------------------------------------------
  await suite.test('7. Precise deletion of one language version protects sibling language versions', async () => {
    const templateEn = await Template.create({
      tenantId: tenantAId,
      name: 'bilingual_campaign',
      language: 'en_US',
      category: 'MARKETING',
      status: 'APPROVED',
      providerTemplateId: undefined, // Missing ID, must be resolved
      wabaId: wabaAId,
      components: [{ type: 'BODY', text: 'Hello English' }],
      variableCount: 0,
    });

    mockTemplateListProvider = async () => [
      {
        id: 'meta_hsm_en_111',
        name: 'bilingual_campaign',
        status: 'APPROVED',
        category: 'MARKETING',
        language: 'en_US',
      },
      {
        id: 'meta_hsm_es_222',
        name: 'bilingual_campaign',
        status: 'APPROVED',
        category: 'MARKETING',
        language: 'es_ES',
      },
    ];

    const { req, res } = createMockContext({
      tenantId: tenantAId.toString(),
      role: 'ADMIN',
      userId: adminUserAId.toString(),
      params: { id: templateEn._id.toString() },
      query: { deleteFromMeta: 'true' },
    });

    await deleteTemplate(req, res);

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.success, true);

    // Crucial check: Meta delete was called specifically with en_US hsm_id, NOT bare name
    assert.equal(mockMetaDeletes.length, 1);
    assert.equal(mockMetaDeletes[0].name, 'bilingual_campaign');
    assert.equal(mockMetaDeletes[0].templateId, 'meta_hsm_en_111');
  });

  // --------------------------------------------------------------------------
  // Scenario 8: Local draft deletion without Meta API calls
  // --------------------------------------------------------------------------
  await suite.test('8. Local draft deletion deletes MongoDB record without any Meta API calls', async () => {
    const draft = await Template.create({
      tenantId: tenantAId,
      name: 'unsubmitted_local_draft',
      language: 'en_US',
      category: 'UTILITY',
      status: 'DRAFT',
      components: [{ type: 'BODY', text: 'Draft only' }],
      variableCount: 0,
    });

    const { req, res } = createMockContext({
      tenantId: tenantAId.toString(),
      role: 'ADMIN',
      userId: adminUserAId.toString(),
      params: { id: draft._id.toString() },
    });

    await deleteTemplate(req, res);

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.success, true);
    assert.equal(res.body.deletedLocal, true);
    assert.equal(res.body.deletedMeta, false);

    // Meta API never called
    assert.equal(mockMetaDeletes.length, 0);

    // Local record deleted
    assert.equal(await Template.findById(draft._id), null);
  });

  // --------------------------------------------------------------------------
  // Scenario 9: Meta deletion failure preserves local record
  // --------------------------------------------------------------------------
  await suite.test('9. Unexpected Meta deletion failure (HTTP 500) preserves local record', async () => {
    const template = await Template.create({
      tenantId: tenantAId,
      name: 'err_generic_fail_tpl',
      language: 'en_US',
      category: 'MARKETING',
      status: 'APPROVED',
      providerTemplateId: 'meta_hsm_err_500',
      wabaId: wabaAId,
      components: [{ type: 'BODY', text: 'Error 500 test' }],
      variableCount: 0,
    });

    const { req, res } = createMockContext({
      tenantId: tenantAId.toString(),
      role: 'ADMIN',
      userId: adminUserAId.toString(),
      params: { id: template._id.toString() },
      query: { deleteFromMeta: 'true' },
    });

    await deleteTemplate(req, res);

    assert.equal(res.statusCode, 500);
    assert.equal(res.body.success, false);

    // Local record must remain intact
    const found = await Template.findById(template._id);
    assert.ok(found, 'Record must be preserved in MongoDB on provider failure');
  });

  // --------------------------------------------------------------------------
  // Scenario 10: Successful Meta deletion updates local status / deletes record
  // --------------------------------------------------------------------------
  await suite.test('10. Successful Meta deletion cleans up local record and returns 200', async () => {
    const template = await Template.create({
      tenantId: tenantAId,
      name: 'clean_meta_delete_success',
      language: 'en_US',
      category: 'UTILITY',
      status: 'APPROVED',
      providerTemplateId: 'meta_hsm_clean_001',
      wabaId: wabaAId,
      components: [{ type: 'BODY', text: 'Clean delete' }],
      variableCount: 0,
    });

    const { req, res } = createMockContext({
      tenantId: tenantAId.toString(),
      role: 'ADMIN',
      userId: adminUserAId.toString(),
      params: { id: template._id.toString() },
      query: { deleteFromMeta: 'true' },
    });

    await deleteTemplate(req, res);

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.success, true);
    assert.equal(res.body.deletedLocal, true);
    assert.equal(res.body.deletedMeta, true);
    assert.equal(await Template.findById(template._id), null);
  });

  // --------------------------------------------------------------------------
  // Scenario 11: Unauthorized tenant / AGENT role cannot delete
  // --------------------------------------------------------------------------
  await suite.test('11. AGENT role receives 403 Forbidden and cross-tenant receives 404', async () => {
    const template = await Template.create({
      tenantId: tenantAId,
      name: 'rbac_guarded_tpl',
      language: 'en_US',
      category: 'UTILITY',
      status: 'DRAFT',
      components: [{ type: 'BODY', text: 'RBAC test' }],
      variableCount: 0,
    });

    // 11a: AGENT role attempt
    const { req: reqAgent, res: resAgent } = createMockContext({
      tenantId: tenantAId.toString(),
      role: 'AGENT',
      userId: agentUserAId.toString(),
      params: { id: template._id.toString() },
    });

    await deleteTemplate(reqAgent, resAgent);
    assert.equal(resAgent.statusCode, 403);
    assert.equal(resAgent.body.code, 'FORBIDDEN');

    // 11b: Cross-tenant ADMIN attempt
    const { req: reqCross, res: resCross } = createMockContext({
      tenantId: tenantBId.toString(),
      role: 'ADMIN',
      params: { id: template._id.toString() },
    });

    await deleteTemplate(reqCross, resCross);
    assert.equal(resCross.statusCode, 404);

    // Record remains intact
    const found = await Template.findById(template._id);
    assert.ok(found);
  });

  // --------------------------------------------------------------------------
  // Scenario 12: Campaign dependency warning (HTTP 409) and force override
  // --------------------------------------------------------------------------
  await suite.test('12. Active campaign dependency rejects deletion (409) unless force=true', async () => {
    const template = await Template.create({
      tenantId: tenantAId,
      name: 'campaign_dep_tpl',
      language: 'en_US',
      category: 'MARKETING',
      status: 'APPROVED',
      providerTemplateId: 'meta_hsm_camp_dep',
      wabaId: wabaAId,
      components: [{ type: 'BODY', text: 'Used in campaign' }],
      variableCount: 0,
    });

    const activeCampaign = await Campaign.create({
      tenantId: tenantAId,
      name: 'Q4 Product Launch Blast',
      templateId: template._id,
      templateName: template.name,
      language: template.language,
      whatsappNumberId: new Types.ObjectId(),
      status: 'SCHEDULED',
      audience: { filterType: 'ALL' },
      gracePeriodSeconds: 300,
      cursor: { batchesProcessed: 0 },
    });

    // 12a: Deletion attempt without force is rejected with 409
    const { req: reqBlocked, res: resBlocked } = createMockContext({
      tenantId: tenantAId.toString(),
      role: 'ADMIN',
      userId: adminUserAId.toString(),
      params: { id: template._id.toString() },
      query: { deleteFromMeta: 'true' },
    });

    await deleteTemplate(reqBlocked, resBlocked);

    assert.equal(resBlocked.statusCode, 409);
    assert.equal(resBlocked.body.code, 'TEMPLATE_IN_USE_BY_CAMPAIGNS');
    assert.ok(resBlocked.body.activeCampaigns.some((c: any) => c.name === 'Q4 Product Launch Blast'));
    assert.equal(mockMetaDeletes.length, 0);

    // Local record preserved
    assert.ok(await Template.findById(template._id));

    // 12b: Deletion attempt WITH force=true succeeds
    const { req: reqForce, res: resForce } = createMockContext({
      tenantId: tenantAId.toString(),
      role: 'ADMIN',
      userId: adminUserAId.toString(),
      params: { id: template._id.toString() },
      query: { deleteFromMeta: 'true', force: 'true' },
    });

    await deleteTemplate(reqForce, resForce);

    assert.equal(resForce.statusCode, 200);
    assert.equal(resForce.body.success, true);
    assert.equal(mockMetaDeletes.length, 1);
    assert.equal(await Template.findById(template._id), null);

    // Clean up test campaign
    await Campaign.deleteOne({ _id: activeCampaign._id });
  });

  // --------------------------------------------------------------------------
  // Scenario 13: Remote template already deleted on Meta cleans up local record safely
  // --------------------------------------------------------------------------
  await suite.test('13. Remote template already deleted on Meta cleans up local record safely', async () => {
    const template = await Template.create({
      tenantId: tenantAId,
      name: 'err_not_found_100_tpl',
      language: 'en_US',
      category: 'MARKETING',
      status: 'APPROVED',
      providerTemplateId: 'meta_hsm_ghost_999',
      wabaId: wabaAId,
      components: [{ type: 'BODY', text: 'Already deleted on Meta' }],
      variableCount: 0,
    });

    const { req, res } = createMockContext({
      tenantId: tenantAId.toString(),
      role: 'ADMIN',
      userId: adminUserAId.toString(),
      params: { id: template._id.toString() },
      query: { deleteFromMeta: 'true' },
    });

    await deleteTemplate(req, res);

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.success, true);
    assert.equal(res.body.deletedLocal, true);

    // Local record cleaned up without error
    assert.equal(await Template.findById(template._id), null);
  });

  // --------------------------------------------------------------------------
  // Scenario 14: GridFS media cleanup for unreferenced media vs shared media
  // --------------------------------------------------------------------------
  await suite.test('14. GridFS media cleanup deletes unreferenced media and preserves shared media', async () => {
    const sharedAsset = await templateMediaStorageService.storeMedia({
      tenantId: tenantAId,
      uploaderId: adminUserAId,
      headerFormat: 'IMAGE',
      originalFilename: 'shared_header.jpg',
      buffer: createDummyJpegBuffer(),
      category: 'MARKETING',
    });

    const tplA = await Template.create({
      tenantId: tenantAId,
      name: 'tpl_header_shared_a',
      language: 'en_US',
      category: 'MARKETING',
      status: 'DRAFT',
      mediaAssetId: sharedAsset._id,
      components: [{ type: 'HEADER', format: 'IMAGE' }, { type: 'BODY', text: 'A' }],
      variableCount: 0,
    });

    const tplB = await Template.create({
      tenantId: tenantAId,
      name: 'tpl_header_shared_b',
      language: 'en_US',
      category: 'MARKETING',
      status: 'DRAFT',
      mediaAssetId: sharedAsset._id,
      components: [{ type: 'HEADER', format: 'IMAGE' }, { type: 'BODY', text: 'B' }],
      variableCount: 0,
    });

    // Delete tplA - sharedAsset must NOT be deleted because tplB still references it
    const { req: reqA, res: resA } = createMockContext({
      tenantId: tenantAId.toString(),
      role: 'ADMIN',
      userId: adminUserAId.toString(),
      params: { id: tplA._id.toString() },
    });

    await deleteTemplate(reqA, resA);
    assert.equal(resA.statusCode, 200);
    assert.equal(await Template.findById(tplA._id), null);

    const assetAfterA = await TemplateMediaAsset.findById(sharedAsset._id);
    assert.ok(assetAfterA);
    assert.equal(assetAfterA.storageStatus, 'STORED');

    // Delete tplB - now mediaAsset is unreferenced and marked DELETED
    const { req: reqB, res: resB } = createMockContext({
      tenantId: tenantAId.toString(),
      role: 'ADMIN',
      userId: adminUserAId.toString(),
      params: { id: tplB._id.toString() },
    });

    await deleteTemplate(reqB, resB);
    assert.equal(resB.statusCode, 200);
    assert.equal(await Template.findById(tplB._id), null);

    const assetAfterB = await TemplateMediaAsset.findById(sharedAsset._id);
    assert.equal(assetAfterB?.storageStatus, 'DELETED');
  });
});

