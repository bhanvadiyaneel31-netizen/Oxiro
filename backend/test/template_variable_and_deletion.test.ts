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

import { templateValidationService } from '../src/services/templates/templateValidation.service';
import { templateSubmissionService } from '../src/services/templates/templateSubmission.service';
import { templateMediaStorageService } from '../src/services/templates/templateMediaStorage.service';
import { whatsappCloudApiService, WhatsAppCloudApiError } from '../src/services/whatsapp/whatsappCloudApi.service';
import { deleteTemplate } from '../src/controllers/template.controller';
import { closeRedis } from '../src/config/redis';

/**
 * Creates a mock express request & response
 */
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

test('▶ Meta Template Variable Examples & Safe Template Deletion Suite', async (suite) => {
  let mongod: MongoMemoryServer;
  let tenantAId: Types.ObjectId;
  let tenantBId: Types.ObjectId;
  let adminUserAId: Types.ObjectId;
  let agentUserAId: Types.ObjectId;
  let wabaAId: string;
  let waAccountA: any;

  const mockMetaDeletes: any[] = [];
  const mockMetaCreations: any[] = [];

  suite.before(async () => {
    process.env.NODE_ENV = 'test';
    process.env.WHATSAPP_MOCK_OUTBOUND = 'true';

    mongod = await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri());

    tenantAId = new Types.ObjectId();
    tenantBId = new Types.ObjectId();
    adminUserAId = new Types.ObjectId();
    agentUserAId = new Types.ObjectId();
    wabaAId = 'waba_apex_commerce_001';

    await Tenant.create([
      { _id: tenantAId, name: 'Apex Commerce', slug: 'apex-commerce', status: 'ACTIVE' },
      { _id: tenantBId, name: 'Beta Retail', slug: 'beta-retail', status: 'ACTIVE' },
    ]);

    await User.create([
      {
        _id: adminUserAId,
        tenantId: tenantAId,
        email: 'alex.admin@apex.io',
        password: 'Password123!',
        displayName: 'Alex Admin',
        role: 'ADMIN',
      },
      {
        _id: agentUserAId,
        tenantId: tenantAId,
        email: 'sam.agent@apex.io',
        password: 'Password123!',
        displayName: 'Sam Agent',
        role: 'AGENT',
      },
    ]);

    waAccountA = await WhatsAppAccount.create({
      tenantId: tenantAId,
      wabaId: wabaAId,
      name: 'Apex Primary WABA',
      businessId: 'biz_apex_001',
      accessToken: 'EAAG_mock_token_apex',
      status: 'CONNECTED',
    });

    whatsappCloudApiService.setMockTemplateDeletionHandler(async (params) => {
      mockMetaDeletes.push(params);
      if (params.name === 'err_meta_fail') {
        throw new WhatsAppCloudApiError('Meta API error: Template cannot be deleted (#100)', 400, 100);
      }
      return { success: true };
    });

    whatsappCloudApiService.setMockTemplateCreationHandler(async (params) => {
      mockMetaCreations.push(params);
      return {
        id: `meta_tpl_${Date.now()}`,
        status: 'PENDING',
        category: params.category,
      };
    });
  });

  suite.after(async () => {
    whatsappCloudApiService.setMockTemplateDeletionHandler(null);
    whatsappCloudApiService.setMockTemplateCreationHandler(null);
    await closeRedis();
    await mongoose.disconnect();
    if (mongod) {
      await mongod.stop();
    }
  });

  suite.beforeEach(() => {
    mockMetaDeletes.length = 0;
    mockMetaCreations.length = 0;
  });

  // --------------------------------------------------------------------------
  // PART A: Variable Examples & Payload Construction Tests
  // --------------------------------------------------------------------------

  await suite.test('1. Validates diwali_offer containing {{1}} with example.body_text', () => {
    const payload = {
      name: 'diwali_offer',
      category: 'MARKETING',
      language: 'en_US',
      components: [
        { type: 'HEADER', format: 'IMAGE' },
        {
          type: 'BODY',
          text: 'Hello {{1}}, get the biggest offer of all time on this diwali.',
          example: {
            body_text: [['Customer']],
          },
        },
        {
          type: 'BUTTONS',
          buttons: [
            { type: 'QUICK_REPLY', text: 'get offer' },
            { type: 'QUICK_REPLY', text: 'contact' },
          ],
        },
      ],
    };

    const res = templateValidationService.validateTemplatePayload(payload as any);
    assert.equal(res.valid, true, `Validation failed: ${res.errors.join('; ')}`);
    assert.equal(res.variableCount, 1);
  });

  await suite.test('2. Multi-variable body generates ordered sample values matching variable count', () => {
    const payload = {
      name: 'order_status_update',
      category: 'UTILITY',
      language: 'en_US',
      components: [
        {
          type: 'BODY',
          text: 'Hello {{1}}, your order {{2}} has shipped! Arriving in {{3}} days.',
          example: {
            body_text: [['Customer', 'ORD-1001', '3']],
          },
        },
      ],
    };

    const res = templateValidationService.validateTemplatePayload(payload as any);
    assert.equal(res.valid, true, `Validation failed: ${res.errors.join('; ')}`);
    assert.equal(res.variableCount, 3);
  });

  await suite.test('3. Rejects missing or empty example.body_text when variables exist in BODY', () => {
    const missingExample = {
      name: 'diwali_offer_invalid',
      category: 'MARKETING',
      language: 'en_US',
      components: [
        {
          type: 'BODY',
          text: 'Hello {{1}}, get the biggest offer of all time on this diwali.',
        },
      ],
    };

    const resMissing = templateValidationService.validateTemplatePayload(missingExample as any);
    assert.equal(resMissing.valid, false);
    assert.ok(resMissing.errors.some((e) => e.includes('example.body_text')));

    const emptySample = {
      name: 'diwali_offer_empty_sample',
      category: 'MARKETING',
      language: 'en_US',
      components: [
        {
          type: 'BODY',
          text: 'Hello {{1}}, get the biggest offer of all time on this diwali.',
          example: {
            body_text: [['   ']],
          },
        },
      ],
    };

    const resEmpty = templateValidationService.validateTemplatePayload(emptySample as any);
    assert.equal(resEmpty.valid, false);
    assert.ok(resEmpty.errors.some((e) => e.includes('cannot be empty')));
  });

  await suite.test('4. Templates without variables do not require example.body_text', () => {
    const payload = {
      name: 'welcome_notice',
      category: 'MARKETING',
      language: 'en_US',
      components: [
        {
          type: 'BODY',
          text: 'Welcome to Apex Commerce! Check out our new arrivals today.',
        },
      ],
    };

    const res = templateValidationService.validateTemplatePayload(payload as any);
    assert.equal(res.valid, true);
    assert.equal(res.variableCount, 0);
  });

  await suite.test('5. Repeated numbered variables are deduplicated into single variable index', () => {
    const payload = {
      name: 'repeated_var_test',
      category: 'UTILITY',
      language: 'en_US',
      components: [
        {
          type: 'BODY',
          text: 'Hello {{1}}, reminder that {{1}} has an appointment tomorrow.',
          example: {
            body_text: [['Alex']],
          },
        },
      ],
    };

    const res = templateValidationService.validateTemplatePayload(payload as any);
    assert.equal(res.valid, true);
    assert.equal(res.variableCount, 1);
  });

  await suite.test('6. Non-sequential variable gaps are rejected with actionable error', () => {
    const payload = {
      name: 'gap_var_test',
      category: 'UTILITY',
      language: 'en_US',
      components: [
        {
          type: 'BODY',
          text: 'Hello {{1}}, your order {{3}} is ready.',
          example: {
            body_text: [['Alex', 'ORD-99']],
          },
        },
      ],
    };

    const res = templateValidationService.validateTemplatePayload(payload as any);
    assert.equal(res.valid, false);
    assert.ok(res.errors.some((e) => e.includes('sequential without gaps')));
  });

  await suite.test('7. Header media handle and BODY variable examples coexist without conflict', async () => {
    // Create a draft with both media header asset and body variables
    const asset = await templateMediaStorageService.storeMedia({
      tenantId: tenantAId,
      uploaderId: adminUserAId,
      headerFormat: 'IMAGE',
      originalFilename: 'promo_banner.jpg',
      buffer: createDummyJpegBuffer(),
      category: 'MARKETING',
    });

    const template = await Template.create({
      tenantId: tenantAId,
      name: 'promo_with_header_and_body_vars',
      language: 'en_US',
      category: 'MARKETING',
      status: 'DRAFT',
      mediaAssetId: asset._id,
      components: [
        { type: 'HEADER', format: 'IMAGE' },
        {
          type: 'BODY',
          text: 'Hi {{1}}, here is your festive voucher {{2}}!',
          example: {
            body_text: [['Valued Customer', 'DIWALI2026']],
          },
        },
      ],
      variableCount: 2,
    });

    // Mock uploadTemplateSampleMedia
    const origSampleUpload = whatsappCloudApiService.uploadTemplateSampleMedia;
    (whatsappCloudApiService as any).uploadTemplateSampleMedia = async () => ({
      headerHandle: '4:mock_header_handle_123',
    });

    try {
      const submission = await templateSubmissionService.submitTemplate({
        tenantId: tenantAId,
        templateId: template._id,
      });

      assert.equal(submission.success, true);
      assert.equal(mockMetaCreations.length, 1);

      const submittedComps = mockMetaCreations[0].components;
      const headerComp = submittedComps.find((c: any) => c.type === 'HEADER');
      const bodyComp = submittedComps.find((c: any) => c.type === 'BODY');

      assert.ok(headerComp.example.header_handle);
      assert.equal(headerComp.example.header_handle[0], '4:mock_header_handle_123');

      assert.ok(bodyComp.example.body_text);
      assert.deepEqual(bodyComp.example.body_text, [['Valued Customer', 'DIWALI2026']]);
    } finally {
      whatsappCloudApiService.uploadTemplateSampleMedia = origSampleUpload;
    }
  });

  // --------------------------------------------------------------------------
  // PART B: Safe Template Deletion Tests
  // --------------------------------------------------------------------------

  await suite.test('8. Authorized ADMIN can delete a local-only draft (no Meta API call)', async () => {
    const draft = await Template.create({
      tenantId: tenantAId,
      name: 'local_draft_only',
      language: 'en_US',
      category: 'MARKETING',
      status: 'DRAFT',
      components: [{ type: 'BODY', text: 'Local draft content' }],
      variableCount: 0,
    });

    const { req, res } = createMockContext({
      tenantId: tenantAId.toString(),
      role: 'ADMIN',
      userId: adminUserAId.toString(),
      params: { id: draft._id.toString() },
      query: { deleteFromMeta: 'false' },
    });

    await deleteTemplate(req, res);

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.success, true);
    assert.equal(res.body.deletedLocal, true);
    assert.equal(res.body.deletedMeta, false);

    // Meta API must NEVER be called for local-only draft
    assert.equal(mockMetaDeletes.length, 0);

    // Record removed from MongoDB
    const found = await Template.findById(draft._id);
    assert.equal(found, null);
  });

  await suite.test('9. AGENT role cannot delete templates (enforces RBAC with 403)', async () => {
    const draft = await Template.create({
      tenantId: tenantAId,
      name: 'agent_forbidden_delete',
      language: 'en_US',
      category: 'MARKETING',
      status: 'DRAFT',
      components: [{ type: 'BODY', text: 'Draft' }],
      variableCount: 0,
    });

    const { req, res } = createMockContext({
      tenantId: tenantAId.toString(),
      role: 'AGENT',
      userId: agentUserAId.toString(),
      params: { id: draft._id.toString() },
    });

    await deleteTemplate(req, res);

    assert.equal(res.statusCode, 403);
    assert.equal(res.body.success, false);
    assert.equal(res.body.code, 'FORBIDDEN');

    // Document remains intact
    const found = await Template.findById(draft._id);
    assert.ok(found);
  });

  await suite.test('10. Cross-tenant deletion is rejected (Tenant B cannot delete Tenant A template)', async () => {
    const draftA = await Template.create({
      tenantId: tenantAId,
      name: 'tenant_a_isolated_template',
      language: 'en_US',
      category: 'MARKETING',
      status: 'DRAFT',
      components: [{ type: 'BODY', text: 'Private A' }],
      variableCount: 0,
    });

    const { req, res } = createMockContext({
      tenantId: tenantBId.toString(), // Tenant B authenticated
      role: 'ADMIN',
      params: { id: draftA._id.toString() },
    });

    await deleteTemplate(req, res);

    assert.equal(res.statusCode, 404);
    assert.equal(res.body.success, false);

    // Document remains intact in Tenant A
    const found = await Template.findById(draftA._id);
    assert.ok(found);
  });

  await suite.test('11. Meta-registered template deletion requires explicit confirmation and calls Meta API', async () => {
    const metaTemplate = await Template.create({
      tenantId: tenantAId,
      name: 'live_meta_template_v1',
      language: 'en_US',
      category: 'MARKETING',
      status: 'APPROVED',
      providerTemplateId: 'meta_hsm_998877',
      wabaId: wabaAId,
      components: [{ type: 'BODY', text: 'Live on WhatsApp' }],
      variableCount: 0,
    });

    // 11a: Without deleteFromMeta=true, request is rejected
    const { req: reqNoConf, res: resNoConf } = createMockContext({
      tenantId: tenantAId.toString(),
      role: 'ADMIN',
      userId: adminUserAId.toString(),
      params: { id: metaTemplate._id.toString() },
      query: { deleteFromMeta: 'false' },
    });

    await deleteTemplate(reqNoConf, resNoConf);
    assert.equal(resNoConf.statusCode, 400);
    assert.equal(resNoConf.body.code, 'REMOTE_DELETION_CONFIRMATION_REQUIRED');
    assert.equal(mockMetaDeletes.length, 0);

    // 11b: With deleteFromMeta=true, Meta API is invoked and local record deleted
    const { req: reqConf, res: resConf } = createMockContext({
      tenantId: tenantAId.toString(),
      role: 'ADMIN',
      userId: adminUserAId.toString(),
      params: { id: metaTemplate._id.toString() },
      query: { deleteFromMeta: 'true' },
    });

    await deleteTemplate(reqConf, resConf);
    assert.equal(resConf.statusCode, 200);
    assert.equal(resConf.body.success, true);
    assert.equal(resConf.body.deletedLocal, true);
    assert.equal(resConf.body.deletedMeta, true);

    // Verify Meta deletion parameters
    assert.equal(mockMetaDeletes.length, 1);
    assert.equal(mockMetaDeletes[0].wabaId, wabaAId);
    assert.equal(mockMetaDeletes[0].name, 'live_meta_template_v1');
    assert.equal(mockMetaDeletes[0].templateId, 'meta_hsm_998877');

    // Local record removed
    const found = await Template.findById(metaTemplate._id);
    assert.equal(found, null);
  });

  await suite.test('12. Failed Meta deletion preserves local record and returns error without faking deletion', async () => {
    const metaTemplate = await Template.create({
      tenantId: tenantAId,
      name: 'err_meta_fail',
      language: 'en_US',
      category: 'MARKETING',
      status: 'APPROVED',
      providerTemplateId: 'meta_hsm_fail_123',
      wabaId: wabaAId,
      components: [{ type: 'BODY', text: 'Cannot delete on Meta' }],
      variableCount: 0,
    });

    const { req, res } = createMockContext({
      tenantId: tenantAId.toString(),
      role: 'ADMIN',
      userId: adminUserAId.toString(),
      params: { id: metaTemplate._id.toString() },
      query: { deleteFromMeta: 'true' },
    });

    await deleteTemplate(req, res);

    assert.equal(res.statusCode, 400);
    assert.equal(res.body.success, false);
    assert.ok(res.body.error.includes('Template cannot be deleted'));

    // Invariant: Local record must NOT be deleted when Meta deletion fails!
    const found = await Template.findById(metaTemplate._id);
    assert.ok(found, 'Local template must remain intact when provider deletion fails');
  });

  await suite.test('13. Uncertain in-flight status (SUBMISSION_PENDING) rejects deletion', async () => {
    const pendingTpl = await Template.create({
      tenantId: tenantAId,
      name: 'uncertain_inflight_tpl',
      language: 'en_US',
      category: 'MARKETING',
      status: 'SUBMISSION_PENDING',
      components: [{ type: 'BODY', text: 'In flight' }],
      variableCount: 0,
    });

    const { req, res } = createMockContext({
      tenantId: tenantAId.toString(),
      role: 'ADMIN',
      userId: adminUserAId.toString(),
      params: { id: pendingTpl._id.toString() },
      query: { deleteFromMeta: 'true' },
    });

    await deleteTemplate(req, res);

    assert.equal(res.statusCode, 409);
    assert.equal(res.body.code, 'UNCERTAIN_REMOTE_STATE');

    const found = await Template.findById(pendingTpl._id);
    assert.ok(found);
  });

  await suite.test('14. Shared media asset is preserved when one referencing template is deleted', async () => {
    const sharedAsset = await templateMediaStorageService.storeMedia({
      tenantId: tenantAId,
      uploaderId: adminUserAId,
      headerFormat: 'IMAGE',
      originalFilename: 'shared_asset.jpg',
      buffer: createDummyJpegBuffer(),
      category: 'MARKETING',
    });

    const tpl1 = await Template.create({
      tenantId: tenantAId,
      name: 'tpl_sharing_asset_1',
      language: 'en_US',
      category: 'MARKETING',
      status: 'DRAFT',
      mediaAssetId: sharedAsset._id,
      components: [{ type: 'HEADER', format: 'IMAGE' }, { type: 'BODY', text: 'First sharing' }],
      variableCount: 0,
    });

    const tpl2 = await Template.create({
      tenantId: tenantAId,
      name: 'tpl_sharing_asset_2',
      language: 'en_US',
      category: 'MARKETING',
      status: 'DRAFT',
      mediaAssetId: sharedAsset._id,
      components: [{ type: 'HEADER', format: 'IMAGE' }, { type: 'BODY', text: 'Second sharing' }],
      variableCount: 0,
    });

    // Delete tpl1
    const { req, res } = createMockContext({
      tenantId: tenantAId.toString(),
      role: 'ADMIN',
      userId: adminUserAId.toString(),
      params: { id: tpl1._id.toString() },
    });

    await deleteTemplate(req, res);
    assert.equal(res.statusCode, 200);

    // tpl1 is deleted
    assert.equal(await Template.findById(tpl1._id), null);

    // Invariant: sharedAsset must NOT be deleted because tpl2 still references it!
    const assetRecord = await TemplateMediaAsset.findById(sharedAsset._id);
    assert.ok(assetRecord);
    assert.equal(assetRecord.storageStatus, 'STORED');

    // Now delete tpl2 (the last referencing template)
    const { req: req2, res: res2 } = createMockContext({
      tenantId: tenantAId.toString(),
      role: 'ADMIN',
      userId: adminUserAId.toString(),
      params: { id: tpl2._id.toString() },
    });

    await deleteTemplate(req2, res2);
    assert.equal(res2.statusCode, 200);

    // Now asset is marked DELETED
    const assetAfterLastDelete = await TemplateMediaAsset.findById(sharedAsset._id);
    assert.equal(assetAfterLastDelete?.storageStatus, 'DELETED');
  });
});
