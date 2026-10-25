import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose, { Types } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

import {
  Tenant,
  Contact,
  Conversation,
  Message,
  WhatsAppNumber,
  WhatsAppAccount,
  Template,
  InteractiveExperience,
} from '../src/models';

import { whatsappOutboundService } from '../src/services/outbound/whatsappOutbound.service';
import { whatsappCloudApiService } from '../src/services/whatsapp/whatsappCloudApi.service';
import { interactiveExperienceService } from '../src/services/interactive/interactiveExperience.service';
import { outboundRateLimiterService } from '../src/services/limiter/outboundRateLimiter.service';
import { outboundIdempotencyService } from '../src/services/outbound/outboundIdempotency.service';

/**
 * ============================================================================
 * PHASE 2: WHATSAPP CAROUSEL TEMPLATES WITH IMAGE CARDS TEST SUITE
 * ============================================================================
 * Verifies:
 * 1. Approved carousel template produces correct provider payload and preserves card order
 * 2. Card limits (2-10 cards) are strictly enforced
 * 3. Missing or invalid images on any card are rejected before dispatch
 * 4. Unsupported card headers (e.g. VIDEO) are rejected
 * 5. Cross-tenant template or media references are rejected
 * 6. Unapproved carousel templates (PENDING, REJECTED) cannot be sent
 * 7. Missing tenant credentials fail closed
 * 8. Idempotency and uncertain-outcome handling remain intact for carousels
 * 9. Existing text and Phase 1 image-header template sending remain compatible
 * 10. Interactive journey button reply dispatches approved carousel template
 * ============================================================================
 */
test('▶ Phase 2: WhatsApp Carousel Templates Suite', async (suite) => {
  let mongod: MongoMemoryServer;
  let originalAssertRateLimit: any;
  let originalSendTemplateProvider: any;

  let tenantAId: Types.ObjectId;
  let tenantBId: Types.ObjectId;

  let waAccountA: any;
  let waAccountB: any;
  let waNumberA: any;
  let waNumberA2: any;
  let waNumberB: any;

  let contactA: any;
  let contactB: any;
  let convA: any;
  let convB: any;

  let approvedCarouselTemplateA: any;
  let approvedSingleImageTemplateA: any;
  let approvedTextTemplateA: any;
  let pendingCarouselTemplateA: any;
  let rejectedCarouselTemplateA: any;
  let utilityCarouselTemplateA: any;
  let inconsistentCardsCarouselTemplateA: any;
  let unsupportedButtonCarouselTemplateA: any;
  let videoCarouselTemplateA: any;
  let underflowCarouselTemplateA: any;
  let overflowCarouselTemplateA: any;
  let approvedCarouselTemplateB: any;

  let validMediaIdA: string;
  let tenantAWrongNumberMediaId: string;
  let expiredMediaIdWithExpiresAt: string;
  let expiredMediaIdWithTtl: string;

  const providerDispatches: any[] = [];

  suite.before(async () => {
    process.env.NODE_ENV = 'test';
    process.env.WHATSAPP_MOCK_OUTBOUND = 'true';

    originalAssertRateLimit = outboundRateLimiterService.assertOutboundRateLimit;
    outboundRateLimiterService.assertOutboundRateLimit = async () => {};

    originalSendTemplateProvider = whatsappCloudApiService.sendTemplateMessage;
    (whatsappCloudApiService as any).sendTemplateMessage = async (params: any) => {
      providerDispatches.push(params);
      return {
        messageId: `wamid.mock_carousel_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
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

    waNumberA2 = await WhatsAppNumber.create({
      tenantId: tenantAId,
      whatsappAccountId: waAccountA._id,
      phoneNumberId: `pn_a2_${Date.now()}`,
      displayPhoneNumber: '+15551234568',
      verifiedName: 'Alpha Second Line',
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

    // Approved Carousel Template with 2 Cards and 1 main body variable
    approvedCarouselTemplateA = await Template.create({
      tenantId: tenantAId,
      name: 'jaspers_recipe_carousel',
      language: 'en_US',
      category: 'MARKETING',
      status: 'APPROVED',
      variableCount: 1,
      components: [
        {
          type: 'BODY',
          text: 'Hi {{1}}, explore our seasonal dinner recipes and ingredients below! 👇',
        },
        {
          type: 'CAROUSEL',
          cards: [
            {
              components: [
                { type: 'HEADER', format: 'IMAGE' },
                { type: 'BODY', text: 'Sheet Pan Dinner - Fresh seasonal veggies & roast chicken' },
                {
                  type: 'BUTTONS',
                  buttons: [{ type: 'QUICK_REPLY', text: 'View Recipe' }],
                },
              ],
            },
            {
              components: [
                { type: 'HEADER', format: 'IMAGE' },
                { type: 'BODY', text: 'Salad Bowl - Crisp greens with lemon vinaigrette' },
                {
                  type: 'BUTTONS',
                  buttons: [{ type: 'URL', text: 'Order Now', url: 'https://jaspers.example.com/order?item={{1}}' }],
                },
              ],
            },
          ],
        },
      ],
    });

    // Approved Phase 1 Image-Header Template
    approvedSingleImageTemplateA = await Template.create({
      tenantId: tenantAId,
      name: 'produce_deal_single_image',
      language: 'en_US',
      category: 'MARKETING',
      status: 'APPROVED',
      variableCount: 1,
      components: [
        { type: 'HEADER', format: 'IMAGE' },
        { type: 'BODY', text: 'Special offer for {{1}}!' },
      ],
    });

    // Approved Text Template
    approvedTextTemplateA = await Template.create({
      tenantId: tenantAId,
      name: 'order_update_text_only',
      language: 'en_US',
      category: 'UTILITY',
      status: 'APPROVED',
      variableCount: 1,
      components: [
        { type: 'BODY', text: 'Your order {{1}} has shipped!' },
      ],
    });

    // PENDING Carousel Template
    pendingCarouselTemplateA = await Template.create({
      tenantId: tenantAId,
      name: 'pending_recipe_carousel',
      language: 'en_US',
      category: 'MARKETING',
      status: 'PENDING',
      variableCount: 0,
      components: [
        {
          type: 'CAROUSEL',
          cards: [
            { components: [{ type: 'HEADER', format: 'IMAGE' }] },
            { components: [{ type: 'HEADER', format: 'IMAGE' }] },
          ],
        },
      ],
    });

    // REJECTED Carousel Template
    rejectedCarouselTemplateA = await Template.create({
      tenantId: tenantAId,
      name: 'rejected_recipe_carousel',
      language: 'en_US',
      category: 'MARKETING',
      status: 'REJECTED',
      variableCount: 0,
      components: [
        {
          type: 'CAROUSEL',
          cards: [
            { components: [{ type: 'HEADER', format: 'IMAGE' }] },
            { components: [{ type: 'HEADER', format: 'IMAGE' }] },
          ],
        },
      ],
    });

    // Video Carousel Template (Unsupported format in Phase 2)
    videoCarouselTemplateA = await Template.create({
      tenantId: tenantAId,
      name: 'video_card_carousel',
      language: 'en_US',
      category: 'MARKETING',
      status: 'APPROVED',
      variableCount: 0,
      components: [
        {
          type: 'CAROUSEL',
          cards: [
            { components: [{ type: 'HEADER', format: 'VIDEO' }] },
            { components: [{ type: 'HEADER', format: 'IMAGE' }] },
          ],
        },
      ],
    });

    // Underflow Carousel Template (< 2 cards)
    underflowCarouselTemplateA = await Template.create({
      tenantId: tenantAId,
      name: 'underflow_card_carousel',
      language: 'en_US',
      category: 'MARKETING',
      status: 'APPROVED',
      variableCount: 0,
      components: [
        {
          type: 'CAROUSEL',
          cards: [
            { components: [{ type: 'HEADER', format: 'IMAGE' }] },
          ],
        },
      ],
    });

    // Overflow Carousel Template (> 10 cards)
    overflowCarouselTemplateA = await Template.create({
      tenantId: tenantAId,
      name: 'overflow_card_carousel',
      language: 'en_US',
      category: 'MARKETING',
      status: 'APPROVED',
      variableCount: 0,
      components: [
        {
          type: 'CAROUSEL',
          cards: Array(11).fill({ components: [{ type: 'HEADER', format: 'IMAGE' }] }),
        },
      ],
    });

    // Approved Carousel Template owned by Tenant B
    approvedCarouselTemplateB = await Template.create({
      tenantId: tenantBId,
      name: 'tenant_b_carousel',
      language: 'en_US',
      category: 'MARKETING',
      status: 'APPROVED',
      variableCount: 0,
      components: [
        {
          type: 'CAROUSEL',
          cards: [
            { components: [{ type: 'HEADER', format: 'IMAGE' }] },
            { components: [{ type: 'HEADER', format: 'IMAGE' }] },
          ],
        },
      ],
    });

    // Carousel template with unsupported category (UTILITY)
    utilityCarouselTemplateA = await Template.create({
      tenantId: tenantAId,
      name: 'utility_order_carousel',
      language: 'en_US',
      category: 'UTILITY',
      status: 'APPROVED',
      variableCount: 0,
      components: [
        {
          type: 'CAROUSEL',
          cards: [
            { components: [{ type: 'HEADER', format: 'IMAGE' }] },
            { components: [{ type: 'HEADER', format: 'IMAGE' }] },
          ],
        },
      ],
    });

    // Carousel template with inconsistent card components (Card 0 has BODY, Card 1 lacks BODY)
    inconsistentCardsCarouselTemplateA = await Template.create({
      tenantId: tenantAId,
      name: 'inconsistent_cards_carousel',
      language: 'en_US',
      category: 'MARKETING',
      status: 'APPROVED',
      variableCount: 0,
      components: [
        {
          type: 'CAROUSEL',
          cards: [
            { components: [{ type: 'HEADER', format: 'IMAGE' }, { type: 'BODY', text: 'Card 0 Text' }] },
            { components: [{ type: 'HEADER', format: 'IMAGE' }] },
          ],
        },
      ],
    });

    // Carousel template with unsupported button type (PHONE_NUMBER)
    unsupportedButtonCarouselTemplateA = await Template.create({
      tenantId: tenantAId,
      name: 'unsupported_button_carousel',
      language: 'en_US',
      category: 'MARKETING',
      status: 'APPROVED',
      variableCount: 0,
      components: [
        {
          type: 'CAROUSEL',
          cards: [
            {
              components: [
                { type: 'HEADER', format: 'IMAGE' },
                {
                  type: 'BUTTONS',
                  buttons: [{ type: 'PHONE_NUMBER', text: 'Call Us', phone_number: '+15551234567' }],
                },
              ],
            },
            {
              components: [
                { type: 'HEADER', format: 'IMAGE' },
                {
                  type: 'BUTTONS',
                  buttons: [{ type: 'PHONE_NUMBER', text: 'Call Us', phone_number: '+15551234567' }],
                },
              ],
            },
          ],
        },
      ],
    });

    // Seed authoritative media messages
    validMediaIdA = `meta_valid_media_${Date.now()}`;
    await Message.create({
      tenantId: tenantAId,
      conversationId: convA._id,
      contactId: contactA._id,
      whatsappNumberId: waNumberA._id,
      direction: 'OUTBOUND',
      type: 'IMAGE',
      content: { media: { mediaId: validMediaIdA } },
      provider: { messageId: `wamid.valid_seed_${Date.now()}` },
      createdAt: new Date(),
    });

    // Seed salad bowl media id used in Test 1
    await Message.create({
      tenantId: tenantAId,
      conversationId: convA._id,
      contactId: contactA._id,
      whatsappNumberId: waNumberA._id,
      direction: 'OUTBOUND',
      type: 'IMAGE',
      content: { media: { mediaId: 'meta_salad_bowl_media_id_12345' } },
      provider: { messageId: 'wamid.salad_bowl_seed' },
      createdAt: new Date(),
    });

    // Media belonging to Tenant A but wrong WhatsApp phone number (waNumberA2)
    tenantAWrongNumberMediaId = `meta_wrong_phone_media_${Date.now()}`;
    await Message.create({
      tenantId: tenantAId,
      conversationId: convA._id,
      contactId: contactA._id,
      whatsappNumberId: waNumberA2._id,
      direction: 'OUTBOUND',
      type: 'IMAGE',
      content: { media: { mediaId: tenantAWrongNumberMediaId } },
      provider: { messageId: `wamid.wrong_phone_${Date.now()}` },
      createdAt: new Date(),
    });

    // Media created > 30 days ago (WhatsApp Cloud API media expires after 30 days)
    expiredMediaIdWithExpiresAt = `meta_expired_35d_a_${Date.now()}`;
    await (Message as any).collection.insertOne({
      tenantId: tenantAId,
      conversationId: convA._id,
      contactId: contactA._id,
      whatsappNumberId: waNumberA._id,
      direction: 'OUTBOUND',
      type: 'IMAGE',
      content: { media: { mediaId: expiredMediaIdWithExpiresAt } },
      provider: { messageId: `wamid.expired_35d_a_${Date.now()}` },
      createdAt: new Date(Date.now() - 35 * 24 * 60 * 60 * 1000), // 35 days ago
      updatedAt: new Date(Date.now() - 35 * 24 * 60 * 60 * 1000),
    });

    // Second expired media ID (> 30 days) — used as E2 variant
    expiredMediaIdWithTtl = `meta_expired_35d_b_${Date.now()}`;
    await (Message as any).collection.insertOne({
      tenantId: tenantAId,
      conversationId: convA._id,
      contactId: contactA._id,
      whatsappNumberId: waNumberA._id,
      direction: 'OUTBOUND',
      type: 'IMAGE',
      content: { media: { mediaId: expiredMediaIdWithTtl } },
      provider: { messageId: `wamid.expired_35d_b_${Date.now()}` },
      createdAt: new Date(Date.now() - 40 * 24 * 60 * 60 * 1000), // 40 days ago
      updatedAt: new Date(Date.now() - 40 * 24 * 60 * 60 * 1000),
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
  // TEST 1: Approved carousel template produces the correct provider payload
  // --------------------------------------------------------------------------
  await suite.test('1. Approved carousel template produces the correct provider payload', async () => {
    const result = await whatsappOutboundService.sendTemplateMessage({
      tenantId: tenantAId,
      whatsappNumberId: waNumberA._id,
      to: contactA.phone,
      templateId: approvedCarouselTemplateA._id,
      parameters: ['Alice'],
      carouselCards: [
        {
          cardIndex: 0,
          headerImage: { mediaUrl: 'https://cdn.example.com/sheet_pan_dinner.jpg' },
          buttons: [
            { type: 'quick_reply', index: 0, payload: 'VIEW_SHEET_PAN_RECIPE' },
          ],
        },
        {
          cardIndex: 1,
          headerImage: { mediaId: 'meta_salad_bowl_media_id_12345' },
          buttons: [
            { type: 'url', index: 0, text: 'salad_bowl_sku_77' },
          ],
        },
      ],
    });

    assert.strictEqual(result.success, true);
    assert.strictEqual(providerDispatches.length, 1);
    const sent = providerDispatches[0];

    assert.strictEqual(sent.templateName, 'jaspers_recipe_carousel');
    assert.strictEqual(sent.languageCode, 'en_US');
    assert.deepStrictEqual(sent.parameters, ['Alice']);
    assert.ok(Array.isArray(sent.carouselCards));
    assert.strictEqual(sent.carouselCards.length, 2);

    // Verify Card 0
    assert.strictEqual(sent.carouselCards[0].cardIndex, 0);
    assert.deepStrictEqual(sent.carouselCards[0].headerImage, {
      link: 'https://cdn.example.com/sheet_pan_dinner.jpg',
    });
    assert.strictEqual(sent.carouselCards[0].buttons[0].payload, 'VIEW_SHEET_PAN_RECIPE');

    // Verify Card 1
    assert.strictEqual(sent.carouselCards[1].cardIndex, 1);
    assert.deepStrictEqual(sent.carouselCards[1].headerImage, {
      id: 'meta_salad_bowl_media_id_12345',
    });
    assert.strictEqual(sent.carouselCards[1].buttons[0].text, 'salad_bowl_sku_77');

    // Verify persisted Message in MongoDB
    const savedMsg = await Message.findById(result.internalMessageId);
    assert.ok(savedMsg);
    assert.strictEqual(savedMsg.type, 'TEMPLATE');
    assert.strictEqual(savedMsg.content?.template?.name, 'jaspers_recipe_carousel');
    assert.strictEqual(savedMsg.content?.template?.carouselCards?.length, 2);
    assert.deepStrictEqual(savedMsg.content?.template?.carouselCards[0].headerImage, {
      link: 'https://cdn.example.com/sheet_pan_dinner.jpg',
    });
    assert.deepStrictEqual(savedMsg.content?.template?.carouselCards[1].headerImage, {
      id: 'meta_salad_bowl_media_id_12345',
    });
    assert.match(savedMsg.content?.text, /Hi Alice/);
  });

  // --------------------------------------------------------------------------
  // TEST 2: Card limits (2 to 10 cards) are strictly enforced
  // --------------------------------------------------------------------------
  await suite.test('2. Card limits (2 to 10 cards) are strictly enforced', async () => {
    // 2a. Underflow (< 2 cards)
    await assert.rejects(
      async () => {
        await whatsappOutboundService.sendTemplateMessage({
          tenantId: tenantAId,
          whatsappNumberId: waNumberA._id,
          to: contactA.phone,
          templateId: underflowCarouselTemplateA._id,
          carouselCards: [
            { cardIndex: 0, headerImage: { mediaUrl: 'https://cdn.example.com/card0.jpg' } },
          ],
        });
      },
      /must contain between 2 and 10 cards/
    );

    // 2b. Overflow (> 10 cards)
    await assert.rejects(
      async () => {
        await whatsappOutboundService.sendTemplateMessage({
          tenantId: tenantAId,
          whatsappNumberId: waNumberA._id,
          to: contactA.phone,
          templateId: overflowCarouselTemplateA._id,
          carouselCards: Array(11).fill({ cardIndex: 0, headerImage: { mediaUrl: 'https://cdn.example.com/card.jpg' } }),
        });
      },
      /must contain between 2 and 10 cards/
    );

    // 2c. Mismatched card count provided in options
    await assert.rejects(
      async () => {
        await whatsappOutboundService.sendTemplateMessage({
          tenantId: tenantAId,
          whatsappNumberId: waNumberA._id,
          to: contactA.phone,
          templateId: approvedCarouselTemplateA._id,
          parameters: ['Alice'],
          carouselCards: [
            { cardIndex: 0, headerImage: { mediaUrl: 'https://cdn.example.com/only_one.jpg' } },
          ],
        });
      },
      /requires 2 carousel cards, but received 1/
    );

    assert.strictEqual(providerDispatches.length, 0);
  });

  // --------------------------------------------------------------------------
  // TEST 3: Missing or invalid images on any card are rejected before dispatch
  // --------------------------------------------------------------------------
  await suite.test('3. Missing or invalid images on any card are rejected before dispatch', async () => {
    // 3a. Card 1 missing image header entirely
    await assert.rejects(
      async () => {
        await whatsappOutboundService.sendTemplateMessage({
          tenantId: tenantAId,
          whatsappNumberId: waNumberA._id,
          to: contactA.phone,
          templateId: approvedCarouselTemplateA._id,
          parameters: ['Alice'],
          carouselCards: [
            { cardIndex: 0, headerImage: { mediaUrl: 'https://cdn.example.com/card0.jpg' } },
            { cardIndex: 1, headerImage: undefined as any },
          ],
        });
      },
      /Carousel card at index 1 requires an image header/
    );

    // 3b. Card 0 invalid URL protocol
    await assert.rejects(
      async () => {
        await whatsappOutboundService.sendTemplateMessage({
          tenantId: tenantAId,
          whatsappNumberId: waNumberA._id,
          to: contactA.phone,
          templateId: approvedCarouselTemplateA._id,
          parameters: ['Alice'],
          carouselCards: [
            { cardIndex: 0, headerImage: { mediaUrl: 'ftp://cdn.example.com/card0.jpg' } },
            { cardIndex: 1, headerImage: { mediaUrl: 'https://cdn.example.com/card1.jpg' } },
          ],
        });
      },
      /protocol "ftp:" is not supported/
    );

    // 3c. Card 1 disallowed extension
    await assert.rejects(
      async () => {
        await whatsappOutboundService.sendTemplateMessage({
          tenantId: tenantAId,
          whatsappNumberId: waNumberA._id,
          to: contactA.phone,
          templateId: approvedCarouselTemplateA._id,
          parameters: ['Alice'],
          carouselCards: [
            { cardIndex: 0, headerImage: { mediaUrl: 'https://cdn.example.com/card0.jpg' } },
            { cardIndex: 1, headerImage: { mediaUrl: 'https://cdn.example.com/malicious.exe' } },
          ],
        });
      },
      /references a disallowed file extension/
    );

    assert.strictEqual(providerDispatches.length, 0);
  });

  // --------------------------------------------------------------------------
  // TEST 4: Unsupported card headers (e.g. VIDEO) are rejected
  // --------------------------------------------------------------------------
  await suite.test('4. Unsupported card headers (e.g. VIDEO) are rejected', async () => {
    await assert.rejects(
      async () => {
        await whatsappOutboundService.sendTemplateMessage({
          tenantId: tenantAId,
          whatsappNumberId: waNumberA._id,
          to: contactA.phone,
          templateId: videoCarouselTemplateA._id,
          carouselCards: [
            { cardIndex: 0, headerImage: { mediaUrl: 'https://cdn.example.com/card0.jpg' } },
            { cardIndex: 1, headerImage: { mediaUrl: 'https://cdn.example.com/card1.jpg' } },
          ],
        });
      },
      /Video carousels are not supported/
    );

    assert.strictEqual(providerDispatches.length, 0);
  });

  // --------------------------------------------------------------------------
  // TEST 5: Cross-tenant template or media references are rejected
  // --------------------------------------------------------------------------
  await suite.test('5. Cross-tenant template or media references are rejected', async () => {
    // 5a. Sending Tenant B's carousel template with Tenant A's tenantId
    await assert.rejects(
      async () => {
        await whatsappOutboundService.sendTemplateMessage({
          tenantId: tenantAId,
          whatsappNumberId: waNumberA._id,
          to: contactA.phone,
          templateId: approvedCarouselTemplateB._id,
          carouselCards: [
            { cardIndex: 0, headerImage: { mediaUrl: 'https://cdn.example.com/img0.jpg' } },
            { cardIndex: 1, headerImage: { mediaUrl: 'https://cdn.example.com/img1.jpg' } },
          ],
        });
      },
      /Template not found for tenant/
    );

    // 5b. Cross-tenant media reference: Media uploaded by Tenant B used in Tenant A's carousel card
    const tenantBMediaId = `meta_b_media_${Date.now()}`;
    await Message.create({
      tenantId: tenantBId,
      conversationId: convB._id,
      contactId: contactB._id,
      whatsappNumberId: waNumberB._id,
      direction: 'OUTBOUND',
      type: 'IMAGE',
      content: { media: { mediaId: tenantBMediaId } },
      provider: { messageId: `wamid.tb_${Date.now()}` },
    });

    await assert.rejects(
      async () => {
        await whatsappOutboundService.sendTemplateMessage({
          tenantId: tenantAId,
          whatsappNumberId: waNumberA._id,
          to: contactA.phone,
          templateId: approvedCarouselTemplateA._id,
          parameters: ['Alice'],
          carouselCards: [
            { cardIndex: 0, headerImage: { mediaUrl: 'https://cdn.example.com/img0.jpg' } },
            { cardIndex: 1, headerImage: { mediaId: tenantBMediaId } },
          ],
        });
      },
      /Media does not belong to the authenticated tenant/
    );

    // 5c. Same-tenant wrong-sender-phone-number media ID rejection
    await assert.rejects(
      async () => {
        await whatsappOutboundService.sendTemplateMessage({
          tenantId: tenantAId,
          whatsappNumberId: waNumberA._id,
          to: contactA.phone,
          templateId: approvedCarouselTemplateA._id,
          parameters: ['Alice'],
          carouselCards: [
            { cardIndex: 0, headerImage: { mediaUrl: 'https://cdn.example.com/img0.jpg' } },
            { cardIndex: 1, headerImage: { mediaId: tenantAWrongNumberMediaId } },
          ],
        });
      },
      /Media does not belong to the sending WhatsApp phone number/
    );

    assert.strictEqual(providerDispatches.length, 0);
  });

  // --------------------------------------------------------------------------
  // TEST 6: Unapproved carousel templates (PENDING, REJECTED) cannot be sent
  // --------------------------------------------------------------------------
  await suite.test('6. Unapproved carousel templates (PENDING, REJECTED) cannot be sent', async () => {
    // 6a. PENDING
    await assert.rejects(
      async () => {
        await whatsappOutboundService.sendTemplateMessage({
          tenantId: tenantAId,
          whatsappNumberId: waNumberA._id,
          to: contactA.phone,
          templateId: pendingCarouselTemplateA._id,
          carouselCards: [
            { cardIndex: 0, headerImage: { mediaUrl: 'https://cdn.example.com/img0.jpg' } },
            { cardIndex: 1, headerImage: { mediaUrl: 'https://cdn.example.com/img1.jpg' } },
          ],
        });
      },
      /is not APPROVED by Meta \(current status: PENDING\)/
    );

    // 6b. REJECTED
    await assert.rejects(
      async () => {
        await whatsappOutboundService.sendTemplateMessage({
          tenantId: tenantAId,
          whatsappNumberId: waNumberA._id,
          to: contactA.phone,
          templateId: rejectedCarouselTemplateA._id,
          carouselCards: [
            { cardIndex: 0, headerImage: { mediaUrl: 'https://cdn.example.com/img0.jpg' } },
            { cardIndex: 1, headerImage: { mediaUrl: 'https://cdn.example.com/img1.jpg' } },
          ],
        });
      },
      /is not APPROVED by Meta \(current status: REJECTED\)/
    );

    assert.strictEqual(providerDispatches.length, 0);
  });

  // --------------------------------------------------------------------------
  // AUDIT TEST A: Approved MARKETING carousel template is accepted
  // --------------------------------------------------------------------------
  await suite.test('A. Approved MARKETING carousel template is accepted and dispatched', async () => {
    const result = await whatsappOutboundService.sendTemplateMessage({
      tenantId: tenantAId,
      whatsappNumberId: waNumberA._id,
      to: contactA.phone,
      templateId: approvedCarouselTemplateA._id,
      parameters: ['Alice'],
      carouselCards: [
        { cardIndex: 0, headerImage: { mediaId: validMediaIdA } },
        { cardIndex: 1, headerImage: { mediaUrl: 'https://cdn.example.com/marketing_card1.jpg' } },
      ],
    });

    assert.strictEqual(result.success, true);
    assert.strictEqual(providerDispatches.length, 1);
    assert.strictEqual(providerDispatches[0].templateName, 'jaspers_recipe_carousel');
    assert.strictEqual(providerDispatches[0].carouselCards?.length, 2);
    assert.deepStrictEqual(providerDispatches[0].carouselCards[0].headerImage, { id: validMediaIdA });
    assert.deepStrictEqual(providerDispatches[0].carouselCards[1].headerImage, {
      link: 'https://cdn.example.com/marketing_card1.jpg',
    });
  });

  // --------------------------------------------------------------------------
  // AUDIT TEST B: Unsupported category (UTILITY) carousel template is rejected
  // --------------------------------------------------------------------------
  await suite.test('B. UTILITY carousel template is rejected before dispatch', async () => {
    await assert.rejects(
      async () => {
        await whatsappOutboundService.sendTemplateMessage({
          tenantId: tenantAId,
          whatsappNumberId: waNumberA._id,
          to: contactA.phone,
          templateId: utilityCarouselTemplateA._id,
          carouselCards: [
            { cardIndex: 0, headerImage: { mediaUrl: 'https://cdn.example.com/img0.jpg' } },
            { cardIndex: 1, headerImage: { mediaUrl: 'https://cdn.example.com/img1.jpg' } },
          ],
        });
      },
      /Only MARKETING carousel templates are supported/
    );

    assert.strictEqual(providerDispatches.length, 0);

    // Also verify rejection via Interactive Experience configuration
    await assert.rejects(
      async () => {
        await interactiveExperienceService.createExperience(tenantAId, {
          name: 'Utility Carousel Experience',
          description: 'Should fail',
          enabled: true,
          triggerKeywords: ['order'],
          welcomeMessage: {
            bodyText: 'View your order',
            buttons: [{ id: 'view_order', title: 'View Order' }],
          },
          buttonActions: [
            {
              buttonId: 'view_order',
              actionType: 'TEMPLATE',
              templateId: utilityCarouselTemplateA._id,
              templateName: utilityCarouselTemplateA.name,
              templateCarouselCards: [
                { cardIndex: 0, headerImage: { mediaUrl: 'https://cdn.example.com/img0.jpg' } },
                { cardIndex: 1, headerImage: { mediaUrl: 'https://cdn.example.com/img1.jpg' } },
              ],
            },
          ],
        });
      },
      /must have category "MARKETING"/
    );
  });

  // --------------------------------------------------------------------------
  // AUDIT TEST C: Inconsistent card component structures are rejected
  // --------------------------------------------------------------------------
  await suite.test('C. Inconsistent carousel card structures are rejected before dispatch', async () => {
    await assert.rejects(
      async () => {
        await whatsappOutboundService.sendTemplateMessage({
          tenantId: tenantAId,
          whatsappNumberId: waNumberA._id,
          to: contactA.phone,
          templateId: inconsistentCardsCarouselTemplateA._id,
          carouselCards: [
            { cardIndex: 0, headerImage: { mediaUrl: 'https://cdn.example.com/img0.jpg' } },
            { cardIndex: 1, headerImage: { mediaUrl: 'https://cdn.example.com/img1.jpg' } },
          ],
        });
      },
      /inconsistent card components across cards/
    );

    assert.strictEqual(providerDispatches.length, 0);
  });

  // --------------------------------------------------------------------------
  // AUDIT TEST D: Unsupported button types in template cards are rejected
  // --------------------------------------------------------------------------
  await suite.test('D. Unsupported button types in carousel template cards are rejected', async () => {
    await assert.rejects(
      async () => {
        await whatsappOutboundService.sendTemplateMessage({
          tenantId: tenantAId,
          whatsappNumberId: waNumberA._id,
          to: contactA.phone,
          templateId: unsupportedButtonCarouselTemplateA._id,
          carouselCards: [
            {
              cardIndex: 0,
              headerImage: { mediaUrl: 'https://cdn.example.com/img0.jpg' },
              buttons: [{ type: 'quick_reply', index: 0, payload: 'PAYLOAD_0' }],
            },
            {
              cardIndex: 1,
              headerImage: { mediaUrl: 'https://cdn.example.com/img1.jpg' },
              buttons: [{ type: 'quick_reply', index: 0, payload: 'PAYLOAD_1' }],
            },
          ],
        });
      },
      /unsupported button type/
    );

    assert.strictEqual(providerDispatches.length, 0);
  });

  // --------------------------------------------------------------------------
  // AUDIT TEST E: Expired media IDs are rejected
  // --------------------------------------------------------------------------
  await suite.test('E. Expired media IDs (>30 days old) are rejected before dispatch', async () => {
    // E1. Media created 35 days ago (WhatsApp Cloud API 30-day TTL)
    await assert.rejects(
      async () => {
        await whatsappOutboundService.sendTemplateMessage({
          tenantId: tenantAId,
          whatsappNumberId: waNumberA._id,
          to: contactA.phone,
          templateId: approvedCarouselTemplateA._id,
          parameters: ['Alice'],
          carouselCards: [
            { cardIndex: 0, headerImage: { mediaUrl: 'https://cdn.example.com/img0.jpg' } },
            { cardIndex: 1, headerImage: { mediaId: expiredMediaIdWithExpiresAt } },
          ],
        });
      },
      /Media ID has expired.*30 days/
    );

    // E2. Media created 40 days ago
    await assert.rejects(
      async () => {
        await whatsappOutboundService.sendTemplateMessage({
          tenantId: tenantAId,
          whatsappNumberId: waNumberA._id,
          to: contactA.phone,
          templateId: approvedCarouselTemplateA._id,
          parameters: ['Alice'],
          carouselCards: [
            { cardIndex: 0, headerImage: { mediaUrl: 'https://cdn.example.com/img0.jpg' } },
            { cardIndex: 1, headerImage: { mediaId: expiredMediaIdWithTtl } },
          ],
        });
      },
      /Media ID has expired.*30 days/
    );

    assert.strictEqual(providerDispatches.length, 0);
  });

  // --------------------------------------------------------------------------
  // AUDIT TEST F: Input card buttons >2 are rejected at dispatch time
  // --------------------------------------------------------------------------
  await suite.test('F. Input carousel cards with more than 2 buttons are rejected', async () => {
    await assert.rejects(
      async () => {
        await whatsappOutboundService.sendTemplateMessage({
          tenantId: tenantAId,
          whatsappNumberId: waNumberA._id,
          to: contactA.phone,
          templateId: approvedCarouselTemplateA._id,
          parameters: ['Alice'],
          carouselCards: [
            {
              cardIndex: 0,
              headerImage: { mediaUrl: 'https://cdn.example.com/img0.jpg' },
              buttons: [
                { type: 'quick_reply', index: 0, payload: 'PAYLOAD_A' },
                { type: 'quick_reply', index: 1, payload: 'PAYLOAD_B' },
                { type: 'url', index: 2, text: 'ExtraButton' },
              ],
            },
            { cardIndex: 1, headerImage: { mediaUrl: 'https://cdn.example.com/img1.jpg' } },
          ],
        });
      },
      /cannot have more than 2 buttons/
    );

    assert.strictEqual(providerDispatches.length, 0);
  });

  // --------------------------------------------------------------------------
  // AUDIT TEST G: Input card unsupported button type is rejected at dispatch
  // --------------------------------------------------------------------------
  await suite.test('G. Input carousel cards with unsupported button type are rejected', async () => {
    await assert.rejects(
      async () => {
        await whatsappOutboundService.sendTemplateMessage({
          tenantId: tenantAId,
          whatsappNumberId: waNumberA._id,
          to: contactA.phone,
          templateId: approvedCarouselTemplateA._id,
          parameters: ['Alice'],
          carouselCards: [
            {
              cardIndex: 0,
              headerImage: { mediaUrl: 'https://cdn.example.com/img0.jpg' },
              buttons: [{ type: 'phone_number', index: 0, payload: '15551234567' }],
            },
            { cardIndex: 1, headerImage: { mediaUrl: 'https://cdn.example.com/img1.jpg' } },
          ],
        });
      },
      /unsupported type.*Only quick_reply and url buttons are supported/i
    );

    assert.strictEqual(providerDispatches.length, 0);
  });

  // --------------------------------------------------------------------------
  // TEST 7: Missing tenant credentials fail closed
  // --------------------------------------------------------------------------
  await suite.test('7. Missing tenant credentials fail closed', async () => {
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
          templateId: approvedCarouselTemplateA._id,
          parameters: ['Alice'],
          carouselCards: [
            { cardIndex: 0, headerImage: { mediaUrl: 'https://cdn.example.com/img0.jpg' } },
            { cardIndex: 1, headerImage: { mediaUrl: 'https://cdn.example.com/img1.jpg' } },
          ],
        });
      },
      /WhatsApp account requires reconnection: Token revoked by provider/
    );

    assert.strictEqual(providerDispatches.length, 0);

    await WhatsAppNumber.deleteOne({ _id: unconfiguredNumber._id });
    await WhatsAppAccount.deleteOne({ _id: unconfiguredAccount._id });
  });

  // --------------------------------------------------------------------------
  // TEST 8: Idempotency and uncertain-outcome handling remain intact for carousels
  // --------------------------------------------------------------------------
  await suite.test('8. Idempotency and uncertain-outcome handling remain intact for carousels', async () => {
    const idempotencyKey = `idemp_carousel_${Date.now()}`;

    // 8a. First send succeeds
    const res1 = await whatsappOutboundService.sendTemplateMessage({
      tenantId: tenantAId,
      whatsappNumberId: waNumberA._id,
      to: contactA.phone,
      templateId: approvedCarouselTemplateA._id,
      parameters: ['Alice'],
      carouselCards: [
        { cardIndex: 0, headerImage: { mediaUrl: 'https://cdn.example.com/dish1.jpg' } },
        { cardIndex: 1, headerImage: { mediaUrl: 'https://cdn.example.com/dish2.jpg' } },
      ],
      idempotencyKey,
    });

    assert.strictEqual(res1.success, true);
    assert.strictEqual(providerDispatches.length, 1);

    // 8b. Replay with identical payload returns cached result without re-dispatch
    const res2 = await whatsappOutboundService.sendTemplateMessage({
      tenantId: tenantAId,
      whatsappNumberId: waNumberA._id,
      to: contactA.phone,
      templateId: approvedCarouselTemplateA._id,
      parameters: ['Alice'],
      carouselCards: [
        { cardIndex: 0, headerImage: { mediaUrl: 'https://cdn.example.com/dish1.jpg' } },
        { cardIndex: 1, headerImage: { mediaUrl: 'https://cdn.example.com/dish2.jpg' } },
      ],
      idempotencyKey,
    });

    assert.strictEqual(res2.success, true);
    assert.strictEqual(res2.messageId, res1.messageId);
    assert.strictEqual(providerDispatches.length, 1);

    // 8c. Reusing idempotencyKey with different carousel card image URL returns HTTP 409 conflict
    await assert.rejects(
      async () => {
        await whatsappOutboundService.sendTemplateMessage({
          tenantId: tenantAId,
          whatsappNumberId: waNumberA._id,
          to: contactA.phone,
          templateId: approvedCarouselTemplateA._id,
          parameters: ['Alice'],
          carouselCards: [
            { cardIndex: 0, headerImage: { mediaUrl: 'https://cdn.example.com/dish_different.jpg' } },
            { cardIndex: 1, headerImage: { mediaUrl: 'https://cdn.example.com/dish2.jpg' } },
          ],
          idempotencyKey,
        });
      },
      (err: any) => err.statusCode === 409 && err.code === 'IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD'
    );

    // 8d. Uncertain outcome blocks automatic resend
    const uncertainKey = `idemp_unc_carousel_${Date.now()}`;
    const claim = await outboundIdempotencyService.acquireClaim({
      tenantId: tenantAId,
      idempotencyKey: uncertainKey,
      conversationId: convA._id,
      requestFingerprint: outboundIdempotencyService.computeRequestFingerprint({
        tenantId: tenantAId,
        conversationId: convA._id,
        type: 'TEMPLATE',
        templateName: approvedCarouselTemplateA.name,
        language: approvedCarouselTemplateA.language,
        parameters: ['Alice'],
        carouselCards: [
          { cardIndex: 0, headerImage: { link: 'https://cdn.example.com/dish1.jpg' } },
          { cardIndex: 1, headerImage: { link: 'https://cdn.example.com/dish2.jpg' } },
        ],
      }),
    });

    if (claim.status === 'CLAIMED') {
      await outboundIdempotencyService.markUncertain({
        tenantId: tenantAId,
        idempotencyKey: uncertainKey,
        claimId: claim.claimId,
        error: 'Network disconnect during carousel Graph API dispatch',
      });
    }

    await assert.rejects(
      async () => {
        await whatsappOutboundService.sendTemplateMessage({
          tenantId: tenantAId,
          whatsappNumberId: waNumberA._id,
          to: contactA.phone,
          templateId: approvedCarouselTemplateA._id,
          parameters: ['Alice'],
          carouselCards: [
            { cardIndex: 0, headerImage: { mediaUrl: 'https://cdn.example.com/dish1.jpg' } },
            { cardIndex: 1, headerImage: { mediaUrl: 'https://cdn.example.com/dish2.jpg' } },
          ],
          idempotencyKey: uncertainKey,
        });
      },
      (err: any) => err.statusCode === 409 && err.code === 'OUTBOUND_DISPATCH_UNCERTAIN'
    );
  });

  // --------------------------------------------------------------------------
  // TEST 9: Existing text and image-header template sending remain compatible
  // --------------------------------------------------------------------------
  await suite.test('9. Existing text and image-header template sending remain compatible', async () => {
    // 9a. Text template
    const textRes = await whatsappOutboundService.sendTemplateMessage({
      tenantId: tenantAId,
      whatsappNumberId: waNumberA._id,
      to: contactA.phone,
      templateId: approvedTextTemplateA._id,
      parameters: ['ORDER-54321'],
    });

    assert.strictEqual(textRes.success, true);
    assert.strictEqual(providerDispatches.length, 1);
    assert.strictEqual(providerDispatches[0].templateName, 'order_update_text_only');
    assert.strictEqual(providerDispatches[0].carouselCards, undefined);

    // 9b. Phase 1 Image-header template
    providerDispatches.length = 0;
    const imgRes = await whatsappOutboundService.sendTemplateMessage({
      tenantId: tenantAId,
      whatsappNumberId: waNumberA._id,
      to: contactA.phone,
      templateId: approvedSingleImageTemplateA._id,
      parameters: ['Alice'],
      headerImage: { mediaUrl: 'https://cdn.example.com/single_deal.jpg' },
    });

    assert.strictEqual(imgRes.success, true);
    assert.strictEqual(providerDispatches.length, 1);
    assert.strictEqual(providerDispatches[0].templateName, 'produce_deal_single_image');
    assert.deepStrictEqual(providerDispatches[0].headerImage, {
      link: 'https://cdn.example.com/single_deal.jpg',
    });
    assert.strictEqual(providerDispatches[0].carouselCards, undefined);
  });

  // --------------------------------------------------------------------------
  // TEST 10: Interactive journey button reply dispatches approved carousel template
  // --------------------------------------------------------------------------
  await suite.test('10. Interactive journey button reply dispatches approved carousel template', async () => {
    // Create an interactive experience where button "view_recipes" triggers the carousel template
    const experience = await interactiveExperienceService.createExperience(tenantAId, {
      name: "Jasper's Market Recipes Experience",
      description: 'Journey with recipe carousel action',
      enabled: true,
      triggerKeywords: ['recipe', 'dinner'],
      welcomeMessage: {
        headerText: "Welcome to Jasper's Recipes!",
        bodyText: 'Tap below to view this week dinner recipes:',
        buttons: [{ id: 'view_recipes', title: 'View Recipes' }],
      },
      buttonActions: [
        {
          buttonId: 'view_recipes',
          actionType: 'TEMPLATE',
          templateId: approvedCarouselTemplateA._id,
          templateName: approvedCarouselTemplateA.name,
          templateParameters: ['Alice'],
          templateCarouselCards: [
            {
              cardIndex: 0,
              headerImage: { mediaUrl: 'https://cdn.example.com/journey_card0.jpg' },
            },
            {
              cardIndex: 1,
              headerImage: { mediaUrl: 'https://cdn.example.com/journey_card1.jpg' },
            },
          ],
        },
      ],
    });

    assert.ok(experience);
    providerDispatches.length = 0;

    // Simulate inbound button reply
    const inboundMessageDoc: any = {
      _id: new Types.ObjectId(),
      tenantId: tenantAId,
      direction: 'INBOUND',
      type: 'INTERACTIVE',
      content: {
        text: 'View Recipes',
        interactive: {
          type: 'button_reply',
          buttonReply: { id: 'view_recipes', title: 'View Recipes' },
        },
      },
    };

    const rawMessage = {
      type: 'interactive',
      interactive: {
        type: 'button_reply',
        button_reply: { id: 'view_recipes', title: 'View Recipes' },
      },
    };

    const replyResult = await interactiveExperienceService.processInboundExperience({
      tenantId: tenantAId,
      contact: contactA,
      conversation: convA,
      messageDoc: inboundMessageDoc,
      whatsappNumberId: waNumberA._id,
      rawMessage,
    });

    assert.strictEqual(replyResult.triggered, true);
    assert.strictEqual(providerDispatches.length, 1);
    assert.strictEqual(providerDispatches[0].templateName, 'jaspers_recipe_carousel');
    assert.strictEqual(providerDispatches[0].carouselCards?.length, 2);
    assert.deepStrictEqual(providerDispatches[0].carouselCards[0].headerImage, {
      link: 'https://cdn.example.com/journey_card0.jpg',
    });
    assert.deepStrictEqual(providerDispatches[0].carouselCards[1].headerImage, {
      link: 'https://cdn.example.com/journey_card1.jpg',
    });
  });
});
