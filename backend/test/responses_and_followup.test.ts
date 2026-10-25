import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose, { Types } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

import {
  Tenant,
  Contact,
  Conversation,
  Message,
  Campaign,
  CampaignRecipient,
  Response,
  FollowUp,
  Agent,
} from '../src/models';

import { responseCorrelationService } from '../src/services/response/responseCorrelation.service';
import { responseService } from '../src/services/response/response.service';
import { followUpService } from '../src/services/response/followUp.service';
import { inboxEventsService } from '../src/services/inbox/inboxEvents.service';
import {
  updateContact,
  listContactFollowUps,
  createContactFollowUp,
} from '../src/controllers/contact.controller';

/**
 * ============================================================================
 * RESPONSES AND FOLLOW-UP MANAGEMENT TEST SUITE
 * ============================================================================
 * Tests:
 * 1. Intent and sentiment classification heuristics.
 * 2. 7-day campaign attribution, status transition to REPLIED, and counter increment.
 * 3. Idempotent inbound response processing (duplicate prevention and 11000 handling).
 * 4. Multi-tenant isolation for responses and follow-ups.
 * 5. Complete follow-up task lifecycle: create, update, complete, snooze, cancel, delete.
 * 6. Auto-resolution of linked Response when FollowUp task is completed.
 * 7. Comprehensive aggregation & stats calculations.
 * ============================================================================
 */

test('▶ Responses and Follow-up Management Suite', async (suite) => {
  let mongod: MongoMemoryServer | null = null;

  let tenantAId: Types.ObjectId;
  let tenantBId: Types.ObjectId;

  let contactA: any;
  let contactB: any;
  let convA: any;
  let convB: any;
  let agentA: any;
  let agentB: any;

  function mockReqRes(options: {
    tenantId?: any;
    params?: Record<string, string>;
    query?: Record<string, string | number>;
    body?: Record<string, any>;
  }) {
    let statusCode = 200;
    let responseBody: any = null;

    const req = {
      tenantId: options.tenantId,
      params: options.params || {},
      query: options.query || {},
      body: options.body || {},
      headers: {},
    } as any;

    const res = {
      status(code: number) {
        statusCode = code;
        return res;
      },
      json(data: any) {
        responseBody = data;
        return res;
      },
    } as any;

    return {
      req,
      res,
      getStatusCode: () => statusCode,
      getBody: () => responseBody,
    };
  }

  suite.before(async () => {
    if (mongoose.connection.readyState !== 1) {
      if (mongoose.connection.readyState !== 0) {
        await mongoose.disconnect();
      }
      mongod = await MongoMemoryServer.create();
      await mongoose.connect(mongod.getUri());
    }

    tenantAId = new Types.ObjectId();
    tenantBId = new Types.ObjectId();

    await Tenant.create([
      { _id: tenantAId, name: 'Tenant Alpha', slug: `tenant-alpha-${Date.now()}`, status: 'ACTIVE' },
      { _id: tenantBId, name: 'Tenant Beta', slug: `tenant-beta-${Date.now()}`, status: 'ACTIVE' },
    ]);

    contactA = await Contact.create({
      tenantId: tenantAId,
      phone: '+919876543210',
      name: 'Rahul Mehta',
    });

    contactB = await Contact.create({
      tenantId: tenantBId,
      phone: '+919876543211',
      name: 'Anita Desai',
    });

    convA = await Conversation.create({
      tenantId: tenantAId,
      contactId: contactA._id,
      whatsappNumberId: new Types.ObjectId(),
      status: 'OPEN',
    });

    convB = await Conversation.create({
      tenantId: tenantBId,
      contactId: contactB._id,
      whatsappNumberId: new Types.ObjectId(),
      status: 'OPEN',
    });

    agentA = await Agent.create({
      tenantId: tenantAId,
      displayName: 'Agent Alpha 1',
      email: 'agentA@alpha.com',
      role: 'AGENT',
      status: 'ACTIVE',
    });

    agentB = await Agent.create({
      tenantId: tenantBId,
      displayName: 'Agent Beta 1',
      email: 'agentB@beta.com',
      role: 'AGENT',
      status: 'ACTIVE',
    });
  });

  suite.after(async () => {
    await mongoose.disconnect();
    if (mongod) {
      await mongod.stop();
    }
  });

  // --------------------------------------------------------------------------
  // 1. Classification Tests
  // --------------------------------------------------------------------------
  await suite.test('1. Intent and sentiment classification heuristics', () => {
    // Intent
    assert.strictEqual(
      responseCorrelationService.classifyIntent('Yes, please send me the pricing details and demo!'),
      'INTERESTED'
    );
    assert.strictEqual(
      responseCorrelationService.classifyIntent('STOP unsubscribe please'),
      'OPT_OUT'
    );
    assert.strictEqual(
      responseCorrelationService.classifyIntent('No, not interested, do not contact again'),
      'NOT_INTERESTED'
    );
    assert.strictEqual(
      responseCorrelationService.classifyIntent('Help, my order is broken, I need an agent'),
      'SUPPORT'
    );
    assert.strictEqual(
      responseCorrelationService.classifyIntent('How does the integration work?'),
      'QUESTION'
    );
    assert.strictEqual(
      responseCorrelationService.classifyIntent('Sounds good, thank you'),
      'GENERAL'
    );

    // Sentiment
    assert.strictEqual(
      responseCorrelationService.classifySentiment('Awesome product, love it!'),
      'POSITIVE'
    );
    assert.strictEqual(
      responseCorrelationService.classifySentiment('Terrible experience, very angry and bad service'),
      'NEGATIVE'
    );
    assert.strictEqual(
      responseCorrelationService.classifySentiment('What is the refund policy?'),
      'QUESTION'
    );
    assert.strictEqual(
      responseCorrelationService.classifySentiment('Noted.'),
      'NEUTRAL'
    );
  });

  // --------------------------------------------------------------------------
  // 2. Campaign Attribution & Counter Increment
  // --------------------------------------------------------------------------
  await suite.test('2. Correlates inbound message with recent campaign and transitions recipient to REPLIED', async () => {
    const campaign = await Campaign.create({
      tenantId: tenantAId,
      name: 'Diwali Flash Sale 2026',
      templateId: new Types.ObjectId(),
      templateName: 'diwali_sale_2026',
      whatsappNumberId: convA.whatsappNumberId,
      language: 'en_US',
      audience: { filterType: 'ALL' },
      status: 'DISPATCHING',
      counters: { total: 10, sent: 10, delivered: 8, read: 5, replied: 0, failed: 0 },
    });

    const recipient = await CampaignRecipient.create({
      tenantId: tenantAId,
      campaignId: campaign._id,
      contactId: contactA._id,
      phone: contactA.phone,
      whatsappNumberId: convA.whatsappNumberId,
      status: 'DELIVERED',
      sentAt: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000), // 2 days ago (within 7-day attribution window)
    });

    const inboundMsg = await Message.create({
      tenantId: tenantAId,
      conversationId: convA._id,
      contactId: contactA._id,
      whatsappNumberId: convA.whatsappNumberId,
      direction: 'INBOUND',
      type: 'TEXT',
      content: { text: 'Great! I am interested in the Diwali sale discount!' },
      provider: { messageId: `wamid_test_${Date.now()}` },
      status: 'DELIVERED',
    });

    const responseDoc = await responseCorrelationService.processInboundResponse({
      tenantId: tenantAId,
      contact: contactA,
      conversation: convA,
      messageDoc: inboundMsg,
    });

    assert.ok(responseDoc, 'Response document should be created');
    assert.strictEqual(responseDoc.campaignId?.toString(), campaign._id.toString());
    assert.strictEqual(responseDoc.campaignRecipientId?.toString(), recipient._id.toString());
    assert.strictEqual(responseDoc.campaignName, 'Diwali Flash Sale 2026');
    assert.strictEqual(responseDoc.intent, 'INTERESTED');
    assert.strictEqual(responseDoc.sentiment, 'POSITIVE');
    assert.strictEqual(responseDoc.status, 'NEW');

    // Verify recipient transitioned to REPLIED
    const updatedRecipient = await CampaignRecipient.findById(recipient._id);
    assert.strictEqual(updatedRecipient?.status, 'REPLIED');
    assert.ok(updatedRecipient?.repliedAt, 'repliedAt should be set');
    assert.strictEqual(updatedRecipient?.countersIncremented?.replied, true);

    // Verify campaign counters.replied atomically incremented by 1
    const updatedCampaign = await Campaign.findById(campaign._id);
    assert.strictEqual(updatedCampaign?.counters?.replied, 1);
  });

  // --------------------------------------------------------------------------
  // 3. Attribution Cutoff (> 7 days) Not Attributed
  // --------------------------------------------------------------------------
  await suite.test('3. Inbound reply beyond 7-day attribution window is treated as Direct Inbound', async () => {
    const oldCampaign = await Campaign.create({
      tenantId: tenantAId,
      name: 'Ancient Independence Day Offer',
      templateId: new Types.ObjectId(),
      templateName: 'old_promo',
      whatsappNumberId: convA.whatsappNumberId,
      language: 'en_US',
      audience: { filterType: 'ALL' },
      status: 'COMPLETED',
      counters: { total: 5, sent: 5, delivered: 5, read: 4, replied: 0, failed: 0 },
    });

    await CampaignRecipient.create({
      tenantId: tenantAId,
      campaignId: oldCampaign._id,
      contactId: contactA._id,
      phone: contactA.phone,
      whatsappNumberId: convA.whatsappNumberId,
      status: 'READ',
      sentAt: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000), // 10 days ago (past 7-day cutoff)
    });

    const inboundMsg = await Message.create({
      tenantId: tenantAId,
      conversationId: convA._id,
      contactId: contactA._id,
      whatsappNumberId: convA.whatsappNumberId,
      direction: 'INBOUND',
      type: 'TEXT',
      content: { text: 'Can I get customer support for my account?' },
      provider: { messageId: `wamid_old_${Date.now()}` },
      status: 'DELIVERED',
    });

    const responseDoc = await responseCorrelationService.processInboundResponse({
      tenantId: tenantAId,
      contact: contactA,
      conversation: convA,
      messageDoc: inboundMsg,
    });

    assert.ok(responseDoc);
    assert.strictEqual(responseDoc.campaignId, null, 'Campaign attribution should be null for messages > 7 days');
    assert.strictEqual(responseDoc.campaignName, undefined);
    assert.strictEqual(responseDoc.intent, 'SUPPORT');

    // Campaign counters should remain 0
    const campaignCheck = await Campaign.findById(oldCampaign._id);
    assert.strictEqual(campaignCheck?.counters?.replied, 0);
  });

  // --------------------------------------------------------------------------
  // 4. Idempotency & Deduplication
  // --------------------------------------------------------------------------
  await suite.test('4. Idempotently handles duplicate inbound webhook delivery without duplicate records', async () => {
    const sharedMsg = await Message.create({
      tenantId: tenantAId,
      conversationId: convA._id,
      contactId: contactA._id,
      whatsappNumberId: convA.whatsappNumberId,
      direction: 'INBOUND',
      type: 'TEXT',
      content: { text: 'What are your enterprise subscription plans?' },
      provider: { messageId: `wamid_idempotency_${Date.now()}` },
      status: 'DELIVERED',
    });

    const firstRun = await responseCorrelationService.processInboundResponse({
      tenantId: tenantAId,
      contact: contactA,
      conversation: convA,
      messageDoc: sharedMsg,
    });

    const secondRun = await responseCorrelationService.processInboundResponse({
      tenantId: tenantAId,
      contact: contactA,
      conversation: convA,
      messageDoc: sharedMsg,
    });

    assert.ok(firstRun);
    assert.ok(secondRun);
    assert.strictEqual(firstRun._id.toString(), secondRun._id.toString());

    // Verify only 1 Response exists for this messageId
    const count = await Response.countDocuments({
      tenantId: tenantAId,
      messageId: sharedMsg._id,
    });
    assert.strictEqual(count, 1);
  });

  // --------------------------------------------------------------------------
  // 5. Follow-Up Task Lifecycle & Auto-Resolution of Linked Response
  // --------------------------------------------------------------------------
  await suite.test('5. Follow-up task lifecycle: create, update, snooze, complete with auto-resolution', async () => {
    // Create Response
    const responseDoc = await Response.create({
      tenantId: tenantAId,
      contactId: contactA._id,
      conversationId: convA._id,
      messageId: new Types.ObjectId(),
      contactPhone: '+919876543210',
      responseText: 'Please call me at 4 PM tomorrow to finalize deal',
      intent: 'INTERESTED',
      sentiment: 'POSITIVE',
      status: 'NEW',
      receivedAt: new Date(),
    });

    // 1. Create Follow-up Task linked to response
    const dueTomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const task = await followUpService.createFollowUp({
      tenantId: tenantAId,
      contactId: contactA._id,
      conversationId: convA._id,
      responseId: responseDoc._id,
      title: 'Call Rahul Mehta regarding deal finalization',
      description: 'Customer requested 4 PM callback',
      dueAt: dueTomorrow,
      priority: 'HIGH',
      type: 'CALL',
    });

    assert.ok(task._id);
    assert.strictEqual(task.status, 'PENDING');
    assert.strictEqual(task.priority, 'HIGH');
    assert.strictEqual(task.snoozeCount, 0);

    // Verify Response status was automatically updated to FOLLOW_UP_SCHEDULED
    const updatedResponse = await Response.findById(responseDoc._id);
    assert.strictEqual(updatedResponse?.status, 'FOLLOW_UP_SCHEDULED');
    assert.strictEqual(updatedResponse?.followUpId?.toString(), task._id.toString());

    // 2. Update task details
    const updatedTask = await followUpService.updateFollowUp(tenantAId, task._id, {
      title: 'Call Rahul Mehta (Updated: Enterprise Demo)',
      priority: 'URGENT',
    });
    assert.strictEqual(updatedTask?.title, 'Call Rahul Mehta (Updated: Enterprise Demo)');
    assert.strictEqual(updatedTask?.priority, 'URGENT');

    // 3. Snooze task with future timestamp
    const futureSnooze = new Date(Date.now() + 48 * 60 * 60 * 1000);
    const snoozedTask = await followUpService.snoozeFollowUp(tenantAId, task._id, futureSnooze);
    assert.strictEqual(snoozedTask?.status, 'SNOOZED');
    assert.strictEqual(snoozedTask?.snoozeCount, 1);
    assert.strictEqual(new Date(snoozedTask!.dueAt).getTime(), futureSnooze.getTime());

    // 3b. Snooze with past timestamp should throw validation error
    await assert.rejects(
      async () => {
        await followUpService.snoozeFollowUp(
          tenantAId,
          task._id,
          new Date(Date.now() - 3600000)
        );
      },
      /must be a valid timestamp in the future/
    );

    // 4. Complete task and verify auto-resolution of linked Response to HANDLED
    const completedTask = await followUpService.completeFollowUp(
      tenantAId,
      task._id,
      new Types.ObjectId(),
      'Call completed, client signed 50-seat contract'
    );
    assert.strictEqual(completedTask?.status, 'COMPLETED');
    assert.strictEqual(completedTask?.completionNotes, 'Call completed, client signed 50-seat contract');
    assert.ok(completedTask?.completedAt);

    // Response must be auto-transitioned to HANDLED
    const handledResponse = await Response.findById(responseDoc._id);
    assert.strictEqual(handledResponse?.status, 'HANDLED');
  });

  // --------------------------------------------------------------------------
  // 6. Follow-Up Cancellation & Deletion Unlinking
  // --------------------------------------------------------------------------
  await suite.test('6. Cancels task and unlinks on deletion', async () => {
    const resp = await Response.create({
      tenantId: tenantAId,
      contactId: contactA._id,
      conversationId: convA._id,
      messageId: new Types.ObjectId(),
      contactPhone: '+919876543210',
      responseText: 'Nevermind, issue resolved',
      intent: 'GENERAL',
      sentiment: 'NEUTRAL',
      status: 'NEW',
      receivedAt: new Date(),
    });

    const task = await followUpService.createFollowUp({
      tenantId: tenantAId,
      contactId: contactA._id,
      conversationId: convA._id,
      responseId: resp._id,
      title: 'Follow up on inquiry',
      dueAt: new Date(Date.now() + 10000),
      priority: 'LOW',
    });

    // Cancel task
    const cancelled = await followUpService.cancelFollowUp(tenantAId, task._id, 'Customer requested no follow-up');
    assert.strictEqual(cancelled?.status, 'CANCELLED');
    assert.strictEqual(cancelled?.cancelledReason, 'Customer requested no follow-up');

    // Delete task and verify Response is unlinked
    const deleted = await followUpService.deleteFollowUp(tenantAId, task._id);
    assert.strictEqual(deleted, true);

    const checkTask = await FollowUp.findById(task._id);
    assert.strictEqual(checkTask, null);

    const checkResp = await Response.findById(resp._id);
    assert.ok(!checkResp?.followUpId, 'Linked response followUpId should be unset');
  });

  // --------------------------------------------------------------------------
  // 7. Multi-Tenant Isolation
  // --------------------------------------------------------------------------
  await suite.test('7. Multi-tenant isolation: Tenant B cannot access or mutate Tenant A records', async () => {
    // Create Tenant A record
    const taskA = await followUpService.createFollowUp({
      tenantId: tenantAId,
      contactId: contactA._id,
      conversationId: convA._id,
      title: 'Confidential Task for Tenant A',
      dueAt: new Date(Date.now() + 3600000),
      priority: 'HIGH',
    });

    const responseA = await Response.create({
      tenantId: tenantAId,
      contactId: contactA._id,
      conversationId: convA._id,
      messageId: new Types.ObjectId(),
      contactPhone: '+919876543210',
      responseText: 'Private reply for Tenant A',
      intent: 'INTERESTED',
      sentiment: 'POSITIVE',
      status: 'NEW',
      receivedAt: new Date(),
    });

    // Tenant B attempts to read Tenant A task
    const readAttempt = await followUpService.getFollowUpById(tenantBId, taskA._id);
    assert.strictEqual(readAttempt, null, 'Tenant B should not read Tenant A task');

    // Tenant B attempts to update Tenant A task
    const updateAttempt = await followUpService.updateFollowUp(tenantBId, taskA._id, {
      title: 'Tampered by Tenant B',
    });
    assert.strictEqual(updateAttempt, null, 'Tenant B should not update Tenant A task');

    // Tenant B attempts to snooze Tenant A task
    const snoozeAttempt = await followUpService.snoozeFollowUp(
      tenantBId,
      taskA._id,
      new Date(Date.now() + 1000000)
    );
    assert.strictEqual(snoozeAttempt, null, 'Tenant B should not snooze Tenant A task');

    // Tenant B attempts to complete Tenant A task
    const completeAttempt = await followUpService.completeFollowUp(tenantBId, taskA._id);
    assert.strictEqual(completeAttempt, null, 'Tenant B should not complete Tenant A task');

    // Tenant B attempts to delete Tenant A task
    const deleteAttempt = await followUpService.deleteFollowUp(tenantBId, taskA._id);
    assert.strictEqual(deleteAttempt, false, 'Tenant B should not delete Tenant A task');

    // Tenant B attempts to read Tenant A response
    const respReadAttempt = await responseService.getResponseById(tenantBId, responseA._id);
    assert.strictEqual(respReadAttempt, null, 'Tenant B should not read Tenant A response');

    // Tenant B list queries should not leak Tenant A data
    const listTasksB = await followUpService.listFollowUps(tenantBId);
    assert.strictEqual(listTasksB.total, 0);

    const listResponsesB = await responseService.listResponses(tenantBId);
    assert.strictEqual(listResponsesB.total, 0);
  });

  // --------------------------------------------------------------------------
  // 8. Statistics and Aggregations
  // --------------------------------------------------------------------------
  await suite.test('8. Aggregates response and follow-up statistics accurately', async () => {
    const tenantStatsId = new Types.ObjectId();

    const dueLaterToday = new Date();
    dueLaterToday.setHours(23, 59, 0, 0);

    // Create 1 overdue task (2 days ago), 1 due today, 1 completed
    await FollowUp.create([
      {
        tenantId: tenantStatsId,
        contactId: contactA._id,
        conversationId: convA._id,
        title: 'Overdue task',
        dueAt: new Date(Date.now() - 48 * 3600000), // overdue (2 days ago)
        status: 'PENDING',
        priority: 'URGENT',
      },
      {
        tenantId: tenantStatsId,
        contactId: contactA._id,
        conversationId: convA._id,
        title: 'Due today task',
        dueAt: dueLaterToday,
        status: 'PENDING',
        priority: 'HIGH',
      },
      {
        tenantId: tenantStatsId,
        contactId: contactA._id,
        conversationId: convA._id,
        title: 'Completed task',
        dueAt: new Date(),
        status: 'COMPLETED',
        priority: 'MEDIUM',
      },
    ]);

    const fuStats = await followUpService.getFollowUpStats(tenantStatsId);
    assert.strictEqual(fuStats.total, 3);
    assert.strictEqual(fuStats.pending, 2);
    assert.strictEqual(fuStats.overdue, 1);
    assert.strictEqual(fuStats.dueToday, 1);
    assert.strictEqual(fuStats.completed, 1);
    assert.strictEqual(fuStats.urgentOrHighCount, 2);

    // Create responses for stats
    await Response.create([
      {
        tenantId: tenantStatsId,
        contactId: contactA._id,
        conversationId: convA._id,
        messageId: new Types.ObjectId(),
        contactPhone: '+919876543210',
        campaignId: new Types.ObjectId(),
        campaignName: 'Summer Launch',
        responseText: 'Interested in discount',
        intent: 'INTERESTED',
        sentiment: 'POSITIVE',
        status: 'NEW',
        receivedAt: new Date(),
      },
      {
        tenantId: tenantStatsId,
        contactId: contactA._id,
        conversationId: convA._id,
        messageId: new Types.ObjectId(),
        contactPhone: '+919876543210',
        responseText: 'Can you help with invoice?',
        intent: 'SUPPORT',
        sentiment: 'QUESTION',
        status: 'HANDLED',
        receivedAt: new Date(),
      },
    ]);

    const respStats = await responseService.getResponseStats(tenantStatsId);
    assert.strictEqual(respStats.total, 2);
    assert.strictEqual(respStats.byStatus.NEW, 1);
    assert.strictEqual(respStats.byStatus.HANDLED, 1);
    assert.strictEqual(respStats.byIntent.INTERESTED, 1);
    assert.strictEqual(respStats.byIntent.SUPPORT, 1);
    assert.strictEqual(respStats.bySentiment.POSITIVE, 1);
    assert.strictEqual(respStats.bySentiment.QUESTION, 1);
    assert.strictEqual(respStats.campaignAttributedCount, 1);
    assert.strictEqual(respStats.organicCount, 1);
  });

  // --------------------------------------------------------------------------
  // 9. Contact Stage Lifecycle & Realtime Events (Chats Package 6)
  // --------------------------------------------------------------------------
  await suite.test('9. Contact Stage Lifecycle: Valid transitions persist and emit SSE; invalid stages reject with HTTP 400; unrelated updates preserved', async () => {
    const contactStageTest = await Contact.create({
      tenantId: tenantAId,
      phone: '+919876543220',
      name: 'Stage Transition Customer',
      stage: 'NEW_LEAD',
    });

    let emittedEvent: any = null;
    const testListener = (payload: any) => {
      if (payload.type === 'contact.updated' && payload.data.contactId === String(contactStageTest._id)) {
        emittedEvent = payload;
      }
    };
    (inboxEventsService as any).emitter.on(`tenant:${String(tenantAId)}`, testListener);

    try {
      // 1. Valid Stage Transition: NEW_LEAD -> DEMO
      const reqResValid = mockReqRes({
        tenantId: tenantAId,
        params: { contactId: String(contactStageTest._id) },
        body: { stage: 'DEMO' },
      });
      await updateContact(reqResValid.req, reqResValid.res);
      assert.strictEqual(reqResValid.getStatusCode(), 200);
      assert.strictEqual(reqResValid.getBody().contact.stage, 'DEMO');

      const refreshed = await Contact.findById(contactStageTest._id);
      assert.strictEqual(refreshed?.stage, 'DEMO');

      // Verify real-time SSE notification emitted on tenant channel
      assert.ok(emittedEvent, 'contact.updated event should be emitted');
      assert.strictEqual(emittedEvent.data.stage, 'DEMO');

      // 2. Invalid Stage Transition: Rejected with HTTP 400
      const reqResInvalid = mockReqRes({
        tenantId: tenantAId,
        params: { contactId: String(contactStageTest._id) },
        body: { stage: 'NON_EXISTENT_SUPER_STAGE' },
      });
      await updateContact(reqResInvalid.req, reqResInvalid.res);
      assert.strictEqual(reqResInvalid.getStatusCode(), 400);
      assert.match(reqResInvalid.getBody().error, /Invalid stage/i);

      // Verify database stage was NOT changed
      const unchangedContact = await Contact.findById(contactStageTest._id);
      assert.strictEqual(unchangedContact?.stage, 'DEMO');

      // 3. Unrelated valid update (e.g. updating email) preserves existing stage
      const reqResEmail = mockReqRes({
        tenantId: tenantAId,
        params: { contactId: String(contactStageTest._id) },
        body: { email: 'updated.stage.customer@example.com' },
      });
      await updateContact(reqResEmail.req, reqResEmail.res);
      assert.strictEqual(reqResEmail.getStatusCode(), 200);
      assert.strictEqual(reqResEmail.getBody().contact.email, 'updated.stage.customer@example.com');
      assert.strictEqual(reqResEmail.getBody().contact.stage, 'DEMO');

      // 4. Cross-tenant update blocked: Tenant B cannot update Tenant A contact
      const reqResCrossTenant = mockReqRes({
        tenantId: tenantBId,
        params: { contactId: String(contactStageTest._id) },
        body: { stage: 'CLIENT' },
      });
      await updateContact(reqResCrossTenant.req, reqResCrossTenant.res);
      assert.strictEqual(reqResCrossTenant.getStatusCode(), 404);
      assert.strictEqual(reqResCrossTenant.getBody().error, 'Contact not found');
    } finally {
      (inboxEventsService as any).emitter.removeListener(`tenant:${String(tenantAId)}`, testListener);
    }
  });

  // --------------------------------------------------------------------------
  // 9b. Contact Tags Management (Chats Package 8)
  // --------------------------------------------------------------------------
  await suite.test('9b. Contact Tags Management: Persists tags, validates limits and item length, deduplicates case-insensitively, preserves other contact fields, and emits contact.updated SSE event', async () => {
    const contactTagTest = await Contact.create({
      tenantId: tenantAId,
      phone: '+15559871111',
      name: 'Tag Validation Customer',
      stage: 'LEAD',
      tags: ['existing-tag', 'vip'],
    });

    let emittedTagEvent: any = null;
    const tagListener = (payload: any) => {
      if (payload.type === 'contact.updated' && payload.data.contactId === String(contactTagTest._id)) {
        emittedTagEvent = payload;
      }
    };
    (inboxEventsService as any).emitter.on(`tenant:${String(tenantAId)}`, tagListener);

    try {
      // 1. Valid update with deduplication and trimming: ['VIP', 'vip ', 'wholesale', ' priority '] -> ['vip', 'wholesale', 'priority']
      const reqResValid = mockReqRes({
        tenantId: tenantAId,
        params: { contactId: String(contactTagTest._id) },
        body: { tags: ['VIP', 'vip ', 'wholesale', ' priority '] },
      });
      await updateContact(reqResValid.req, reqResValid.res);
      assert.strictEqual(reqResValid.getStatusCode(), 200);
      const updatedTags = reqResValid.getBody().contact.tags;
      assert.deepStrictEqual(updatedTags, ['vip', 'wholesale', 'priority']);

      // Database verification
      const dbContact = await Contact.findById(contactTagTest._id);
      assert.deepStrictEqual(dbContact?.tags, ['vip', 'wholesale', 'priority']);
      // Preservation of unrelated fields
      assert.strictEqual(dbContact?.name, 'Tag Validation Customer');
      assert.strictEqual(dbContact?.stage, 'LEAD');

      // SSE event verification
      assert.ok(emittedTagEvent, 'contact.updated SSE event should be emitted');
      assert.deepStrictEqual(emittedTagEvent.data.tags, ['vip', 'wholesale', 'priority']);

      // 2. Reject non-array tags
      const reqResNonArray = mockReqRes({
        tenantId: tenantAId,
        params: { contactId: String(contactTagTest._id) },
        body: { tags: 'not-an-array' },
      });
      await updateContact(reqResNonArray.req, reqResNonArray.res);
      assert.strictEqual(reqResNonArray.getStatusCode(), 400);
      assert.match(reqResNonArray.getBody().error, /array/i);

      // 3. Reject tag item exceeding 50 chars
      const reqResTooLong = mockReqRes({
        tenantId: tenantAId,
        params: { contactId: String(contactTagTest._id) },
        body: { tags: ['a'.repeat(51)] },
      });
      await updateContact(reqResTooLong.req, reqResTooLong.res);
      assert.strictEqual(reqResTooLong.getStatusCode(), 400);
      assert.match(reqResTooLong.getBody().error, /50 characters/i);
    } finally {
      (inboxEventsService as any).emitter.removeListener(`tenant:${String(tenantAId)}`, tagListener);
    }
  });

  // --------------------------------------------------------------------------
  // 10. Follow-up Terminal States (Chats Package 6)
  // --------------------------------------------------------------------------
  await suite.test('10. Follow-up Terminal States: COMPLETED and CANCELLED cannot be reopened or mutated; transitions between them are rejected; idempotent actions return existing', async () => {
    // A: Test COMPLETED terminal state
    const taskCompleted = await followUpService.createFollowUp({
      tenantId: tenantAId,
      contactId: contactA._id,
      conversationId: convA._id,
      title: 'Task to be completed',
      dueAt: new Date(Date.now() + 86400000),
      priority: 'MEDIUM',
    });

    const completed = await followUpService.completeFollowUp(tenantAId, taskCompleted._id, new Types.ObjectId(), 'Work finished');
    assert.strictEqual(completed?.status, 'COMPLETED');

    // Idempotent completion returns existing completed record
    const reCompleted = await followUpService.completeFollowUp(tenantAId, taskCompleted._id);
    assert.strictEqual(reCompleted?.status, 'COMPLETED');
    assert.strictEqual(String(reCompleted?._id), String(taskCompleted._id));

    // Reject cancellation of completed task
    await assert.rejects(
      async () => {
        await followUpService.cancelFollowUp(tenantAId, taskCompleted._id, 'Attempting cancel on completed');
      },
      /Cannot cancel an already completed follow-up/
    );

    // Reject field modifications or rescheduling on completed task
    await assert.rejects(
      async () => {
        await followUpService.updateFollowUp(tenantAId, taskCompleted._id, {
          title: 'Attempting edit on completed',
          dueAt: new Date(Date.now() + 100000),
        });
      },
      /Cannot modify follow-up in terminal state "COMPLETED"/
    );

    // Reject snoozing on completed task
    await assert.rejects(
      async () => {
        await followUpService.snoozeFollowUp(tenantAId, taskCompleted._id, new Date(Date.now() + 200000));
      },
      /Cannot snooze follow-up in terminal state "COMPLETED"/
    );

    // B: Test CANCELLED terminal state
    const taskCancelled = await followUpService.createFollowUp({
      tenantId: tenantAId,
      contactId: contactA._id,
      conversationId: convA._id,
      title: 'Task to be cancelled',
      dueAt: new Date(Date.now() + 86400000),
      priority: 'LOW',
    });

    const cancelled = await followUpService.cancelFollowUp(tenantAId, taskCancelled._id, 'Customer declined');
    assert.strictEqual(cancelled?.status, 'CANCELLED');

    // Idempotent cancellation returns existing cancelled record
    const reCancelled = await followUpService.cancelFollowUp(tenantAId, taskCancelled._id);
    assert.strictEqual(reCancelled?.status, 'CANCELLED');
    assert.strictEqual(String(reCancelled?._id), String(taskCancelled._id));

    // Reject completion of cancelled task
    await assert.rejects(
      async () => {
        await followUpService.completeFollowUp(tenantAId, taskCancelled._id);
      },
      /Cannot complete a cancelled follow-up/
    );

    // Reject modifications on cancelled task
    await assert.rejects(
      async () => {
        await followUpService.updateFollowUp(tenantAId, taskCancelled._id, {
          title: 'Attempting edit on cancelled',
        });
      },
      /Cannot modify follow-up in terminal state "CANCELLED"/
    );

    // Reject snoozing on cancelled task
    await assert.rejects(
      async () => {
        await followUpService.snoozeFollowUp(tenantAId, taskCancelled._id, new Date(Date.now() + 200000));
      },
      /Cannot snooze follow-up in terminal state "CANCELLED"/
    );
  });

  // --------------------------------------------------------------------------
  // 11. Foreign Reference Fencing (Chats Package 6)
  // --------------------------------------------------------------------------
  await suite.test('11. Foreign Reference Fencing: Cross-tenant agent, conversation, or contact references are strictly rejected without modifying database', async () => {
    // 1. Cross-tenant contact reference rejected
    await assert.rejects(
      async () => {
        await followUpService.createFollowUp({
          tenantId: tenantAId,
          contactId: contactB._id, // Tenant B contact
          conversationId: convA._id,
          title: 'Foreign contact task',
          dueAt: new Date(Date.now() + 86400000),
        });
      },
      /Contact not found or does not belong to this tenant/
    );

    // 2. Cross-tenant conversation reference rejected
    await assert.rejects(
      async () => {
        await followUpService.createFollowUp({
          tenantId: tenantAId,
          contactId: contactA._id,
          conversationId: convB._id, // Tenant B conversation
          title: 'Foreign conversation task',
          dueAt: new Date(Date.now() + 86400000),
        });
      },
      /Conversation not found or does not belong to this tenant and contact/
    );

    // 3. Cross-tenant assignedAgentId reference rejected on creation
    await assert.rejects(
      async () => {
        await followUpService.createFollowUp({
          tenantId: tenantAId,
          contactId: contactA._id,
          conversationId: convA._id,
          assignedAgentId: agentB._id, // Tenant B agent
          title: 'Foreign agent task',
          dueAt: new Date(Date.now() + 86400000),
        });
      },
      /Assigned agent does not exist or does not belong to this tenant/
    );

    // 4. Valid creation with Tenant A agent succeeds
    const validTask = await followUpService.createFollowUp({
      tenantId: tenantAId,
      contactId: contactA._id,
      conversationId: convA._id,
      assignedAgentId: agentA._id,
      title: 'Valid agent task',
      dueAt: new Date(Date.now() + 86400000),
    });
    assert.strictEqual(validTask.assignedAgentId?.displayName, 'Agent Alpha 1');

    // 5. Cross-tenant assignedAgentId reference rejected on update
    await assert.rejects(
      async () => {
        await followUpService.updateFollowUp(tenantAId, validTask._id, {
          assignedAgentId: String(agentB._id), // Tenant B agent
        });
      },
      /Assigned agent does not exist or does not belong to this tenant/
    );

    // Verify task assignedAgentId remains unchanged
    const checkTask = await FollowUp.findById(validTask._id);
    assert.strictEqual(String(checkTask?.assignedAgentId), String(agentA._id));
  });

  // --------------------------------------------------------------------------
  // 12. Contact-Scoped Follow-up Endpoints (Chats Package 6)
  // --------------------------------------------------------------------------
  await suite.test('12. Contact-Scoped Follow-up Endpoints: Validates tenant contact, strictly derives contact association from route, and blocks cross-tenant access', async () => {
    // 1. POST /api/contacts/:contactId/follow-ups: derives contact from URL route, ignoring client body spoofing
    const reqResCreate = mockReqRes({
      tenantId: tenantAId,
      params: { contactId: String(contactA._id) },
      body: {
        contactId: String(contactB._id), // Malicious attempt to associate with Tenant B contact
        title: 'Route-Derived Follow-Up',
        dueAt: new Date(Date.now() + 86400000).toISOString(),
        priority: 'HIGH',
      },
    });

    await createContactFollowUp(reqResCreate.req, reqResCreate.res);
    assert.strictEqual(reqResCreate.getStatusCode(), 201);
    const createdFollowUp = reqResCreate.getBody().followUp;
    // Association MUST be contactA from the route parameter
    assert.strictEqual(String(createdFollowUp.contactId._id || createdFollowUp.contactId), String(contactA._id));

    // 2. GET /api/contacts/:contactId/follow-ups: returns only tasks for that specific contact
    const reqResList = mockReqRes({
      tenantId: tenantAId,
      params: { contactId: String(contactA._id) },
    });
    await listContactFollowUps(reqResList.req, reqResList.res);
    assert.strictEqual(reqResList.getStatusCode(), 200);
    const listBody = reqResList.getBody();
    assert.ok(listBody.followUps.length >= 1);
    for (const f of listBody.followUps) {
      assert.strictEqual(String(f.contactId._id || f.contactId), String(contactA._id));
    }

    // 3. Cross-tenant access blocked on both endpoints
    const reqResForeignList = mockReqRes({
      tenantId: tenantBId, // Tenant B attempting to read Tenant A contact's followups
      params: { contactId: String(contactA._id) },
    });
    await listContactFollowUps(reqResForeignList.req, reqResForeignList.res);
    assert.strictEqual(reqResForeignList.getStatusCode(), 404);

    const reqResForeignCreate = mockReqRes({
      tenantId: tenantBId, // Tenant B attempting to create task for Tenant A contact
      params: { contactId: String(contactA._id) },
      body: {
        title: 'Unauthorized Cross-Tenant Task',
        dueAt: new Date(Date.now() + 86400000).toISOString(),
      },
    });
    await createContactFollowUp(reqResForeignCreate.req, reqResForeignCreate.res);
    assert.strictEqual(reqResForeignCreate.getStatusCode(), 404);
  });

  // --------------------------------------------------------------------------
  // 13. Date and Input Validations (Chats Package 6)
  // --------------------------------------------------------------------------
  await suite.test('13. Date and Input Validations: Rejects unparseable dueAt dates and invalid priorities/types on creation and update', async () => {
    // 1. Rejects invalid dueAt date string on creation
    await assert.rejects(
      async () => {
        await followUpService.createFollowUp({
          tenantId: tenantAId,
          contactId: contactA._id,
          conversationId: convA._id,
          title: 'Invalid Date Task',
          dueAt: 'not-a-valid-iso-date',
        });
      },
      /Invalid dueAt date format/
    );

    // 2. Valid creation
    const task = await followUpService.createFollowUp({
      tenantId: tenantAId,
      contactId: contactA._id,
      conversationId: convA._id,
      title: 'Valid Task for Date Update',
      dueAt: new Date(Date.now() + 86400000),
    });

    // 3. Rejects invalid dueAt date string on update
    await assert.rejects(
      async () => {
        await followUpService.updateFollowUp(tenantAId, task._id, {
          dueAt: 'not-a-valid-date',
        });
      },
      /Invalid dueAt date format/
    );

    // 4. Rejects invalid priority on update
    await assert.rejects(
      async () => {
        await followUpService.updateFollowUp(tenantAId, task._id, {
          priority: 'SUPER_CRITICAL' as any,
        });
      },
      /Invalid priority "SUPER_CRITICAL"/
    );

    // 5. Rejects invalid type on update
    await assert.rejects(
      async () => {
        await followUpService.updateFollowUp(tenantAId, task._id, {
          type: 'SMOKE_SIGNAL' as any,
        });
      },
      /Invalid type "SMOKE_SIGNAL"/
    );

    // 6. Valid update succeeds
    const updated = await followUpService.updateFollowUp(tenantAId, task._id, {
      title: 'Properly Updated Task',
      priority: 'HIGH',
      type: 'CALL',
      dueAt: new Date(Date.now() + 172800000),
    });
    assert.strictEqual(updated?.title, 'Properly Updated Task');
    assert.strictEqual(updated?.priority, 'HIGH');
    assert.strictEqual(updated?.type, 'CALL');
  });
});
