import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose, { Types } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

import {
  Tenant,
  Contact,
  Conversation,
  Message,
  InteractiveExperience,
  Template,
  WhatsAppNumber,
  WhatsAppAccount,
  AutoReplyRule,
} from '../src/models';
import { interactiveExperienceService } from '../src/services/interactive/interactiveExperience.service';
import { whatsappOutboundService } from '../src/services/outbound/whatsappOutbound.service';
import { conversationHandoffService } from '../src/services/inbox/conversationHandoff.service';
import { whatsappWebhookProcessor } from '../src/services/webhook/whatsappWebhookProcessor';
import { outboundIdempotencyService } from '../src/services/outbound/outboundIdempotency.service';
import {
  listExperiences,
  getPreset,
  createExperience,
  toggleExperience,
  deleteExperience,
  testSendExperience,
} from '../src/controllers/interactiveExperience.controller';
import { requireRole } from '../src/middleware/auth.middleware';

/**
 * ============================================================================
 * INTERACTIVE WHATSAPP BUSINESS EXPERIENCES TEST SUITE
 * Inspired by Meta's Jasper's Market sample
 * ============================================================================
 */
test('▶ Interactive WhatsApp Business Experiences Suite', async (suite) => {
  let mongod: MongoMemoryServer | null = null;

  let tenantAId: Types.ObjectId;
  let tenantBId: Types.ObjectId;

  let contactA: any;
  let contactB: any;
  let convA: any;
  let convB: any;
  let numberA: any;
  let accountA: any;

  let approvedTemplateA: any;
  let pendingTemplateA: any;

  const outboundSends: any[] = [];
  const originalSendTextMessage = whatsappOutboundService.sendTextMessage;
  const originalSendTemplateMessage = whatsappOutboundService.sendTemplateMessage;
  const originalSendInteractive = whatsappOutboundService.sendInteractiveButtonMessage;

  suite.before(async () => {
    if (mongoose.connection.readyState !== 1) {
      if (mongoose.connection.readyState !== 0) {
        await mongoose.disconnect();
      }
      mongod = await MongoMemoryServer.create();
      await mongoose.connect(mongod.getUri());
    }

    // Intercept outbound calls to verify behavior deterministically without live WhatsApp network calls
    (whatsappOutboundService as any).sendTextMessage = async (options: any) => {
      outboundSends.push({ type: 'TEXT', ...options });
      return {
        success: true,
        messageId: `wamid.mock_text_${Date.now()}`,
        status: 'sent',
      };
    };

    (whatsappOutboundService as any).sendTemplateMessage = async (options: any) => {
      outboundSends.push({ type: 'TEMPLATE', ...options });
      return {
        success: true,
        messageId: `wamid.mock_template_${Date.now()}`,
        status: 'sent',
      };
    };

    (whatsappOutboundService as any).sendInteractiveButtonMessage = async (options: any) => {
      outboundSends.push({ type: 'INTERACTIVE', ...options });
      return {
        success: true,
        messageId: `wamid.mock_interactive_${Date.now()}`,
        status: 'sent',
      };
    };

    tenantAId = new Types.ObjectId();
    tenantBId = new Types.ObjectId();

    await Tenant.create([
      { _id: tenantAId, name: 'Tenant Alpha Market', slug: `alpha-market-${Date.now()}`, status: 'ACTIVE' },
      { _id: tenantBId, name: 'Tenant Beta Store', slug: `beta-store-${Date.now()}`, status: 'ACTIVE' },
    ]);

    accountA = await WhatsAppAccount.create({
      tenantId: tenantAId,
      wabaId: `waba_${Date.now()}`,
      status: 'CONNECTED',
      accessToken: 'encrypted_mock_access_token_alpha',
    });

    numberA = await WhatsAppNumber.create({
      tenantId: tenantAId,
      whatsappAccountId: accountA._id,
      phoneNumberId: `pn_${Date.now()}`,
      displayPhoneNumber: '+15551234567',
      verifiedName: 'Alpha Fresh Market',
      qualityRating: 'GREEN',
      codeVerificationStatus: 'VERIFIED',
    });

    contactA = await Contact.create({
      tenantId: tenantAId,
      phone: '+15559876543',
      name: 'Alice Shopper',
      optedOut: false,
    });

    contactB = await Contact.create({
      tenantId: tenantBId,
      phone: '+15554567890',
      name: 'Bob Shopper',
      optedOut: false,
    });

    convA = await Conversation.create({
      tenantId: tenantAId,
      contactId: contactA._id,
      whatsappNumberId: numberA._id,
      status: 'OPEN',
      unreadCount: 0,
      isBotPaused: false,
    });

    convB = await Conversation.create({
      tenantId: tenantBId,
      contactId: contactB._id,
      whatsappNumberId: new Types.ObjectId(),
      status: 'OPEN',
      unreadCount: 0,
      isBotPaused: false,
    });

    approvedTemplateA = await Template.create({
      tenantId: tenantAId,
      name: 'jaspers_fresh_offers',
      language: 'en_US',
      category: 'MARKETING',
      status: 'APPROVED',
      variableCount: 0,
      components: [
        { type: 'HEADER', format: 'TEXT', text: 'Fresh Weekly Deals' },
        { type: 'BODY', text: 'Get 20% off all organic vegetables this week!' },
      ],
    });

    pendingTemplateA = await Template.create({
      tenantId: tenantAId,
      name: 'jaspers_pending_deal',
      language: 'en_US',
      category: 'MARKETING',
      status: 'PENDING',
      variableCount: 0,
      components: [{ type: 'BODY', text: 'Pending review deal.' }],
    });

    // Seed Meta sample templates for Jasper's Market
    await Template.create([
      {
        tenantId: tenantAId,
        name: 'grocery_delivery_utility',
        language: 'en_US',
        category: 'MARKETING',
        status: 'APPROVED',
        variableCount: 0,
        components: [
          { type: 'HEADER', format: 'IMAGE' },
          { type: 'BODY', text: 'Free delivery for all online orders with Jasper’s Market' },
          { type: 'BUTTONS', buttons: [{ type: 'URL', text: 'Get free delivery' }] },
        ],
      },
      {
        tenantId: tenantAId,
        name: 'recipe_media_carousel',
        language: 'en_US',
        category: 'MARKETING',
        status: 'APPROVED',
        variableCount: 0,
        components: [
          { type: 'BODY', text: 'Our in-house chefs have prepared some delicious and fresh summer recipes.' },
          {
            type: 'CAROUSEL',
            cards: [
              {
                components: [
                  { type: 'HEADER', format: 'IMAGE' },
                  { type: 'BODY', text: 'Simple and Healthy Sheet Pan Dinner to Feed the Whole Family' },
                  { type: 'BUTTONS', buttons: [{ type: 'URL', text: 'Get this recipe' }] },
                ],
              },
              {
                components: [
                  { type: 'HEADER', format: 'IMAGE' },
                  { type: 'BODY', text: '3 Plant-Powered Salad Bowls to Fuel Your Week' },
                  { type: 'BUTTONS', buttons: [{ type: 'URL', text: 'Get this recipe' }] },
                ],
              },
            ],
          },
        ],
      },
      {
        tenantId: tenantAId,
        name: 'strawberries_limited_offer',
        language: 'en_US',
        category: 'MARKETING',
        status: 'APPROVED',
        variableCount: 0,
        components: [
          { type: 'HEADER', format: 'IMAGE' },
          { type: 'LIMITED_TIME_OFFER', limited_time_offer: { text: 'Expiring offer!', has_expiration: true } },
          { type: 'BODY', text: "Fresh strawberries at Jasper's Market are now 20% off! Get them while they last" },
          {
            type: 'BUTTONS',
            buttons: [
              { type: 'COPY_CODE', example: 'BERRIES20' },
              { type: 'URL', text: 'Shop now' },
            ],
          },
        ],
      },
    ]);
  });

  suite.beforeEach(() => {
    outboundSends.length = 0;
  });

  suite.after(async () => {
    (whatsappOutboundService as any).sendTextMessage = originalSendTextMessage;
    (whatsappOutboundService as any).sendTemplateMessage = originalSendTemplateMessage;
    (whatsappOutboundService as any).sendInteractiveButtonMessage = originalSendInteractive;
    if (mongod) {
      await mongoose.disconnect();
      await mongod.stop();
    }
  });

  // --------------------------------------------------------------------------
  // TEST 1: Starter Preset Retrieval & Configurable Structure
  // --------------------------------------------------------------------------
  await suite.test('1. Starter preset returns Jasper’s Market inspired defaults without hardcoded production lock', async () => {
    const preset = interactiveExperienceService.getJaspersMarketPreset();

    assert.ok(preset.name.includes("Jasper's Market"));
    assert.strictEqual(preset.welcomeMessage.buttons.length, 3);
    assert.strictEqual(preset.welcomeMessage.buttons[0].id, 'reply-interactive-with-media');
    assert.strictEqual(preset.welcomeMessage.buttons[0].title, 'Shop online');
    assert.strictEqual(preset.welcomeMessage.buttons[1].id, 'reply-media-card-carousel');
    assert.strictEqual(preset.welcomeMessage.buttons[1].title, 'Get recipe ideas');
    assert.strictEqual(preset.welcomeMessage.buttons[2].id, 'reply-offer');
    assert.strictEqual(preset.welcomeMessage.buttons[2].title, 'Current promo');
    assert.strictEqual(preset.buttonActions.length, 3);
    assert.strictEqual(preset.buttonActions[0].buttonId, 'reply-interactive-with-media');
    assert.strictEqual(preset.buttonActions[0].actionType, 'TEMPLATE');
    assert.strictEqual(preset.buttonActions[0].templateName, 'grocery_delivery_utility');
    assert.strictEqual(preset.buttonActions[1].buttonId, 'reply-media-card-carousel');
    assert.strictEqual(preset.buttonActions[1].actionType, 'TEMPLATE');
    assert.strictEqual(preset.buttonActions[1].templateName, 'recipe_media_carousel');
    assert.strictEqual(preset.buttonActions[2].buttonId, 'reply-offer');
    assert.strictEqual(preset.buttonActions[2].actionType, 'TEMPLATE');
    assert.strictEqual(preset.buttonActions[2].templateName, 'strawberries_limited_offer');
    assert.strictEqual(preset.buttonActions[2].templateCouponCode, 'BERRIES20');
    assert.strictEqual(preset.fallbackAction.enabled, true);
  });

  // --------------------------------------------------------------------------
  // TEST 2: Experience Creation with Validation & Tenant Isolation
  // --------------------------------------------------------------------------
  await suite.test('2. Experience creation enforces tenant scoping and button constraints (<= 3 buttons, <= 20 chars)', async () => {
    // A: Invalid button count (> 3)
    await assert.rejects(
      async () => {
        await interactiveExperienceService.createExperience(tenantAId, {
          name: 'Too Many Buttons',
          welcomeMessage: {
            bodyText: 'Welcome!',
            buttons: [
              { id: 'b1', title: 'Btn 1' },
              { id: 'b2', title: 'Btn 2' },
              { id: 'b3', title: 'Btn 3' },
              { id: 'b4', title: 'Btn 4' },
            ],
          },
          buttonActions: [],
        });
      },
      /maximum of 3 quick-reply buttons/i
    );

    // B: Invalid button title length (> 20 chars)
    await assert.rejects(
      async () => {
        await interactiveExperienceService.createExperience(tenantAId, {
          name: 'Button Title Too Long',
          welcomeMessage: {
            bodyText: 'Welcome!',
            buttons: [{ id: 'b1', title: 'This title is definitely longer than twenty characters' }],
          },
          buttonActions: [],
        });
      },
      /exceeds maximum length of 20 characters/i
    );

    // C: Valid creation for Tenant Alpha
    const validExperience = await interactiveExperienceService.createExperience(tenantAId, {
      name: "Alpha Market Journey",
      description: "Welcome journey for Alpha Market customers",
      enabled: true,
      triggerKeywords: ['start', 'menu', 'deals', 'hi'],
      welcomeMessage: {
        headerText: 'Welcome to Alpha Market',
        bodyText: 'Fresh produce delivered daily! What would you like to explore today?',
        footerText: 'Choose an option:',
        buttons: [
          { id: 'shop_now', title: 'Shop now' },
          { id: 'recipes', title: 'Explore recipes' },
          { id: 'offers', title: 'View offers' },
        ],
      },
      buttonActions: [
        {
          buttonId: 'shop_now',
          actionType: 'TEXT',
          textMessage: 'Visit https://alphamarket.example.com to start shopping!',
        },
        {
          buttonId: 'recipes',
          actionType: 'TEXT',
          textMessage: 'Here are the fresh seasonal recipes: https://alphamarket.example.com/recipes',
        },
        {
          buttonId: 'offers',
          actionType: 'TEMPLATE',
          templateId: approvedTemplateA._id,
        },
      ],
      fallbackAction: {
        enabled: true,
        actionType: 'TEXT',
        textMessage: 'Sorry, we did not recognize that option. Please tap one of the buttons above.',
      },
    });

    assert.ok(validExperience._id);
    assert.strictEqual(validExperience.tenantId.toString(), tenantAId.toString());
    assert.strictEqual(validExperience.welcomeMessage.buttons.length, 3);
  });

  // --------------------------------------------------------------------------
  // TEST 3: Template Status & Cross-Tenant Validation on Configuration
  // --------------------------------------------------------------------------
  await suite.test('3. Rejects configuration referencing pending, rejected, or cross-tenant templates', async () => {
    // A: Attempting to associate with a PENDING template
    await assert.rejects(
      async () => {
        await interactiveExperienceService.createExperience(tenantAId, {
          name: 'Pending Template Journey',
          welcomeMessage: {
            bodyText: 'Welcome!',
            buttons: [{ id: 'deals', title: 'Deals' }],
          },
          buttonActions: [
            {
              buttonId: 'deals',
              actionType: 'TEMPLATE',
              templateId: pendingTemplateA._id,
            },
          ],
        });
      },
      /Only APPROVED templates are eligible/i
    );

    // B: Attempting to associate with a template belonging to Tenant Alpha from Tenant Beta
    await assert.rejects(
      async () => {
        await interactiveExperienceService.createExperience(tenantBId, {
          name: 'Cross Tenant Template Journey',
          welcomeMessage: {
            bodyText: 'Welcome!',
            buttons: [{ id: 'deals', title: 'Deals' }],
          },
          buttonActions: [
            {
              buttonId: 'deals',
              actionType: 'TEMPLATE',
              templateId: approvedTemplateA._id, // Belongs to Tenant Alpha!
            },
          ],
        });
      },
      /Referenced template not found or does not belong to this tenant/i
    );
  });

  // --------------------------------------------------------------------------
  // TEST 4: Known Button Reply Routes to Configured Action
  // --------------------------------------------------------------------------
  await suite.test('4. Inbound interactive button reply routes to the correct configured action', async () => {
    const inboundMessageDoc: any = {
      _id: new Types.ObjectId(),
      tenantId: tenantAId,
      direction: 'INBOUND',
      type: 'INTERACTIVE',
      content: {
        text: 'Shop now',
        interactive: {
          type: 'button_reply',
          buttonReply: { id: 'shop_now', title: 'Shop now' },
        },
      },
    };

    const rawMessage = {
      type: 'interactive',
      interactive: {
        type: 'button_reply',
        button_reply: { id: 'shop_now', title: 'Shop now' },
      },
    };

    const result = await interactiveExperienceService.processInboundExperience({
      tenantId: tenantAId,
      contact: contactA,
      conversation: convA,
      messageDoc: inboundMessageDoc,
      whatsappNumberId: numberA._id,
      rawMessage,
    });

    assert.strictEqual(result.triggered, true);
    assert.strictEqual(result.buttonId, 'shop_now');
    assert.strictEqual(result.actionExecuted, 'TEXT');

    assert.strictEqual(outboundSends.length, 1);
    assert.strictEqual(outboundSends[0].type, 'TEXT');
    assert.ok(outboundSends[0].message.includes('https://alphamarket.example.com'));
    assert.strictEqual(outboundSends[0].to, contactA.phone);
    assert.strictEqual(outboundSends[0].source, 'AUTOMATION');
  });

  // --------------------------------------------------------------------------
  // TEST 5: Button Action Sending Approved Template
  // --------------------------------------------------------------------------
  await suite.test('5. Inbound interactive reply for template button dispatches approved template', async () => {
    const inboundMessageDoc: any = {
      _id: new Types.ObjectId(),
      tenantId: tenantAId,
      direction: 'INBOUND',
      type: 'INTERACTIVE',
      content: {
        text: 'View offers',
        interactive: {
          type: 'button_reply',
          buttonReply: { id: 'offers', title: 'View offers' },
        },
      },
    };

    const rawMessage = {
      type: 'interactive',
      interactive: {
        type: 'button_reply',
        button_reply: { id: 'offers', title: 'View offers' },
      },
    };

    const result = await interactiveExperienceService.processInboundExperience({
      tenantId: tenantAId,
      contact: contactA,
      conversation: convA,
      messageDoc: inboundMessageDoc,
      whatsappNumberId: numberA._id,
      rawMessage,
    });

    assert.strictEqual(result.triggered, true);
    assert.strictEqual(result.buttonId, 'offers');
    assert.strictEqual(result.actionExecuted, 'TEMPLATE');

    assert.strictEqual(outboundSends.length, 1);
    assert.strictEqual(outboundSends[0].type, 'TEMPLATE');
    assert.strictEqual(outboundSends[0].templateId.toString(), approvedTemplateA._id.toString());
    assert.strictEqual(outboundSends[0].templateName, approvedTemplateA.name);
  });

  // --------------------------------------------------------------------------
  // TEST 6: Unknown Button Reply Triggers Fallback
  // --------------------------------------------------------------------------
  await suite.test('6. Unknown or unrecognized button ID triggers configured fallback response', async () => {
    const inboundMessageDoc: any = {
      _id: new Types.ObjectId(),
      tenantId: tenantAId,
      direction: 'INBOUND',
      type: 'INTERACTIVE',
      content: {
        text: 'Mystery Button',
        interactive: {
          type: 'button_reply',
          buttonReply: { id: 'unknown_option_999', title: 'Mystery' },
        },
      },
    };

    const rawMessage = {
      type: 'interactive',
      interactive: {
        type: 'button_reply',
        button_reply: { id: 'unknown_option_999', title: 'Mystery' },
      },
    };

    const result = await interactiveExperienceService.processInboundExperience({
      tenantId: tenantAId,
      contact: contactA,
      conversation: convA,
      messageDoc: inboundMessageDoc,
      whatsappNumberId: numberA._id,
      rawMessage,
    });

    assert.strictEqual(result.triggered, true);
    assert.strictEqual(result.actionExecuted, 'FALLBACK_TEXT');

    assert.strictEqual(outboundSends.length, 1);
    assert.ok(outboundSends[0].message.includes('Sorry, we did not recognize that option'));
  });

  // --------------------------------------------------------------------------
  // TEST 7: Opt-Out and Bot-Paused Suppression
  // --------------------------------------------------------------------------
  await suite.test('7. Suppresses interactive actions when contact is opted out or bot is paused', async () => {
    // A: Opted out contact
    const optedOutContact: any = { ...contactA, optedOut: true };
    const inboundMessageDoc: any = {
      _id: new Types.ObjectId(),
      tenantId: tenantAId,
      direction: 'INBOUND',
      type: 'INTERACTIVE',
      content: { text: 'Shop now' },
    };

    const resultA = await interactiveExperienceService.processInboundExperience({
      tenantId: tenantAId,
      contact: optedOutContact,
      conversation: convA,
      messageDoc: inboundMessageDoc,
      whatsappNumberId: numberA._id,
      rawMessage: {
        type: 'interactive',
        interactive: { type: 'button_reply', button_reply: { id: 'shop_now', title: 'Shop now' } },
      },
    });

    assert.strictEqual(resultA.triggered, false);
    assert.strictEqual(resultA.skippedReason, 'Contact is opted out');
    assert.strictEqual(outboundSends.length, 0);

    // B: Bot paused conversation
    const pausedConv: any = {
      ...convA,
      isBotPaused: true,
      botPausedUntil: new Date(Date.now() + 600000),
    };

    const resultB = await interactiveExperienceService.processInboundExperience({
      tenantId: tenantAId,
      contact: contactA,
      conversation: pausedConv,
      messageDoc: inboundMessageDoc,
      whatsappNumberId: numberA._id,
      rawMessage: {
        type: 'interactive',
        interactive: { type: 'button_reply', button_reply: { id: 'shop_now', title: 'Shop now' } },
      },
    });

    assert.strictEqual(resultB.triggered, false);
    assert.strictEqual(resultB.skippedReason, 'Bot paused for human agent');
    assert.strictEqual(outboundSends.length, 0);
  });

  // --------------------------------------------------------------------------
  // TEST 8: Disabled Experience Prevents Future Sends
  // --------------------------------------------------------------------------
  await suite.test('8. Disabling an experience prevents future actions from executing', async () => {
    // Disable experience
    const exps = await InteractiveExperience.find({ tenantId: tenantAId });
    for (const e of exps) {
      e.enabled = false;
      await e.save();
    }

    const inboundMessageDoc: any = {
      _id: new Types.ObjectId(),
      tenantId: tenantAId,
      direction: 'INBOUND',
      type: 'INTERACTIVE',
      content: { text: 'Shop now' },
    };

    const result = await interactiveExperienceService.processInboundExperience({
      tenantId: tenantAId,
      contact: contactA,
      conversation: convA,
      messageDoc: inboundMessageDoc,
      whatsappNumberId: numberA._id,
      rawMessage: {
        type: 'interactive',
        interactive: { type: 'button_reply', button_reply: { id: 'shop_now', title: 'Shop now' } },
      },
    });

    assert.strictEqual(result.triggered, false);
    assert.strictEqual(result.skippedReason, 'No enabled experience found');
    assert.strictEqual(outboundSends.length, 0);

    // Re-enable for subsequent tests
    for (const e of exps) {
      e.enabled = true;
      await e.save();
    }
  });

  // --------------------------------------------------------------------------
  // TEST 9: Keyword Trigger Sends Welcome Interactive Experience
  // --------------------------------------------------------------------------
  await suite.test('9. Inbound text matching trigger keywords dispatches the welcome interactive buttons message', async () => {
    const inboundMessageDoc: any = {
      _id: new Types.ObjectId(),
      tenantId: tenantAId,
      direction: 'INBOUND',
      type: 'TEXT',
      content: { text: 'hi' },
    };

    const result = await interactiveExperienceService.processInboundExperience({
      tenantId: tenantAId,
      contact: contactA,
      conversation: convA,
      messageDoc: inboundMessageDoc,
      whatsappNumberId: numberA._id,
      rawMessage: { type: 'text', text: { body: 'hi' } },
    });

    assert.strictEqual(result.triggered, true);
    assert.strictEqual(result.actionExecuted, 'SEND_WELCOME_INTERACTIVE');

    assert.strictEqual(outboundSends.length, 1);
    assert.strictEqual(outboundSends[0].type, 'INTERACTIVE');
    assert.strictEqual(outboundSends[0].buttons.length, 3);
    assert.ok(outboundSends[0].bodyText.includes('Fresh produce delivered daily'));
    assert.strictEqual(outboundSends[0].to, contactA.phone);
  });

  // --------------------------------------------------------------------------
  // TEST 10: Cross-Tenant Isolation on Execution & Retrieval
  // --------------------------------------------------------------------------
  await suite.test('10. Cross-tenant experience queries and execution are strictly isolated', async () => {
    // Tenant Beta should not see Tenant Alpha's experiences
    const betaExperiences = await interactiveExperienceService.listExperiences(tenantBId);
    assert.strictEqual(betaExperiences.length, 0);

    const alphaExperiences = await interactiveExperienceService.listExperiences(tenantAId);
    assert.strictEqual(alphaExperiences.length, 1);

    // Tenant Beta cannot get Tenant Alpha's experience
    const crossExp = await interactiveExperienceService.getExperience(tenantBId, alphaExperiences[0]._id);
    assert.strictEqual(crossExp, null);

    // Inbound reply for Tenant Beta does not trigger Tenant Alpha's experience
    const inboundMessageDocBeta: any = {
      _id: new Types.ObjectId(),
      tenantId: tenantBId,
      direction: 'INBOUND',
      type: 'INTERACTIVE',
      content: { text: 'Shop now' },
    };

    const result = await interactiveExperienceService.processInboundExperience({
      tenantId: tenantBId,
      contact: contactB,
      conversation: convB,
      messageDoc: inboundMessageDocBeta,
      whatsappNumberId: new Types.ObjectId(),
      rawMessage: {
        type: 'interactive',
        interactive: { type: 'button_reply', button_reply: { id: 'shop_now', title: 'Shop now' } },
      },
    });

    assert.strictEqual(result.triggered, false);
    assert.strictEqual(result.skippedReason, 'No enabled experience found');
    assert.strictEqual(outboundSends.length, 0);
  });

  // --------------------------------------------------------------------------
  // TEST 11: Human Handoff Button Action
  // --------------------------------------------------------------------------
  await suite.test('11. Human handoff button action pauses bot for specified window and assigns conversation', async () => {
    const testAgentId = new Types.ObjectId();

    // Create experience with human handoff button
    const handoffExp = await interactiveExperienceService.createExperience(tenantAId, {
      name: 'Support Handoff Journey',
      welcomeMessage: {
        bodyText: 'Need help from a real human?',
        buttons: [{ id: 'talk_agent', title: 'Talk to Agent' }],
      },
      buttonActions: [
        {
          buttonId: 'talk_agent',
          actionType: 'HUMAN_HANDOFF',
          handoffMinutes: 45,
          agentId: testAgentId,
        },
      ],
    });

    const inboundMsg: any = {
      _id: new Types.ObjectId(),
      tenantId: tenantAId,
      direction: 'INBOUND',
      type: 'INTERACTIVE',
      content: { text: 'Talk to Agent' },
    };

    const result = await interactiveExperienceService.processInboundExperience({
      tenantId: tenantAId,
      contact: contactA,
      conversation: convA,
      messageDoc: inboundMsg,
      whatsappNumberId: numberA._id,
      rawMessage: {
        type: 'interactive',
        interactive: { type: 'button_reply', button_reply: { id: 'talk_agent', title: 'Talk to Agent' } },
      },
    });

    assert.strictEqual(result.triggered, true);
    assert.strictEqual(result.actionExecuted, 'HUMAN_HANDOFF');

    // Verify conversation was updated with bot pause and agent assignment
    const updatedConv = await Conversation.findById(convA._id);
    assert.strictEqual(updatedConv?.isBotPaused, true);
    assert.strictEqual(updatedConv?.assignmentStatus, 'ASSIGNED');
    assert.strictEqual(updatedConv?.assignedAgentId?.toString(), testAgentId.toString());

    // Clean up pause state for subsequent tests
    await Conversation.updateOne(
      { _id: convA._id, tenantId: tenantAId },
      { $set: { isBotPaused: false, botPausedUntil: null } }
    );
    await InteractiveExperience.deleteOne({ _id: handoffExp._id });
  });

  // --------------------------------------------------------------------------
  // TEST 12: Missing Credentials Fails Safely
  // --------------------------------------------------------------------------
  await suite.test('12. Missing or unconfigured tenant credentials fails safely without global fallback', async () => {
    // Restore real sendInteractiveButtonMessage for this unit check
    (whatsappOutboundService as any).sendInteractiveButtonMessage = originalSendInteractive;

    // Number with non-existent account
    const orphanNumber = await WhatsAppNumber.create({
      tenantId: tenantBId,
      whatsappAccountId: new Types.ObjectId(),
      phoneNumberId: `orphan_pn_${Date.now()}`,
      displayPhoneNumber: '+15550000000',
      verifiedName: 'Orphan Biz',
      qualityRating: 'GREEN',
      codeVerificationStatus: 'VERIFIED',
    });

    await assert.rejects(
      async () => {
        await whatsappOutboundService.sendInteractiveButtonMessage({
          tenantId: tenantBId,
          whatsappNumberId: orphanNumber._id,
          to: '+15554567890',
          bodyText: 'Hello from test',
          buttons: [{ id: 'b1', title: 'Test' }],
        });
      },
      /WhatsAppAccount not found/i
    );

    // Re-mock for safety
    (whatsappOutboundService as any).sendInteractiveButtonMessage = async (options: any) => {
      outboundSends.push({ type: 'INTERACTIVE', ...options });
      return {
        success: true,
        messageId: `wamid.mock_interactive_${Date.now()}`,
        status: 'sent',
      };
    };
  });

  // --------------------------------------------------------------------------
  // TEST 13: Malformed or Unsupported Interactive Payloads Handled Safely
  // --------------------------------------------------------------------------
  await suite.test('13. Malformed, empty, or unsupported interactive payloads fail safely without crash', async () => {
    const inboundMsg: any = {
      _id: new Types.ObjectId(),
      tenantId: tenantAId,
      direction: 'INBOUND',
      type: 'INTERACTIVE',
      content: {},
    };

    // Missing interactive object entirely
    const res1 = await interactiveExperienceService.processInboundExperience({
      tenantId: tenantAId,
      contact: contactA,
      conversation: convA,
      messageDoc: inboundMsg,
      whatsappNumberId: numberA._id,
      rawMessage: { type: 'interactive' },
    });
    assert.strictEqual(res1.triggered, false);

    // Empty button reply object
    const res2 = await interactiveExperienceService.processInboundExperience({
      tenantId: tenantAId,
      contact: contactA,
      conversation: convA,
      messageDoc: inboundMsg,
      whatsappNumberId: numberA._id,
      rawMessage: { type: 'interactive', interactive: { type: 'button_reply' } },
    });
    assert.strictEqual(res2.triggered, false);
    assert.strictEqual(outboundSends.length, 0);
  });

  // --------------------------------------------------------------------------
  // TEST 14: RBAC & Permissions Enforcement
  // --------------------------------------------------------------------------
  await suite.test('14. RBAC middleware restricts experience mutations to ADMIN role', async () => {
    const adminGuard = requireRole('ADMIN');

    // Agent user attempt
    const mockAgentReq: any = {
      user: { id: new Types.ObjectId(), tenantId: tenantAId, role: 'AGENT' },
    };
    let agentDenied = false;
    let agentStatusCode = 0;
    const mockResA: any = {
      status: (code: number) => {
        agentStatusCode = code;
        return {
          json: (body: any) => {
            if (code === 403) agentDenied = true;
          },
        };
      },
    };
    let agentNextCalled = false;
    adminGuard(mockAgentReq, mockResA, () => {
      agentNextCalled = true;
    });

    assert.strictEqual(agentDenied, true);
    assert.strictEqual(agentStatusCode, 403);
    assert.strictEqual(agentNextCalled, false);

    // Admin user attempt
    const mockAdminReq: any = {
      user: { id: new Types.ObjectId(), tenantId: tenantAId, role: 'ADMIN' },
    };
    let adminNextCalled = false;
    adminGuard(mockAdminReq, {} as any, () => {
      adminNextCalled = true;
    });

    assert.strictEqual(adminNextCalled, true);
  });

  // --------------------------------------------------------------------------
  // TEST 15: Controller CRUD & Test Send Operations
  // --------------------------------------------------------------------------
  await suite.test('15. Controller handlers process experience lifecycle and test send', async () => {
    // A: Preset endpoint
    let presetData: any = null;
    const mockResPreset: any = {
      status: (code: number) => ({
        json: (data: any) => {
          presetData = data;
        },
      }),
    };
    await getPreset({} as any, mockResPreset);
    assert.ok(presetData.success);
    assert.ok(presetData.preset.welcomeMessage);

    // B: Create experience via controller
    let createdExp: any = null;
    const mockCreateReq: any = {
      tenantId: tenantAId,
      body: {
        name: 'Controller Test Journey',
        welcomeMessage: {
          bodyText: 'Hello from controller test!',
          buttons: [{ id: 'b1', title: 'Option 1' }],
        },
        buttonActions: [
          {
            buttonId: 'b1',
            actionType: 'TEXT',
            textMessage: 'Option 1 acknowledged.',
          },
        ],
      },
    };
    const mockResCreate: any = {
      status: (code: number) => ({
        json: (data: any) => {
          createdExp = data.experience;
        },
      }),
    };
    await createExperience(mockCreateReq, mockResCreate);
    assert.ok(createdExp);
    assert.strictEqual(createdExp.name, 'Controller Test Journey');

    // C: Toggle experience
    let toggledExp: any = null;
    const mockToggleReq: any = {
      tenantId: tenantAId,
      params: { id: createdExp._id.toString() },
    };
    const mockResToggle: any = {
      status: (code: number) => ({
        json: (data: any) => {
          toggledExp = data.experience;
        },
      }),
    };
    await toggleExperience(mockToggleReq, mockResToggle);
    assert.strictEqual(toggledExp.enabled, false);

    // D: Test send welcome message
    let testSendResult: any = null;
    const mockSendReq: any = {
      tenantId: tenantAId,
      params: { id: createdExp._id.toString() },
      body: { to: '+15559876543' },
    };
    const mockResSend: any = {
      status: (code: number) => ({
        json: (data: any) => {
          testSendResult = data;
        },
      }),
    };
    await testSendExperience(mockSendReq, mockResSend);
    assert.ok(testSendResult.success);

    // E: Delete experience
    let deleteResult: any = null;
    const mockDeleteReq: any = {
      tenantId: tenantAId,
      params: { id: createdExp._id.toString() },
    };
    const mockResDelete: any = {
      status: (code: number) => ({
        json: (data: any) => {
          deleteResult = data;
        },
      }),
    };
    await deleteExperience(mockDeleteReq, mockResDelete);
    assert.ok(deleteResult.success);
  });

  // --------------------------------------------------------------------------
  // TEST 16: Button Reply Routes Directly to Interactive Experience & Bypasses AutoReply
  // --------------------------------------------------------------------------
  await suite.test('16. Button reply routes directly to Interactive Experience and bypasses AutoReply rules', async () => {
    const autoReplyRule = await AutoReplyRule.create({
      tenantId: tenantAId,
      name: 'Conflict Catch-All AutoReply',
      enabled: true,
      priority: 1,
      triggerType: 'KEYWORD',
      keywords: ['shop_online', 'shop online'],
      matchType: 'CONTAINS',
      businessHoursPolicy: 'ALWAYS',
      actions: {
        sendReply: {
          enabled: true,
          message: 'AutoReply response: This should NOT be sent on button reply!',
        },
      },
      stopProcessing: true,
    });

    const exp = await InteractiveExperience.create({
      tenantId: tenantAId,
      name: 'Button Precedence Journey',
      enabled: true,
      triggerKeywords: ['store'],
      welcomeMessage: {
        bodyText: 'Welcome!',
        buttons: [{ id: 'shop_online', title: 'Shop Online' }],
      },
      buttonActions: [
        {
          buttonId: 'shop_online',
          actionType: 'TEXT',
          textMessage: 'Interactive Experience button reply received: Shopping catalog opening!',
        },
      ],
    });

    const msgId = `wamid.btn_test_${Date.now()}`;
    const event = {
      messageId: msgId,
      senderWaId: contactA.phone,
      senderProfileName: 'Alice Shopper',
      phoneNumberId: numberA.phoneNumberId,
      displayPhoneNumber: numberA.displayPhoneNumber,
      wabaId: accountA.wabaId,
      timestamp: String(Math.floor(Date.now() / 1000)),
      messageType: 'interactive',
      textBody: 'Shop Online',
      rawMessage: {
        from: contactA.phone,
        id: msgId,
        timestamp: String(Math.floor(Date.now() / 1000)),
        type: 'interactive',
        interactive: {
          type: 'button_reply',
          button_reply: { id: 'shop_online', title: 'Shop Online' },
        },
      },
    };

    await whatsappWebhookProcessor.processIncomingMessage(event as any);

    const replies = outboundSends.filter((s) => s.to === contactA.phone);
    assert.strictEqual(replies.length, 1);
    assert.strictEqual(replies[0].type, 'TEXT');
    assert.strictEqual(
      replies[0].message,
      'Interactive Experience button reply received: Shopping catalog opening!'
    );

    await AutoReplyRule.deleteOne({ _id: autoReplyRule._id });
    await InteractiveExperience.deleteOne({ _id: exp._id });
  });

  // --------------------------------------------------------------------------
  // TEST 17: Conflicting AutoReply Rule with sendReply Suppresses Interactive Welcome
  // --------------------------------------------------------------------------
  await suite.test('17. Conflicting AutoReply rule with sendReply suppresses Interactive Experience welcome', async () => {
    const autoReplyRule = await AutoReplyRule.create({
      tenantId: tenantAId,
      name: 'Welcome AutoReply',
      enabled: true,
      priority: 1,
      triggerType: 'KEYWORD',
      keywords: ['welcome'],
      matchType: 'EXACT',
      businessHoursPolicy: 'ALWAYS',
      actions: {
        sendReply: {
          enabled: true,
          message: 'Hello from AutoReply!',
        },
      },
      stopProcessing: true,
    });

    const exp = await InteractiveExperience.create({
      tenantId: tenantAId,
      name: 'Welcome Interactive Experience',
      enabled: true,
      triggerKeywords: ['welcome'],
      welcomeMessage: {
        bodyText: 'Interactive Welcome Menu',
        buttons: [{ id: 'opt1', title: 'Option 1' }],
      },
      buttonActions: [],
    });

    const msgId = `wamid.welcome_conflict_${Date.now()}`;
    const event = {
      messageId: msgId,
      senderWaId: contactA.phone,
      senderProfileName: 'Alice Shopper',
      phoneNumberId: numberA.phoneNumberId,
      displayPhoneNumber: numberA.displayPhoneNumber,
      wabaId: accountA.wabaId,
      timestamp: String(Math.floor(Date.now() / 1000)),
      messageType: 'text',
      textBody: 'welcome',
      rawMessage: {
        from: contactA.phone,
        id: msgId,
        timestamp: String(Math.floor(Date.now() / 1000)),
        type: 'text',
        text: { body: 'welcome' },
      },
    };

    await whatsappWebhookProcessor.processIncomingMessage(event as any);

    const replies = outboundSends.filter((s) => s.to === contactA.phone);
    assert.strictEqual(replies.length, 1);
    assert.strictEqual(replies[0].type, 'TEXT');
    assert.strictEqual(replies[0].message, 'Hello from AutoReply!');

    await AutoReplyRule.deleteOne({ _id: autoReplyRule._id });
    await InteractiveExperience.deleteOne({ _id: exp._id });
  });

  // --------------------------------------------------------------------------
  // TEST 18: Non-reply AutoReply Rule (Tagging Only) Allows Interactive Welcome
  // --------------------------------------------------------------------------
  await suite.test('18. Non-reply AutoReply rule (tagging only) allows Interactive Experience welcome dispatch', async () => {
    const autoReplyRule = await AutoReplyRule.create({
      tenantId: tenantAId,
      name: 'Tagging Only Rule',
      enabled: true,
      priority: 1,
      triggerType: 'KEYWORD',
      keywords: ['explore'],
      matchType: 'EXACT',
      businessHoursPolicy: 'ALWAYS',
      actions: {
        addTags: {
          enabled: true,
          tags: ['curious_shopper'],
        },
      },
      stopProcessing: false,
    });

    const exp = await InteractiveExperience.create({
      tenantId: tenantAId,
      name: 'Explore Experience',
      enabled: true,
      triggerKeywords: ['explore'],
      welcomeMessage: {
        bodyText: 'Explore Jasper’s Market Catalog',
        buttons: [{ id: 'browse_fresh', title: 'Browse Fresh' }],
      },
      buttonActions: [],
    });

    const msgId = `wamid.explore_tag_${Date.now()}`;
    const event = {
      messageId: msgId,
      senderWaId: contactA.phone,
      senderProfileName: 'Alice Shopper',
      phoneNumberId: numberA.phoneNumberId,
      displayPhoneNumber: numberA.displayPhoneNumber,
      wabaId: accountA.wabaId,
      timestamp: String(Math.floor(Date.now() / 1000)),
      messageType: 'text',
      textBody: 'explore',
      rawMessage: {
        from: contactA.phone,
        id: msgId,
        timestamp: String(Math.floor(Date.now() / 1000)),
        type: 'text',
        text: { body: 'explore' },
      },
    };

    await whatsappWebhookProcessor.processIncomingMessage(event as any);

    const updatedContact = await Contact.findById(contactA._id);
    assert.ok(updatedContact?.tags?.includes('curious_shopper'));

    const replies = outboundSends.filter((s) => s.to === contactA.phone);
    assert.strictEqual(replies.length, 1);
    assert.strictEqual(replies[0].type, 'INTERACTIVE');
    assert.strictEqual(replies[0].bodyText, 'Explore Jasper’s Market Catalog');

    await AutoReplyRule.deleteOne({ _id: autoReplyRule._id });
    await InteractiveExperience.deleteOne({ _id: exp._id });
  });

  // --------------------------------------------------------------------------
  // TEST 19: Overlapping Keywords Deterministic Resolution
  // --------------------------------------------------------------------------
  await suite.test('19. Overlapping trigger keywords resolve deterministically by match type, specificity, and timestamp', async () => {
    const timeBase = Date.now();
    const expGeneric = await InteractiveExperience.create({
      tenantId: tenantAId,
      name: 'Generic Pizza Journey',
      enabled: true,
      triggerKeywords: ['pizza'],
      welcomeMessage: { bodyText: 'Generic Pizza Menu', buttons: [{ id: 'p1', title: 'P1' }] },
      buttonActions: [],
      updatedAt: new Date(timeBase - 10000),
    });

    const expSpecific = await InteractiveExperience.create({
      tenantId: tenantAId,
      name: 'Specific Pizza Margherita Journey',
      enabled: true,
      triggerKeywords: ['pizza margherita'],
      welcomeMessage: { bodyText: 'Margherita Special Menu', buttons: [{ id: 'm1', title: 'M1' }] },
      buttonActions: [],
      updatedAt: new Date(timeBase - 5000),
    });

    const experiences = await InteractiveExperience.find({ tenantId: tenantAId, enabled: true });

    // 1. "pizza margherita" matches expSpecific (exact match and longer)
    const match1 = interactiveExperienceService.findMatchingExperience(experiences, 'pizza margherita');
    assert.ok(match1);
    assert.strictEqual(String(match1.experience._id), String(expSpecific._id));
    assert.strictEqual(match1.matchType, 'EXACT');

    // 2. "pizza" matches expGeneric (exact match)
    const match2 = interactiveExperienceService.findMatchingExperience(experiences, 'pizza');
    assert.ok(match2);
    assert.strictEqual(String(match2.experience._id), String(expGeneric._id));
    assert.strictEqual(match2.matchType, 'EXACT');

    // 3. "pizza with extra cheese" matches expGeneric (prefix match)
    const match3 = interactiveExperienceService.findMatchingExperience(experiences, 'pizza with extra cheese');
    assert.ok(match3);
    assert.strictEqual(String(match3.experience._id), String(expGeneric._id));
    assert.strictEqual(match3.matchType, 'PREFIX');

    // 4. Tie breaker: same score -> later updatedAt wins
    const expTieOld = await InteractiveExperience.create({
      tenantId: tenantAId,
      name: 'Deals Journey Old',
      enabled: true,
      triggerKeywords: ['deals'],
      welcomeMessage: { bodyText: 'Old Deals', buttons: [{ id: 'd1', title: 'D1' }] },
      buttonActions: [],
      updatedAt: new Date(timeBase - 5000),
    });
    const expTieNew = await InteractiveExperience.create({
      tenantId: tenantAId,
      name: 'Deals Journey New',
      enabled: true,
      triggerKeywords: ['deals'],
      welcomeMessage: { bodyText: 'New Deals', buttons: [{ id: 'd2', title: 'D2' }] },
      buttonActions: [],
      updatedAt: new Date(timeBase),
    });

    expTieOld.updatedAt = new Date(timeBase - 5000);
    expTieNew.updatedAt = new Date(timeBase);
    const tieExperiences = [expTieOld, expTieNew];
    const tieMatch = interactiveExperienceService.findMatchingExperience(tieExperiences, 'deals');
    assert.ok(tieMatch);
    assert.strictEqual(String(tieMatch.experience._id), String(expTieNew._id));

    await InteractiveExperience.deleteMany({
      _id: { $in: [expGeneric._id, expSpecific._id, expTieOld._id, expTieNew._id] },
    });
  });

  // --------------------------------------------------------------------------
  // TEST 20: Template Compatibility and Parity Validation
  // --------------------------------------------------------------------------
  await suite.test('20. Template validation strictly rejects missing variables, unsupported media headers, and carousel formats', async () => {
    // 1. Template requiring 2 variables
    const multiVarTemplate = await Template.create({
      tenantId: tenantAId,
      name: 'order_status_update',
      language: 'en_US',
      category: 'UTILITY',
      status: 'APPROVED',
      variableCount: 2,
      components: [
        { type: 'BODY', text: 'Hi {{1}}, your order {{2}} has shipped!' },
      ],
    });

    await assert.rejects(
      async () => {
        await interactiveExperienceService.createExperience(tenantAId, {
          name: 'Invalid Var Journey',
          welcomeMessage: { bodyText: 'Welcome', buttons: [{ id: 'btn_status', title: 'Status' }] },
          buttonActions: [
            {
              buttonId: 'btn_status',
              actionType: 'TEMPLATE',
              templateId: multiVarTemplate._id,
              templateParameters: ['Alice'], // Only 1 param provided, requires 2!
            },
          ],
        });
      },
      /requires 2 parameter\(s\), but only 1/
    );

    // 2. Template with media header (IMAGE)
    const imageHeaderTemplate = await Template.create({
      tenantId: tenantAId,
      name: 'image_header_deal',
      language: 'en_US',
      category: 'MARKETING',
      status: 'APPROVED',
      variableCount: 0,
      components: [
        { type: 'HEADER', format: 'IMAGE' },
        { type: 'BODY', text: 'Special deal with image!' },
      ],
    });

    await assert.rejects(
      async () => {
        await interactiveExperienceService.createExperience(tenantAId, {
          name: 'Invalid Media Header Journey',
          welcomeMessage: { bodyText: 'Welcome', buttons: [{ id: 'btn_img', title: 'Deal' }] },
          buttonActions: [
            {
              buttonId: 'btn_img',
              actionType: 'TEMPLATE',
              templateId: imageHeaderTemplate._id,
            },
          ],
        });
      },
      /IMAGE header component, which requires media asset parameters not supported/
    );

    // 3. Template with CAROUSEL format (inserted via collection to test service-level rejection)
    const carouselTemplateId = new Types.ObjectId();
    await Template.collection.insertOne({
      _id: carouselTemplateId,
      tenantId: tenantAId,
      name: 'product_carousel_showcase',
      language: 'en_US',
      category: 'MARKETING',
      status: 'APPROVED',
      variableCount: 0,
      components: [
        { type: 'CAROUSEL', text: 'Carousel of goods' },
      ] as any,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    await assert.rejects(
      async () => {
        await interactiveExperienceService.createExperience(tenantAId, {
          name: 'Invalid Carousel Journey',
          welcomeMessage: { bodyText: 'Welcome', buttons: [{ id: 'btn_car', title: 'Carousel' }] },
          buttonActions: [
            {
              buttonId: 'btn_car',
              actionType: 'TEMPLATE',
              templateId: carouselTemplateId,
            },
          ],
        });
      },
      /Carousel template.*(must contain between 2 and 10 cards|which is not supported)/
    );

    await Template.deleteMany({
      _id: { $in: [multiVarTemplate._id, imageHeaderTemplate._id, carouselTemplateId] },
    });
  });

  // --------------------------------------------------------------------------
  // TEST 21: Outbound Idempotency & Failure Recovery
  // --------------------------------------------------------------------------
  await suite.test('21. Outbound idempotency prevents double sends, caches completed responses, and fences UNCERTAIN states', async () => {
    const key = `interactive_retry_test_${Date.now()}`;
    const fingerprint = outboundIdempotencyService.computeRequestFingerprint({
      tenantId: tenantAId,
      conversationId: convA._id,
      type: 'TEXT',
      text: 'Order confirmed!',
    });

    // 1. Initial claim acquisition succeeds
    const claim1 = await outboundIdempotencyService.acquireClaim({
      tenantId: tenantAId,
      idempotencyKey: key,
      conversationId: convA._id,
      requestFingerprint: fingerprint,
    });
    assert.strictEqual(claim1.status, 'CLAIMED');

    // 2. Mark UNCERTAIN (e.g. Meta provider timeout / socket hangup)
    if (claim1.status === 'CLAIMED') {
      await outboundIdempotencyService.markUncertain({
        tenantId: tenantAId,
        idempotencyKey: key,
        claimId: claim1.claimId,
        error: 'ETIMEDOUT: Meta Cloud API timeout',
      });
    }

    // 3. Retry attempt while UNCERTAIN is fenced and refused blind re-dispatch
    const retryClaim = await outboundIdempotencyService.acquireClaim({
      tenantId: tenantAId,
      idempotencyKey: key,
      conversationId: convA._id,
      requestFingerprint: fingerprint,
    });
    assert.strictEqual(retryClaim.status, 'UNCERTAIN');

    // 4. When completed successfully, subsequent replays return ALREADY_COMPLETED with cached payload
    const completedKey = `interactive_completed_test_${Date.now()}`;
    const completedFingerprint = outboundIdempotencyService.computeRequestFingerprint({
      tenantId: tenantAId,
      conversationId: convA._id,
      type: 'TEXT',
      text: 'Catalog dispatched',
    });

    const claim2 = await outboundIdempotencyService.acquireClaim({
      tenantId: tenantAId,
      idempotencyKey: completedKey,
      conversationId: convA._id,
      requestFingerprint: completedFingerprint,
    });
    assert.strictEqual(claim2.status, 'CLAIMED');

    if (claim2.status === 'CLAIMED') {
      await outboundIdempotencyService.completeClaim({
        tenantId: tenantAId,
        idempotencyKey: completedKey,
        claimId: claim2.claimId,
        messageId: 'wamid.HBgLMTIzNDU2Nzg5',
        responsePayload: { success: true, messageId: 'wamid.HBgLMTIzNDU2Nzg5', status: 'sent' },
      });
    }

    const replayClaim = await outboundIdempotencyService.acquireClaim({
      tenantId: tenantAId,
      idempotencyKey: completedKey,
      conversationId: convA._id,
      requestFingerprint: completedFingerprint,
    });
    assert.strictEqual(replayClaim.status, 'ALREADY_COMPLETED');
    if (replayClaim.status === 'ALREADY_COMPLETED') {
      assert.strictEqual((replayClaim.response as any)?.status, 'sent');
      assert.strictEqual((replayClaim.response as any)?.messageId, 'wamid.HBgLMTIzNDU2Nzg5');
    }
  });

  // --------------------------------------------------------------------------
  // TEST 22: Test-Send Endpoint Validation and Tenant Isolation
  // --------------------------------------------------------------------------
  await suite.test('22. Test-send endpoint enforces strict validation for ID format, phone number, and tenant number isolation', async () => {
    const validExp = await InteractiveExperience.create({
      tenantId: tenantAId,
      name: 'Test Send Security Validation Journey',
      enabled: true,
      welcomeMessage: { bodyText: 'Test welcome', buttons: [{ id: 'b1', title: 'B1' }] },
      buttonActions: [],
    });

    const mockRes = () => {
      let code = 200;
      let body: any = null;
      return {
        status: (c: number) => {
          code = c;
          return {
            json: (b: any) => {
              body = b;
            },
          };
        },
        getCode: () => code,
        getBody: () => body,
      };
    };

    // 1. Invalid experience ID format
    const res1 = mockRes();
    await testSendExperience(
      { tenantId: tenantAId, params: { id: 'invalid-object-id' }, body: { to: '+15551234567' } } as any,
      res1 as any
    );
    assert.strictEqual(res1.getCode(), 400);
    assert.ok(res1.getBody().error.includes('Invalid experience ID format'));

    // 2. Invalid recipient phone numbers
    const res2a = mockRes();
    await testSendExperience(
      { tenantId: tenantAId, params: { id: validExp._id.toString() }, body: { to: '123' } } as any,
      res2a as any
    );
    assert.strictEqual(res2a.getCode(), 400);
    assert.ok(res2a.getBody().error.includes('Invalid recipient phone number'));

    const res2b = mockRes();
    await testSendExperience(
      { tenantId: tenantAId, params: { id: validExp._id.toString() }, body: { to: 'abc12345678' } } as any,
      res2b as any
    );
    assert.strictEqual(res2b.getCode(), 400);
    assert.ok(res2b.getBody().error.includes('Invalid recipient phone number'));

    // 3. Cross-tenant WhatsApp number spoofing attempt
    const foreignNumber = await WhatsAppNumber.create({
      tenantId: tenantBId,
      whatsappAccountId: new Types.ObjectId(),
      phoneNumberId: `pn_foreign_${Date.now()}`,
      displayPhoneNumber: '+15559998888',
      verifiedName: 'Beta Foreign Number',
      qualityRating: 'GREEN',
      codeVerificationStatus: 'VERIFIED',
    });

    const res3 = mockRes();
    await testSendExperience(
      {
        tenantId: tenantAId,
        params: { id: validExp._id.toString() },
        body: { to: '+15551234567', whatsappNumberId: foreignNumber._id.toString() },
      } as any,
      res3 as any
    );
    assert.strictEqual(res3.getCode(), 400);
    assert.ok(res3.getBody().error.includes('WhatsApp phone number not found for this tenant'));

    // 4. Valid test send succeeds safely with authorized credentials
    const res4 = mockRes();
    await testSendExperience(
      {
        tenantId: tenantAId,
        params: { id: validExp._id.toString() },
        body: { to: '+15551234567', whatsappNumberId: numberA._id.toString() },
      } as any,
      res4 as any
    );
    assert.strictEqual(res4.getCode(), 200);
    assert.ok(res4.getBody().success);

    await InteractiveExperience.deleteOne({ _id: validExp._id });
    await WhatsAppNumber.deleteOne({ _id: foreignNumber._id });
  });

  // --------------------------------------------------------------------------
  // TEST 23: Jasper's Market Button Replies Route to Exact Sample Templates
  // --------------------------------------------------------------------------
  await suite.test('23. Jasper’s Market preset button replies route to grocery image-header, recipe carousel, and offer templates', async () => {
    const preset = interactiveExperienceService.getJaspersMarketPreset();
    const jasperExp = await interactiveExperienceService.createExperience(tenantAId, preset as any);

    // 23a. Shop online -> grocery_delivery_utility image-header template
    outboundSends.length = 0;
    const msgId1 = `wamid.jasper_btn_grocery_${Date.now()}`;
    const event1 = {
      messageId: msgId1,
      senderWaId: contactA.phone,
      phoneNumberId: numberA.phoneNumberId,
      displayPhoneNumber: numberA.displayPhoneNumber,
      wabaId: accountA.wabaId,
      timestamp: String(Math.floor(Date.now() / 1000)),
      messageType: 'interactive',
      rawMessage: {
        from: contactA.phone,
        id: msgId1,
        type: 'interactive',
        interactive: {
          type: 'button_reply',
          button_reply: { id: 'reply-interactive-with-media', title: 'Shop online' },
        },
      },
    };
    await whatsappWebhookProcessor.processIncomingMessage(event1 as any);

    assert.strictEqual(outboundSends.length, 1);
    assert.strictEqual(outboundSends[0].type, 'TEMPLATE');
    assert.strictEqual(outboundSends[0].templateName, 'grocery_delivery_utility');
    assert.ok(outboundSends[0].headerImage?.mediaUrl?.includes('asset_manager'));

    // 23b. Get recipe ideas -> recipe_media_carousel carousel template
    outboundSends.length = 0;
    const msgId2 = `wamid.jasper_btn_carousel_${Date.now()}`;
    const event2 = {
      messageId: msgId2,
      senderWaId: contactA.phone,
      phoneNumberId: numberA.phoneNumberId,
      displayPhoneNumber: numberA.displayPhoneNumber,
      wabaId: accountA.wabaId,
      timestamp: String(Math.floor(Date.now() / 1000)),
      messageType: 'interactive',
      rawMessage: {
        from: contactA.phone,
        id: msgId2,
        type: 'interactive',
        interactive: {
          type: 'button_reply',
          button_reply: { id: 'reply-media-card-carousel', title: 'Get recipe ideas' },
        },
      },
    };
    await whatsappWebhookProcessor.processIncomingMessage(event2 as any);

    assert.strictEqual(outboundSends.length, 1);
    assert.strictEqual(outboundSends[0].type, 'TEMPLATE');
    assert.strictEqual(outboundSends[0].templateName, 'recipe_media_carousel');
    assert.strictEqual(outboundSends[0].carouselCards?.length, 2);
    assert.ok(outboundSends[0].carouselCards[0].headerImage?.mediaUrl?.includes('1389202275965231')); // sheet pan dinner
    assert.ok(outboundSends[0].carouselCards[1].headerImage?.mediaUrl?.includes('3255815791260974')); // salad bowl

    // 23c. Current promo -> strawberries_limited_offer limited-time offer template
    outboundSends.length = 0;
    const msgId3 = `wamid.jasper_btn_offer_${Date.now()}`;
    const event3 = {
      messageId: msgId3,
      senderWaId: contactA.phone,
      phoneNumberId: numberA.phoneNumberId,
      displayPhoneNumber: numberA.displayPhoneNumber,
      wabaId: accountA.wabaId,
      timestamp: String(Math.floor(Date.now() / 1000)),
      messageType: 'interactive',
      rawMessage: {
        from: contactA.phone,
        id: msgId3,
        type: 'interactive',
        interactive: {
          type: 'button_reply',
          button_reply: { id: 'reply-offer', title: 'Current promo' },
        },
      },
    };
    await whatsappWebhookProcessor.processIncomingMessage(event3 as any);

    assert.strictEqual(outboundSends.length, 1);
    assert.strictEqual(outboundSends[0].type, 'TEMPLATE');
    assert.strictEqual(outboundSends[0].templateName, 'strawberries_limited_offer');
    assert.ok(outboundSends[0].headerImage?.mediaUrl?.includes('1393969325614091')); // strawberries
    assert.strictEqual(outboundSends[0].couponCode, 'BERRIES20');
    assert.ok(typeof outboundSends[0].limitedTimeOffer?.expirationTimeMs === 'number');
    assert.ok(outboundSends[0].limitedTimeOffer.expirationTimeMs > Date.now());

    await InteractiveExperience.deleteOne({ _id: jasperExp._id });
  });

  // --------------------------------------------------------------------------
  // TEST 24: Unknown Inbound Text Triggers Welcome Menu for Jasper Preset & Deduplicates
  // --------------------------------------------------------------------------
  await suite.test('24. Unknown inbound text triggers welcome menu for Jasper preset and deduplicates webhook retries', async () => {
    const preset = interactiveExperienceService.getJaspersMarketPreset();
    const jasperExp = await interactiveExperienceService.createExperience(tenantAId, preset as any);

    outboundSends.length = 0;
    const msgId = `wamid.jasper_unknown_text_${Date.now()}`;
    const event = {
      messageId: msgId,
      senderWaId: contactA.phone,
      phoneNumberId: numberA.phoneNumberId,
      displayPhoneNumber: numberA.displayPhoneNumber,
      wabaId: accountA.wabaId,
      timestamp: String(Math.floor(Date.now() / 1000)),
      messageType: 'text',
      textBody: 'Do you deliver organic avocados on Saturdays?',
      rawMessage: {
        from: contactA.phone,
        id: msgId,
        type: 'text',
        text: { body: 'Do you deliver organic avocados on Saturdays?' },
      },
    };

    // First delivery: triggers welcome interactive
    await whatsappWebhookProcessor.processIncomingMessage(event as any);
    assert.strictEqual(outboundSends.length, 1);
    assert.strictEqual(outboundSends[0].type, 'INTERACTIVE');
    assert.strictEqual(outboundSends[0].bodyText, "Welcome to Jasper's Market! What can we help you with today?");
    assert.strictEqual(outboundSends[0].buttons?.length, 3);
    assert.strictEqual(outboundSends[0].buttons[0].id, 'reply-interactive-with-media');

    // Duplicate webhook redelivery of same message ID: deduplicated, no second send
    await whatsappWebhookProcessor.processIncomingMessage(event as any);
    assert.strictEqual(outboundSends.length, 1);

    await InteractiveExperience.deleteOne({ _id: jasperExp._id });
  });

  // --------------------------------------------------------------------------
  // TEST 25: Unrecognized Button Reply on Jasper Experience Re-Sends Welcome Menu
  // --------------------------------------------------------------------------
  await suite.test('25. Unrecognized button reply on Jasper’s Market experience re-sends welcome menu', async () => {
    const preset = interactiveExperienceService.getJaspersMarketPreset();
    const jasperExp = await interactiveExperienceService.createExperience(tenantAId, preset as any);

    outboundSends.length = 0;
    const msgId = `wamid.jasper_unknown_btn_${Date.now()}`;
    const event = {
      messageId: msgId,
      senderWaId: contactA.phone,
      phoneNumberId: numberA.phoneNumberId,
      displayPhoneNumber: numberA.displayPhoneNumber,
      wabaId: accountA.wabaId,
      timestamp: String(Math.floor(Date.now() / 1000)),
      messageType: 'interactive',
      rawMessage: {
        from: contactA.phone,
        id: msgId,
        type: 'interactive',
        interactive: {
          type: 'button_reply',
          button_reply: { id: 'reply-unrecognized-12345', title: 'Unknown Option' },
        },
      },
    };

    await whatsappWebhookProcessor.processIncomingMessage(event as any);
    assert.strictEqual(outboundSends.length, 1);
    assert.strictEqual(outboundSends[0].type, 'INTERACTIVE');
    assert.strictEqual(outboundSends[0].bodyText, "Welcome to Jasper's Market! What can we help you with today?");

    await InteractiveExperience.deleteOne({ _id: jasperExp._id });
  });

  // --------------------------------------------------------------------------
  // TEST 26: Missing, Unapproved, or Incompatible Templates Fail Closed
  // --------------------------------------------------------------------------
  await suite.test('26. Missing or unapproved templates fail closed during validation and runtime', async () => {
    // 26a. Missing template configuration rejected
    await assert.rejects(
      async () => {
        await interactiveExperienceService.createExperience(tenantAId, {
          name: 'Missing Template Journey',
          welcomeMessage: { bodyText: 'Welcome', buttons: [{ id: 'b1', title: 'Btn' }] },
          buttonActions: [
            {
              buttonId: 'b1',
              actionType: 'TEMPLATE',
              templateName: 'non_existent_template_xyz',
            },
          ],
        });
      },
      /Referenced template not found or does not belong to this tenant/
    );

    // 26b. Unapproved (PENDING) template rejected
    await assert.rejects(
      async () => {
        await interactiveExperienceService.createExperience(tenantAId, {
          name: 'Pending Template Journey',
          welcomeMessage: { bodyText: 'Welcome', buttons: [{ id: 'b1', title: 'Btn' }] },
          buttonActions: [
            {
              buttonId: 'b1',
              actionType: 'TEMPLATE',
              templateName: 'jaspers_pending_deal',
            },
          ],
        });
      },
      /Only APPROVED templates are eligible for customer experiences/
    );

    // 26c. LTO template with missing coupon code rejected
    await assert.rejects(
      async () => {
        await interactiveExperienceService.createExperience(tenantAId, {
          name: 'LTO Missing Code Journey',
          welcomeMessage: { bodyText: 'Welcome', buttons: [{ id: 'b1', title: 'Promo' }] },
          buttonActions: [
            {
              buttonId: 'b1',
              actionType: 'TEMPLATE',
              templateName: 'strawberries_limited_offer',
              templateHeaderImage: { mediaUrl: 'https://cdn.example.com/strawberries.jpg' },
              // templateCouponCode omitted
            },
          ],
        });
      },
      /has a COPY_CODE button and requires a configured templateCouponCode/
    );
  });

  // --------------------------------------------------------------------------
  // TEST 27: Direct Outbound LTO Template Validation and Payload Construction
  // --------------------------------------------------------------------------
  await suite.test('27. Direct outbound gateway enforces LTO expiration, coupon code, and provider payload structure', async () => {
    // 27a. LTO template requires valid future expirationTimeMs
    await assert.rejects(
      async () => {
        await originalSendTemplateMessage.call(whatsappOutboundService, {
          tenantId: tenantAId,
          whatsappNumberId: numberA._id,
          to: contactA.phone,
          templateName: 'strawberries_limited_offer',
          couponCode: 'BERRIES20',
          headerImage: { mediaUrl: 'https://cdn.example.com/strawberries.jpg' },
          limitedTimeOffer: { expirationTimeMs: Date.now() - 1000 }, // past expiration
        });
      },
      /requires a valid future expirationTimeMs/
    );

    // 27b. LTO template requires valid couponCode
    await assert.rejects(
      async () => {
        await originalSendTemplateMessage.call(whatsappOutboundService, {
          tenantId: tenantAId,
          whatsappNumberId: numberA._id,
          to: contactA.phone,
          templateName: 'strawberries_limited_offer',
          couponCode: '', // empty
          headerImage: { mediaUrl: 'https://cdn.example.com/strawberries.jpg' },
          limitedTimeOffer: { expirationTimeMs: Date.now() + 86400000 },
        });
      },
      /requires a valid couponCode/
    );

    // 27c. Non-LTO template rejects limitedTimeOffer option
    await assert.rejects(
      async () => {
        await originalSendTemplateMessage.call(whatsappOutboundService, {
          tenantId: tenantAId,
          whatsappNumberId: numberA._id,
          to: contactA.phone,
          templateName: 'grocery_delivery_utility',
          headerImage: { mediaUrl: 'https://cdn.example.com/groceries.jpg' },
          limitedTimeOffer: { expirationTimeMs: Date.now() + 86400000 },
        });
      },
      /does not support limited_time_offer/
    );
  });

  // --------------------------------------------------------------------------
  // TEST 28: Non-Jasper Auto-Reply Rules and Interactive Experiences Preserved
  // --------------------------------------------------------------------------
  await suite.test('28. Existing non-Jasper Auto-Reply Rules and Interactive Experiences continue working as expected', async () => {
    const accountB = await WhatsAppAccount.create({
      tenantId: tenantBId,
      wabaId: `waba_b_${Date.now()}`,
      status: 'CONNECTED',
      accessToken: 'encrypted_mock_access_token_beta',
    });

    const numberB = await WhatsAppNumber.create({
      tenantId: tenantBId,
      whatsappAccountId: accountB._id,
      phoneNumberId: `pn_b_${Date.now()}`,
      displayPhoneNumber: '+15554567890',
      verifiedName: 'Beta Store',
      qualityRating: 'GREEN',
      codeVerificationStatus: 'VERIFIED',
    });

    // 28a. Generic interactive experience triggered by keyword
    const customExp = await InteractiveExperience.create({
      tenantId: tenantBId,
      name: 'Custom Tenant B Store',
      enabled: true,
      triggerKeywords: ['catalog', 'products'],
      welcomeMessage: {
        bodyText: 'Browse our catalog below:',
        buttons: [{ id: 'cat_1', title: 'Catalog 1' }],
      },
      buttonActions: [
        {
          buttonId: 'cat_1',
          actionType: 'TEXT',
          textMessage: 'Catalog 1 details',
        },
      ],
    });

    outboundSends.length = 0;
    const msgId = `wamid.tb_custom_${Date.now()}`;
    const event = {
      messageId: msgId,
      senderWaId: contactB.phone,
      phoneNumberId: numberB.phoneNumberId,
      displayPhoneNumber: numberB.displayPhoneNumber,
      wabaId: accountB.wabaId,
      timestamp: String(Math.floor(Date.now() / 1000)),
      messageType: 'text',
      textBody: 'products please',
      rawMessage: {
        from: contactB.phone,
        id: msgId,
        type: 'text',
        text: { body: 'products please' },
      },
    };

    await whatsappWebhookProcessor.processIncomingMessage(event as any);
    assert.strictEqual(outboundSends.length, 1);
    assert.strictEqual(outboundSends[0].bodyText, 'Browse our catalog below:');

    // 28b. Unrelated text on non-Jasper tenant does not trigger arbitrary welcome
    outboundSends.length = 0;
    const msgId2 = `wamid.tb_unrelated_${Date.now()}`;
    const event2 = {
      messageId: msgId2,
      senderWaId: contactB.phone,
      phoneNumberId: numberB.phoneNumberId,
      displayPhoneNumber: numberB.displayPhoneNumber,
      wabaId: accountB.wabaId,
      timestamp: String(Math.floor(Date.now() / 1000)),
      messageType: 'text',
      textBody: 'What is your refund policy?',
      rawMessage: {
        from: contactB.phone,
        id: msgId2,
        type: 'text',
        text: { body: 'What is your refund policy?' },
      },
    };

    await whatsappWebhookProcessor.processIncomingMessage(event2 as any);
    assert.strictEqual(outboundSends.length, 0);

    await InteractiveExperience.deleteOne({ _id: customExp._id });
    await WhatsAppNumber.deleteOne({ _id: numberB._id });
    await WhatsAppAccount.deleteOne({ _id: accountB._id });
  });
});
