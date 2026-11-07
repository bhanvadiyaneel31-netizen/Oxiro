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

import { templateMediaValidationService } from '../src/services/templates/templateMediaValidation.service';
import { templateMediaStorageService } from '../src/services/templates/templateMediaStorage.service';
import { templateSubmissionService } from '../src/services/templates/templateSubmission.service';
import { whatsappCloudApiService } from '../src/services/whatsapp/whatsappCloudApi.service';
import { outboundRateLimiterService } from '../src/services/limiter/outboundRateLimiter.service';
import { outboundIdempotencyService } from '../src/services/outbound/outboundIdempotency.service';
import { listTemplates, getTemplateMedia } from '../src/controllers/template.controller';

/**
 * Helper to build valid binary buffers for testing
 */
function createValidJpegBuffer(sizeBytes: number = 1024): Buffer {
  const buf = Buffer.alloc(sizeBytes, 0xaa);
  // JPEG magic bytes: FF D8 FF E0
  buf[0] = 0xff;
  buf[1] = 0xd8;
  buf[2] = 0xff;
  buf[3] = 0xe0;
  // End of image marker at the end
  buf[sizeBytes - 2] = 0xff;
  buf[sizeBytes - 1] = 0xd9;
  return buf;
}

function createValidPngBuffer(sizeBytes: number = 1024): Buffer {
  const buf = Buffer.alloc(sizeBytes, 0xbb);
  // PNG signature: 89 50 4E 47 0D 0A 1A 0A
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let i = 0; i < sig.length; i++) {
    buf[i] = sig[i];
  }
  return buf;
}

function createValidMp4Buffer(sizeBytes: number = 2048): Buffer {
  const buf = Buffer.alloc(sizeBytes, 0xcc);
  // MP4 ftyp box: length 0x00 0x00 0x00 0x18, then 'ftyp'
  buf[0] = 0x00;
  buf[1] = 0x00;
  buf[2] = 0x00;
  buf[3] = 0x18;
  buf[4] = 0x66; // 'f'
  buf[5] = 0x74; // 't'
  buf[6] = 0x79; // 'y'
  buf[7] = 0x70; // 'p'
  return buf;
}

function createValidPdfBuffer(sizeBytes: number = 1024): Buffer {
  const buf = Buffer.alloc(sizeBytes, 0xdd);
  // PDF magic header: %PDF-
  const header = Buffer.from('%PDF-1.4\n%test\n');
  header.copy(buf, 0);
  return buf;
}

test('▶ WhatsApp Template Media Upload, MongoDB GridFS Storage & Meta Submission Suite', async (suite) => {
  let mongod: MongoMemoryServer;
  let originalUploadSampleMedia: any;
  let originalCreateTemplate: any;
  let originalAssertRateLimit: any;

  let tenantAId: Types.ObjectId;
  let tenantBId: Types.ObjectId;
  let userAId: Types.ObjectId;
  let wabaAId: string;

  const sampleUploadCalls: any[] = [];
  const createTemplateCalls: any[] = [];

  suite.before(async () => {
    process.env.NODE_ENV = 'test';
    process.env.WHATSAPP_MOCK_OUTBOUND = 'true';

    originalAssertRateLimit = outboundRateLimiterService.assertOutboundRateLimit;
    outboundRateLimiterService.assertOutboundRateLimit = async () => {};

    // Mock uploadTemplateSampleMedia
    originalUploadSampleMedia = whatsappCloudApiService.uploadTemplateSampleMedia;
    (whatsappCloudApiService as any).uploadTemplateSampleMedia = async (params: any) => {
      sampleUploadCalls.push(params);
      const mime = params.mimeType || 'application_octet-stream';
      return {
        headerHandle: `meta_handle_${mime.replace('/', '_')}_${Date.now()}`,
      };
    };

    // Mock createMessageTemplate
    originalCreateTemplate = whatsappCloudApiService.createMessageTemplate;
    (whatsappCloudApiService as any).createMessageTemplate = async (params: any) => {
      createTemplateCalls.push(params);
      return {
        id: `meta_tpl_${Date.now()}`,
        status: 'PENDING',
        category: params.category,
      };
    };

    mongod = await MongoMemoryServer.create({
      instance: { launchTimeout: 60000 },
    });
    await mongoose.connect(mongod.getUri());

    tenantAId = new Types.ObjectId();
    tenantBId = new Types.ObjectId();
    userAId = new Types.ObjectId();
    wabaAId = `waba_a_${Date.now()}`;

    await Tenant.create([
      { _id: tenantAId, name: 'Tenant Alpha Market', slug: 'alpha-market', status: 'ACTIVE' },
      { _id: tenantBId, name: 'Tenant Beta Store', slug: 'beta-store', status: 'ACTIVE' },
    ]);

    await User.create({
      _id: userAId,
      tenantId: tenantAId,
      displayName: 'Alpha Admin',
      email: 'admin@alpha.test',
      role: 'ADMIN',
      status: 'ACTIVE',
    });

    await WhatsAppAccount.create({
      tenantId: tenantAId,
      wabaId: wabaAId,
      name: 'Alpha WABA',
      status: 'CONNECTED',
      businessVerificationStatus: 'VERIFIED',
      liveMode: true,
      accessToken: 'mock_token_alpha_1234567890',
    });
  });

  suite.after(async () => {
    outboundRateLimiterService.assertOutboundRateLimit = originalAssertRateLimit;
    (whatsappCloudApiService as any).uploadTemplateSampleMedia = originalUploadSampleMedia;
    (whatsappCloudApiService as any).createMessageTemplate = originalCreateTemplate;
    await mongoose.disconnect();
    if (mongod) {
      await mongod.stop();
    }
  });

  // ==========================================================================
  // SUITE 1: Authoritative Binary Media Validation
  // ==========================================================================
  await suite.test('1. File Validation: Valid JPEG, PNG, MP4, and PDF payloads', async () => {
    // 1.1 JPEG
    const jpegBuf = createValidJpegBuffer(2048);
    const jpegVal = templateMediaValidationService.validateMediaFile({
      headerFormat: 'IMAGE',
      originalFilename: 'hero_banner.jpg',
      sizeBytes: jpegBuf.length,
      initialBuffer: jpegBuf.subarray(0, 32),
    });
    assert.equal(jpegVal.detectedMimeType, 'image/jpeg');
    assert.equal(jpegVal.sanitizedFilename, 'hero_banner.jpg');

    // 1.2 PNG
    const pngBuf = createValidPngBuffer(2048);
    const pngVal = templateMediaValidationService.validateMediaFile({
      headerFormat: 'IMAGE',
      originalFilename: 'logo.png',
      sizeBytes: pngBuf.length,
      initialBuffer: pngBuf.subarray(0, 32),
    });
    assert.equal(pngVal.detectedMimeType, 'image/png');

    // 1.3 MP4
    const mp4Buf = createValidMp4Buffer(4096);
    const mp4Val = templateMediaValidationService.validateMediaFile({
      headerFormat: 'VIDEO',
      originalFilename: 'teaser.mp4',
      sizeBytes: mp4Buf.length,
      initialBuffer: mp4Buf.subarray(0, 32),
    });
    assert.equal(mp4Val.detectedMimeType, 'video/mp4');

    // 1.4 PDF
    const pdfBuf = createValidPdfBuffer(1024);
    const pdfVal = templateMediaValidationService.validateMediaFile({
      headerFormat: 'DOCUMENT',
      originalFilename: 'catalog.pdf',
      sizeBytes: pdfBuf.length,
      initialBuffer: pdfBuf.subarray(0, 32),
    });
    assert.equal(pdfVal.detectedMimeType, 'application/pdf');
  });

  await suite.test('2. File Validation: Boundary Sizes & 1-byte overflow rejections', async () => {
    const FIVE_MIB = 5 * 1024 * 1024;
    const SIXTEEN_MIB = 16 * 1024 * 1024;

    // 2.1 Exactly 5 MiB JPEG passes
    const exactJpeg = createValidJpegBuffer(FIVE_MIB);
    const exactVal = templateMediaValidationService.validateMediaFile({
      headerFormat: 'IMAGE',
      originalFilename: 'limit.jpg',
      sizeBytes: exactJpeg.length,
      initialBuffer: exactJpeg.subarray(0, 32),
    });
    assert.equal(exactVal.detectedMimeType, 'image/jpeg');

    // 2.2 5 MiB + 1 byte fails
    const overJpeg = createValidJpegBuffer(1024);
    assert.throws(
      () =>
        templateMediaValidationService.validateMediaFile({
          headerFormat: 'IMAGE',
          originalFilename: 'over.jpg',
          sizeBytes: FIVE_MIB + 1,
          initialBuffer: overJpeg.subarray(0, 32),
        }),
      /exceeds maximum allowed size of 5 MB for IMAGE headers/
    );

    // 2.3 Exactly 16 MiB MP4 passes
    const exactMp4 = createValidMp4Buffer(SIXTEEN_MIB);
    const exactMp4Val = templateMediaValidationService.validateMediaFile({
      headerFormat: 'VIDEO',
      originalFilename: 'movie.mp4',
      sizeBytes: exactMp4.length,
      initialBuffer: exactMp4.subarray(0, 32),
    });
    assert.equal(exactMp4Val.detectedMimeType, 'video/mp4');

    // 2.4 16 MiB + 1 byte fails
    assert.throws(
      () =>
        templateMediaValidationService.validateMediaFile({
          headerFormat: 'VIDEO',
          originalFilename: 'over.mp4',
          sizeBytes: SIXTEEN_MIB + 1,
          initialBuffer: exactMp4.subarray(0, 32),
        }),
      /exceeds maximum allowed size of 16 MB for VIDEO headers/
    );
  });

  await suite.test('3. File Validation: Mismatched MIME, corrupted signature, empty file, and path traversal', async () => {
    // 3.1 Empty buffer
    assert.throws(
      () =>
        templateMediaValidationService.validateMediaFile({
          headerFormat: 'IMAGE',
          originalFilename: 'empty.png',
          sizeBytes: 0,
          initialBuffer: Buffer.alloc(0),
        }),
      /Uploaded file is empty/
    );

    // 3.2 Corrupted / Fake signature: file says .png but buffer contains plaintext
    const fakePng = Buffer.from('Hello world! Not a real PNG at all');
    assert.throws(
      () =>
        templateMediaValidationService.validateMediaFile({
          headerFormat: 'IMAGE',
          originalFilename: 'exploit.png',
          sizeBytes: fakePng.length,
          initialBuffer: fakePng.subarray(0, 32),
        }),
      /Could not recognize file signature/
    );

    // 3.3 Header format mismatch: valid MP4 uploaded for IMAGE header
    const mp4Buf = createValidMp4Buffer(2048);
    assert.throws(
      () =>
        templateMediaValidationService.validateMediaFile({
          headerFormat: 'IMAGE',
          originalFilename: 'movie.mp4',
          sizeBytes: mp4Buf.length,
          initialBuffer: mp4Buf.subarray(0, 32),
        }),
      /is not permitted for IMAGE headers/
    );

    // 3.4 Path traversal filename sanitization
    const validPng = createValidPngBuffer(512);
    const sanitized = templateMediaValidationService.validateMediaFile({
      headerFormat: 'IMAGE',
      originalFilename: '../../../../etc/passwd.png',
      sizeBytes: validPng.length,
      initialBuffer: validPng.subarray(0, 32),
    });
    assert.equal(sanitized.sanitizedFilename, 'passwd.png');
    assert.ok(!sanitized.sanitizedFilename.includes('/'));
    assert.ok(!sanitized.sanitizedFilename.includes('..'));
  });

  await suite.test('4. Category Validation: AUTHENTICATION templates reject media headers', async () => {
    assert.throws(
      () =>
        templateMediaValidationService.assertCategoryHeaderCompatibility(
          'AUTHENTICATION',
          'IMAGE'
        ),
      /Template category AUTHENTICATION does not allow media header format/
    );

    assert.throws(
      () =>
        templateMediaValidationService.assertCategoryHeaderCompatibility(
          'AUTHENTICATION',
          'VIDEO'
        ),
      /Template category AUTHENTICATION does not allow media header format/
    );

    // MARKETING and UTILITY allow media headers
    assert.doesNotThrow(() =>
      templateMediaValidationService.assertCategoryHeaderCompatibility('MARKETING', 'IMAGE')
    );
    assert.doesNotThrow(() =>
      templateMediaValidationService.assertCategoryHeaderCompatibility('UTILITY', 'DOCUMENT')
    );
  });

  // ==========================================================================
  // SUITE 2: MongoDB GridFS Persistence & Tenant Isolation
  // ==========================================================================
  let storedAssetA: any;

  await suite.test('5. MongoDB GridFS: Store media binary and retrieve stream & buffer', async () => {
    const rawBuffer = createValidJpegBuffer(8192);

    storedAssetA = await templateMediaStorageService.storeMedia({
      tenantId: tenantAId,
      uploaderId: userAId,
      headerFormat: 'IMAGE',
      originalFilename: 'product_showcase.jpg',
      buffer: rawBuffer,
    });

    assert.ok(storedAssetA._id);
    assert.ok(storedAssetA.gridFsFileId);
    assert.equal(storedAssetA.originalFilename, 'product_showcase.jpg');
    assert.equal(storedAssetA.detectedMimeType, 'image/jpeg');
    assert.equal(storedAssetA.sizeBytes, 8192);
    assert.equal(storedAssetA.storageStatus, 'STORED');
    assert.equal(storedAssetA.headerFormat, 'IMAGE');

    // Retrieve entire buffer from GridFS and verify exact byte equality
    const { buffer: retrievedBuffer } = await templateMediaStorageService.getMediaBuffer(
      storedAssetA._id,
      tenantAId
    );
    assert.equal(retrievedBuffer.length, rawBuffer.length);
    assert.deepEqual(retrievedBuffer, rawBuffer);

    // Retrieve readable stream
    const { stream, asset } = await templateMediaStorageService.getMediaStream(
      storedAssetA._id,
      tenantAId
    );
    assert.equal(asset.originalFilename, 'product_showcase.jpg');
    assert.ok(stream);
  });

  await suite.test('6. Multi-Tenant Security: Tenant B cannot access or delete Tenant A media asset', async () => {
    // 6.1 Tenant B tries to get stream of Tenant A's asset
    await assert.rejects(
      () => templateMediaStorageService.getMediaStream(storedAssetA._id, tenantBId),
      /Media asset not found for this tenant/
    );

    // 6.2 Tenant B tries to get buffer of Tenant A's asset
    await assert.rejects(
      () => templateMediaStorageService.getMediaBuffer(storedAssetA._id, tenantBId),
      /Media asset not found for this tenant/
    );

    // 6.3 Tenant B tries to delete Tenant A's asset
    await assert.rejects(
      () => templateMediaStorageService.deleteMediaAsset(storedAssetA._id, tenantBId),
      /Media asset not found for this tenant/
    );
  });

  // ==========================================================================
  // SUITE 3: Template Draft Persistence with Media Association
  // ==========================================================================
  let draftTemplateA: any;

  await suite.test('7. Template Draft: Save draft with media and reload restoring attachment', async () => {
    draftTemplateA = await Template.create({
      tenantId: tenantAId,
      name: 'seasonal_sale_banner_v1',
      category: 'MARKETING',
      language: 'en_US',
      status: 'DRAFT',
      components: [
        {
          type: 'HEADER',
          format: 'IMAGE',
        },
        {
          type: 'BODY',
          text: 'Exclusive 50% discount on all spring items! Use code SPRING50.',
        },
      ],
      mediaAssetId: storedAssetA._id,
      mediaAsset: {
        assetId: storedAssetA._id.toString(),
        originalFilename: storedAssetA.originalFilename,
        detectedMimeType: storedAssetA.detectedMimeType,
        sizeBytes: storedAssetA.sizeBytes,
        headerFormat: storedAssetA.headerFormat,
        storageStatus: storedAssetA.storageStatus,
      },
    });

    // Link draft ID in the media asset
    await TemplateMediaAsset.findByIdAndUpdate(storedAssetA._id, {
      templateId: draftTemplateA._id,
    });

    // Reload template from database
    const reloaded = await Template.findOne({
      _id: draftTemplateA._id,
      tenantId: tenantAId,
    }).lean();

    assert.ok(reloaded);
    assert.equal(reloaded?.mediaAssetId?.toString(), storedAssetA._id.toString());
    assert.equal(reloaded?.mediaAsset?.originalFilename, 'product_showcase.jpg');
    assert.equal(reloaded?.mediaAsset?.detectedMimeType, 'image/jpeg');

    // Confirm no large binary or base64 string is stored in the template document
    const rawJson = JSON.stringify(reloaded);
    assert.ok(rawJson.length < 2000, 'Template document must remain lightweight without embedded binary');
    assert.ok(!rawJson.includes('base64'));

    // Safe delete guard: when status is changed to APPROVED or PENDING, cannot delete asset
    await Template.findByIdAndUpdate(draftTemplateA._id, { status: 'PENDING' });
    await assert.rejects(
      () => templateMediaStorageService.deleteMediaAsset(storedAssetA._id, tenantAId),
      /Cannot delete media asset because it is referenced by template/
    );
    // Reset back to DRAFT for subsequent submission tests
    await Template.findByIdAndUpdate(draftTemplateA._id, { status: 'DRAFT' });
  });

  // ==========================================================================
  // SUITE 4: Meta Resumable Upload & Template Submission
  // ==========================================================================
  await suite.test('8. Meta Submission: Resumable sample upload & HEADER.example.header_handle injection', async () => {
    sampleUploadCalls.length = 0;
    createTemplateCalls.length = 0;

    const submissionResult = await templateSubmissionService.submitTemplate({
      tenantId: tenantAId,
      templateId: draftTemplateA._id,
    });

    assert.equal(submissionResult.status, 'PENDING');
    assert.ok(submissionResult.providerTemplateId);

    // Verify sample upload was invoked with correct parameters
    assert.equal(sampleUploadCalls.length, 1);
    const uploadCall = sampleUploadCalls[0];
    assert.equal(uploadCall.filename, 'product_showcase.jpg');
    assert.equal(uploadCall.mimeType, 'image/jpeg');
    assert.equal(uploadCall.fileBuffer.length, 8192);

    // Verify createMessageTemplate received HEADER component with injected header_handle
    assert.equal(createTemplateCalls.length, 1);
    const createCall = createTemplateCalls[0];
    const headerComp = createCall.components.find((c: any) => c.type === 'HEADER');
    assert.ok(headerComp);
    assert.equal(headerComp.format, 'IMAGE');
    assert.ok(headerComp.example?.header_handle);
    assert.ok(Array.isArray(headerComp.example.header_handle));
    assert.ok(headerComp.example.header_handle[0].startsWith('meta_handle_image_jpeg'));

    // Check that asset recorded the handle
    const updatedAsset = await TemplateMediaAsset.findById(storedAssetA._id);
    assert.ok(updatedAsset?.metaHandle);
    assert.equal(updatedAsset?.metaHandle, headerComp.example.header_handle[0]);
  });

  await suite.test('9. Meta Submission: VIDEO header produces video format and video header_handle', async () => {
    sampleUploadCalls.length = 0;
    createTemplateCalls.length = 0;

    const mp4Buf = createValidMp4Buffer(4096);
    const videoAsset = await templateMediaStorageService.storeMedia({
      tenantId: tenantAId,
      uploaderId: userAId,
      headerFormat: 'VIDEO',
      originalFilename: 'demo.mp4',
      buffer: mp4Buf,
    });

    const videoTemplate = await Template.create({
      tenantId: tenantAId,
      name: 'video_walkthrough_v1',
      category: 'UTILITY',
      language: 'en_US',
      status: 'DRAFT',
      components: [
        { type: 'HEADER', format: 'VIDEO' },
        { type: 'BODY', text: 'Watch our 1-minute walkthrough on how to track your order.' },
      ],
      mediaAssetId: videoAsset._id,
    });

    const res = await templateSubmissionService.submitTemplate({
      tenantId: tenantAId,
      templateId: videoTemplate._id,
    });

    assert.equal(res.status, 'PENDING');
    assert.equal(sampleUploadCalls.length, 1);
    assert.equal(sampleUploadCalls[0].mimeType, 'video/mp4');

    const headerComp = createTemplateCalls[0].components.find((c: any) => c.type === 'HEADER');
    assert.equal(headerComp.format, 'VIDEO');
    assert.ok(headerComp.example.header_handle[0].startsWith('meta_handle_video_mp4'));
  });

  await suite.test('10. Meta Submission: DOCUMENT header produces document format and document header_handle', async () => {
    sampleUploadCalls.length = 0;
    createTemplateCalls.length = 0;

    const pdfBuf = createValidPdfBuffer(2048);
    const docAsset = await templateMediaStorageService.storeMedia({
      tenantId: tenantAId,
      uploaderId: userAId,
      headerFormat: 'DOCUMENT',
      originalFilename: 'invoice.pdf',
      buffer: pdfBuf,
    });

    const docTemplate = await Template.create({
      tenantId: tenantAId,
      name: 'monthly_invoice_v1',
      category: 'UTILITY',
      language: 'en_US',
      status: 'DRAFT',
      components: [
        { type: 'HEADER', format: 'DOCUMENT' },
        { type: 'BODY', text: 'Here is your monthly invoice statement. Please review.' },
      ],
      mediaAssetId: docAsset._id,
    });

    const res = await templateSubmissionService.submitTemplate({
      tenantId: tenantAId,
      templateId: docTemplate._id,
    });

    assert.equal(res.status, 'PENDING');
    assert.equal(sampleUploadCalls.length, 1);
    assert.equal(sampleUploadCalls[0].mimeType, 'application/pdf');

    const headerComp = createTemplateCalls[0].components.find((c: any) => c.type === 'HEADER');
    assert.equal(headerComp.format, 'DOCUMENT');
    assert.ok(headerComp.example.header_handle[0].startsWith('meta_handle_application_pdf'));
  });

  await suite.test('11. Meta Submission: TEXT templates continue to submit without media sample upload', async () => {
    sampleUploadCalls.length = 0;
    createTemplateCalls.length = 0;

    const textTemplate = await Template.create({
      tenantId: tenantAId,
      name: 'account_welcome_v1',
      category: 'UTILITY',
      language: 'en_US',
      status: 'DRAFT',
      components: [
        { type: 'HEADER', format: 'TEXT', text: 'Welcome to Oxiro' },
        { type: 'BODY', text: 'Your account has been successfully configured.' },
      ],
    });

    const res = await templateSubmissionService.submitTemplate({
      tenantId: tenantAId,
      templateId: textTemplate._id,
    });

    assert.equal(res.status, 'PENDING');
    // Sample media upload must NOT be called for TEXT templates
    assert.equal(sampleUploadCalls.length, 0);
    assert.equal(createTemplateCalls.length, 1);
    const headerComp = createTemplateCalls[0].components.find((c: any) => c.type === 'HEADER');
    assert.equal(headerComp.format, 'TEXT');
    assert.equal(headerComp.text, 'Welcome to Oxiro');
    assert.equal(headerComp.example, undefined);
  });

  await suite.test('12. Meta Submission: Media header template missing attachment throws validation error', async () => {
    const orphanTemplate = await Template.create({
      tenantId: tenantAId,
      name: 'broken_media_v1',
      category: 'MARKETING',
      language: 'en_US',
      status: 'DRAFT',
      components: [
        { type: 'HEADER', format: 'IMAGE' },
        { type: 'BODY', text: 'Check out our new products!' },
      ],
      // No mediaAssetId provided
    });

    await assert.rejects(
      () =>
        templateSubmissionService.submitTemplate({
          tenantId: tenantAId,
          templateId: orphanTemplate._id,
        }),
      /requires an uploaded media attachment/
    );
  });

  // ==========================================================================
  // SUITE 5: Send-Time Outbound Media Support
  // ==========================================================================
  await suite.test('13. Send-Time Compatibility: Outbound service accepts video and document media', async () => {
    const fpVideo = outboundIdempotencyService.computeRequestFingerprint({
      tenantId: tenantAId.toString(),
      recipientId: '+15551234567',
      templateName: 'video_walkthrough_v1',
      headerVideo: { id: 'media_vid_999' },
    });
    assert.ok(fpVideo);

    const fpDoc = outboundIdempotencyService.computeRequestFingerprint({
      tenantId: tenantAId.toString(),
      recipientId: '+15551234567',
      templateName: 'monthly_invoice_v1',
      headerDocument: { id: 'media_doc_888', filename: 'bill.pdf' },
    });
    assert.ok(fpDoc);

    // Fingerprints should differ when send-time media differs
    assert.notEqual(fpVideo, fpDoc);
  });

  // ==========================================================================
  // SUITE 6: Persisted Media Retrieval Lifecycle & Controller Serialization
  // ==========================================================================
  await suite.test('14. Persisted Media Retrieval Lifecycle: listTemplates populates mediaAsset & getTemplateMedia streams binary', async () => {
    // 1. Create a draft with only mediaAssetId (simulating draft where mediaAsset wasn't cached)
    const draftWithoutSnapshot = await Template.create({
      tenantId: tenantAId,
      name: 'unpopulated_media_draft',
      category: 'MARKETING',
      language: 'en_US',
      status: 'DRAFT',
      mediaAssetId: storedAssetA._id,
      components: [
        { type: 'HEADER', format: 'IMAGE' },
        { type: 'BODY', text: 'Hello unpopulated!' },
      ],
    });

    // 2. Call listTemplates controller with tenantA auth
    let responseData: any = null;
    let responseStatus: number = 200;
    const reqList: any = {
      tenantId: tenantAId.toString(),
      query: {},
    };
    const resList: any = {
      status(code: number) {
        responseStatus = code;
        return this;
      },
      json(data: any) {
        responseData = data;
        return this;
      },
    };

    await listTemplates(reqList, resList);
    assert.equal(responseStatus, 200);
    assert.ok(responseData.success);
    const found = responseData.templates.find((t: any) => t._id.toString() === draftWithoutSnapshot._id.toString());
    assert.ok(found);
    assert.equal(found.mediaAssetId.toString(), storedAssetA._id.toString());
    assert.ok(found.mediaAsset, 'listTemplates must populate mediaAsset snapshot from TemplateMediaAsset');
    assert.equal(found.mediaAsset.originalFilename, 'product_showcase.jpg');
    assert.equal(found.mediaAsset.detectedMimeType, 'image/jpeg');

    // 3. Test getTemplateMedia controller streaming
    const resHeaders: Record<string, string | number> = {};
    const streamedChunks: Buffer[] = [];
    const reqStream: any = {
      tenantId: tenantAId.toString(),
      params: { assetId: storedAssetA._id.toString() },
    };
    const resStream: any = new (await import('node:stream')).Writable({
      write(chunk, encoding, callback) {
        streamedChunks.push(Buffer.from(chunk));
        callback();
      },
    });
    resStream.setHeader = (key: string, val: string | number) => {
      resHeaders[key.toLowerCase()] = val;
    };
    resStream.status = (code: number) => {
      responseStatus = code;
      return resStream;
    };
    resStream.json = (data: any) => {
      responseData = data;
      return resStream;
    };

    await getTemplateMedia(reqStream, resStream as any);

    // Wait briefly for stream to finish piping
    await new Promise((resolve) => setTimeout(resolve, 60));

    assert.equal(resHeaders['content-type'], 'image/jpeg');
    assert.equal(Number(resHeaders['content-length']), storedAssetA.sizeBytes);
    assert.ok(String(resHeaders['content-disposition']).includes('inline'));
    assert.equal(resHeaders['x-content-type-options'], 'nosniff');
    const totalBytes = Buffer.concat(streamedChunks);
    assert.equal(totalBytes.length, storedAssetA.sizeBytes);

    // 4. Test Cross-Tenant Access to getTemplateMedia is rejected
    let crossTenantError: any = null;
    let crossTenantStatus: number = 200;
    const reqCross: any = {
      tenantId: tenantBId.toString(),
      params: { assetId: storedAssetA._id.toString() },
    };
    const resCross: any = {
      status(code: number) {
        crossTenantStatus = code;
        return this;
      },
      json(data: any) {
        crossTenantError = data;
        return this;
      },
    };
    await getTemplateMedia(reqCross, resCross);
    assert.equal(crossTenantStatus, 404);
    assert.equal(crossTenantError.success, false);
    assert.equal(crossTenantError.code, 'ASSET_NOT_FOUND');

    // 5. Test Missing / Deleted Asset is rejected with 404
    const fakeAssetId = new Types.ObjectId().toString();
    const reqMissing: any = {
      tenantId: tenantAId.toString(),
      params: { assetId: fakeAssetId },
    };
    const resMissing: any = {
      status(code: number) {
        crossTenantStatus = code;
        return this;
      },
      json(data: any) {
        crossTenantError = data;
        return this;
      },
    };
    await getTemplateMedia(reqMissing, resMissing);
    assert.equal(crossTenantStatus, 404);
    assert.equal(crossTenantError.code, 'ASSET_NOT_FOUND');
  });
});

