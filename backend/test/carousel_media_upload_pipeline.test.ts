import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose, { Types } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

import {
  Tenant,
  WhatsAppAccount,
  Template,
  TemplateMediaAsset,
} from '../src/models';

import {
  templateSubmissionService,
  sanitizeComponentsForMeta,
  TemplateSubmissionError,
} from '../src/services/templates/templateSubmission.service';
import { templateMediaStorageService } from '../src/services/templates/templateMediaStorage.service';
import { templateValidationService } from '../src/services/templates/templateValidation.service';
import {
  whatsappCloudApiService,
  WhatsAppCloudApiError,
} from '../src/services/whatsapp/whatsappCloudApi.service';

/**
 * ============================================================================
 * CAROUSEL MEDIA SAMPLE UPLOAD & PERSISTENCE PIPELINE TEST SUITE (13 SCENARIOS)
 * ============================================================================
 * Strictly validates the 13 required scenarios from Section 8 of the prompt:
 * 1. Preview image exists but Meta handle is missing.
 * 2. Media asset exists but original file cannot be retrieved.
 * 3. Meta upload succeeds.
 * 4. Meta upload returns an error.
 * 5. Handle is correctly persisted.
 * 6. Draft is saved and reopened.
 * 7. All three carousel handles survive reload.
 * 8. Card 1 has a handle but Card 2 does not.
 * 9. Image is replaced after successful upload.
 * 10. WABA association changes.
 * 11. Preflight checks every card without early termination.
 * 12. Successful validation permits construction of final payload.
 * 13. Failed validation prevents Meta submission.
 * ============================================================================
 */
test('▶ WhatsApp Carousel Media Sample Upload & Persistence Pipeline Suite', async (suite) => {
  let mongod: MongoMemoryServer;
  let tenantId: Types.ObjectId;
  let account: any;
  let sampleImageBuffer: Buffer;
  let createdTemplateCalls: any[] = [];
  let sampleUploadCalls: any[] = [];
  let mockHandleCounter = 0;

  suite.before(async () => {
    process.env.NODE_ENV = 'test';
    process.env.WHATSAPP_MOCK_OUTBOUND = 'true';
    mongod = await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri());

    tenantId = new Types.ObjectId();
    await Tenant.create({
      _id: tenantId,
      name: 'Flower & Blossom Tenant',
      slug: 'flower-tenant',
      plan: 'SCALE',
      status: 'ACTIVE',
    });

    account = await WhatsAppAccount.create({
      tenantId,
      wabaId: 'waba_carousel_test_100',
      businessId: 'biz_carousel_test_100',
      status: 'CONNECTED',
      accountMode: 'LIVE',
      accessToken: 'EAA_TEST_TOKEN_REDACTED',
    });

    // Valid sample 1x1 JPEG buffer
    sampleImageBuffer = Buffer.from([
      0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
      0x01, 0x01, 0x00, 0x48, 0x00, 0x48, 0x00, 0x00, 0xff, 0xdb, 0x00, 0x43,
      0x00, 0x08, 0x06, 0x06, 0x07, 0x06, 0x05, 0x08, 0x07, 0x07, 0x07, 0x09,
      0x09, 0x08, 0x0a, 0x0c, 0x14, 0x0d, 0x0c, 0x0b, 0x0b, 0x0c, 0x19, 0x12,
      0x13, 0x0f, 0x14, 0x1d, 0x1a, 0x1f, 0x1e, 0x1d, 0x1a, 0x1c, 0x1c, 0x20,
      0x24, 0x2e, 0x27, 0x20, 0x22, 0x2c, 0x23, 0x1c, 0x1c, 0x28, 0x37, 0x29,
      0x2c, 0x30, 0x31, 0x34, 0x34, 0x34, 0x1f, 0x27, 0x39, 0x3d, 0x38, 0x32,
      0x3c, 0x2e, 0x33, 0x34, 0x32, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x01,
      0x00, 0x01, 0x01, 0x01, 0x11, 0x00, 0xff, 0xc4, 0x00, 0x1f, 0x00, 0x00,
      0x01, 0x05, 0x01, 0x01, 0x01, 0x01, 0x01, 0x01, 0x00, 0x00, 0x00, 0x00,
      0x00, 0x00, 0x00, 0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08,
      0x09, 0x0a, 0x0b, 0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f,
      0x00, 0xbf, 0x00, 0xff, 0xd9,
    ]);

    // Setup spies / mocks
    (whatsappCloudApiService as any).createMessageTemplate = async (params: any) => {
      createdTemplateCalls.push(params);
      return {
        id: `meta_tpl_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
        status: 'PENDING',
        category: params.category,
      };
    };

    (whatsappCloudApiService as any).uploadTemplateSampleMedia = async (params: any) => {
      sampleUploadCalls.push(params);
      mockHandleCounter++;
      return {
        headerHandle: `4:mock_meta_handle_${mockHandleCounter}_${params.filename || 'sample'}`,
      };
    };
  });

  suite.beforeEach(() => {
    createdTemplateCalls = [];
    sampleUploadCalls = [];
  });

  suite.after(async () => {
    await mongoose.disconnect();
    await mongod.stop();
  });

  // --------------------------------------------------------------------------
  // Scenario 1: Preview image exists but Meta handle is missing
  // --------------------------------------------------------------------------
  await suite.test('1. Preview image exists but Meta handle is missing -> fails with MISSING_MEDIA_ATTACHMENT', async () => {
    const draft = await Template.create({
      tenantId,
      name: 'scenario_1_missing_handle',
      language: 'en_US',
      category: 'MARKETING',
      status: 'DRAFT',
      components: [
        { type: 'BODY', text: 'Welcome to our florist shop!' },
        {
          type: 'CAROUSEL',
          cards: [
            {
              mediaPreviewUrl: 'blob:http://localhost:3000/preview-1',
              components: [
                { type: 'HEADER', format: 'IMAGE' },
                { type: 'BODY', text: 'Card 1 text' },
                { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Select' }] },
              ],
            },
            {
              mediaPreviewUrl: 'blob:http://localhost:3000/preview-2',
              components: [
                { type: 'HEADER', format: 'IMAGE' },
                { type: 'BODY', text: 'Card 2 text' },
                { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Select' }] },
              ],
            },
          ],
        },
      ],
    });

    await assert.rejects(
      async () => {
        await templateSubmissionService.submitTemplate({
          tenantId: tenantId.toString(),
          templateId: draft._id.toString(),
          wabaId: 'waba_carousel_test_100',
        });
      },
      (err: any) => {
        assert.ok(err instanceof TemplateSubmissionError);
        assert.strictEqual(err.code, 'MISSING_MEDIA_ATTACHMENT');
        assert.match(err.message, /Carousel card 1 with IMAGE header requires an uploaded media attachment sample handle/);
        return true;
      }
    );
  });

  // --------------------------------------------------------------------------
  // Scenario 2: Media asset exists but original file cannot be retrieved
  // --------------------------------------------------------------------------
  await suite.test('2. Media asset exists but original file cannot be retrieved -> fails with MEDIA_RETRIEVAL_FAILED', async () => {
    const orphanAssetId = new Types.ObjectId();
    const draft = await Template.create({
      tenantId,
      name: 'scenario_2_missing_file',
      language: 'en_US',
      category: 'MARKETING',
      status: 'DRAFT',
      components: [
        { type: 'BODY', text: 'Welcome to our florist shop!' },
        {
          type: 'CAROUSEL',
          cards: [
            {
              mediaAssetId: orphanAssetId.toString(),
              components: [
                { type: 'HEADER', format: 'IMAGE', mediaAssetId: orphanAssetId.toString() },
                { type: 'BODY', text: 'Card 1 text' },
                { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Select' }] },
              ],
            },
            {
              components: [
                { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['4:handle_card_2'] } },
                { type: 'BODY', text: 'Card 2 text' },
                { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Select' }] },
              ],
            },
          ],
        },
      ],
    });

    await assert.rejects(
      async () => {
        await templateSubmissionService.submitTemplate({
          tenantId: tenantId.toString(),
          templateId: draft._id.toString(),
          wabaId: 'waba_carousel_test_100',
        });
      },
      (err: any) => {
        assert.ok(err instanceof TemplateSubmissionError);
        assert.strictEqual(err.code, 'MEDIA_RETRIEVAL_FAILED');
        assert.match(err.message, /Carousel card 1 media asset could not be retrieved from storage/);
        return true;
      }
    );
  });

  // --------------------------------------------------------------------------
  // Scenario 3: Meta upload succeeds
  // --------------------------------------------------------------------------
  await suite.test('3. Meta upload succeeds -> captures handle from Meta API', async () => {
    const asset1 = await templateMediaStorageService.storeMedia({
      tenantId,
      headerFormat: 'IMAGE',
      originalFilename: 'flower1.jpg',
      buffer: sampleImageBuffer,
      category: 'MARKETING',
    });
    const asset2 = await templateMediaStorageService.storeMedia({
      tenantId,
      headerFormat: 'IMAGE',
      originalFilename: 'flower2.jpg',
      buffer: sampleImageBuffer,
      category: 'MARKETING',
    });

    const draft = await Template.create({
      tenantId,
      name: 'scenario_3_meta_upload_success',
      language: 'en_US',
      category: 'MARKETING',
      status: 'DRAFT',
      components: [
        { type: 'BODY', text: 'Flower collection' },
        {
          type: 'CAROUSEL',
          cards: [
            {
              mediaAssetId: asset1._id.toString(),
              components: [
                { type: 'HEADER', format: 'IMAGE', mediaAssetId: asset1._id.toString() },
                { type: 'BODY', text: 'Rose Bouquet' },
                { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Order' }] },
              ],
            },
            {
              mediaAssetId: asset2._id.toString(),
              components: [
                { type: 'HEADER', format: 'IMAGE', mediaAssetId: asset2._id.toString() },
                { type: 'BODY', text: 'Sunflower Bouquet' },
                { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Order' }] },
              ],
            },
          ],
        },
      ],
    });

    const result = await templateSubmissionService.submitTemplate({
      tenantId: tenantId.toString(),
      templateId: draft._id.toString(),
      wabaId: 'waba_carousel_test_100',
    });

    assert.strictEqual(result.success, true);
    assert.strictEqual(result.status, 'PENDING');
    assert.strictEqual(sampleUploadCalls.length, 2);
    assert.strictEqual(createdTemplateCalls.length, 1);
  });

  // --------------------------------------------------------------------------
  // Scenario 4: Meta upload returns an error
  // --------------------------------------------------------------------------
  await suite.test('4. Meta upload returns an error -> throws META_MEDIA_UPLOAD_FAILED', async () => {
    const asset1 = await templateMediaStorageService.storeMedia({
      tenantId,
      headerFormat: 'IMAGE',
      originalFilename: 'fail_card.jpg',
      buffer: sampleImageBuffer,
      category: 'MARKETING',
    });

    const origUpload = (whatsappCloudApiService as any).uploadTemplateSampleMedia;
    (whatsappCloudApiService as any).uploadTemplateSampleMedia = async () => {
      throw new Error('Meta API error: 400 Bad Session Handle Request');
    };

    const draft = await Template.create({
      tenantId,
      name: 'scenario_4_meta_error',
      language: 'en_US',
      category: 'MARKETING',
      status: 'DRAFT',
      components: [
        { type: 'BODY', text: 'Flower collection' },
        {
          type: 'CAROUSEL',
          cards: [
            {
              mediaAssetId: asset1._id.toString(),
              components: [
                { type: 'HEADER', format: 'IMAGE', mediaAssetId: asset1._id.toString() },
                { type: 'BODY', text: 'Rose Bouquet' },
                { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Order' }] },
              ],
            },
            {
              components: [
                { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['4:handle_card_2'] } },
                { type: 'BODY', text: 'Sunflower Bouquet' },
                { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Order' }] },
              ],
            },
          ],
        },
      ],
    });

    try {
      await assert.rejects(
        async () => {
          await templateSubmissionService.submitTemplate({
            tenantId: tenantId.toString(),
            templateId: draft._id.toString(),
            wabaId: 'waba_carousel_test_100',
          });
        },
        (err: any) => {
          assert.ok(err instanceof TemplateSubmissionError);
          assert.strictEqual(err.code, 'META_MEDIA_UPLOAD_FAILED');
          assert.strictEqual(err.statusCode, 502);
          assert.match(err.message, /Failed to upload media sample for carousel card 1 to Meta/);
          return true;
        }
      );
    } finally {
      (whatsappCloudApiService as any).uploadTemplateSampleMedia = origUpload;
    }
  });

  // --------------------------------------------------------------------------
  // Scenario 5: Handle is correctly persisted
  // --------------------------------------------------------------------------
  await suite.test('5. Handle is correctly persisted on TemplateMediaAsset and card example', async () => {
    const asset = await templateMediaStorageService.storeMedia({
      tenantId,
      headerFormat: 'IMAGE',
      originalFilename: 'persist_handle.jpg',
      buffer: sampleImageBuffer,
      category: 'MARKETING',
    });

    const draft = await Template.create({
      tenantId,
      name: 'scenario_5_persist_handle',
      language: 'en_US',
      category: 'MARKETING',
      status: 'DRAFT',
      components: [
        { type: 'BODY', text: 'Flower collection' },
        {
          type: 'CAROUSEL',
          cards: [
            {
              mediaAssetId: asset._id.toString(),
              components: [
                { type: 'HEADER', format: 'IMAGE', mediaAssetId: asset._id.toString() },
                { type: 'BODY', text: 'Rose Bouquet' },
                { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Order' }] },
              ],
            },
            {
              components: [
                { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['4:persisted_card_2_handle'] } },
                { type: 'BODY', text: 'Sunflower Bouquet' },
                { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Order' }] },
              ],
            },
          ],
        },
      ],
    });

    await templateSubmissionService.submitTemplate({
      tenantId: tenantId.toString(),
      templateId: draft._id.toString(),
      wabaId: 'waba_carousel_test_100',
    });

    // Check TemplateMediaAsset document
    const updatedAsset = await TemplateMediaAsset.findById(asset._id);
    assert.ok(updatedAsset?.metaHandle, 'Asset must have metaHandle stored');
    assert.strictEqual(updatedAsset?.metaHandleWabaId, 'waba_carousel_test_100');
    assert.ok(updatedAsset?.metaHandleExpiresAt, 'Asset must have expiration stored');

    // Check Template document
    const updatedDraft = await Template.findById(draft._id);
    const carousel = updatedDraft?.components.find((c: any) => c.type === 'CAROUSEL');
    const card0Header = carousel.cards[0].components.find((cp: any) => cp.type === 'HEADER');
    assert.strictEqual(card0Header.example.header_handle[0], updatedAsset?.metaHandle);
  });

  // --------------------------------------------------------------------------
  // Scenario 6: Draft is saved and reopened
  // --------------------------------------------------------------------------
  await suite.test('6. Draft is saved and reopened -> mediaAssetId and header_handle survive reload', async () => {
    const assetId = new Types.ObjectId();
    const handleValue = '4:surviving_reload_handle_123';

    const draft = await Template.create({
      tenantId,
      name: 'scenario_6_save_and_reopen',
      language: 'en_US',
      category: 'MARKETING',
      status: 'DRAFT',
      components: [
        { type: 'BODY', text: 'Flower collection' },
        {
          type: 'CAROUSEL',
          cards: [
            {
              mediaAssetId: assetId.toString(),
              components: [
                {
                  type: 'HEADER',
                  format: 'IMAGE',
                  mediaAssetId: assetId.toString(),
                  example: { header_handle: [handleValue] },
                },
                { type: 'BODY', text: 'Card 1' },
                { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Order' }] },
              ],
            },
            {
              components: [
                { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['4:handle_card_2'] } },
                { type: 'BODY', text: 'Card 2' },
                { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Order' }] },
              ],
            },
          ],
        },
      ],
    });

    // Reopen draft from DB
    const reloaded = await Template.findById(draft._id);
    assert.ok(reloaded);
    const carousel = reloaded.components.find((c: any) => c.type === 'CAROUSEL');
    assert.strictEqual(carousel.cards[0].mediaAssetId, assetId.toString());
    const header0 = carousel.cards[0].components.find((c: any) => c.type === 'HEADER');
    assert.strictEqual(header0.mediaAssetId, assetId.toString());
    assert.strictEqual(header0.example.header_handle[0], handleValue);
  });

  // --------------------------------------------------------------------------
  // Scenario 7: All three carousel handles survive reload
  // --------------------------------------------------------------------------
  await suite.test('7. All three carousel handles survive reload across save and query', async () => {
    const handles = ['4:handle_flower_rose', '4:handle_flower_sunflower', '4:handle_flower_lily'];
    const assetIds = [new Types.ObjectId().toString(), new Types.ObjectId().toString(), new Types.ObjectId().toString()];

    const draft = await Template.create({
      tenantId,
      name: 'scenario_7_three_handles_reload',
      language: 'en_US',
      category: 'MARKETING',
      status: 'DRAFT',
      components: [
        { type: 'BODY', text: 'Three flower bouquets' },
        {
          type: 'CAROUSEL',
          cards: handles.map((h, i) => ({
            mediaAssetId: assetIds[i],
            components: [
              {
                type: 'HEADER',
                format: 'IMAGE',
                mediaAssetId: assetIds[i],
                example: { header_handle: [h] },
              },
              { type: 'BODY', text: `Bouquet ${i + 1}` },
              { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Buy' }] },
            ],
          })),
        },
      ],
    });

    const reloaded = await Template.findById(draft._id);
    assert.ok(reloaded);
    const carousel = reloaded.components.find((c: any) => c.type === 'CAROUSEL');
    assert.strictEqual(carousel.cards.length, 3);
    for (let i = 0; i < 3; i++) {
      const header = carousel.cards[i].components.find((c: any) => c.type === 'HEADER');
      assert.strictEqual(carousel.cards[i].mediaAssetId, assetIds[i]);
      assert.strictEqual(header.example.header_handle[0], handles[i]);
    }
  });

  // --------------------------------------------------------------------------
  // Scenario 8: Card 1 has a handle but Card 2 does not
  // --------------------------------------------------------------------------
  await suite.test('8. Card 1 has a handle but Card 2 does not -> specifically identifies Card 2', async () => {
    const draft = await Template.create({
      tenantId,
      name: 'scenario_8_card2_missing',
      language: 'en_US',
      category: 'MARKETING',
      status: 'DRAFT',
      components: [
        { type: 'BODY', text: 'Flowers' },
        {
          type: 'CAROUSEL',
          cards: [
            {
              components: [
                { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['4:valid_handle_1'] } },
                { type: 'BODY', text: 'Card 1' },
                { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Buy' }] },
              ],
            },
            {
              // Card 2 is missing handle and asset
              components: [
                { type: 'HEADER', format: 'IMAGE' },
                { type: 'BODY', text: 'Card 2' },
                { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Buy' }] },
              ],
            },
          ],
        },
      ],
    });

    await assert.rejects(
      async () => {
        await templateSubmissionService.submitTemplate({
          tenantId: tenantId.toString(),
          templateId: draft._id.toString(),
          wabaId: 'waba_carousel_test_100',
        });
      },
      (err: any) => {
        assert.ok(err instanceof TemplateSubmissionError);
        assert.strictEqual(err.code, 'MISSING_MEDIA_ATTACHMENT');
        assert.match(err.message, /Carousel card 2 with IMAGE header requires an uploaded media attachment sample handle/);
        // Ensure Card 1 is NOT falsely reported as failing
        assert.doesNotMatch(err.message, /Carousel card 1 with IMAGE header requires/);
        return true;
      }
    );
  });

  // --------------------------------------------------------------------------
  // Scenario 9: Image is replaced after successful upload
  // --------------------------------------------------------------------------
  await suite.test('9. Image is replaced after successful upload -> previous handle is invalidated', async () => {
    const asset1 = await templateMediaStorageService.storeMedia({
      tenantId,
      headerFormat: 'IMAGE',
      originalFilename: 'old_image.jpg',
      buffer: sampleImageBuffer,
      category: 'MARKETING',
    });
    asset1.metaHandle = '4:old_handle_should_be_replaced';
    asset1.metaHandleExpiresAt = new Date(Date.now() + 86400000);
    await asset1.save();

    const asset2 = await templateMediaStorageService.storeMedia({
      tenantId,
      headerFormat: 'IMAGE',
      originalFilename: 'new_image.jpg',
      buffer: sampleImageBuffer,
      category: 'MARKETING',
    });

    // Template originally had asset1, user replaces Card 1 with asset2
    const draft = await Template.create({
      tenantId,
      name: 'scenario_9_replaced_image',
      language: 'en_US',
      category: 'MARKETING',
      status: 'DRAFT',
      components: [
        { type: 'BODY', text: 'Flowers' },
        {
          type: 'CAROUSEL',
          cards: [
            {
              mediaAssetId: asset2._id.toString(),
              components: [
                { type: 'HEADER', format: 'IMAGE', mediaAssetId: asset2._id.toString() },
                { type: 'BODY', text: 'Card 1 Replaced' },
                { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Buy' }] },
              ],
            },
            {
              components: [
                { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['4:handle_card_2'] } },
                { type: 'BODY', text: 'Card 2' },
                { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Buy' }] },
              ],
            },
          ],
        },
      ],
    });

    await templateSubmissionService.submitTemplate({
      tenantId: tenantId.toString(),
      templateId: draft._id.toString(),
      wabaId: 'waba_carousel_test_100',
    });

    const updatedDraft = await Template.findById(draft._id);
    const header0 = updatedDraft?.components[1].cards[0].components[0];
    assert.notStrictEqual(header0.example.header_handle[0], '4:old_handle_should_be_replaced');
    assert.match(header0.example.header_handle[0], /new_image/);
  });

  // --------------------------------------------------------------------------
  // Scenario 10: WABA association changes
  // --------------------------------------------------------------------------
  await suite.test('10. WABA association changes -> handle scoped to old WABA is not reused', async () => {
    const asset = await templateMediaStorageService.storeMedia({
      tenantId,
      headerFormat: 'IMAGE',
      originalFilename: 'waba_scope_test.jpg',
      buffer: sampleImageBuffer,
      category: 'MARKETING',
    });
    // Handle was generated for WABA A
    asset.metaHandle = '4:handle_for_waba_A_only';
    asset.metaHandleWabaId = 'waba_A';
    asset.metaHandleExpiresAt = new Date(Date.now() + 86400000);
    await asset.save();

    const draft = await Template.create({
      tenantId,
      name: 'scenario_10_waba_change',
      language: 'en_US',
      category: 'MARKETING',
      status: 'DRAFT',
      components: [
        { type: 'BODY', text: 'Flowers' },
        {
          type: 'CAROUSEL',
          cards: [
            {
              mediaAssetId: asset._id.toString(),
              components: [
                { type: 'HEADER', format: 'IMAGE', mediaAssetId: asset._id.toString() },
                { type: 'BODY', text: 'Card 1' },
                { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Buy' }] },
              ],
            },
            {
              components: [
                { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['4:handle_card_2'] } },
                { type: 'BODY', text: 'Card 2' },
                { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Buy' }] },
              ],
            },
          ],
        },
      ],
    });

    // Submitting to target WABA B ('waba_carousel_test_100')
    await templateSubmissionService.submitTemplate({
      tenantId: tenantId.toString(),
      templateId: draft._id.toString(),
      wabaId: 'waba_carousel_test_100',
    });

    // Must re-upload to Meta for WABA B, not reuse '4:handle_for_waba_A_only'
    assert.strictEqual(sampleUploadCalls.length, 1);
    assert.strictEqual(sampleUploadCalls[0].wabaId, 'waba_carousel_test_100');
    const updatedAsset = await TemplateMediaAsset.findById(asset._id);
    assert.strictEqual(updatedAsset?.metaHandleWabaId, 'waba_carousel_test_100');
    assert.notStrictEqual(updatedAsset?.metaHandle, '4:handle_for_waba_A_only');
  });

  // --------------------------------------------------------------------------
  // Scenario 11: Preflight checks every card without early termination
  // --------------------------------------------------------------------------
  await suite.test('11. Preflight checks every card without early termination -> reports all failing cards', async () => {
    const payload = {
      name: 'scenario_11_all_cards_failing',
      language: 'en_US',
      category: 'MARKETING',
      components: [
        { type: 'BODY', text: 'Flowers' },
        {
          type: 'CAROUSEL',
          cards: [
            {
              // Card 1: invalid handle (raw HTTP URL)
              components: [
                { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['https://example.com/raw.jpg'] } },
                { type: 'BODY', text: 'Card 1' },
                { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Buy' }] },
              ],
            },
            {
              // Card 2: missing body text
              components: [
                { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['4:valid_handle_2'] } },
                { type: 'BODY', text: '' },
                { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Buy' }] },
              ],
            },
            {
              // Card 3: invalid format
              components: [
                { type: 'HEADER', format: 'DOCUMENT' },
                { type: 'BODY', text: 'Card 3' },
                { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Buy' }] },
              ],
            },
          ],
        },
      ],
    };

    const res = templateValidationService.validateTemplatePayload(payload);
    assert.strictEqual(res.valid, false);
    const errorsJoined = res.errors.join(' ');
    // Card 1 reported
    assert.match(errorsJoined, /Carousel card 1 header_handle cannot be a raw HTTP URL/);
    // Card 2 reported
    assert.match(errorsJoined, /Carousel card 2 requires a non-empty BODY/);
    // Card 3 reported
    assert.match(errorsJoined, /Carousel card 3 header format must be IMAGE or VIDEO/);
  });

  // --------------------------------------------------------------------------
  // Scenario 12: Successful validation permits construction of final payload
  // --------------------------------------------------------------------------
  await suite.test('12. Successful validation permits construction of final payload with header_handle on all cards', async () => {
    const rawComponents = [
      { type: 'BODY', text: 'Welcome to our flower shop!' },
      {
        type: 'CAROUSEL',
        cards: [
          {
            components: [
              {
                type: 'HEADER',
                format: 'IMAGE',
                example: { header_handle: ['4:valid_handle_card_1'] },
                mediaAssetId: '6ae123456789012345678901',
              },
              { type: 'BODY', text: 'Rose Bouquet' },
              { type: 'BUTTONS', buttons: [{ type: 'URL', text: 'Shop', url: 'https://example.com' }] },
            ],
          },
          {
            components: [
              {
                type: 'HEADER',
                format: 'IMAGE',
                example: { header_handle: ['4:valid_handle_card_2'] },
                mediaAssetId: '6ae123456789012345678902',
              },
              { type: 'BODY', text: 'Sunflower Bouquet' },
              { type: 'BUTTONS', buttons: [{ type: 'URL', text: 'Shop', url: 'https://example.com' }] },
            ],
          },
        ],
      },
    ];

    const sanitized = sanitizeComponentsForMeta(rawComponents);
    assert.strictEqual(sanitized.length, 2);
    const carousel = sanitized.find((c: any) => c.type === 'CAROUSEL');
    assert.strictEqual(carousel.cards.length, 2);

    for (let c = 0; c < 2; c++) {
      const card = carousel.cards[c];
      const header = card.components.find((cp: any) => cp.type === 'HEADER');
      assert.strictEqual(header.format, 'IMAGE');
      assert.deepStrictEqual(header.example, { header_handle: [`4:valid_handle_card_${c + 1}`] });
      // Non-Meta fields must be stripped
      assert.strictEqual(header.mediaAssetId, undefined);
      assert.strictEqual(card.mediaAssetId, undefined);
      assert.strictEqual(card.mediaUrl, undefined);
    }
  });

  // --------------------------------------------------------------------------
  // Scenario 13: Failed validation prevents Meta submission
  // --------------------------------------------------------------------------
  await suite.test('13. Failed validation prevents Meta submission -> createMessageTemplate is never called', async () => {
    const draft = await Template.create({
      tenantId,
      name: 'scenario_13_prevent_submission',
      language: 'en_US',
      category: 'MARKETING',
      status: 'DRAFT',
      components: [
        { type: 'BODY', text: 'Flowers' },
        {
          type: 'CAROUSEL',
          cards: [
            {
              components: [
                { type: 'HEADER', format: 'IMAGE' },
                { type: 'BODY', text: 'Card 1' },
                { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Buy' }] },
              ],
            },
            {
              components: [
                { type: 'HEADER', format: 'IMAGE' },
                { type: 'BODY', text: 'Card 2' },
                { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Buy' }] },
              ],
            },
          ],
        },
      ],
    });

    try {
      await templateSubmissionService.submitTemplate({
        tenantId: tenantId.toString(),
        templateId: draft._id.toString(),
        wabaId: 'waba_carousel_test_100',
      });
      assert.fail('Submission should have failed');
    } catch {
      // Must not dispatch to Meta
      assert.strictEqual(createdTemplateCalls.length, 0, 'Meta createMessageTemplate must NEVER be called if validation fails');
    }
  });
});

