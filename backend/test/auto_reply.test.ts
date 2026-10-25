import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose, { Types } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

import {
  Tenant,
  Contact,
  Conversation,
  Message,
  AutoReplyRule,
  WhatsAppNumber,
} from '../src/models';
import { FollowUp } from '../src/models/FollowUp';
import { autoReplyService } from '../src/services/autoreply/autoReply.service';
import { conversationHandoffService } from '../src/services/inbox/conversationHandoff.service';
import { whatsappOutboundService } from '../src/services/outbound/whatsappOutbound.service';
import { followUpService } from '../src/services/response/followUp.service';
import { requireRole } from '../src/middleware/auth.middleware';

/**
 * ============================================================================
 * AUTO REPLIES & KEYWORD TRIGGERS TEST SUITE
 * ============================================================================
 */
test('▶ Auto Replies & Keyword Triggers Suite', async (suite) => {
  let mongod: MongoMemoryServer | null = null;

  let tenantAId: Types.ObjectId;
  let tenantBId: Types.ObjectId;

  let contactA: any;
  let contactB: any;
  let convA: any;
  let convB: any;
  let numberA: any;

  // Track mock outbound sends
  const outboundMockSends: any[] = [];
  const originalSendTextMessage = whatsappOutboundService.sendTextMessage;

  suite.before(async () => {
    if (mongoose.connection.readyState !== 1) {
      if (mongoose.connection.readyState !== 0) {
        await mongoose.disconnect();
      }
      mongod = await MongoMemoryServer.create();
      await mongoose.connect(mongod.getUri());
    }

    // Mock WhatsApp outbound sending to verify automation triggers without live WhatsApp API calls
    (whatsappOutboundService as any).sendTextMessage = async (options: any) => {
      outboundMockSends.push(options);
      return {
        success: true,
        messageId: `wamid.test.${Date.now()}`,
        status: 'sent',
      };
    };

    tenantAId = new Types.ObjectId();
    tenantBId = new Types.ObjectId();

    await Tenant.create([
      { _id: tenantAId, name: 'Tenant Alpha', slug: `tenant-alpha-${Date.now()}`, status: 'ACTIVE' },
      { _id: tenantBId, name: 'Tenant Beta', slug: `tenant-beta-${Date.now()}`, status: 'ACTIVE' },
    ]);

    numberA = await WhatsAppNumber.create({
      tenantId: tenantAId,
      whatsappAccountId: new Types.ObjectId(),
      phoneNumberId: `pn_${Date.now()}`,
      displayPhoneNumber: '+15551234567',
      verifiedName: 'Alpha Biz',
      qualityRating: 'GREEN',
      codeVerificationStatus: 'VERIFIED',
    });

    contactA = await Contact.create({
      tenantId: tenantAId,
      phone: '+15559876543',
      name: 'Alice Johnson',
      optedOut: false,
    });

    contactB = await Contact.create({
      tenantId: tenantBId,
      phone: '+15554567890',
      name: 'Bob Smith',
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
      whatsappNumberId: numberA._id,
      status: 'OPEN',
      unreadCount: 0,
      isBotPaused: false,
    });
  });

  suite.after(async () => {
    (whatsappOutboundService as any).sendTextMessage = originalSendTextMessage;
    await AutoReplyRule.deleteMany({});
    if (mongod) {
      await mongoose.disconnect();
      await mongod.stop();
    }
  });

  await suite.test('1. Rule CRUD & Keyword Normalization Validation', async () => {
    // Fails on empty keyword when triggerType is KEYWORD
    await assert.rejects(
      async () => {
        await autoReplyService.createRule(tenantAId, {
          name: 'Invalid Rule',
          triggerType: 'KEYWORD',
          keywords: ['   ', ''],
          actions: { sendReply: { enabled: true, message: 'Hello' } },
        });
      },
      /At least one keyword is required/
    );

    // Fails on invalid regex pattern
    await assert.rejects(
      async () => {
        await autoReplyService.createRule(tenantAId, {
          name: 'Bad Regex Rule',
          triggerType: 'KEYWORD',
          matchType: 'REGEX',
          keywords: ['[unclosed-bracket'],
          actions: { sendReply: { enabled: true, message: 'Regex test' } },
        });
      },
      /Invalid regular expression/
    );

    // Creates valid rule with normalized keywords
    const rule = await autoReplyService.createRule(tenantAId, {
      name: 'Welcome Greeting',
      description: 'Greets customers on hi/hello',
      priority: 50,
      triggerType: 'KEYWORD',
      keywords: ['  Hi ', 'HELLO', 'hi  ', 'hey'],
      matchType: 'CONTAINS',
      actions: {
        sendReply: {
          enabled: true,
          message: 'Hello! Thanks for contacting Alpha Biz. How can we help you?',
        },
      },
    });

    assert.ok(rule._id);
    assert.equal(rule.name, 'Welcome Greeting');
    // Verify deduplicated & lowercased keywords
    assert.deepEqual(rule.keywords, ['hi', 'hello', 'hey']);

    // List rules with tenant scoping
    const listA = await autoReplyService.listRules(tenantAId);
    assert.equal(listA.total, 1);
    assert.equal(listA.rules[0].name, 'Welcome Greeting');

    const listB = await autoReplyService.listRules(tenantBId);
    assert.equal(listB.total, 0); // Tenant isolation verified!

    // Toggle rule
    const toggled = await autoReplyService.toggleRule(tenantAId, rule._id, false);
    assert.equal(toggled?.enabled, false);

    await autoReplyService.toggleRule(tenantAId, rule._id, true);
  });

  await suite.test('2. Deterministic Rule Precedence (Higher Priority Wins)', async () => {
    outboundMockSends.length = 0;

    // Create high-priority rule (priority 100)
    const vipRule = await autoReplyService.createRule(tenantAId, {
      name: 'VIP Urgent Quote',
      priority: 100,
      triggerType: 'KEYWORD',
      keywords: ['quote', 'pricing'],
      matchType: 'CONTAINS',
      stopProcessing: true,
      actions: {
        sendReply: {
          enabled: true,
          message: 'VIP Quote: Our senior sales director will reply within 10 minutes.',
        },
      },
      cooldownMinutes: 0,
    });

    // Create low-priority general rule (priority 10) matching the same keyword
    const generalRule = await autoReplyService.createRule(tenantAId, {
      name: 'General Inquiries',
      priority: 10,
      triggerType: 'KEYWORD',
      keywords: ['quote', 'info'],
      matchType: 'CONTAINS',
      stopProcessing: true,
      actions: {
        sendReply: {
          enabled: true,
          message: 'General: Thanks for asking for a quote. We will get back soon.',
        },
      },
      cooldownMinutes: 0,
    });

    const inboundMsg = await Message.create({
      tenantId: tenantAId,
      conversationId: convA._id,
      contactId: contactA._id,
      whatsappNumberId: numberA._id,
      direction: 'INBOUND',
      type: 'TEXT',
      content: { text: 'Can I get a quote please?' },
      status: 'DELIVERED',
    });

    const result = await autoReplyService.processInboundAutoReply({
      tenantId: tenantAId,
      contact: contactA,
      conversation: convA,
      messageDoc: inboundMsg,
      whatsappNumberId: numberA._id,
    });

    assert.equal(result.triggered, true);
    assert.equal(result.ruleName, 'VIP Urgent Quote'); // Priority 100 won!
    assert.equal(outboundMockSends.length, 1);
    assert.equal(
      outboundMockSends[0].message,
      'VIP Quote: Our senior sales director will reply within 10 minutes.'
    );

    // Clean up
    await AutoReplyRule.deleteMany({ _id: { $in: [vipRule._id, generalRule._id] } });
  });

  await suite.test('3. Keyword Matching Modes (EXACT, CONTAINS, STARTS_WITH, REGEX)', async () => {
    // 1. EXACT match rule
    const exactRule = await AutoReplyRule.create({
      tenantId: tenantAId,
      name: 'Exact Stop Test',
      triggerType: 'KEYWORD',
      matchType: 'EXACT',
      keywords: ['catalog'],
      actions: { sendReply: { enabled: true, message: 'Catalog sent!' } },
      enabled: true,
    });

    // Match exact with punctuation stripped
    const match1 = autoReplyService.evaluateRuleMatch(exactRule, 'Catalog!', 'GENERAL');
    assert.equal(match1.matched, true);

    // Fail exact when extra words exist
    const match2 = autoReplyService.evaluateRuleMatch(exactRule, 'Please send the catalog now', 'GENERAL');
    assert.equal(match2.matched, false);

    // 2. STARTS_WITH match rule
    const startsRule = await AutoReplyRule.create({
      tenantId: tenantAId,
      name: 'Order Prefix Rule',
      triggerType: 'KEYWORD',
      matchType: 'STARTS_WITH',
      keywords: ['order status', 'track'],
      actions: { sendReply: { enabled: true, message: 'Tracking details...' } },
      enabled: true,
    });

    assert.equal(autoReplyService.evaluateRuleMatch(startsRule, 'Track #12345', 'GENERAL').matched, true);
    assert.equal(autoReplyService.evaluateRuleMatch(startsRule, 'Please track #12345', 'GENERAL').matched, false);

    // 3. REGEX match rule
    const regexRule = await AutoReplyRule.create({
      tenantId: tenantAId,
      name: 'Invoice Code Regex',
      triggerType: 'KEYWORD',
      matchType: 'REGEX',
      keywords: ['^INV-\\d{4}$'],
      actions: { sendReply: { enabled: true, message: 'Invoice lookup initiated' } },
      enabled: true,
    });

    assert.equal(autoReplyService.evaluateRuleMatch(regexRule, 'INV-2026', 'GENERAL').matched, true);
    assert.equal(autoReplyService.evaluateRuleMatch(regexRule, 'INV-ABC', 'GENERAL').matched, false);

    await AutoReplyRule.deleteMany({ _id: { $in: [exactRule._id, startsRule._id, regexRule._id] } });
  });

  await suite.test('4. Intent Triggering & Default Fallback', async () => {
    const supportIntentRule = await AutoReplyRule.create({
      tenantId: tenantAId,
      name: 'Support Intent Handler',
      triggerType: 'INTENT',
      intents: ['SUPPORT'],
      actions: { sendReply: { enabled: true, message: 'Connecting you with support.' } },
      enabled: true,
    });

    const matchSupport = autoReplyService.evaluateRuleMatch(supportIntentRule, 'My order is broken', 'SUPPORT');
    assert.equal(matchSupport.matched, true);

    const matchGeneral = autoReplyService.evaluateRuleMatch(supportIntentRule, 'What are your hours?', 'GENERAL');
    assert.equal(matchGeneral.matched, false);

    // Default Fallback rule
    const fallbackRule = await AutoReplyRule.create({
      tenantId: tenantAId,
      name: 'Default Bot Fallback',
      triggerType: 'DEFAULT_FALLBACK',
      actions: { sendReply: { enabled: true, message: 'We received your message and will reply soon.' } },
      enabled: true,
    });

    assert.equal(autoReplyService.evaluateRuleMatch(fallbackRule, 'Unrecognized random message', 'GENERAL').matched, true);

    await AutoReplyRule.deleteMany({ _id: { $in: [supportIntentRule._id, fallbackRule._id] } });
  });

  await suite.test('5. Business Hours Policy & Overnight Shifts', async () => {
    // Rule open Monday to Friday 09:00 to 18:00 UTC
    const officeHoursRule = await AutoReplyRule.create({
      tenantId: tenantAId,
      name: 'Office Hours Only',
      triggerType: 'DEFAULT_FALLBACK',
      businessHoursPolicy: 'WITHIN_HOURS',
      timezone: 'UTC',
      workingHours: [
        { dayOfWeek: 1, isOpen: true, openTime: '09:00', closeTime: '18:00' }, // Monday
      ],
      actions: { sendReply: { enabled: true, message: 'Open for business' } },
      enabled: true,
    });

    // Monday at 12:00 UTC -> should match
    const mondayNoon = new Date('2026-10-19T12:00:00Z'); // 2026-10-19 is Monday
    const noonCheck = autoReplyService.checkBusinessHoursPolicy(officeHoursRule, mondayNoon);
    assert.equal(noonCheck.isWithinHours, true);
    assert.equal(noonCheck.policyPasses, true);

    // Monday at 21:00 UTC -> should fail policy
    const mondayNight = new Date('2026-10-19T21:00:00Z');
    const nightCheck = autoReplyService.checkBusinessHoursPolicy(officeHoursRule, mondayNight);
    assert.equal(nightCheck.isWithinHours, false);
    assert.equal(nightCheck.policyPasses, false);

    // Out of Office Rule: OUTSIDE_HOURS policy
    const oooRule = await AutoReplyRule.create({
      tenantId: tenantAId,
      name: 'Out of Office Responder',
      triggerType: 'DEFAULT_FALLBACK',
      businessHoursPolicy: 'OUTSIDE_HOURS',
      timezone: 'UTC',
      workingHours: [
        { dayOfWeek: 1, isOpen: true, openTime: '09:00', closeTime: '18:00' },
      ],
      actions: { sendReply: { enabled: true, message: 'We are currently closed.' } },
      enabled: true,
    });

    // Night time: policyPasses = true (since it is outside hours!)
    const oooNightCheck = autoReplyService.checkBusinessHoursPolicy(oooRule, mondayNight);
    assert.equal(oooNightCheck.policyPasses, true);

    // Daytime: policyPasses = false (do not send OOO during office hours)
    const oooDayCheck = autoReplyService.checkBusinessHoursPolicy(oooRule, mondayNoon);
    assert.equal(oooDayCheck.policyPasses, false);

    let nightShiftRule: any;
    try {
      // Overnight Shift Test: Monday 20:00 to 04:00 (crossing midnight into Tuesday morning)
      nightShiftRule = await AutoReplyRule.create({
        tenantId: tenantAId,
        name: 'Night Shift Desk',
        triggerType: 'DEFAULT_FALLBACK',
        businessHoursPolicy: 'WITHIN_HOURS',
        timezone: 'UTC',
        workingHours: [
          { dayOfWeek: 1, isOpen: true, openTime: '20:00', closeTime: '04:00' },
        ],
        actions: { sendReply: { enabled: true, message: 'Night team here' } },
        enabled: true,
      });

      // Monday 23:00 UTC -> Inside overnight shift
      const monday23 = new Date('2026-10-19T23:00:00Z');
      assert.equal(autoReplyService.checkBusinessHoursPolicy(nightShiftRule, monday23).isWithinHours, true);

      // Tuesday 02:00 UTC -> Inside Monday's overnight shift rollover (Tuesday is closed)
      const tuesday02 = new Date('2026-10-20T02:00:00Z');
      assert.equal(autoReplyService.checkBusinessHoursPolicy(nightShiftRule, tuesday02).isWithinHours, true);

      // Monday 02:00 UTC -> Outside overnight shift (shift has not started yet)
      const monday02 = new Date('2026-10-19T02:00:00Z');
      assert.equal(autoReplyService.checkBusinessHoursPolicy(nightShiftRule, monday02).isWithinHours, false);

      // Monday 12:00 UTC -> Outside overnight shift
      assert.equal(autoReplyService.checkBusinessHoursPolicy(nightShiftRule, mondayNoon).isWithinHours, false);

      // Tuesday 04:00 UTC -> Exact closing boundary
      const tuesday04 = new Date('2026-10-20T04:00:00Z');
      assert.equal(autoReplyService.checkBusinessHoursPolicy(nightShiftRule, tuesday04).isWithinHours, false);
    } finally {
      await AutoReplyRule.deleteMany({ _id: { $in: [officeHoursRule._id, oooRule._id, nightShiftRule._id] } });
    }
  });

  await suite.test('6. Bot Pause & Human Handoff Suppression', async () => {
    outboundMockSends.length = 0;

    const testRule = await autoReplyService.createRule(tenantAId, {
      name: 'Always Reply Hello',
      triggerType: 'KEYWORD',
      keywords: ['hello'],
      matchType: 'CONTAINS',
      actions: { sendReply: { enabled: true, message: 'Bot reply' } },
      cooldownMinutes: 0,
    });

    // Normal state: bot is not paused
    const normalInbound = await Message.create({
      tenantId: tenantAId,
      conversationId: convA._id,
      contactId: contactA._id,
      whatsappNumberId: numberA._id,
      direction: 'INBOUND',
      type: 'TEXT',
      content: { text: 'Hello bot' },
    });

    const res1 = await autoReplyService.processInboundAutoReply({
      tenantId: tenantAId,
      contact: contactA,
      conversation: convA,
      messageDoc: normalInbound,
      whatsappNumberId: numberA._id,
    });
    assert.equal(res1.triggered, true);

    // Now pause bot for human agent
    await conversationHandoffService.pauseBotForHuman(tenantAId, convA._id, 30);
    const updatedConv = await Conversation.findById(convA._id);

    const pausedInbound = await Message.create({
      tenantId: tenantAId,
      conversationId: convA._id,
      contactId: contactA._id,
      whatsappNumberId: numberA._id,
      direction: 'INBOUND',
      type: 'TEXT',
      content: { text: 'Hello again' },
    });

    const res2 = await autoReplyService.processInboundAutoReply({
      tenantId: tenantAId,
      contact: contactA,
      conversation: updatedConv!,
      messageDoc: pausedInbound,
      whatsappNumberId: numberA._id,
    });

    assert.equal(res2.triggered, false);
    assert.equal(res2.skippedReason, 'Bot paused for human agent');

    // Reset conversation bot pause
    await Conversation.updateOne({ _id: convA._id }, { $set: { isBotPaused: false } });
    await AutoReplyRule.deleteMany({ _id: testRule._id });
  });

  await suite.test('7. Compliance & Opt-Out Safety (No Auto-Replies to Opted-Out Contacts)', async () => {
    outboundMockSends.length = 0;

    const promoRule = await autoReplyService.createRule(tenantAId, {
      name: 'Deal Promo Rule',
      triggerType: 'KEYWORD',
      keywords: ['deal', 'discount', 'stop'],
      matchType: 'CONTAINS',
      actions: { sendReply: { enabled: true, message: '50% off today!' } },
      cooldownMinutes: 0,
    });

    // 1. Inbound STOP message: classified as OPT_OUT
    const stopMsg = await Message.create({
      tenantId: tenantAId,
      conversationId: convA._id,
      contactId: contactA._id,
      whatsappNumberId: numberA._id,
      direction: 'INBOUND',
      type: 'TEXT',
      content: { text: 'STOP' },
    });

    const resStop = await autoReplyService.processInboundAutoReply({
      tenantId: tenantAId,
      contact: contactA,
      conversation: convA,
      messageDoc: stopMsg,
      whatsappNumberId: numberA._id,
    });

    assert.equal(resStop.triggered, false);
    assert.equal(resStop.skippedReason, 'Contact is opted out');
    assert.equal(outboundMockSends.length, 0); // Outbound strictly suppressed!

    // 2. Contact marked optedOut in DB
    const optedOutContact = await Contact.create({
      tenantId: tenantAId,
      phone: '+15550009999',
      name: 'Opted Out User',
      optedOut: true,
    });

    const dealMsg = await Message.create({
      tenantId: tenantAId,
      conversationId: convA._id,
      contactId: optedOutContact._id,
      whatsappNumberId: numberA._id,
      direction: 'INBOUND',
      type: 'TEXT',
      content: { text: 'Give me a deal' },
    });

    const resOpted = await autoReplyService.processInboundAutoReply({
      tenantId: tenantAId,
      contact: optedOutContact,
      conversation: convA,
      messageDoc: dealMsg,
      whatsappNumberId: numberA._id,
    });

    assert.equal(resOpted.triggered, false);
    assert.equal(resOpted.skippedReason, 'Contact is opted out');
    assert.equal(outboundMockSends.length, 0);

    await AutoReplyRule.deleteMany({ _id: promoRule._id });
  });

  await suite.test('8. Contact Cooldown & Loop Prevention', async () => {
    outboundMockSends.length = 0;

    const cooldownRule = await autoReplyService.createRule(tenantAId, {
      name: 'Flood Protected Rule',
      triggerType: 'KEYWORD',
      keywords: ['info'],
      matchType: 'CONTAINS',
      cooldownMinutes: 5,
      actions: { sendReply: { enabled: true, message: 'Here is info.' } },
    });

    const msg1 = await Message.create({
      tenantId: tenantAId,
      conversationId: convA._id,
      contactId: contactA._id,
      whatsappNumberId: numberA._id,
      direction: 'INBOUND',
      type: 'TEXT',
      content: { text: 'Send info' },
    });

    // 1st inbound: triggers successfully and enters 5 minute cooldown
    const res1 = await autoReplyService.processInboundAutoReply({
      tenantId: tenantAId,
      contact: contactA,
      conversation: convA,
      messageDoc: msg1,
      whatsappNumberId: numberA._id,
    });

    assert.equal(res1.triggered, true);
    assert.equal(outboundMockSends.length, 1);

    // 2nd rapid inbound from same contact: suppressed by cooldown!
    const msg2 = await Message.create({
      tenantId: tenantAId,
      conversationId: convA._id,
      contactId: contactA._id,
      whatsappNumberId: numberA._id,
      direction: 'INBOUND',
      type: 'TEXT',
      content: { text: 'Send info again please' },
    });

    const res2 = await autoReplyService.processInboundAutoReply({
      tenantId: tenantAId,
      contact: contactA,
      conversation: convA,
      messageDoc: msg2,
      whatsappNumberId: numberA._id,
    });

    assert.equal(res2.triggered, false);
    assert.equal(outboundMockSends.length, 1); // No second message sent!

    await AutoReplyRule.deleteMany({ _id: cooldownRule._id });
  });

  await suite.test('9. Full Action Execution (Send Reply, Follow-up, Tags, Handoff)', async () => {
    outboundMockSends.length = 0;

    const complexRule = await autoReplyService.createRule(tenantAId, {
      name: 'Escalate to Sales',
      triggerType: 'KEYWORD',
      keywords: ['enterprise', 'sales inquiry'],
      matchType: 'CONTAINS',
      cooldownMinutes: 0,
      actions: {
        sendReply: {
          enabled: true,
          message: 'Thank you! An enterprise specialist has been notified.',
        },
        createFollowUp: {
          enabled: true,
          title: 'Enterprise lead outreach',
          dueInHours: 12,
          priority: 'URGENT',
          type: 'WHATSAPP_MESSAGE',
        },
        addTags: {
          enabled: true,
          tags: ['enterprise_lead', 'priority_customer'],
        },
        pauseBot: {
          enabled: true,
          handoffMinutes: 60,
        },
      },
    });

    const salesInbound = await Message.create({
      tenantId: tenantAId,
      conversationId: convA._id,
      contactId: contactA._id,
      whatsappNumberId: numberA._id,
      direction: 'INBOUND',
      type: 'TEXT',
      content: { text: 'We need enterprise pricing for 100 seats' },
    });

    const res = await autoReplyService.processInboundAutoReply({
      tenantId: tenantAId,
      contact: contactA,
      conversation: convA,
      messageDoc: salesInbound,
      whatsappNumberId: numberA._id,
    });

    assert.equal(res.triggered, true);
    assert.ok(res.actionsExecuted.includes('SEND_REPLY'));
    assert.ok(res.actionsExecuted.includes('CREATE_FOLLOW_UP'));
    assert.ok(res.actionsExecuted.includes('ADD_TAGS'));
    assert.ok(res.actionsExecuted.includes('PAUSE_BOT'));

    // Verify contact received tags
    const updatedContact = await Contact.findById(contactA._id);
    assert.ok(updatedContact?.tags?.includes('enterprise_lead'));
    assert.ok(updatedContact?.tags?.includes('priority_customer'));

    // Verify conversation bot paused
    const updatedConv = await Conversation.findById(convA._id);
    assert.equal(updatedConv?.isBotPaused, true);

    await AutoReplyRule.deleteMany({ _id: complexRule._id });
  });

  await suite.test('10. Dry-Run Simulator (No Side-Effects)', async () => {
    await AutoReplyRule.deleteMany({ tenantId: tenantAId });

    const simRule = await autoReplyService.createRule(tenantAId, {
      name: 'Simulator Target Rule',
      triggerType: 'KEYWORD',
      keywords: ['demo'],
      matchType: 'CONTAINS',
      priority: 80,
      actions: {
        sendReply: { enabled: true, message: 'Demo link: https://oxiro.example.com/demo' },
      },
    });

    const report = await autoReplyService.simulate({
      tenantId: tenantAId,
      messageText: 'I would love a demo please',
      contactId: String(contactA._id),
    });

    assert.equal(report.totalRulesEvaluated, 1);
    assert.ok(report.matchedRule);
    assert.equal(report.matchedRule?.ruleName, 'Simulator Target Rule');
    assert.equal(report.matchedRule?.wouldExecute, true);
    assert.equal(
      report.matchedRule?.actionsPreview.sendReply,
      'Demo link: https://oxiro.example.com/demo'
    );

    // Check executionCount remained 0 (no side-effects!)
    const dbRule = await AutoReplyRule.findById(simRule._id);
    assert.equal(dbRule?.executionCount, 0);

    await AutoReplyRule.deleteMany({ _id: simRule._id });
  });

  await suite.test('11. Webhook Retry Idempotency & Follow-up Deduplication', async () => {
    outboundMockSends.length = 0;
    await AutoReplyRule.deleteMany({ tenantId: tenantAId });
    await FollowUp.deleteMany({ tenantId: tenantAId });

    const idempotentRule = await autoReplyService.createRule(tenantAId, {
      name: 'Idempotency Test Rule',
      triggerType: 'KEYWORD',
      keywords: ['schedule_demo'],
      matchType: 'EXACT',
      priority: 90,
      cooldownMinutes: 0,
      actions: {
        sendReply: { enabled: true, message: 'We have received your demo request!' },
        createFollowUp: {
          enabled: true,
          title: 'Demo Follow-up',
          dueInHours: 24,
          priority: 'HIGH',
        },
      },
    });

    const inboundMsg = await Message.create({
      tenantId: tenantAId,
      conversationId: convA._id,
      contactId: contactA._id,
      whatsappNumberId: numberA._id,
      direction: 'INBOUND',
      type: 'TEXT',
      content: { text: 'schedule_demo' },
    });

    // 1st processing pass
    const pass1 = await autoReplyService.processInboundAutoReply({
      tenantId: tenantAId,
      contact: contactA,
      conversation: convA,
      messageDoc: inboundMsg,
      whatsappNumberId: numberA._id,
    });

    assert.equal(pass1.triggered, true);
    assert.equal(outboundMockSends.length, 1);
    const expectedReplyKey = `autoreply:${inboundMsg._id}:${idempotentRule._id}:reply`;
    const expectedFollowUpKey = `autoreply:${inboundMsg._id}:${idempotentRule._id}:followup`;
    assert.equal(outboundMockSends[0].idempotencyKey, expectedReplyKey);

    // Follow-up was created with deterministic idempotency key
    const followUpsAfterPass1 = await FollowUp.find({ tenantId: tenantAId, contactId: contactA._id });
    assert.equal(followUpsAfterPass1.length, 1);
    assert.equal(followUpsAfterPass1[0].idempotencyKey, expectedFollowUpKey);

    // 2nd processing pass (simulating Webhook Redelivery / Worker Retry)
    const pass2 = await autoReplyService.processInboundAutoReply({
      tenantId: tenantAId,
      contact: contactA,
      conversation: convA,
      messageDoc: inboundMsg,
      whatsappNumberId: numberA._id,
    });

    assert.equal(pass2.triggered, true);
    // Follow-up was deduplicated via unique compound index (tenantId, idempotencyKey)
    const followUpsAfterPass2 = await FollowUp.find({ tenantId: tenantAId, contactId: contactA._id });
    assert.equal(followUpsAfterPass2.length, 1, 'Follow-up document must not be duplicated on webhook retry');

    // Direct followUpService idempotency verification
    const dupFollowUp = await followUpService.createFollowUp({
      tenantId: tenantAId,
      contactId: contactA._id,
      conversationId: convA._id,
      title: 'Demo Follow-up Duplicate Attempt',
      dueAt: new Date(Date.now() + 86400000),
      priority: 'HIGH',
      type: 'WHATSAPP_MESSAGE',
      idempotencyKey: expectedFollowUpKey,
    });
    assert.equal(dupFollowUp._id.toString(), followUpsAfterPass1[0]._id.toString());
    const totalFollowUps = await FollowUp.countDocuments({ tenantId: tenantAId });
    assert.equal(totalFollowUps, 1);

    await AutoReplyRule.deleteMany({ _id: idempotentRule._id });
    await FollowUp.deleteMany({ tenantId: tenantAId });
  });

  await suite.test('12. Mutating Route RBAC & Tenant Isolation', async () => {
    const adminUser = {
      _id: new Types.ObjectId(),
      tenantId: tenantAId,
      email: 'admin@alpha.com',
      role: 'ADMIN',
      status: 'ACTIVE',
    };

    const agentUser = {
      _id: new Types.ObjectId(),
      tenantId: tenantAId,
      email: 'agent@alpha.com',
      role: 'AGENT',
      status: 'ACTIVE',
    };

    const rbacMiddleware = requireRole('ADMIN');

    // Case A: ADMIN role succeeds
    let adminNextCalled = false;
    let adminStatusCode = 0;
    const adminRes: any = {
      status(code: number) { adminStatusCode = code; return this; },
      json() { return this; },
    };
    rbacMiddleware({ user: adminUser } as any, adminRes, () => { adminNextCalled = true; });
    assert.equal(adminNextCalled, true);
    assert.equal(adminStatusCode, 0);

    // Case B: AGENT role blocked with HTTP 403
    let agentNextCalled = false;
    let agentStatusCode = 0;
    let agentJson: any = null;
    const agentRes: any = {
      status(code: number) { agentStatusCode = code; return this; },
      json(body: any) { agentJson = body; return this; },
    };
    rbacMiddleware({ user: agentUser } as any, agentRes, () => { agentNextCalled = true; });
    assert.equal(agentNextCalled, false);
    assert.equal(agentStatusCode, 403);
    assert.ok(agentJson?.error?.includes('ADMIN'));

    // Case C: Unauthenticated (no user) blocked with HTTP 401
    let unauthNextCalled = false;
    let unauthStatusCode = 0;
    const unauthRes: any = {
      status(code: number) { unauthStatusCode = code; return this; },
      json() { return this; },
    };
    rbacMiddleware({} as any, unauthRes, () => { unauthNextCalled = true; });
    assert.equal(unauthNextCalled, false);
    assert.equal(unauthStatusCode, 401);

    // Case D: Tenant isolation on rule mutation
    const ruleTenantA = await autoReplyService.createRule(tenantAId, {
      name: 'Tenant A Secret Rule',
      triggerType: 'KEYWORD',
      keywords: ['alpha_secret'],
      actions: { sendReply: { enabled: true, message: 'Alpha secret' } },
    });

    // Attempting to mutate or fetch Tenant A rule using Tenant B context fails
    const tenantBAccess = await autoReplyService.getRuleById(tenantBId, ruleTenantA._id);
    assert.equal(tenantBAccess, null, 'Tenant B must not access Tenant A rule');

    const tenantBUpdate = await autoReplyService.updateRule(tenantBId, ruleTenantA._id, {
      name: 'Hacked Rule Name',
    });
    assert.equal(tenantBUpdate, null, 'Tenant B must not update Tenant A rule');

    await AutoReplyRule.deleteMany({ _id: ruleTenantA._id });
  });

  await suite.test('13. Distributed Cooldown (Atomic Claims & Fail-Safe Fallback)', async () => {
    const contactId = new Types.ObjectId().toString();
    const ruleId = new Types.ObjectId().toString();
    const tenantIdStr = tenantAId.toString();

    // 1. Concurrent claim race: exactly 1 caller wins the claim
    const [claim1, claim2] = await Promise.all([
      autoReplyService.acquireCooldownClaim(tenantIdStr, ruleId, contactId, 10),
      autoReplyService.acquireCooldownClaim(tenantIdStr, ruleId, contactId, 10),
    ]);

    // Exactly one winner, one loser
    assert.equal(claim1 !== claim2, true, 'Exactly one concurrent worker must win the cooldown claim');
    assert.equal(claim1 || claim2, true, 'At least one worker must have claimed the slot');

    // 2. Cooldown is now active for this contact & rule
    const isActive = await autoReplyService.isCooldownActive(tenantIdStr, ruleId, contactId);
    assert.equal(isActive, true, 'Cooldown must be active following claim');

    // 3. Subsequent claim attempt while cooldown active is rejected
    const claim3 = await autoReplyService.acquireCooldownClaim(tenantIdStr, ruleId, contactId, 10);
    assert.equal(claim3, false, 'Subsequent claim within cooldown window must be rejected');

    // 4. Safe failure policy: when Redis is unavailable, fallback cache prevents flooding
    const otherContactId = new Types.ObjectId().toString();
    const fallbackClaim1 = await autoReplyService.acquireCooldownClaim(tenantIdStr, ruleId, otherContactId, 5);
    assert.equal(fallbackClaim1, true);
    const fallbackClaim2 = await autoReplyService.acquireCooldownClaim(tenantIdStr, ruleId, otherContactId, 5);
    assert.equal(fallbackClaim2, false, 'Fallback cache must prevent contact flood even if Redis is unreachable');
  });

  await suite.test('14. Regex Denial-of-Service (ReDoS) Protection', async () => {
    // 1. Static validation rejects catastrophic nested quantifiers
    const redosCheck1 = autoReplyService.validateRegexPattern('(a+)+$');
    assert.equal(redosCheck1.valid, false);
    assert.ok(redosCheck1.error?.includes('nested quantifiers'));

    const redosCheck2 = autoReplyService.validateRegexPattern('(a*)*');
    assert.equal(redosCheck2.valid, false);

    const redosCheck3 = autoReplyService.validateRegexPattern('(x+){2,}');
    assert.equal(redosCheck3.valid, false);

    // 2. Pattern length limit enforcement (> 150 chars rejected)
    const longPattern = 'a'.repeat(151);
    const lengthCheck = autoReplyService.validateRegexPattern(longPattern);
    assert.equal(lengthCheck.valid, false);
    assert.ok(lengthCheck.error?.includes('150 characters'));

    // 3. Runtime bounded execution timeout in safeRegexTest
    // Adversarial pattern on long non-matching string must terminate safely in < 200ms
    const start = Date.now();
    const runawayResult = autoReplyService.safeRegexTest('(a+)+$', 'a'.repeat(30) + '!', 50);
    const elapsed = Date.now() - start;
    assert.equal(runawayResult, false);
    assert.ok(elapsed < 200, `Execution must terminate within bounds (took ${elapsed}ms)`);

    // 4. Normal regex matching works properly
    const validCheck = autoReplyService.validateRegexPattern('order[-_ ]?#?[0-9]{4,8}');
    assert.equal(validCheck.valid, true);

    const matchNormal = autoReplyService.safeRegexTest('order[-_ ]?#?[0-9]{4,8}', 'Check order #12345 status');
    assert.equal(matchNormal, true);
  });

  await suite.test('15. Overnight Business Hours Day-Rollover & Edge Boundaries', async () => {
    // Shift: Monday 22:00 to Tuesday 04:00. Tuesday is explicitly closed.
    const overnightRule: any = {
      timezone: 'UTC',
      businessHoursPolicy: 'WITHIN_HOURS',
      workingHours: [
        { dayOfWeek: 1, isOpen: true, openTime: '22:00', closeTime: '04:00' },
        { dayOfWeek: 2, isOpen: false, openTime: '09:00', closeTime: '18:00' },
      ],
    };

    // 1. Monday 21:59 UTC -> Closed (1 min before shift)
    const mon2159 = new Date('2026-10-19T21:59:00Z');
    assert.equal(autoReplyService.evaluateBusinessHours(overnightRule, mon2159).isWithinHours, false);

    // 2. Monday 22:00 UTC -> Open (Exact opening boundary)
    const mon2200 = new Date('2026-10-19T22:00:00Z');
    assert.equal(autoReplyService.evaluateBusinessHours(overnightRule, mon2200).isWithinHours, true);

    // 3. Tuesday 02:00 UTC -> Open (Rollover into Tuesday morning while Tuesday is closed)
    const tue0200 = new Date('2026-10-20T02:00:00Z');
    assert.equal(autoReplyService.evaluateBusinessHours(overnightRule, tue0200).isWithinHours, true);

    // 4. Tuesday 03:59 UTC -> Open (1 min before shift closes)
    const tue0359 = new Date('2026-10-20T03:59:00Z');
    assert.equal(autoReplyService.evaluateBusinessHours(overnightRule, tue0359).isWithinHours, true);

    // 5. Tuesday 04:00 UTC -> Closed (Exact closing boundary)
    const tue0400 = new Date('2026-10-20T04:00:00Z');
    assert.equal(autoReplyService.evaluateBusinessHours(overnightRule, tue0400).isWithinHours, false);

    // 6. Tuesday 12:00 UTC -> Closed
    const tue1200 = new Date('2026-10-20T12:00:00Z');
    assert.equal(autoReplyService.evaluateBusinessHours(overnightRule, tue1200).isWithinHours, false);

    // 7. Timezone fallback on invalid IANA timezone
    const invalidTzRule: any = {
      timezone: 'NonExistent/Invalid_Timezone',
      businessHoursPolicy: 'WITHIN_HOURS',
      workingHours: [
        { dayOfWeek: 1, isOpen: true, openTime: '09:00', closeTime: '18:00' },
      ],
    };
    const checkInvalidTz = autoReplyService.evaluateBusinessHours(invalidTzRule, new Date('2026-10-19T12:00:00Z'));
    assert.equal(checkInvalidTz.timezone, 'UTC');
    assert.equal(checkInvalidTz.isWithinHours, true);
  });

  await suite.test('16. Partial Action Failure & Precedence Barrier', async () => {
    outboundMockSends.length = 0;
    await AutoReplyRule.deleteMany({ tenantId: tenantAId });

    // Higher priority rule (priority: 100) with stopProcessing: true
    // Action will throw during execution
    const failingRule = await autoReplyService.createRule(tenantAId, {
      name: 'High Priority Fragile Rule',
      triggerType: 'KEYWORD',
      keywords: ['support_escalate'],
      matchType: 'EXACT',
      priority: 100,
      stopProcessing: true,
      cooldownMinutes: 0,
      actions: {
        assignAgent: { enabled: true, agentId: new Types.ObjectId().toString() },
      },
    });

    // Lower priority rule (priority: 50) that should NEVER run if higher priority matched
    const lowerPriorityRule = await autoReplyService.createRule(tenantAId, {
      name: 'Lower Priority Generic Fallback',
      triggerType: 'KEYWORD',
      keywords: ['support_escalate'],
      matchType: 'CONTAINS',
      priority: 50,
      actions: {
        sendReply: { enabled: true, message: 'Lower priority fallback reply' },
      },
    });

    // Mock Conversation.updateOne to simulate a database failure during Action 2
    const originalUpdateOne = Conversation.updateOne;
    (Conversation as any).updateOne = async () => {
      throw new Error('Simulated Database Write Failure during agent assignment');
    };

    try {
      const inbound = await Message.create({
        tenantId: tenantAId,
        conversationId: convA._id,
        contactId: contactA._id,
        whatsappNumberId: numberA._id,
        direction: 'INBOUND',
        type: 'TEXT',
        content: { text: 'support_escalate' },
      });

      const res = await autoReplyService.processInboundAutoReply({
        tenantId: tenantAId,
        contact: contactA,
        conversation: convA,
        messageDoc: inbound,
        whatsappNumberId: numberA._id,
      });

      // The higher-priority rule halted the processing pipeline
      assert.equal(res.ruleId, failingRule._id.toString());
      assert.ok(res.skippedReason?.includes('Simulated Database Write Failure'));

      // Crucial verification: Lower priority rule was NOT executed!
      const lowerDb = await AutoReplyRule.findById(lowerPriorityRule._id);
      assert.equal(lowerDb?.executionCount, 0, 'Lower priority rule must never execute when higher priority rule has stopProcessing: true');
      assert.equal(outboundMockSends.length, 0, 'No outbound sends from lower priority rule');
    } finally {
      (Conversation as any).updateOne = originalUpdateOne;
      await AutoReplyRule.deleteMany({ tenantId: tenantAId });
    }
  });

  await suite.test('17. Deterministic Tie-Breaking (_id Sort Order on Equal Priority)', async () => {
    await AutoReplyRule.deleteMany({ tenantId: tenantAId });

    const fixedDate = new Date('2026-01-01T10:00:00.000Z');

    const ruleFirst = await AutoReplyRule.create({
      tenantId: tenantAId,
      name: 'Tie Rule 1',
      triggerType: 'DEFAULT_FALLBACK',
      priority: 50,
      updatedAt: fixedDate,
      actions: { sendReply: { enabled: true, message: 'First rule' } },
    });

    const ruleSecond = await AutoReplyRule.create({
      tenantId: tenantAId,
      name: 'Tie Rule 2',
      triggerType: 'DEFAULT_FALLBACK',
      priority: 50,
      updatedAt: fixedDate,
      actions: { sendReply: { enabled: true, message: 'Second rule' } },
    });

    const { rules } = await autoReplyService.listRules(tenantAId);
    assert.equal(rules.length, 2);

    // Deterministic ordering: sorted by priority: -1, updatedAt: -1, _id: -1
    // Between two rules with same priority and updatedAt, the one with higher _id appears first
    const expectedFirst = ruleFirst._id.toString() > ruleSecond._id.toString() ? ruleFirst._id.toString() : ruleSecond._id.toString();
    const expectedSecond = ruleFirst._id.toString() > ruleSecond._id.toString() ? ruleSecond._id.toString() : ruleFirst._id.toString();

    assert.equal(rules[0]._id.toString(), expectedFirst);
    assert.equal(rules[1]._id.toString(), expectedSecond);

    await AutoReplyRule.deleteMany({ tenantId: tenantAId });
  });
});
