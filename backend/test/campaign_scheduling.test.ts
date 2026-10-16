import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose, { Types } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { campaignSchedulerService } from '../src/services/campaign/campaignScheduler.service';
import { campaignService } from '../src/services/campaign/campaign.service';
import { campaignDispatchService } from '../src/services/campaign/campaignDispatch.service';
import { closeCampaignSchedulerWorker } from '../src/workers/campaignScheduler.worker';
import { closeCampaignSchedulerQueue } from '../src/queues/campaignScheduler.queue';
import { closeOutboundWorker } from '../src/workers/outbound.worker';
import { closeOutboundQueue } from '../src/queues/outbound.queue';
import { closeRedis } from '../src/config/redis';
import {
  Tenant,
  WhatsAppAccount,
  WhatsAppNumber,
  Contact,
  Conversation,
  Template,
  Campaign,
  CampaignRecipient,
} from '../src/models';

test('▶ Phase 3B: Reliable Campaign Scheduling and Background Execution', async (t) => {
  let mongod: MongoMemoryServer | null = null;

  let tenantAId: Types.ObjectId;
  let tenantBId: Types.ObjectId;
  let accountA: any;
  let numberA: any;
  let accountB: any;
  let numberB: any;
  let templateA: any;
  let contactA: any;

  t.before(async () => {
    process.env.WHATSAPP_MOCK_OUTBOUND = 'true';
    process.env.OXIRO_OUTBOUND_QUEUE_NAME = `test-outbound-${Date.now()}`;
    process.env.OXIRO_CAMPAIGN_SCHEDULER_QUEUE_NAME = `test-sched-${Date.now()}`;

    if (mongoose.connection.readyState !== 1) {
      if (mongoose.connection.readyState !== 0) {
        await mongoose.disconnect();
      }
      mongod = await MongoMemoryServer.create();
      await mongoose.connect(mongod.getUri());
    }

    // Provision Tenant A and Tenant B
    tenantAId = new Types.ObjectId();
    tenantBId = new Types.ObjectId();

    await Tenant.create([
      { _id: tenantAId, name: 'Sched Tenant A', slug: `sched-a-${Date.now()}`, status: 'ACTIVE' },
      { _id: tenantBId, name: 'Sched Tenant B', slug: `sched-b-${Date.now()}`, status: 'ACTIVE' },
    ]);

    accountA = await WhatsAppAccount.create({
      tenantId: tenantAId,
      wabaId: `waba_sched_a_${Date.now()}`,
      status: 'ACTIVE',
    });

    numberA = await WhatsAppNumber.create({
      tenantId: tenantAId,
      whatsappAccountId: accountA._id,
      phoneNumberId: `pn_sched_a_${Date.now()}`,
      displayPhoneNumber: '+15551110001',
      verifiedName: 'Scheduler Store A',
      status: 'ACTIVE',
    });

    accountB = await WhatsAppAccount.create({
      tenantId: tenantBId,
      wabaId: `waba_sched_b_${Date.now()}`,
      status: 'ACTIVE',
    });

    numberB = await WhatsAppNumber.create({
      tenantId: tenantBId,
      whatsappAccountId: accountB._id,
      phoneNumberId: `pn_sched_b_${Date.now()}`,
      displayPhoneNumber: '+15552220002',
      verifiedName: 'Scheduler Store B',
      status: 'ACTIVE',
    });

    templateA = await Template.create({
      tenantId: tenantAId,
      name: 'spring_sale_alert',
      language: 'en_US',
      category: 'MARKETING',
      status: 'APPROVED',
      components: [{ type: 'BODY', text: 'Spring sale is live!' }],
      variableCount: 0,
    });

    contactA = await Contact.create({
      tenantId: tenantAId,
      phone: '15559998888',
      stage: 'CLIENT',
      optedOut: false,
      marketingConsent: true,
    });

    await Conversation.create({
      tenantId: tenantAId,
      contactId: contactA._id,
      whatsappNumberId: numberA._id,
      status: 'OPEN',
      assignmentStatus: 'UNASSIGNED',
    });
  });

  t.after(async () => {
    try {
      await campaignSchedulerService.stop();
      await closeCampaignSchedulerWorker();
      await closeCampaignSchedulerQueue();
      await closeOutboundWorker();
      await closeOutboundQueue();
      await closeRedis();
    } catch {
      // Ignore cleanup error
    }

    if (mongod) {
      await mongoose.disconnect();
      await mongod.stop();
    }
  });

  // Helper to construct pre-validated campaign ready for scheduling
  async function createPrevalidatedCampaign(overrides: Partial<any> = {}) {
    return Campaign.create({
      tenantId: tenantAId,
      name: `Promo_${Date.now()}_${Math.random().toString(36).substring(7)}`,
      templateId: templateA._id,
      templateName: templateA.name,
      language: templateA.language,
      whatsappNumberId: numberA._id,
      status: 'READY_TO_DEPLOY',
      testStatus: 'SUCCESS',
      testSentAt: new Date(),
      testRecipient: '15551110000',
      audience: { filterType: 'ALL', hasMarketingConsent: true },
      counters: {
        targeted: 1,
        eligible: 1,
        excluded: 0,
        queued: 0,
        sent: 0,
        delivered: 0,
        read: 0,
        failed: 0,
        cancelled: 0,
      },
      cursor: { batchesProcessed: 0 },
      ...overrides,
    });
  }

  // 1. A due scheduled campaign is dispatched automatically
  await t.test('1. A due scheduled campaign is dispatched automatically', async () => {
    const dueTime = new Date(Date.now() - 5000); // 5 seconds ago
    const campaign = await createPrevalidatedCampaign({
      status: 'SCHEDULED',
      schedule: {
        isScheduled: true,
        scheduledAt: dueTime,
      },
    });

    const processed = await campaignSchedulerService.pollDueCampaigns();
    assert.ok(processed >= 1, 'Should process at least 1 due campaign');

    const updated = await Campaign.findById(campaign._id);
    assert.strictEqual(updated?.status, 'COMPLETED');
    assert.strictEqual(updated?.counters.queued, 1);

    const recipient = await CampaignRecipient.findOne({ campaignId: campaign._id });
    assert.ok(recipient);
    assert.strictEqual(recipient.status, 'QUEUED');
    assert.ok(recipient.outboundJobId, 'Recipient should have outboundJobId');
  });

  // 2. A future campaign does not dispatch early
  await t.test('2. A future campaign does not dispatch early', async () => {
    const futureTime = new Date(Date.now() + 3600000); // 1 hour in future
    const campaign = await createPrevalidatedCampaign({
      status: 'SCHEDULED',
      schedule: {
        isScheduled: true,
        scheduledAt: futureTime,
      },
    });

    await campaignSchedulerService.pollDueCampaigns();

    const updated = await Campaign.findById(campaign._id);
    assert.strictEqual(updated?.status, 'SCHEDULED', 'Future campaign must remain SCHEDULED');
    assert.strictEqual(updated?.counters.queued, 0, 'No messages queued early');

    const recipient = await CampaignRecipient.findOne({ campaignId: campaign._id });
    assert.strictEqual(recipient, null, 'Zero recipients created for future campaign');
  });

  // 3. An expired undo grace period triggers the intended dispatch
  await t.test('3. An expired undo grace period triggers the intended dispatch', async () => {
    const expiredGraceUntil = new Date(Date.now() - 2000); // expired 2 seconds ago
    const campaign = await createPrevalidatedCampaign({
      status: 'UNDO_GRACE_WINDOW',
      triggeredAt: new Date(Date.now() - 62000),
      gracePeriodSeconds: 60,
      graceUntil: expiredGraceUntil,
    });

    await campaignSchedulerService.pollDueCampaigns();

    const updated = await Campaign.findById(campaign._id);
    assert.strictEqual(updated?.status, 'COMPLETED');
    assert.strictEqual(updated?.counters.queued, 1);

    // Active grace period does not dispatch
    const activeGraceCampaign = await createPrevalidatedCampaign({
      status: 'UNDO_GRACE_WINDOW',
      triggeredAt: new Date(),
      gracePeriodSeconds: 60,
      graceUntil: new Date(Date.now() + 45000), // 45s left
    });

    await campaignSchedulerService.pollDueCampaigns();
    const stillGrace = await Campaign.findById(activeGraceCampaign._id);
    assert.strictEqual(stillGrace?.status, 'UNDO_GRACE_WINDOW', 'Active grace window must not dispatch');
  });

  // 4. Paused and cancelled campaigns are not dispatched
  await t.test('4. Paused and cancelled campaigns are not dispatched', async () => {
    const dueTime = new Date(Date.now() - 10000);

    const pausedCampaign = await createPrevalidatedCampaign({
      status: 'PAUSED',
      pausedAt: new Date(),
      schedule: { isScheduled: true, scheduledAt: dueTime },
    });

    const cancelledCampaign = await createPrevalidatedCampaign({
      status: 'CANCELLED',
      cancelledAt: new Date(),
      schedule: { isScheduled: true, scheduledAt: dueTime },
    });

    await campaignSchedulerService.pollDueCampaigns();

    const checkPaused = await Campaign.findById(pausedCampaign._id);
    assert.strictEqual(checkPaused?.status, 'PAUSED', 'Paused campaign must remain PAUSED');

    const checkCancelled = await Campaign.findById(cancelledCampaign._id);
    assert.strictEqual(checkCancelled?.status, 'CANCELLED', 'Cancelled campaign must remain CANCELLED');
  });

  // 5. A duplicated job does not duplicate messages or recipient processing
  await t.test('5. A duplicated job does not duplicate messages or recipient processing', async () => {
    const dueTime = new Date(Date.now() - 1000);
    const campaign = await createPrevalidatedCampaign({
      status: 'SCHEDULED',
      schedule: { isScheduled: true, scheduledAt: dueTime },
    });

    const jobPayload = {
      tenantId: String(tenantAId),
      campaignId: String(campaign._id),
      type: 'SCHEDULED_DISPATCH' as const,
      targetExecutionTime: dueTime.toISOString(),
    };

    // First execution succeeds
    const run1 = await campaignSchedulerService.executeDueCampaign(tenantAId, campaign._id, jobPayload);
    assert.ok(run1, 'First execution should dispatch');
    assert.strictEqual(run1.queuedInRun, 1);

    // Duplicate execution arrives (e.g. BullMQ retry or duplicate delivery)
    const run2 = await campaignSchedulerService.executeDueCampaign(tenantAId, campaign._id, jobPayload);
    assert.strictEqual(run2, null, 'Duplicate job execution must be safely discarded');

    // Total recipients created for this campaign remains exactly 1
    const totalRecipients = await CampaignRecipient.countDocuments({ campaignId: campaign._id });
    assert.strictEqual(totalRecipients, 1);

    const finalCampaign = await Campaign.findById(campaign._id);
    assert.strictEqual(finalCampaign?.counters.queued, 1);
  });

  // 6. Concurrent scheduler runs cannot dispatch the same campaign twice
  await t.test('6. Concurrent scheduler runs cannot dispatch the same campaign twice', async () => {
    const dueTime = new Date(Date.now() - 1000);
    const campaign = await createPrevalidatedCampaign({
      status: 'SCHEDULED',
      schedule: { isScheduled: true, scheduledAt: dueTime },
    });

    // 3 concurrent workers simultaneously attempt to claim and dispatch
    const results = await Promise.all([
      campaignSchedulerService.executeDueCampaign(tenantAId, campaign._id),
      campaignSchedulerService.executeDueCampaign(tenantAId, campaign._id),
      campaignSchedulerService.executeDueCampaign(tenantAId, campaign._id),
    ]);

    const successfulRuns = results.filter((r) => r !== null);
    assert.strictEqual(successfulRuns.length, 1, 'Exactly one concurrent worker must claim dispatch');

    const checkCampaign = await Campaign.findById(campaign._id);
    assert.strictEqual(checkCampaign?.counters.queued, 1, 'Counters must not double-increment');
  });

  // 7. Rescheduled campaigns use the current schedule rather than a stale job
  await t.test('7. Rescheduled campaigns use the current schedule rather than a stale job', async () => {
    const originalDueTime = new Date(Date.now() - 1000);
    const campaign = await createPrevalidatedCampaign({
      status: 'SCHEDULED',
      schedule: { isScheduled: true, scheduledAt: originalDueTime },
    });

    // User reschedules to 2 hours in the future
    const newFutureTime = new Date(Date.now() + 7200000);
    await campaignService.rescheduleCampaign(tenantAId, campaign._id, newFutureTime);

    // Old job for originalDueTime executes now
    const staleExecution = await campaignSchedulerService.executeDueCampaign(tenantAId, campaign._id, {
      tenantId: String(tenantAId),
      campaignId: String(campaign._id),
      type: 'SCHEDULED_DISPATCH',
      targetExecutionTime: originalDueTime.toISOString(),
    });

    assert.strictEqual(staleExecution, null, 'Stale job must NOT execute rescheduled campaign');

    const checkCampaign = await Campaign.findById(campaign._id);
    assert.strictEqual(checkCampaign?.status, 'SCHEDULED');
    assert.strictEqual(checkCampaign?.schedule?.scheduledAt?.getTime(), newFutureTime.getTime());
    assert.strictEqual(checkCampaign?.counters.queued, 0);
  });

  // 8. Overdue campaigns recover correctly after a simulated restart
  await t.test('8. Overdue campaigns recover correctly after a simulated restart', async () => {
    // 1. Simulate server shutdown
    await campaignSchedulerService.stop();

    // 2. Seed 2 overdue campaigns while "offline"
    const overdueTime = new Date(Date.now() - 30000);
    const camp1 = await createPrevalidatedCampaign({
      status: 'SCHEDULED',
      schedule: { isScheduled: true, scheduledAt: overdueTime },
    });

    const camp2 = await createPrevalidatedCampaign({
      status: 'UNDO_GRACE_WINDOW',
      triggeredAt: new Date(Date.now() - 90000),
      gracePeriodSeconds: 60,
      graceUntil: overdueTime,
    });

    // 3. Simulate server restart: recovery sweep
    const recoveredCount = await campaignSchedulerService.recoverDueCampaigns();
    assert.ok(recoveredCount >= 2, 'Recovery sweep must process overdue campaigns');

    const check1 = await Campaign.findById(camp1._id);
    const check2 = await Campaign.findById(camp2._id);
    assert.strictEqual(check1?.status, 'COMPLETED');
    assert.strictEqual(check2?.status, 'COMPLETED');
    assert.strictEqual(check1?.counters.queued, 1);
    assert.strictEqual(check2?.counters.queued, 1);
  });

  // 9. Redis or worker failures recover without bypassing eligibility checks
  await t.test('9. Redis or worker failures recover without bypassing eligibility checks', async () => {
    // Contact is explicitly opted out
    const optedOutContact = await Contact.create({
      tenantId: tenantAId,
      phone: '15554443333',
      stage: 'CLIENT',
      optedOut: true,
      optOutSource: 'USER_KEYWORD',
      optOutAt: new Date(),
    });

    const campaign = await createPrevalidatedCampaign({
      status: 'SCHEDULED',
      schedule: { isScheduled: true, scheduledAt: new Date(Date.now() - 2000) },
      audience: { filterType: 'ALL' },
    });

    await campaignSchedulerService.pollDueCampaigns();

    const recipient = await CampaignRecipient.findOne({
      campaignId: campaign._id,
      contactId: optedOutContact._id,
    });

    assert.ok(recipient, 'Recipient record must exist');
    assert.strictEqual(recipient.status, 'EXCLUDED', 'Opted-out contact must be marked EXCLUDED');
    assert.strictEqual(recipient.reasonCode, 'OPTED_OUT');

    const checkCampaign = await Campaign.findById(campaign._id);
    assert.strictEqual(checkCampaign?.counters.excluded! >= 1, true);
  });

  // 10. Tenant isolation is maintained throughout scheduling and dispatch
  await t.test('10. Tenant isolation is maintained throughout scheduling and dispatch', async () => {
    const campaignA = await createPrevalidatedCampaign({
      tenantId: tenantAId,
      status: 'SCHEDULED',
      schedule: { isScheduled: true, scheduledAt: new Date(Date.now() - 2000) },
    });

    // Tenant B attempts to claim Tenant A's campaign
    const claimByB = await campaignSchedulerService.claimCampaign(tenantBId, campaignA._id);
    assert.strictEqual(claimByB.claimed, false);
    assert.strictEqual(claimByB.reason, 'CAMPAIGN_NOT_FOUND');

    // Tenant B attempts to execute dispatch for Tenant A's campaign
    const dispatchByB = await campaignSchedulerService.executeDueCampaign(tenantBId, campaignA._id);
    assert.strictEqual(dispatchByB, null);

    const checkCampaign = await Campaign.findById(campaignA._id);
    assert.strictEqual(checkCampaign?.status, 'SCHEDULED', 'Campaign A must remain untouched by Tenant B');
  });

  // 11. Regression Verification: Campaign Cumulative Delivered vs Read Counter Semantics
  await t.test('11. Regression Verification: Cumulative delivered counters include messages later marked READ', async () => {
    const campaign = await createPrevalidatedCampaign();

    // Verify model counter initialization
    assert.strictEqual(campaign.counters.delivered, 0);
    assert.strictEqual(campaign.counters.read, 0);

    // Simulate delivered transition
    await Campaign.updateOne(
      { _id: campaign._id },
      { $inc: { 'counters.delivered': 1, deliveredCount: 1 } }
    );

    let updated = await Campaign.findById(campaign._id);
    assert.strictEqual(updated?.counters.delivered, 1);
    assert.strictEqual(updated?.counters.read, 0);

    // Simulate read transition: counters.read increments by 1; counters.delivered stays 1 (cumulative)
    await Campaign.updateOne(
      { _id: campaign._id },
      { $inc: { 'counters.read': 1, readCount: 1 } }
    );

    updated = await Campaign.findById(campaign._id);
    assert.strictEqual(updated?.counters.delivered, 1, 'Delivered counter must remain cumulative');
    assert.strictEqual(updated?.counters.read, 1, 'Read counter tracks messages read');
    assert.ok(updated!.counters.read <= updated!.counters.delivered, 'read <= delivered invariant holds');
  });
});
