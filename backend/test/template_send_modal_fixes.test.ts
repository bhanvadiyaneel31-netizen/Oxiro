import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose, { Types } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

import {
  Tenant,
  Contact,
  Conversation,
  WhatsAppNumber,
  WhatsAppAccount,
  Template,
  TemplateMediaAsset,
  OutboundIdempotencyLedger,
} from '../src/models';

import { whatsappOutboundService } from '../src/services/outbound/whatsappOutbound.service';
import { whatsappCloudApiService } from '../src/services/whatsapp/whatsappCloudApi.service';
import { inboxService } from '../src/services/inbox/inbox.service';
import { templateMediaStorageService } from '../src/services/templates/templateMediaStorage.service';
import { outboundRateLimiterService } from '../src/services/limiter/outboundRateLimiter.service';

test('▶ Fix WhatsApp Template Sending: LTO and Image Header Media Resolution Suite', async (suite) => {
  let mongod: MongoMemoryServer;
  let originalAssertRateLimit: any;
  let originalSendTemplateProvider: any;
  let originalUploadMediaProvider: any;

  let tenantAId: Types.ObjectId;
  let tenantBId: Types.ObjectId;

  let waAccountA: any;
  let waNumberA: any;
  let contactA: any;
  let convA: any;
  let agentAId: Types.ObjectId;

  let waAccountB: any;
  let waNumberB: any;
  let contactB: any;
  let convB: any;

  let textTemplateHelloWorld: any;
  let imageTemplateWelcome: any;
  let ltoTemplatePromo: any;

  let storedAssetA: any;
  let storedAssetB: any;

  const providerDispatches: any[] = [];
  const providerUploads: any[] = [];

  suite.before(async () => {
    process.env.NODE_ENV = 'test';
    process.env.WHATSAPP_MOCK_OUTBOUND = 'true';

    originalAssertRateLimit = outboundRateLimiterService.assertOutboundRateLimit;
    outboundRateLimiterService.assertOutboundRateLimit = async () => {};

    // Mock sendTemplateMessage provider call
    originalSendTemplateProvider = whatsappCloudApiService.sendTemplateMessage;
    (whatsappCloudApiService as any).sendTemplateMessage = async (params: any) => {
      providerDispatches.push(params);
      return {
        messageId: `wamid.mock_provider_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
        status: 'accepted',
        recipientId: params.to,
      };
    };

    // Mock uploadMedia provider call
    originalUploadMediaProvider = whatsappCloudApiService.uploadMedia;
    (whatsappCloudApiService as any).uploadMedia = async (params: any) => {
      providerUploads.push(params);
      return {
        mediaId: `wamid.media_upload_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
      };
    };

    mongod = await MongoMemoryServer.create({
      instance: { launchTimeout: 60000 },
    });
    await mongoose.connect(mongod.getUri());

    tenantAId = new Types.ObjectId();
    tenantBId = new Types.ObjectId();
    agentAId = new Types.ObjectId();

    await Tenant.create([
      { _id: tenantAId, name: 'Tenant A Corp', slug: 'tenant-a', status: 'ACTIVE' },
      { _id: tenantBId, name: 'Tenant B Corp', slug: 'tenant-b', status: 'ACTIVE' },
    ]);

    waAccountA = await WhatsAppAccount.create({
      tenantId: tenantAId,
      wabaId: 'waba_tenant_a_123',
      name: 'Account A',
      status: 'CONNECTED',
      accessToken: 'EAA_TEST_TOKEN_A_SECURE',
    });

    waNumberA = await WhatsAppNumber.create({
      tenantId: tenantAId,
      whatsappAccountId: waAccountA._id,
      phoneNumberId: 'phone_id_a_111',
      displayPhoneNumber: '+15550001111',
      verifiedName: 'Tenant A Support',
      qualityRating: 'GREEN',
      status: 'CONNECTED',
    });

    contactA = await Contact.create({
      tenantId: tenantAId,
      name: 'Alice Customer',
      phone: '+15550009999',
    });

    convA = await Conversation.create({
      tenantId: tenantAId,
      contactId: contactA._id,
      whatsappNumberId: waNumberA._id,
      status: 'OPEN',
    });

    waAccountB = await WhatsAppAccount.create({
      tenantId: tenantBId,
      wabaId: 'waba_tenant_b_456',
      name: 'Account B',
      status: 'CONNECTED',
      accessToken: 'EAA_TEST_TOKEN_B_SECURE',
    });

    waNumberB = await WhatsAppNumber.create({
      tenantId: tenantBId,
      whatsappAccountId: waAccountB._id,
      phoneNumberId: 'phone_id_b_222',
      displayPhoneNumber: '+15550002222',
      verifiedName: 'Tenant B Support',
      qualityRating: 'GREEN',
      status: 'CONNECTED',
    });

    contactB = await Contact.create({
      tenantId: tenantBId,
      name: 'Bob Beta',
      phone: '+15550008888',
    });

    convB = await Conversation.create({
      tenantId: tenantBId,
      contactId: contactB._id,
      whatsappNumberId: waNumberB._id,
      status: 'OPEN',
    });

    // 1. Plain text template (hello_world)
    textTemplateHelloWorld = await Template.create({
      tenantId: tenantAId,
      name: 'hello_world',
      language: 'en_US',
      category: 'UTILITY',
      status: 'APPROVED',
      components: [
        {
          type: 'BODY',
          text: 'Hello {{1}}, welcome to our service!',
        },
      ],
      defaults: {
        variables: { '1': 'Valued Customer' },
      },
    });

    // 2. Image asset for Tenant A
    const samplePngBuffer = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAA_TEST_TOKEN_REDACTED+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      'base64'
    );
    storedAssetA = await templateMediaStorageService.storeMedia({
      tenantId: tenantAId,
      headerFormat: 'IMAGE',
      originalFilename: 'welcome_banner.png',
      buffer: samplePngBuffer,
      category: 'UTILITY',
    });

    // Image asset for Tenant B (to test cross-tenant isolation)
    storedAssetB = await templateMediaStorageService.storeMedia({
      tenantId: tenantBId,
      headerFormat: 'IMAGE',
      originalFilename: 'beta_banner.png',
      buffer: samplePngBuffer,
      category: 'UTILITY',
    });

    // 3. Image-header template (welcome_message) with default mediaAssetId
    imageTemplateWelcome = await Template.create({
      tenantId: tenantAId,
      name: 'welcome_message',
      language: 'en_US',
      category: 'UTILITY',
      status: 'APPROVED',
      components: [
        {
          type: 'HEADER',
          format: 'IMAGE',
        },
        {
          type: 'BODY',
          text: 'Welcome {{1}}! Here is your card.',
        },
      ],
      defaults: {
        variables: { '1': 'Alice' },
        headerMedia: {
          type: 'IMAGE',
          mediaAssetId: storedAssetA._id.toString(),
          url: `/api/templates/media/${storedAssetA._id}`,
          originalFilename: 'welcome_banner.png',
          detectedMimeType: 'image/png',
          sizeBytes: samplePngBuffer.length,
        },
      },
    });

    // 4. Marketing template with genuine LIMITED_TIME_OFFER
    ltoTemplatePromo = await Template.create({
      tenantId: tenantAId,
      name: 'flash_sale_promo',
      language: 'en_US',
      category: 'MARKETING',
      status: 'APPROVED',
      components: [
        {
          type: 'BODY',
          text: 'Special sale ends soon!',
        },
        {
          type: 'LIMITED_TIME_OFFER',
          limited_time_offer: {
            text: 'Offer expires soon',
          },
        },
      ],
    });
  });

  suite.after(async () => {
    outboundRateLimiterService.assertOutboundRateLimit = originalAssertRateLimit;
    (whatsappCloudApiService as any).sendTemplateMessage = originalSendTemplateProvider;
    (whatsappCloudApiService as any).uploadMedia = originalUploadMediaProvider;

    await mongoose.disconnect();
    if (mongod) await mongod.stop();
  });

  await suite.test('1. hello_world sends cleanly via inboxService even when stale offerHours are passed', async () => {
    providerDispatches.length = 0;

    const res = await inboxService.sendHumanMessage(
      tenantAId.toString(),
      convA._id.toString(),
      agentAId.toString(),
      {
        type: 'TEMPLATE',
        templateId: textTemplateHelloWorld._id.toString(),
        templateName: textTemplateHelloWorld.name,
        language: textTemplateHelloWorld.language,
        parameters: ['Alice'],
        // Stale inputs simulating frontend default or leftover modal state:
        offerHours: 48,
        couponCode: 'STALE_COUPON',
        headerImage: {
          mediaUrl: '/api/templates/media/fakeStaleAssetId',
        },
      }
    );

    assert.equal(res.success, true);
    assert.equal(providerDispatches.length, 1);
    const dispatch = providerDispatches[0];
    assert.equal(dispatch.templateName, 'hello_world');

    // Verify NO limitedTimeOffer was included
    assert.equal(dispatch.limitedTimeOffer, undefined, 'hello_world must NOT have limitedTimeOffer');

    // Verify NO header was included
    assert.equal(dispatch.headerImage, undefined, 'hello_world must NOT have headerImage');
    assert.equal(dispatch.headerVideo, undefined, 'hello_world must NOT have headerVideo');
    assert.equal(dispatch.headerDocument, undefined, 'hello_world must NOT have headerDocument');
  });

  await suite.test('2. welcome_message automatically resolves GridFS asset, uploads to Meta, caches media ID, and dispatches', async () => {
    providerDispatches.length = 0;
    providerUploads.length = 0;

    const res = await inboxService.sendHumanMessage(
      tenantAId.toString(),
      convA._id.toString(),
      agentAId.toString(),
      {
        type: 'TEMPLATE',
        templateId: imageTemplateWelcome._id.toString(),
        templateName: imageTemplateWelcome.name,
        language: imageTemplateWelcome.language,
        parameters: ['Alice'],
        // Modal passes mediaAssetId or relative url:
        headerImage: {
          mediaId: storedAssetA._id.toString(),
          id: storedAssetA._id.toString(),
        },
      }
    );

    assert.equal(res.success, true);
    assert.equal(providerUploads.length, 1, 'Should have uploaded to Meta Cloud API');
    assert.equal(providerDispatches.length, 1, 'Should have dispatched template message');

    const dispatch = providerDispatches[0];
    assert.equal(dispatch.templateName, 'welcome_message');

    // Verify header component uses Meta media ID and NOT a link or internal URL
    assert.ok(dispatch.headerImage, 'Must have headerImage');
    assert.ok(dispatch.headerImage.id, 'Image parameter must specify "id"');
    assert.equal(dispatch.headerImage.link, undefined, 'Must not specify "link"');
    assert.ok(dispatch.headerImage.id.startsWith('wamid.media_upload_'), 'Must be provider media ID');

    // Verify cached on TemplateMediaAsset
    const updatedAsset = await TemplateMediaAsset.findById(storedAssetA._id);
    assert.ok(updatedAsset?.whatsappMediaId);
    assert.equal(updatedAsset.whatsappMediaId, dispatch.headerImage.id);
    assert.equal(updatedAsset.whatsappMediaPhoneNumberId, waNumberA.phoneNumberId);
    assert.ok(updatedAsset.whatsappMediaExpiresAt && updatedAsset.whatsappMediaExpiresAt.getTime() > Date.now());
  });

  await suite.test('3. Subsequent send of welcome_message reuses cached whatsappMediaId without re-uploading', async () => {
    providerDispatches.length = 0;
    providerUploads.length = 0;

    const res = await inboxService.sendHumanMessage(
      tenantAId.toString(),
      convA._id.toString(),
      agentAId.toString(),
      {
        type: 'TEMPLATE',
        templateId: imageTemplateWelcome._id.toString(),
        templateName: imageTemplateWelcome.name,
        language: imageTemplateWelcome.language,
        parameters: ['Alice'],
        headerImage: {
          mediaId: storedAssetA._id.toString(),
        },
      }
    );

    assert.equal(res.success, true);
    assert.equal(providerUploads.length, 0, 'Must NOT re-upload when cached media ID is valid');
    assert.equal(providerDispatches.length, 1);

    const dispatch = providerDispatches[0];
    const asset = await TemplateMediaAsset.findById(storedAssetA._id);
    assert.equal(dispatch.headerImage?.id, asset?.whatsappMediaId);
  });

  await suite.test('4. welcome_message with external HTTPS link sends with { link: url }', async () => {
    providerDispatches.length = 0;
    providerUploads.length = 0;

    const res = await inboxService.sendHumanMessage(
      tenantAId.toString(),
      convA._id.toString(),
      agentAId.toString(),
      {
        type: 'TEMPLATE',
        templateId: imageTemplateWelcome._id.toString(),
        templateName: imageTemplateWelcome.name,
        language: imageTemplateWelcome.language,
        parameters: ['Alice'],
        headerImage: {
          mediaUrl: 'https://images.example.com/banner.jpg',
        },
      }
    );

    assert.equal(res.success, true);
    assert.equal(providerUploads.length, 0, 'External URL should not trigger upload');
    assert.equal(providerDispatches.length, 1);

    const dispatch = providerDispatches[0];
    assert.equal(dispatch.headerImage?.link, 'https://images.example.com/banner.jpg');
    assert.equal(dispatch.headerImage?.id, undefined);
  });

  await suite.test('5. Cross-tenant media asset reference is strictly rejected', async () => {
    await assert.rejects(
      async () => {
        await inboxService.sendHumanMessage(
          tenantAId.toString(),
          convA._id.toString(),
          agentAId.toString(),
          {
            type: 'TEMPLATE',
            templateId: imageTemplateWelcome._id.toString(),
            templateName: imageTemplateWelcome.name,
            language: imageTemplateWelcome.language,
            parameters: ['Alice'],
            headerImage: {
              mediaId: storedAssetB._id.toString(), // Belongs to Tenant B!
            },
          }
        );
      },
      /Media does not belong to the authenticated tenant/
    );
  });

  await suite.test('6. Template with genuine LIMITED_TIME_OFFER sends successfully with valid expiration', async () => {
    providerDispatches.length = 0;

    const futureExp = Date.now() + 48 * 3600 * 1000;
    const res = await inboxService.sendHumanMessage(
      tenantAId.toString(),
      convA._id.toString(),
      agentAId.toString(),
      {
        type: 'TEMPLATE',
        templateId: ltoTemplatePromo._id.toString(),
        templateName: ltoTemplatePromo.name,
        language: ltoTemplatePromo.language,
        offerHours: 48,
        limitedTimeOffer: {
          expirationTimeMs: futureExp,
        },
      }
    );

    assert.equal(res.success, true);
    assert.equal(providerDispatches.length, 1);

    const dispatch = providerDispatches[0];
    assert.ok(dispatch.limitedTimeOffer, 'Must have limitedTimeOffer');
    assert.equal(dispatch.limitedTimeOffer.expirationTimeMs, futureExp);
  });
});
