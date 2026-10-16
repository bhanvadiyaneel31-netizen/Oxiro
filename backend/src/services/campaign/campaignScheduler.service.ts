import { Types } from 'mongoose';
import crypto from 'crypto';
import { Campaign, ICampaign } from '../../models/Campaign';
import { campaignDispatchService, DispatchSummary } from './campaignDispatch.service';
import {
  enqueueCampaignScheduleJob,
  removeCampaignScheduleJob,
  CampaignSchedulerJobPayload,
} from '../../queues/campaignScheduler.queue';
import { logger } from '../../utils/logger';

export interface CampaignSchedulerOptions {
  pollIntervalMs?: number;
  batchSize?: number;
  leaseDurationMs?: number;
  autoStartPolling?: boolean;
}

export interface ClaimResult {
  claimed: boolean;
  campaign?: ICampaign | null;
  reason?: string;
}

/**
 * ============================================================================
 * RELIABLE CAMPAIGN SCHEDULER & RECOVERY SERVICE
 * ============================================================================
 * Coordinates background execution of scheduled campaigns and expired undo
 * grace periods using a hybrid architecture:
 * 1. BullMQ delayed jobs for precise timestamp triggering
 * 2. MongoDB-backed polling sweeper for restart durability and Redis recovery
 * 3. Atomic document-level distributed leases to prevent competing workers
 *    from dispatching the same campaign concurrently
 * 4. Strict tenant-scoped data access throughout
 * ============================================================================
 */
export class CampaignSchedulerService {
  private readonly defaultPollIntervalMs: number;
  private readonly defaultBatchSize: number;
  private readonly defaultLeaseDurationMs: number;

  private pollTimer: NodeJS.Timeout | null = null;
  private isPolling = false;
  private isShuttingDown = false;
  private activeDispatchCount = 0;
  private workerId: string;

  constructor() {
    this.defaultPollIntervalMs = parseInt(
      process.env.CAMPAIGN_SCHEDULER_POLL_INTERVAL_MS || '10000',
      10
    );
    this.defaultBatchSize = parseInt(
      process.env.CAMPAIGN_SCHEDULER_BATCH_SIZE || '20',
      10
    );
    this.defaultLeaseDurationMs = parseInt(
      process.env.CAMPAIGN_SCHEDULER_LEASE_MS || '300000', // 5 minutes default lease
      10
    );
    this.workerId = `worker_${process.pid}_${crypto.randomBytes(4).toString('hex')}`;
  }

  /**
   * Generates a deterministic job ID for a scheduled campaign execution.
   */
  public getScheduledJobId(campaignId: string | Types.ObjectId, targetTimeMs: number): string {
    return `camp_sched_${campaignId}_${targetTimeMs}`;
  }

  /**
   * Generates a deterministic job ID for an undo grace period expiration.
   */
  public getGracePeriodJobId(campaignId: string | Types.ObjectId, graceUntilMs: number): string {
    return `camp_grace_${campaignId}_${graceUntilMs}`;
  }

  /**
   * Registers a future scheduled campaign with the scheduler.
   */
  public async scheduleCampaign(campaign: ICampaign): Promise<string | null> {
    const scheduledAt = campaign.schedule?.scheduledAt;
    if (!scheduledAt) {
      logger.warn(`⚠️ [CampaignScheduler] Cannot schedule campaign ${campaign._id}: missing scheduledAt`);
      return null;
    }

    const targetTimeMs = new Date(scheduledAt).getTime();
    const nowMs = Date.now();
    const delayMs = Math.max(0, targetTimeMs - nowMs);
    const jobId = this.getScheduledJobId(campaign._id, targetTimeMs);

    try {
      await enqueueCampaignScheduleJob(
        {
          tenantId: String(campaign.tenantId),
          campaignId: String(campaign._id),
          type: 'SCHEDULED_DISPATCH',
          targetExecutionTime: new Date(scheduledAt).toISOString(),
          jobKey: jobId,
        },
        delayMs,
        jobId
      );

      // Persist the schedulerJobId on the campaign schedule
      await Campaign.updateOne(
        { _id: campaign._id, tenantId: campaign.tenantId },
        { $set: { 'schedule.schedulerJobId': jobId } }
      );

      logger.info(`📅 [CampaignScheduler] Scheduled campaign ${campaign._id} for execution at ${scheduledAt}`, {
        tenantId: String(campaign.tenantId),
        jobId,
        delayMs,
      });

      return jobId;
    } catch (err: any) {
      // In development or when Redis is unavailable, MongoDB polling sweeper serves as safe fallback
      logger.warn(`⚠️ [CampaignScheduler] BullMQ enqueue deferred for campaign ${campaign._id}: ${err.message}. MongoDB sweeper will execute.`);
      return null;
    }
  }

  /**
   * Registers an undo grace period with the scheduler.
   */
  public async scheduleGracePeriod(campaign: ICampaign): Promise<string | null> {
    const graceUntil = campaign.graceUntil;
    if (!graceUntil) {
      logger.warn(`⚠️ [CampaignScheduler] Cannot schedule grace period for campaign ${campaign._id}: missing graceUntil`);
      return null;
    }

    const targetTimeMs = new Date(graceUntil).getTime();
    const nowMs = Date.now();
    const delayMs = Math.max(0, targetTimeMs - nowMs);
    const jobId = this.getGracePeriodJobId(campaign._id, targetTimeMs);

    try {
      await enqueueCampaignScheduleJob(
        {
          tenantId: String(campaign.tenantId),
          campaignId: String(campaign._id),
          type: 'GRACE_PERIOD_DISPATCH',
          targetExecutionTime: new Date(graceUntil).toISOString(),
          jobKey: jobId,
        },
        delayMs,
        jobId
      );

      logger.info(`⏳ [CampaignScheduler] Scheduled grace period for campaign ${campaign._id} ending at ${graceUntil}`, {
        tenantId: String(campaign.tenantId),
        jobId,
        delayMs,
      });

      return jobId;
    } catch (err: any) {
      logger.warn(`⚠️ [CampaignScheduler] BullMQ enqueue deferred for campaign ${campaign._id}: ${err.message}. MongoDB sweeper will execute.`);
      return null;
    }
  }

  /**
   * Atomically claims a due campaign for dispatch using document-level locking.
   * Guarantees only ONE worker can claim and dispatch the campaign.
   */
  public async claimCampaign(
    tenantId: string | Types.ObjectId,
    campaignId: string | Types.ObjectId,
    options?: { leaseDurationMs?: number }
  ): Promise<ClaimResult> {
    const tenantObjectId = new Types.ObjectId(String(tenantId));
    const campaignObjectId = new Types.ObjectId(String(campaignId));
    const now = new Date();
    const leaseDuration = options?.leaseDurationMs || this.defaultLeaseDurationMs;
    const leaseExpiresAt = new Date(now.getTime() + leaseDuration);
    const leaseId = `lease_${campaignId}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;

    // 1. Check current campaign state without mutation for actionable logs
    const existing = await Campaign.findOne({
      _id: campaignObjectId,
      tenantId: tenantObjectId,
    });

    if (!existing) {
      return { claimed: false, reason: 'CAMPAIGN_NOT_FOUND' };
    }

    // 2. Reject terminal or paused states
    if (existing.status === 'PAUSED') {
      logger.info(`⏸️ [CampaignScheduler] Campaign ${campaignId} is PAUSED. Dispatch held.`, {
        tenantId: String(tenantId),
      });
      return { claimed: false, reason: 'CAMPAIGN_PAUSED', campaign: existing };
    }

    if (existing.status === 'CANCELLED') {
      logger.info(`🚫 [CampaignScheduler] Campaign ${campaignId} is CANCELLED. Dispatch aborted.`, {
        tenantId: String(tenantId),
      });
      return { claimed: false, reason: 'CAMPAIGN_CANCELLED', campaign: existing };
    }

    if (existing.status === 'COMPLETED') {
      logger.info(`✅ [CampaignScheduler] Campaign ${campaignId} is already COMPLETED.`, {
        tenantId: String(tenantId),
      });
      return { claimed: false, reason: 'CAMPAIGN_COMPLETED', campaign: existing };
    }

    // 3. Check future schedules (rescheduled campaign check)
    if (existing.status === 'SCHEDULED' && existing.schedule?.scheduledAt) {
      if (existing.schedule.scheduledAt.getTime() > now.getTime()) {
        logger.info(`📅 [CampaignScheduler] Campaign ${campaignId} is scheduled for future (${existing.schedule.scheduledAt.toISOString()}). Held.`, {
          tenantId: String(tenantId),
        });
        return { claimed: false, reason: 'CAMPAIGN_NOT_DUE', campaign: existing };
      }
    }

    // 4. Check active grace period
    if ((existing.status === 'UNDO_GRACE_WINDOW' || existing.status === 'GRACE_PERIOD') && existing.graceUntil) {
      if (existing.graceUntil.getTime() > now.getTime()) {
        const remaining = Math.ceil((existing.graceUntil.getTime() - now.getTime()) / 1000);
        logger.info(`⏳ [CampaignScheduler] Campaign ${campaignId} grace period active (${remaining}s left). Held.`, {
          tenantId: String(tenantId),
        });
        return { claimed: false, reason: 'GRACE_PERIOD_ACTIVE', campaign: existing };
      }
    }

    // 5. Atomic Claim query
    // Matches if:
    // a) In SCHEDULED status and scheduledAt <= now
    // b) In UNDO_GRACE_WINDOW status and graceUntil <= now
    // c) In DISPATCHING status with expired or missing lease (crash recovery)
    const claimedCampaign = await Campaign.findOneAndUpdate(
      {
        _id: campaignObjectId,
        tenantId: tenantObjectId,
        $or: [
          {
            status: 'SCHEDULED',
            $or: [
              { 'schedule.scheduledAt': { $lte: now } },
              { 'schedule.scheduledAt': { $exists: false } },
            ],
          },
          {
            status: { $in: ['UNDO_GRACE_WINDOW', 'GRACE_PERIOD'] },
            $or: [
              { graceUntil: { $lte: now } },
              { graceUntil: { $exists: false } },
            ],
          },
          {
            status: 'DISPATCHING',
            $or: [
              { dispatchLease: { $exists: false } },
              { 'dispatchLease.expiresAt': { $lte: now } },
            ],
          },
        ],
      },
      {
        $set: {
          status: 'DISPATCHING',
          dispatchStartedAt: existing.dispatchStartedAt || now,
          dispatchLease: {
            leaseId,
            workerId: this.workerId,
            leasedAt: now,
            expiresAt: leaseExpiresAt,
          },
        },
        $push: {
          auditTrail: {
            event: 'CAMPAIGN_CLAIMED_BY_SCHEDULER',
            timestamp: now,
            details: {
              workerId: this.workerId,
              leaseId,
              previousStatus: existing.status,
            },
          },
        },
      },
      { returnDocument: 'after' }
    );

    if (!claimedCampaign) {
      logger.info(`🔒 [CampaignScheduler] Campaign ${campaignId} already claimed by another worker. Skipping.`, {
        tenantId: String(tenantId),
      });
      return { claimed: false, reason: 'ALREADY_CLAIMED' };
    }

    logger.info(`🎯 [CampaignScheduler] Successfully claimed campaign ${campaignId} (Lease: ${leaseId})`, {
      tenantId: String(tenantId),
      workerId: this.workerId,
    });

    return { claimed: true, campaign: claimedCampaign };
  }

  /**
   * Executes a due campaign end-to-end after atomic claiming.
   * Preserves all existing preflight checks, outbound eligibility rules, and gateway dispatching.
   */
  public async executeDueCampaign(
    tenantId: string | Types.ObjectId,
    campaignId: string | Types.ObjectId,
    jobPayload?: CampaignSchedulerJobPayload
  ): Promise<DispatchSummary | null> {
    const claim = await this.claimCampaign(tenantId, campaignId);
    if (!claim.claimed || !claim.campaign) {
      return null;
    }

    this.activeDispatchCount++;
    const campaign = claim.campaign;

    try {
      logger.info(`🚀 [CampaignScheduler] Initiating dispatch for campaign ${campaign._id}`, {
        tenantId: String(tenantId),
        campaignName: campaign.name,
        triggerType: jobPayload?.type || 'SCHEDULER_AUTO',
      });

      const summary = await campaignDispatchService.dispatchCampaign(tenantId, campaign._id);

      logger.info(`🎉 [CampaignScheduler] Dispatch completed for campaign ${campaign._id}`, {
        tenantId: String(tenantId),
        status: summary.status,
        queued: summary.queuedInRun,
        excluded: summary.excludedInRun,
      });

      return summary;
    } catch (err: any) {
      logger.error(`❌ [CampaignScheduler] Error dispatching campaign ${campaignId}: ${err.message}`, {
        tenantId: String(tenantId),
        error: err.stack,
      });

      // Release lease and mark FAILED if preflight (e.g. test message or template) failed
      await Campaign.updateOne(
        { _id: campaign._id, tenantId: campaign.tenantId },
        {
          $set: {
            status: 'FAILED',
            'dispatchLease.expiresAt': new Date(0), // expire immediately
          },
          $push: {
            auditTrail: {
              event: 'CAMPAIGN_DISPATCH_FAILED',
              timestamp: new Date(),
              details: { error: err.message },
            },
          },
        }
      );

      throw err;
    } finally {
      this.activeDispatchCount = Math.max(0, this.activeDispatchCount - 1);
    }
  }

  /**
   * Polling sweeper: Queries MongoDB for all due campaigns (scheduled or grace-window)
   * and executes them sequentially or concurrently within a bounded batch limit.
   */
  public async pollDueCampaigns(options?: { batchSize?: number }): Promise<number> {
    if (this.isPolling || this.isShuttingDown) {
      return 0;
    }

    this.isPolling = true;
    const batchLimit = options?.batchSize || this.defaultBatchSize;
    const now = new Date();

    try {
      // Find due campaigns in MongoDB
      const dueCampaigns = await Campaign.find({
        $or: [
          {
            status: 'SCHEDULED',
            $or: [
              { 'schedule.scheduledAt': { $lte: now } },
              { 'schedule.scheduledAt': { $exists: false } },
            ],
          },
          {
            status: { $in: ['UNDO_GRACE_WINDOW', 'GRACE_PERIOD'] },
            $or: [
              { graceUntil: { $lte: now } },
              { graceUntil: { $exists: false } },
            ],
          },
          // Stalled or interrupted DISPATCHING runs whose lease has expired
          {
            status: 'DISPATCHING',
            $or: [
              { dispatchLease: { $exists: false } },
              { 'dispatchLease.expiresAt': { $lte: now } },
            ],
          },
        ],
      })
        .sort({ 'schedule.scheduledAt': 1, graceUntil: 1, createdAt: 1 })
        .limit(batchLimit)
        .select('_id tenantId name status schedule graceUntil');

      if (dueCampaigns.length === 0) {
        return 0;
      }

      logger.info(`🔍 [CampaignScheduler] Found ${dueCampaigns.length} due campaign(s) to process`);
      let processedCount = 0;

      for (const due of dueCampaigns) {
        if (this.isShuttingDown) break;

        try {
          const result = await this.executeDueCampaign(due.tenantId, due._id, {
            tenantId: String(due.tenantId),
            campaignId: String(due._id),
            type: 'SWEEPER_DISPATCH',
            targetExecutionTime: now.toISOString(),
          });

          if (result) {
            processedCount++;
          }
        } catch (itemErr: any) {
          logger.error(`❌ [CampaignScheduler] Sweeper failed for campaign ${due._id}: ${itemErr.message}`);
        }
      }

      return processedCount;
    } catch (err: any) {
      logger.error('❌ [CampaignScheduler] Error during due campaigns poll:', err.message);
      return 0;
    } finally {
      this.isPolling = false;
    }
  }

  /**
   * Recovery on startup: sweeps MongoDB for overdue campaigns that should have
   * executed while the application was offline or during a restart.
   */
  public async recoverDueCampaigns(options?: { batchSize?: number }): Promise<number> {
    this.isShuttingDown = false;
    logger.info('🔄 [CampaignScheduler] Running startup recovery sweep for overdue campaigns...');
    const count = await this.pollDueCampaigns(options);
    logger.info(`✅ [CampaignScheduler] Startup recovery finished. Processed ${count} campaign(s).`);
    return count;
  }

  /**
   * Starts the background scheduler and periodic polling heartbeat.
   */
  public start(options?: CampaignSchedulerOptions): void {
    if (this.pollTimer) {
      return;
    }

    this.isShuttingDown = false;
    const intervalMs = options?.pollIntervalMs || this.defaultPollIntervalMs;

    // Run initial startup recovery in background
    this.recoverDueCampaigns({ batchSize: options?.batchSize }).catch((err) => {
      logger.error('❌ [CampaignScheduler] Initial recovery sweep error:', err.message);
    });

    if (options?.autoStartPolling !== false) {
      this.pollTimer = setInterval(async () => {
        try {
          await this.pollDueCampaigns({ batchSize: options?.batchSize });
        } catch (pollErr: any) {
          logger.error('❌ [CampaignScheduler] Interval poll error:', pollErr.message);
        }
      }, intervalMs);

      // Unref timer so it does not hold Node process open in test runners
      if (typeof this.pollTimer.unref === 'function') {
        this.pollTimer.unref();
      }

      logger.info(`⏱️ [CampaignScheduler] Polling heartbeat started (Interval: ${intervalMs}ms)`);
    }
  }

  /**
   * Gracefully shuts down the scheduler service.
   */
  public async stop(): Promise<void> {
    this.isShuttingDown = true;

    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }

    // Wait for in-flight dispatch operations to finish (up to 3 seconds)
    const startWait = Date.now();
    while (this.activeDispatchCount > 0 && Date.now() - startWait < 3000) {
      await new Promise((r) => setTimeout(r, 100));
    }

    logger.info('🛑 [CampaignScheduler] Stopped successfully');
  }

  public getWorkerId(): string {
    return this.workerId;
  }

  public isRunning(): boolean {
    return this.pollTimer !== null || this.isPolling;
  }
}

export const campaignSchedulerService = new CampaignSchedulerService();
