import mongoose, { Types, ClientSession } from 'mongoose';
import crypto from 'crypto';
import { Campaign, ICampaign, ICampaignCounters } from '../../models/Campaign';
import { CampaignRecipient } from '../../models/CampaignRecipient';
import { inboundLedgerService } from '../webhook/inboundLedger.service';
import { getRedisClient } from '../../config/redis';
import { logger } from '../../utils/logger';

export interface CampaignReconciliationStats {
  lastDurationMs: number | null;
  totalReconciled: number;
  totalFailures: number;
  lastReconciliationAt: Date | null;
}

export interface ReconcileCampaignOptions {
  maxRetries?: number;
  initialBackoffMs?: number;
}

export interface ReconcileAllOptions {
  batchSize?: number;
  maxAgeHours?: number;
}

/**
 * ============================================================================
 * AUTHORITATIVE CAMPAIGN AGGREGATE RECONCILIATION SERVICE
 * ============================================================================
 * Rebuilds all campaign aggregate counters directly from canonical
 * CampaignRecipient records.
 *
 * Guarantees:
 * 1. Single Source of Truth: CampaignRecipient is the canonical recipient record.
 * 2. Complete Coverage: Rebuilds targeted, eligible, excluded, queued, sent,
 *    delivered, read, failed, and cancelled counters.
 * 3. Business Semantics: Counts READ messages as DELIVERED and SENT.
 * 4. Tenant Isolation: Strictly enforces tenantId on all aggregation & mutation pipelines.
 * 5. Concurrency Safe: Uses transaction snapshots and optimistic concurrency guards
 *    ({ updatedAt }) with bounded retries to prevent stale aggregate overwrites.
 * 6. Distributed Coordination: Multi-instance sweeper uses Redis distributed locking.
 * ============================================================================
 */
export interface CampaignReconciliationTestHooks {
  beforeCampaignUpdate?: (campaignId: Types.ObjectId) => Promise<void>;
  simulateUnsupportedTransactions?: boolean;
  simulateStartSessionFailure?: boolean;
  simulateStartTransactionFailure?: boolean;
  simulateWriteFailure?: boolean;
  onSessionEnded?: () => void;
}

/**
 * ============================================================================
 * AUTHORITATIVE CAMPAIGN AGGREGATE RECONCILIATION SERVICE
 * ============================================================================
 * Rebuilds all campaign aggregate counters directly from canonical
 * CampaignRecipient records.
 *
 * Guarantees:
 * 1. Single Source of Truth: CampaignRecipient is the canonical recipient record.
 * 2. Complete Coverage: Rebuilds targeted, eligible, excluded, queued, sent,
 *    delivered, read, replied, failed, and cancelled counters.
 * 3. Business Semantics: Reconstructs historical read counts using reliable
 *    persisted evidence (read status, readAt timestamp, or countersIncremented.read)
 *    so READ -> REPLIED transitions never drop reads from aggregate.
 * 4. Tenant Isolation: Strictly enforces tenantId on all aggregation & mutation pipelines.
 * 5. Fail-Closed Transactions: Enforces replica-set transactions when transactions are required.
 *    Never silently degrades to non-transactional mode on transaction init failure.
 * 6. Concurrency Safe: Uses transaction snapshots and optimistic concurrency guards
 *    ({ updatedAt }) with bounded retries to prevent stale aggregate overwrites.
 * 7. Distributed Coordination: Multi-instance sweeper uses Redis distributed locking.
 * ============================================================================
 */
export class CampaignReconciliationService {
  private stats: CampaignReconciliationStats = {
    lastDurationMs: null,
    totalReconciled: 0,
    totalFailures: 0,
    lastReconciliationAt: null,
  };

  private sweeperTimer: NodeJS.Timeout | null = null;
  private isSweeping = false;
  private workerId: string = `camp_recon_${process.pid}_${crypto.randomBytes(4).toString('hex')}`;

  public testHooks?: CampaignReconciliationTestHooks;

  /**
   * Authoritatively rebuilds all aggregate counters for a single campaign.
   * Safe under concurrency with bounded retry on optimistic lock conflict or WriteConflict.
   */
  public async reconcileCampaign(
    tenantId: Types.ObjectId | string,
    campaignId: Types.ObjectId | string,
    optionsOrSession?: ClientSession | ReconcileCampaignOptions
  ): Promise<ICampaignCounters> {
    const startTime = Date.now();
    const tenantObjectId = new Types.ObjectId(String(tenantId));
    const campaignObjectId = new Types.ObjectId(String(campaignId));

    // Distinguish options vs session argument for backward compatibility
    let passedSession: ClientSession | undefined;
    let maxRetries = 3;
    let backoffMs = 50;

    if (optionsOrSession) {
      if ('startTransaction' in (optionsOrSession as any)) {
        passedSession = optionsOrSession as ClientSession;
      } else {
        const opts = optionsOrSession as ReconcileCampaignOptions;
        if (typeof opts.maxRetries === 'number') maxRetries = opts.maxRetries;
        if (typeof opts.initialBackoffMs === 'number') backoffMs = opts.initialBackoffMs;
      }
    }

    const canTransact =
      !passedSession &&
      !this.testHooks?.simulateUnsupportedTransactions &&
      (await inboundLedgerService.supportsTransactions());
    const transactionsRequired =
      process.env.NODE_ENV === 'production' || process.env.ENFORCE_TRANSACTIONS === 'true';

    if (!passedSession && !canTransact) {
      if (transactionsRequired) {
        throw new Error(
          'Transactions are not supported by the database topology. Multi-document campaign reconciliation requires replica-set transactions.'
        );
      }
      logger.warn(
        '⚠️ [CampaignReconciliation] Standalone MongoDB topology: multi-document transactions unavailable. Relying on document-level atomic guards.'
      );
    }

    let attempt = 0;
    while (attempt < maxRetries) {
      attempt++;
      let session: ClientSession | undefined = passedSession;

      if (!passedSession && canTransact) {
        try {
          if (this.testHooks?.simulateStartSessionFailure) {
            throw new Error('Simulated startSession failure');
          }
          session = await mongoose.startSession();
          if (this.testHooks?.simulateStartTransactionFailure) {
            throw new Error('Simulated startTransaction failure');
          }
          session.startTransaction({ readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } });
        } catch (err: any) {
          logger.error(`❌ [CampaignReconciliation] Transaction initialization failed: ${err.message}`);
          if (session) {
            await session.endSession().catch(() => {});
          }
          throw new Error(`Campaign reconciliation transaction initialization failed: ${err.message}`);
        }
      }

      try {
        // Step 1: Read current campaign state inside session to capture updatedAt fence
        const currentCampaign = await Campaign.findOne(
          { _id: campaignObjectId, tenantId: tenantObjectId },
          { _id: 1, updatedAt: 1, counters: 1 },
          session ? { session } : {}
        ).lean();

        if (!currentCampaign) {
          throw new Error(`Campaign ${campaignId} not found for tenant ${tenantId}`);
        }

        const initialUpdatedAt = currentCampaign.updatedAt;

        // Step 2: Covered index aggregation grouped by status and read evidence from canonical CampaignRecipient
        const [aggregateResult] = await CampaignRecipient.aggregate(
          [
            { $match: { tenantId: tenantObjectId, campaignId: campaignObjectId } },
            {
              $group: {
                _id: null,
                PENDING: { $sum: { $cond: [{ $eq: ['$status', 'PENDING'] }, 1, 0] } },
                EXCLUDED: { $sum: { $cond: [{ $eq: ['$status', 'EXCLUDED'] }, 1, 0] } },
                ELIGIBLE: { $sum: { $cond: [{ $eq: ['$status', 'ELIGIBLE'] }, 1, 0] } },
                QUEUED: { $sum: { $cond: [{ $eq: ['$status', 'QUEUED'] }, 1, 0] } },
                SENT: { $sum: { $cond: [{ $eq: ['$status', 'SENT'] }, 1, 0] } },
                DELIVERED: { $sum: { $cond: [{ $eq: ['$status', 'DELIVERED'] }, 1, 0] } },
                READ: { $sum: { $cond: [{ $eq: ['$status', 'READ'] }, 1, 0] } },
                REPLIED: { $sum: { $cond: [{ $eq: ['$status', 'REPLIED'] }, 1, 0] } },
                FAILED: { $sum: { $cond: [{ $eq: ['$status', 'FAILED'] }, 1, 0] } },
                CANCELLED: { $sum: { $cond: [{ $eq: ['$status', 'CANCELLED'] }, 1, 0] } },
                READ_WITH_EVIDENCE: {
                  $sum: {
                    $cond: [
                      {
                        $or: [
                          { $eq: ['$status', 'READ'] },
                          { $eq: ['$countersIncremented.read', true] },
                          { $ne: [{ $ifNull: ['$readAt', null] }, null] },
                        ],
                      },
                      1,
                      0,
                    ],
                  },
                },
              },
            },
          ],
          session ? { session } : {}
        );

        // Canonical business invariant derivations:
        // - replied: recipients who responded to campaign message
        // - read: recipients confirmed read (current status READ or transitioned to REPLIED with read evidence)
        // - delivered: confirmed delivered recipients (DELIVERED + READ + REPLIED)
        // - sent: dispatched recipients (SENT + DELIVERED + READ + REPLIED)
        // - eligible: queued + sent + failed + cancelled + any pending ELIGIBLE
        // - targeted: eligible + excluded
        const replied = aggregateResult?.REPLIED || 0;
        const read = aggregateResult?.READ_WITH_EVIDENCE || 0;
        const delivered = (aggregateResult?.DELIVERED || 0) + (aggregateResult?.READ || 0) + replied;
        const sent = (aggregateResult?.SENT || 0) + delivered;
        const queued = aggregateResult?.QUEUED || 0;
        const excluded = aggregateResult?.EXCLUDED || 0;
        const failed = aggregateResult?.FAILED || 0;
        const cancelled = aggregateResult?.CANCELLED || 0;
        const eligible = (aggregateResult?.ELIGIBLE || 0) + queued + sent + failed + cancelled;
        const targeted = eligible + excluded;

        const rebuiltCounters: ICampaignCounters = {
          targeted,
          eligible,
          excluded,
          queued,
          sent,
          delivered,
          read,
          replied,
          failed,
          cancelled,
        };

        if (this.testHooks?.beforeCampaignUpdate) {
          await this.testHooks.beforeCampaignUpdate(campaignObjectId);
        }

        if (this.testHooks?.simulateWriteFailure) {
          throw new Error('Simulated write failure during reconciliation');
        }

        const now = new Date();

        // Step 3: Concurrency fence - update Campaign only if updatedAt has not changed
        const updateResult = await Campaign.updateOne(
          {
            _id: campaignObjectId,
            tenantId: tenantObjectId,
            ...(initialUpdatedAt ? { updatedAt: initialUpdatedAt } : {}),
          },
          {
            $set: {
              counters: rebuiltCounters,
              targetedCount: targeted,
              eligibleCount: eligible,
              excludedCount: excluded,
              queuedCount: queued,
              sentCount: sent,
              deliveredCount: delivered,
              readCount: read,
              repliedCount: replied,
              failedCount: failed,
              cancelledCount: cancelled,
              lastReconciledAt: now,
              reconciliationFailures: 0,
              reconciliationError: undefined,
            },
            $push: {
              auditTrail: {
                event: 'CAMPAIGN_COUNTERS_RECONCILED',
                timestamp: now,
                details: { counters: rebuiltCounters },
              },
            },
          },
          session ? { session } : {}
        );

        // Optimistic concurrency conflict check
        if (updateResult.matchedCount === 0) {
          throw new Error('CONCURRENCY_CONFLICT: Campaign was updated concurrently during reconciliation');
        }

        if (session && !passedSession && session.inTransaction()) {
          await session.commitTransaction();
        }

        this.stats.totalReconciled++;
        this.stats.lastDurationMs = Date.now() - startTime;
        this.stats.lastReconciliationAt = now;

        logger.info(
          `📊 [CampaignReconciliation] Campaign ${campaignId} counters rebuilt authoritatively (attempt ${attempt})`,
          { tenantId: String(tenantId), counters: rebuiltCounters }
        );

        return rebuiltCounters;
      } catch (err: any) {
        if (session && !passedSession && session.inTransaction()) {
          await session.abortTransaction().catch(() => {});
        }

        const isConflict =
          err.message?.includes('CONCURRENCY_CONFLICT') ||
          err.name === 'MongoError' ||
          err.hasErrorLabel?.('TransientTransactionError') ||
          err.message?.includes('WriteConflict');

        if (isConflict && attempt < maxRetries) {
          logger.warn(
            `⚠️ [CampaignReconciliation] Concurrency conflict reconciling campaign ${campaignId} (attempt ${attempt}/${maxRetries}). Retrying in ${backoffMs}ms...`
          );
          await new Promise((resolve) => setTimeout(resolve, backoffMs));
          backoffMs *= 2;
          continue;
        }

        this.stats.totalFailures++;
        this.stats.lastDurationMs = Date.now() - startTime;
        logger.error(`❌ [CampaignReconciliation] Error reconciling campaign ${campaignId}: ${err.message}`);
        throw err;
      } finally {
        if (session && !passedSession) {
          await session.endSession().catch(() => {});
          this.testHooks?.onSessionEnded?.();
        }
      }
    }

    throw new Error(`Campaign reconciliation exhausted ${maxRetries} retries due to concurrent modifications`);
  }

  /**
   * Sweeps and reconciles active or recently updated campaigns across tenants with bounded batch size.
   * Ensures nonterminal campaigns are recoverable regardless of age without repeatedly scanning
   * already-reconciled completed campaigns.
   */
  public async reconcileAllActiveCampaigns(options?: ReconcileAllOptions): Promise<{ reconciled: number; errors: number }> {
    let reconciled = 0;
    let errors = 0;
    const batchSize = options?.batchSize ?? 10;
    const maxAgeHours = options?.maxAgeHours ?? 48;
    const cutoff = new Date(Date.now() - maxAgeHours * 60 * 60 * 1000);

    try {
      const activeCampaigns = await Campaign.find({
        $or: [
          // 1. Nonterminal campaigns must remain recoverable regardless of age
          { status: { $in: ['DISPATCHING', 'SCHEDULED', 'PAUSED', 'UNDO_GRACE_WINDOW', 'GRACE_PERIOD'] } },
          // 2. Completed campaigns that were updated within cutoff and have not yet been reconciled since their update
          {
            status: 'COMPLETED',
            updatedAt: { $gte: cutoff },
            $or: [
              { lastReconciledAt: { $exists: false } },
              { lastReconciledAt: null },
              { $expr: { $gt: ['$updatedAt', '$lastReconciledAt'] } },
            ],
          },
        ],
      })
        .select('_id tenantId status updatedAt lastReconciledAt')
        .sort({ lastReconciledAt: 1, updatedAt: -1 })
        .limit(batchSize)
        .lean();

      for (const camp of activeCampaigns) {
        try {
          await this.reconcileCampaign(camp.tenantId, camp._id);
          reconciled++;
        } catch (err: any) {
          errors++;
          // Record failure and advance lastReconciledAt so a repeatedly failing campaign does not starve the sweep batch
          await Campaign.updateOne(
            { _id: camp._id, tenantId: camp.tenantId },
            {
              $set: {
                lastReconciledAt: new Date(),
                reconciliationError: err?.message || String(err),
              },
              $inc: { reconciliationFailures: 1 },
            }
          ).catch(() => {});
        }
      }
    } catch (sweepErr: any) {
      logger.error('Error sweeping active campaigns for reconciliation:', sweepErr);
    }

    return { reconciled, errors };
  }

  /**
   * Starts periodic background sweeper with distributed lock coordination across instances.
   */
  public startPeriodicSweeper(intervalMs: number = 60000, batchSize: number = 10): void {
    if (this.sweeperTimer) return;
    logger.info(`⏰ [CampaignReconciliation] Starting periodic reconciliation sweeper (interval: ${intervalMs}ms, batchSize: ${batchSize})`);
    this.sweeperTimer = setInterval(async () => {
      if (this.isSweeping) return;
      this.isSweeping = true;
      let acquiredLock = false;
      const redis = getRedisClient();
      const lockKey = 'oxiro:lock:campaign_reconciliation';
      const lockTtlMs = Math.max(intervalMs - 5000, 10000);

      try {
        if (redis && redis.status === 'ready') {
          const lockResult = await redis.set(lockKey, this.workerId, 'PX', lockTtlMs, 'NX');
          if (lockResult !== 'OK') {
            logger.debug(`🔒 [CampaignReconciliation] Sweeper lock held by another instance. Skipping tick.`);
            return;
          }
          acquiredLock = true;
        }

        await this.reconcileAllActiveCampaigns({ batchSize });
      } catch (err: any) {
        logger.error('Error during scheduled campaign reconciliation sweep:', err);
      } finally {
        if (acquiredLock && redis && redis.status === 'ready') {
          await redis.eval(
            `if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end`,
            1,
            lockKey,
            this.workerId
          ).catch(() => {});
        }
        this.isSweeping = false;
      }
    }, intervalMs);
    this.sweeperTimer.unref();
  }

  /**
   * Gracefully stops the periodic background sweeper.
   */
  public stopPeriodicSweeper(): void {
    if (this.sweeperTimer) {
      clearInterval(this.sweeperTimer);
      this.sweeperTimer = null;
      logger.info('🛑 [CampaignReconciliation] Periodic sweeper stopped');
    }
  }

  /**
   * Operational metrics getter for health signals.
   */
  public getReconciliationStats(): CampaignReconciliationStats {
    return { ...this.stats };
  }
}

export const campaignReconciliationService = new CampaignReconciliationService();
