import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose, { Types } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

import {
  Tenant,
  User,
  Contact,
  Conversation,
  Message,
  WhatsAppNumber,
  WhatsAppAccount,
  Template,
  InteractiveExperience,
} from '../src/models';

import { whatsappOutboundService } from '../src/services/outbound/whatsappOutbound.service';
import { whatsappCloudApiService, WhatsAppCloudApiError } from '../src/services/whatsapp/whatsappCloudApi.service';
import { interactiveExperienceService } from '../src/services/interactive/interactiveExperience.service';
import { outboundRateLimiterService } from '../src/services/limiter/outboundRateLimiter.service';
import { outboundIdempotencyService } from '../src/services/outbound/outboundIdempotency.service';

/**
 * ============================================================================
 * PHASE 1: IMAGE-HEADER WHATSAPP TEMPLATES TEST SUITE
 * ============================================================================
 * Verifies:
 * 1. An approved image-header template produces the correct provider payload
 * 2. Missing or invalid media is rejected before dispatch
 * 3. Unapproved templates cannot be sent (PENDING, REJECTED, PAUSED)
 * 4. Cross-tenant template or media references are strictly rejected
 * 5. Missing tenant credentials fail closed safely
 * 6. Existing text-template sending still works seamlessly
 * 7. Idempotency and uncertain-outcome protections remain intact
 * 8. Interactive journey button reply dispatches approved image-header template
 * ============================================================================
 */
test('▶ Phase 1: Image-Header WhatsApp Templates Suite', async (suite) => {
  let mongod: MongoMemoryServer;
  let originalAssertRateLimit: any;
  let originalSendTemplateProvider: any;

  let tenantAId: Types.ObjectId;
  let tenantBId: Types.ObjectId;

  let waAccountA: any;
  let waAccountB: any;
  let waNumberA: any;
  let waNumberB: any;

  let contactA: any;
  let contactB: any;
  let convA: any;
  let convB: any;

  let approvedImageTemplateA: any;
  let approvedTextTemplateA: any;
  let pendingTemplateA: any;
  let rejectedTemplateA: any;
  let pausedTemplateA: any;
  let approvedTemplateB: any;

  const providerDispatches: any[] = [];

  suite.before(async () => {
    process.env.NODE_ENV = 'test';
    process.env.WHATSAPP_MOCK_OUTBOUND = 'true';

    // Disable rate limiter to keep tests fast and deterministic in-memory
    originalAssertRateLimit = outboundRateLimiterService.assertOutboundRateLimit;
    outboundRateLimiterService.assertOutboundRateLimit = async () => {};

    // Capture provider calls
    originalSendTemplateProvider = whatsappCloudApiService.sendTemplateMessage;
    (whatsappCloudApiService as any).sendTemplateMessage = async (params: any) => {
      providerDispatches.push(params);
      return {
        messageId: `wamid.mock_provider_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
        status: 'accepted',
        recipientId: params.to,
      };
    };

    mongod = await MongoMemoryServer.create({
      instance: { launchTimeout: 60000 },
    });
    await mongoose.connect(mongod.getUri());

    tenantAId = new Types.ObjectId();
    tenantBId = new Types.ObjectId();

    await Tenant.create([
      { _id: tenantAId, name: 'Tenant Alpha Market', slug: 'alpha-market', status: 'ACTIVE' },
      { _id: tenantBId, name: 'Tenant Beta Store', slug: 'beta-store', status: 'ACTIVE' },
    ]);

    waAccountA = await WhatsAppAccount.create({
      tenantId: tenantAId,
      wabaId: `waba_a_${Date.now()}`,
      status: 'CONNECTED',
      accessToken: 'encrypted_mock_access_token_alpha',
    });

    waAccountB = await WhatsAppAccount.create({
      tenantId: tenantBId,
      wabaId: `waba_b_${Date.now()}`,
      status: 'CONNECTED',
      accessToken: 'encrypted_mock_access_token_beta',
    });

    waNumberA = await WhatsAppNumber.create({
      tenantId: tenantAId,
      whatsappAccountId: waAccountA._id,
      phoneNumberId: `pn_a_${Date.now()}`,
      displayPhoneNumber: '+15551234567',
      verifiedName: 'Alpha Fresh Market',
      qualityRating: 'GREEN',
      codeVerificationStatus: 'VERIFIED',
    });

    waNumberB = await WhatsAppNumber.create({
      tenantId: tenantBId,
      whatsappAccountId: waAccountB._id,
      phoneNumberId: `pn_b_${Date.now()}`,
      displayPhoneNumber: '+15557654321',
      verifiedName: 'Beta Store',
      qualityRating: 'GREEN',
      codeVerificationStatus: 'VERIFIED',
    });

    contactA = await Contact.create({
      tenantId: tenantAId,
      phone: '15559876543',
      name: 'Alice Customer',
      optedOut: false,
    });

    contactB = await Contact.create({
      tenantId: tenantBId,
      phone: '15554567890',
      name: 'Bob Customer',
      optedOut: false,
    });

    convA = await Conversation.create({
      tenantId: tenantAId,
      contactId: contactA._id,
      whatsappNumberId: waNumberA._id,
      status: 'OPEN',
      assignmentStatus: 'UNASSIGNED',
      unreadCount: 0,
      isMarkedUnread: false,
    });

    convB = await Conversation.create({
      tenantId: tenantBId,
      contactId: contactB._id,
      whatsappNumberId: waNumberB._id,
      status: 'OPEN',
      assignmentStatus: 'UNASSIGNED',
      unreadCount: 0,
      isMarkedUnread: false,
    });

    // Approved Template with IMAGE header and 1 body variable
    approvedImageTemplateA = await Template.create({
      tenantId: tenantAId,
      name: 'seasonal_produce_special',
      language: 'en_US',
      category: 'MARKETING',
      status: 'APPROVED',
      variableCount: 1,
      components: [
        { type: 'HEADER', format: 'IMAGE' },
        { type: 'BODY', text: 'Hello {{1}}, check out this week fresh seasonal produce specials!' },
        { type: 'FOOTER', text: 'Reply STOP to opt out' },
      ],
    });

    // Approved Template with TEXT header and 1 body variable
    approvedTextTemplateA = await Template.create({
      tenantId: tenantAId,
      name: 'order_receipt_notice',
      language: 'en_US',
      category: 'UTILITY',
      status: 'APPROVED',
      variableCount: 1,
      components: [
        { type: 'HEADER', format: 'TEXT', text: 'Order Confirmation' },
        { type: 'BODY', text: 'Your order {{1}} is confirmed.' },
      ],
    });

    // Pending Template
    pendingTemplateA = await Template.create({
      tenantId: tenantAId,
      name: 'pending_deal_review',
      language: 'en_US',
      category: 'MARKETING',
      status: 'PENDING',
      variableCount: 0,
      components: [
        { type: 'HEADER', format: 'IMAGE' },
        { type: 'BODY', text: 'Pending review deal' },
      ],
    });

    // Rejected Template
    rejectedTemplateA = await Template.create({
      tenantId: tenantAId,
      name: 'rejected_deal_policy',
      language: 'en_US',
      category: 'MARKETING',
      status: 'REJECTED',
      variableCount: 0,
      components: [
        { type: 'HEADER', format: 'IMAGE' },
        { type: 'BODY', text: 'Rejected deal' },
      ],
    });

    // Paused Template
    pausedTemplateA = await Template.create({
      tenantId: tenantAId,
      name: 'paused_deal_low_quality',
      language: 'en_US',
      category: 'MARKETING',
      status: 'PAUSED',
      variableCount: 0,
      components: [
        { type: 'HEADER', format: 'IMAGE' },
        { type: 'BODY', text: 'Paused deal' },
      ],
    });

    // Approved Template belonging to Tenant B
    approvedTemplateB = await Template.create({
      tenantId: tenantBId,
      name: 'tenant_b_exclusive_deal',
      language: 'en_US',
      category: 'MARKETING',
      status: 'APPROVED',
      variableCount: 0,
      components: [
        { type: 'HEADER', format: 'IMAGE' },
        { type: 'BODY', text: 'Tenant B exclusive deal' },
      ],
    });

    // Authoritative uploaded media record for Tenant A and waNumberA
    await Message.create({
      tenantId: tenantAId,
      conversationId: convA._id,
      contactId: contactA._id,
      whatsappNumberId: waNumberA._id,
      direction: 'OUTBOUND',
      type: 'IMAGE',
      content: {
        media: {
          mediaId: 'meta_media_upload_id_778899',
          uploadedAt: new Date(),
          uploadProvenance: 'OXIRIO_OUTBOUND_UPLOAD',
        },
      },
      provider: { messageId: `wamid.upload_seed_${Date.now()}` },
      createdAt: new Date(),
    });
  });

  suite.beforeEach(() => {
    providerDispatches.length = 0;
  });

  suite.after(async () => {
    if (originalAssertRateLimit) {
      outboundRateLimiterService.assertOutboundRateLimit = originalAssertRateLimit;
    }
    if (originalSendTemplateProvider) {
      whatsappCloudApiService.sendTemplateMessage = originalSendTemplateProvider;
    }
    await mongoose.disconnect();
    if (mongod) {
      await mongod.stop();
    }
  });

  // --------------------------------------------------------------------------
  // TEST 1: Approved image-header template produces the correct provider payload
  // --------------------------------------------------------------------------
  await suite.test('1. Approved image-header template produces the correct provider payload', async () => {
    // 1a. Test sending with an external image URL (link)
    const resultUrl = await whatsappOutboundService.sendTemplateMessage({
      tenantId: tenantAId,
      whatsappNumberId: waNumberA._id,
      to: contactA.phone,
      templateId: approvedImageTemplateA._id,
      parameters: ['Alice'],
      headerImage: {
        mediaUrl: 'https://cdn.example.com/jaspers/fresh_apples.jpg',
      },
    });

    assert.strictEqual(resultUrl.success, true);
    assert.strictEqual(providerDispatches.length, 1);
    const sentParams = providerDispatches[0];
    assert.strictEqual(sentParams.templateName, 'seasonal_produce_special');
    assert.strictEqual(sentParams.languageCode, 'en_US');
    assert.deepStrictEqual(sentParams.parameters, ['Alice']);
    assert.deepStrictEqual(sentParams.headerImage, {
      link: 'https://cdn.example.com/jaspers/fresh_apples.jpg',
    });

    // Verify persisted message in MongoDB
    const savedMsg = await Message.findById(resultUrl.internalMessageId);
    assert.ok(savedMsg);
    assert.strictEqual(savedMsg.type, 'TEMPLATE');
    assert.strictEqual(savedMsg.content?.template?.name, 'seasonal_produce_special');
    assert.deepStrictEqual(savedMsg.content?.template?.headerImage, {
      link: 'https://cdn.example.com/jaspers/fresh_apples.jpg',
    });
    assert.match(savedMsg.content?.text, /Hello Alice/);

    // 1b. Test sending with an uploaded Meta media ID (id)
    providerDispatches.length = 0;
    const resultId = await whatsappOutboundService.sendTemplateMessage({
      tenantId: tenantAId,
      whatsappNumberId: waNumberA._id,
      to: contactA.phone,
      templateId: approvedImageTemplateA._id,
      parameters: ['Alice'],
      headerImage: {
        mediaId: 'meta_media_upload_id_778899',
      },
    });

    assert.strictEqual(resultId.success, true);
    assert.strictEqual(providerDispatches.length, 1);
    const sentParamsId = providerDispatches[0];
    assert.deepStrictEqual(sentParamsId.headerImage, {
      id: 'meta_media_upload_id_778899',
    });
  });

  // --------------------------------------------------------------------------
  // TEST 2: Missing or invalid media is rejected before dispatch
  // --------------------------------------------------------------------------
  await suite.test('2. Missing or invalid media is rejected before dispatch', async () => {
    // 2a. Missing headerImage entirely on image-header template
    await assert.rejects(
      async () => {
        await whatsappOutboundService.sendTemplateMessage({
          tenantId: tenantAId,
          whatsappNumberId: waNumberA._id,
          to: contactA.phone,
          templateId: approvedImageTemplateA._id,
          parameters: ['Alice'],
          // Missing headerImage
        });
      },
      /requires an image header, but no image was provided/
    );
    assert.strictEqual(providerDispatches.length, 0);

    // 2b. Empty headerImage object without mediaUrl or mediaId
    await assert.rejects(
      async () => {
        await whatsappOutboundService.sendTemplateMessage({
          tenantId: tenantAId,
          whatsappNumberId: waNumberA._id,
          to: contactA.phone,
          templateId: approvedImageTemplateA._id,
          parameters: ['Alice'],
          headerImage: {},
        });
      },
      /requires an image header with either mediaUrl or mediaId/
    );
    assert.strictEqual(providerDispatches.length, 0);

    // 2b2. Unknown media ID without authoritative local upload record is rejected before dispatch
    await assert.rejects(
      async () => {
        await whatsappOutboundService.sendTemplateMessage({
          tenantId: tenantAId,
          whatsappNumberId: waNumberA._id,
          to: contactA.phone,
          templateId: approvedImageTemplateA._id,
          parameters: ['Alice'],
          headerImage: { mediaId: 'unverified_unknown_media_id_888' },
        });
      },
      /validity or ownership could not be established/
    );
    assert.strictEqual(providerDispatches.length, 0);

    // 2c. Invalid URL format
    await assert.rejects(
      async () => {
        await whatsappOutboundService.sendTemplateMessage({
          tenantId: tenantAId,
          whatsappNumberId: waNumberA._id,
          to: contactA.phone,
          templateId: approvedImageTemplateA._id,
          parameters: ['Alice'],
          headerImage: {
            mediaUrl: 'not_a_valid_url_at_all',
          },
        });
      },
      /Invalid image header URL format/
    );
    assert.strictEqual(providerDispatches.length, 0);

    // 2d. Unsupported protocol (e.g. ftp or javascript:)
    await assert.rejects(
      async () => {
        await whatsappOutboundService.sendTemplateMessage({
          tenantId: tenantAId,
          whatsappNumberId: waNumberA._id,
          to: contactA.phone,
          templateId: approvedImageTemplateA._id,
          parameters: ['Alice'],
          headerImage: {
            mediaUrl: 'ftp://files.example.com/image.jpg',
          },
        });
      },
      /protocol "ftp:" is not supported/
    );
    assert.strictEqual(providerDispatches.length, 0);

    // 2e. Prohibited executable file extension in mediaUrl
    await assert.rejects(
      async () => {
        await whatsappOutboundService.sendTemplateMessage({
          tenantId: tenantAId,
          whatsappNumberId: waNumberA._id,
          to: contactA.phone,
          templateId: approvedImageTemplateA._id,
          parameters: ['Alice'],
          headerImage: {
            mediaUrl: 'https://cdn.example.com/payload.exe',
          },
        });
      },
      /references a disallowed file extension/
    );
    assert.strictEqual(providerDispatches.length, 0);

    // 2f. Text template passed an image header
    await assert.rejects(
      async () => {
        await whatsappOutboundService.sendTemplateMessage({
          tenantId: tenantAId,
          whatsappNumberId: waNumberA._id,
          to: contactA.phone,
          templateId: approvedTextTemplateA._id,
          parameters: ['12345'],
          headerImage: {
            mediaUrl: 'https://cdn.example.com/receipt.jpg',
          },
        });
      },
      /does not support an image header/
    );
    assert.strictEqual(providerDispatches.length, 0);

    // 2g. Video-header template rejected
    const videoTemplate = await Template.create({
      tenantId: tenantAId,
      name: 'unsupported_video_header',
      language: 'en_US',
      category: 'MARKETING',
      status: 'APPROVED',
      variableCount: 0,
      components: [
        { type: 'HEADER', format: 'VIDEO' },
        { type: 'BODY', text: 'Watch video' },
      ],
    });

    await assert.rejects(
      async () => {
        await whatsappOutboundService.sendTemplateMessage({
          tenantId: tenantAId,
          whatsappNumberId: waNumberA._id,
          to: contactA.phone,
          templateId: videoTemplate._id,
        });
      },
      /Video-header templates are not supported/
    );
    assert.strictEqual(providerDispatches.length, 0);

    // 2h. Document-header template rejected
    const docTemplate = await Template.create({
      tenantId: tenantAId,
      name: 'unsupported_document_header',
      language: 'en_US',
      category: 'UTILITY',
      status: 'APPROVED',
      variableCount: 0,
      components: [
        { type: 'HEADER', format: 'DOCUMENT' },
        { type: 'BODY', text: 'Read document' },
      ],
    });

    await assert.rejects(
      async () => {
        await whatsappOutboundService.sendTemplateMessage({
          tenantId: tenantAId,
          whatsappNumberId: waNumberA._id,
          to: contactA.phone,
          templateId: docTemplate._id,
        });
      },
      /Document-header templates are not supported/
    );
    assert.strictEqual(providerDispatches.length, 0);

    // 2i. Carousel template rejected
    const carouselTemplateId = new Types.ObjectId();
    await Template.collection.insertOne({
      _id: carouselTemplateId,
      tenantId: tenantAId,
      name: 'unsupported_carousel_template',
      language: 'en_US',
      category: 'MARKETING',
      status: 'APPROVED',
      variableCount: 0,
      components: [{ type: 'CAROUSEL', text: 'Cards' }] as any,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    await assert.rejects(
      async () => {
        await whatsappOutboundService.sendTemplateMessage({
          tenantId: tenantAId,
          whatsappNumberId: waNumberA._id,
          to: contactA.phone,
          templateId: carouselTemplateId,
        });
      },
      /Carousel template.*(must contain between 2 and 10 cards|which is not supported)/
    );
    assert.strictEqual(providerDispatches.length, 0);

    await Template.deleteMany({ _id: { $in: [videoTemplate._id, docTemplate._id, carouselTemplateId] } });
  });

  // --------------------------------------------------------------------------
  // TEST 3: Unapproved templates cannot be sent
  // --------------------------------------------------------------------------
  await suite.test('3. Unapproved templates cannot be sent (PENDING, REJECTED, PAUSED)', async () => {
    // 3a. PENDING
    await assert.rejects(
      async () => {
        await whatsappOutboundService.sendTemplateMessage({
          tenantId: tenantAId,
          whatsappNumberId: waNumberA._id,
          to: contactA.phone,
          templateId: pendingTemplateA._id,
          headerImage: { mediaUrl: 'https://cdn.example.com/img.jpg' },
        });
      },
      /is not APPROVED by Meta \(current status: PENDING\)/
    );

    // 3b. REJECTED
    await assert.rejects(
      async () => {
        await whatsappOutboundService.sendTemplateMessage({
          tenantId: tenantAId,
          whatsappNumberId: waNumberA._id,
          to: contactA.phone,
          templateId: rejectedTemplateA._id,
          headerImage: { mediaUrl: 'https://cdn.example.com/img.jpg' },
        });
      },
      /is not APPROVED by Meta \(current status: REJECTED\)/
    );

    // 3c. PAUSED
    await assert.rejects(
      async () => {
        await whatsappOutboundService.sendTemplateMessage({
          tenantId: tenantAId,
          whatsappNumberId: waNumberA._id,
          to: contactA.phone,
          templateId: pausedTemplateA._id,
          headerImage: { mediaUrl: 'https://cdn.example.com/img.jpg' },
        });
      },
      /is not APPROVED by Meta \(current status: PAUSED\)/
    );

    assert.strictEqual(providerDispatches.length, 0);
  });

  // --------------------------------------------------------------------------
  // TEST 4: Cross-tenant template or media references are rejected
  // --------------------------------------------------------------------------
  await suite.test('4. Cross-tenant template or media references are rejected', async () => {
    // 4a. Tenant A cannot use Tenant B's template ID
    await assert.rejects(
      async () => {
        await whatsappOutboundService.sendTemplateMessage({
          tenantId: tenantAId,
          whatsappNumberId: waNumberA._id,
          to: contactA.phone,
          templateId: approvedTemplateB._id,
          headerImage: { mediaUrl: 'https://cdn.example.com/img.jpg' },
        });
      },
      /Template not found for tenant/
    );

    // 4b. Tenant A cannot use Tenant B's WhatsAppNumber
    await assert.rejects(
      async () => {
        await whatsappOutboundService.sendTemplateMessage({
          tenantId: tenantAId,
          whatsappNumberId: waNumberB._id,
          to: contactA.phone,
          templateId: approvedImageTemplateA._id,
          parameters: ['Alice'],
          headerImage: { mediaUrl: 'https://cdn.example.com/img.jpg' },
        });
      },
      /WhatsAppNumber .* not found for tenant/
    );

    // 4c. Tenant A cannot use a media ID belonging to Tenant B's message store
    const tenantBMediaId = `tenant_b_media_${Date.now()}`;
    await Message.create({
      tenantId: tenantBId,
      conversationId: convB._id,
      contactId: contactB._id,
      whatsappNumberId: waNumberB._id,
      direction: 'OUTBOUND',
      type: 'IMAGE',
      content: {
        media: {
          mediaId: tenantBMediaId,
          uploadedAt: new Date(),
          uploadProvenance: 'OXIRIO_OUTBOUND_UPLOAD',
        },
      },
      provider: { messageId: `wamid.b_${Date.now()}` },
    });

    await assert.rejects(
      async () => {
        await whatsappOutboundService.sendTemplateMessage({
          tenantId: tenantAId,
          whatsappNumberId: waNumberA._id,
          to: contactA.phone,
          templateId: approvedImageTemplateA._id,
          parameters: ['Alice'],
          headerImage: {
            mediaId: tenantBMediaId,
          },
        });
      },
      /Media does not belong to the authenticated tenant/
    );

    assert.strictEqual(providerDispatches.length, 0);
  });

  // --------------------------------------------------------------------------
  // TEST 5: Missing tenant credentials fail closed
  // --------------------------------------------------------------------------
  await suite.test('5. Missing tenant credentials fail closed', async () => {
    // Create an unconfigured account without access token
    const unconfiguredAccount = await WhatsAppAccount.create({
      tenantId: tenantAId,
      wabaId: `waba_unconf_${Date.now()}`,
      status: 'DISCONNECTED',
      health: {
        reconnectionRequired: true,
        reconnectionReason: 'Token revoked by provider',
      },
    });

    const unconfiguredNumber = await WhatsAppNumber.create({
      tenantId: tenantAId,
      whatsappAccountId: unconfiguredAccount._id,
      phoneNumberId: `pn_unconf_${Date.now()}`,
      displayPhoneNumber: '+15559990000',
    });

    await assert.rejects(
      async () => {
        await whatsappOutboundService.sendTemplateMessage({
          tenantId: tenantAId,
          whatsappNumberId: unconfiguredNumber._id,
          to: contactA.phone,
          templateId: approvedImageTemplateA._id,
          parameters: ['Alice'],
          headerImage: { mediaUrl: 'https://cdn.example.com/img.jpg' },
        });
      },
      /WhatsApp account requires reconnection: Token revoked by provider/
    );

    assert.strictEqual(providerDispatches.length, 0);

    await WhatsAppNumber.deleteOne({ _id: unconfiguredNumber._id });
    await WhatsAppAccount.deleteOne({ _id: unconfiguredAccount._id });
  });

  // --------------------------------------------------------------------------
  // TEST 6: Existing text-template sending still works
  // --------------------------------------------------------------------------
  await suite.test('6. Existing text-template sending still works', async () => {
    const result = await whatsappOutboundService.sendTemplateMessage({
      tenantId: tenantAId,
      whatsappNumberId: waNumberA._id,
      to: contactA.phone,
      templateId: approvedTextTemplateA._id,
      parameters: ['ORDER-9988'],
    });

    assert.strictEqual(result.success, true);
    assert.strictEqual(providerDispatches.length, 1);
    assert.strictEqual(providerDispatches[0].templateName, 'order_receipt_notice');
    assert.deepStrictEqual(providerDispatches[0].parameters, ['ORDER-9988']);
    assert.strictEqual(providerDispatches[0].headerImage, undefined);

    const savedMsg = await Message.findById(result.internalMessageId);
    assert.ok(savedMsg);
    assert.strictEqual(savedMsg.type, 'TEMPLATE');
    assert.strictEqual(savedMsg.content?.template?.headerImage, undefined);
    assert.match(savedMsg.content?.text, /Your order ORDER-9988 is confirmed/);
  });

  // --------------------------------------------------------------------------
  // TEST 7: Idempotency and uncertain-outcome protections remain intact
  // --------------------------------------------------------------------------
  await suite.test('7. Idempotency and uncertain-outcome protections remain intact', async () => {
    const idempotencyKey = `idemp_img_tpl_${Date.now()}`;

    // 7a. First send succeeds
    const res1 = await whatsappOutboundService.sendTemplateMessage({
      tenantId: tenantAId,
      whatsappNumberId: waNumberA._id,
      to: contactA.phone,
      templateId: approvedImageTemplateA._id,
      parameters: ['Alice'],
      headerImage: { mediaUrl: 'https://cdn.example.com/apples.jpg' },
      idempotencyKey,
    });

    assert.strictEqual(res1.success, true);
    assert.strictEqual(providerDispatches.length, 1);

    // 7b. Replay with identical payload returns cached result without re-dispatch
    const res2 = await whatsappOutboundService.sendTemplateMessage({
      tenantId: tenantAId,
      whatsappNumberId: waNumberA._id,
      to: contactA.phone,
      templateId: approvedImageTemplateA._id,
      parameters: ['Alice'],
      headerImage: { mediaUrl: 'https://cdn.example.com/apples.jpg' },
      idempotencyKey,
    });

    assert.strictEqual(res2.success, true);
    assert.strictEqual(res2.messageId, res1.messageId);
    assert.strictEqual(providerDispatches.length, 1); // Not called again!

    // 7c. Reusing idempotencyKey with different mediaUrl returns HTTP 409 conflict
    await assert.rejects(
      async () => {
        await whatsappOutboundService.sendTemplateMessage({
          tenantId: tenantAId,
          whatsappNumberId: waNumberA._id,
          to: contactA.phone,
          templateId: approvedImageTemplateA._id,
          parameters: ['Alice'],
          headerImage: { mediaUrl: 'https://cdn.example.com/oranges_different.jpg' },
          idempotencyKey,
        });
      },
      (err: any) => err.statusCode === 409 && err.code === 'IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD'
    );

    // 7d. Uncertain outcome blocks automatic resend
    const uncertainKey = `idemp_uncertain_${Date.now()}`;
    const claim = await outboundIdempotencyService.acquireClaim({
      tenantId: tenantAId,
      idempotencyKey: uncertainKey,
      conversationId: convA._id,
      requestFingerprint: outboundIdempotencyService.computeRequestFingerprint({
        tenantId: tenantAId,
        conversationId: convA._id,
        type: 'TEMPLATE',
        templateName: approvedImageTemplateA.name,
        language: approvedImageTemplateA.language,
        parameters: ['Alice'],
        headerImage: { link: 'https://cdn.example.com/apples.jpg' },
      }),
    });

    if (claim.status === 'CLAIMED') {
      await outboundIdempotencyService.markUncertain({
        tenantId: tenantAId,
        idempotencyKey: uncertainKey,
        claimId: claim.claimId,
        error: 'Socket timeout during Graph API dispatch',
      });
    }

    await assert.rejects(
      async () => {
        await whatsappOutboundService.sendTemplateMessage({
          tenantId: tenantAId,
          whatsappNumberId: waNumberA._id,
          to: contactA.phone,
          templateId: approvedImageTemplateA._id,
          parameters: ['Alice'],
          headerImage: { mediaUrl: 'https://cdn.example.com/apples.jpg' },
          idempotencyKey: uncertainKey,
        });
      },
      (err: any) => err.statusCode === 409 && err.code === 'OUTBOUND_DISPATCH_UNCERTAIN'
    );
  });

  // --------------------------------------------------------------------------
  // TEST 8: Interactive journey button reply dispatches approved image-header template
  // --------------------------------------------------------------------------
  await suite.test('8. Interactive journey button reply dispatches approved image-header template', async () => {
    // 8a. Create experience with an image-header template action
    const experience = await interactiveExperienceService.createExperience(tenantAId, {
      name: "Jasper's Market Catalog Journey",
      triggerKeywords: ['specials', 'produce'],
      welcomeMessage: {
        bodyText: "Welcome to Jasper's Market! Check out our seasonal produce specials.",
        buttons: [{ id: 'view_specials', title: 'View Specials' }],
      },
      buttonActions: [
        {
          buttonId: 'view_specials',
          actionType: 'TEMPLATE',
          templateId: approvedImageTemplateA._id,
          templateParameters: ['Alice'],
          templateHeaderImage: {
            mediaUrl: 'https://cdn.example.com/jaspers/specials_hero.jpg',
          },
        },
      ],
    });

    assert.ok(experience);

    // 8b. Simulate inbound interactive button reply
    const inboundMessageDoc: any = {
      _id: new Types.ObjectId(),
      tenantId: tenantAId,
      direction: 'INBOUND',
      type: 'INTERACTIVE',
      content: {
        text: 'View Specials',
        interactive: {
          type: 'button_reply',
          buttonReply: { id: 'view_specials', title: 'View Specials' },
        },
      },
    };

    const rawMessage = {
      type: 'interactive',
      interactive: {
        type: 'button_reply',
        button_reply: { id: 'view_specials', title: 'View Specials' },
      },
    };

    providerDispatches.length = 0;
    const processResult = await interactiveExperienceService.processInboundExperience({
      tenantId: tenantAId,
      contact: contactA,
      conversation: convA,
      messageDoc: inboundMessageDoc,
      whatsappNumberId: waNumberA._id,
      rawMessage,
    });

    assert.strictEqual(processResult.triggered, true);
    assert.strictEqual(processResult.buttonId, 'view_specials');
    assert.strictEqual(processResult.actionExecuted, 'TEMPLATE');

    assert.strictEqual(providerDispatches.length, 1);
    const sent = providerDispatches[0];
    assert.strictEqual(sent.templateName, 'seasonal_produce_special');
    assert.deepStrictEqual(sent.parameters, ['Alice']);
    assert.deepStrictEqual(sent.headerImage, {
      link: 'https://cdn.example.com/jaspers/specials_hero.jpg',
    });

    // 8c. Experience creation without templateHeaderImage for image-header template is rejected
    await assert.rejects(
      async () => {
        await interactiveExperienceService.createExperience(tenantAId, {
          name: 'Invalid Image Template Journey',
          welcomeMessage: {
            bodyText: 'Welcome',
            buttons: [{ id: 'btn_deal', title: 'Deal' }],
          },
          buttonActions: [
            {
              buttonId: 'btn_deal',
              actionType: 'TEMPLATE',
              templateId: approvedImageTemplateA._id,
              templateParameters: ['Alice'],
              // Missing templateHeaderImage!
            },
          ],
        });
      },
      /IMAGE header component, which requires media asset parameters/
    );

    // Clean up experience
    await InteractiveExperience.deleteOne({ _id: experience._id });
  });
});
