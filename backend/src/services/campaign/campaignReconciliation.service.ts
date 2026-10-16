import { Types, ClientSession } from 'mongoose';
import { Campaign, ICampaign, ICampaignCounters } from '../../models/Campaign';
import { CampaignRecipient } from '../../models/CampaignRecipient';
import { logger } from '../../utils/logger';

export interface CampaignReconciliationStats {
  lastDurationMs: number | null;
  totalReconciled: number;
  totalFailures: number;
  lastReconciliationAt: Date | null;
}

/**
 * ============================================================================
 * AUTHORITATIVE CAMPAIGN AGGREGATE RECONCILIATION SERVICE
 * ============================================================================
 * Rebuilds all campaign aggregate counters directly from the canonical
 * CampaignRecipient records.
 *
 * Guarantees:
 * 1. Single Source of Truth: CampaignRecipient is the canonical recipient record.
 * 2. Complete Coverage: Rebuilds targeted, eligible, excluded, queued, sent,
 *    delivered, read, failed, and cancelled counters.
 * 3. Business Semantics: Counts READ messages as DELIVERED and SENT.
 * 4. Tenant Isolation: Strictly enforces tenantId on all aggregation & mutation pipelines.
 * 5. Drift Recovery: Repairs corrupted, drifted, or out-of-order counter states.
 * ============================================================================
 */
export class CampaignReconciliationService {
  private stats: CampaignReconciliationStats = {
    lastDurationMs: null,
    totalReconciled: 0,
    totalFailures: 0,
    lastReconciliationAt: null,
  };

  /**
   * Authoritatively rebuilds all aggregate counters for a single campaign.
   */
  public async reconcileCampaign(
    tenantId: Types.ObjectId | string,
    campaignId: Types.ObjectId | string,
    session?: ClientSession
  ): Promise<ICampaignCounters> {
    const startTime = Date.now();
    const tenantObjectId = new Types.ObjectId(String(tenantId));
    const campaignObjectId = new Types.ObjectId(String(campaignId));

    try {
      const matchStage = {
        tenantId: tenantObjectId,
        campaignId: campaignObjectId,
      };

      // Covered index aggregation grouped by status
      const results = await CampaignRecipient.aggregate(
        [
          { $match: matchStage },
          { $group: { _id: '$status', count: { $sum: 1 } } },
        ],
        session ? { session } : {}
      );

      const counts: Record<string, number> = {
        PENDING: 0,
        EXCLUDED: 0,
        ELIGIBLE: 0,
        QUEUED: 0,
        SENT: 0,
        DELIVERED: 0,
        READ: 0,
        FAILED: 0,
        CANCELLED: 0,
      };

      for (const r of results) {
        if (r._id && typeof r.count === 'number') {
          counts[r._id] = r.count;
        }
      }

      // Business invariant calculations
      const read = counts.READ || 0;
      const delivered = (counts.DELIVERED || 0) + read; // READ implies delivered
      const sent = (counts.SENT || 0) + delivered;      // DELIVERED/READ implies sent
      const queued = counts.QUEUED || 0;
      const excluded = counts.EXCLUDED || 0;
      const failed = counts.FAILED || 0;
      const cancelled = counts.CANCELLED || 0;
      const eligible = (counts.ELIGIBLE || 0) + queued + sent + failed + cancelled;
      const targeted = eligible + excluded;

      const rebuiltCounters: ICampaignCounters = {
        targeted,
        eligible,
        excluded,
        queued,
        sent,
        delivered,
        read,
        failed,
        cancelled,
      };

      const now = new Date();
      await Campaign.updateOne(
        { _id: campaignObjectId, tenantId: tenantObjectId },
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
            failedCount: failed,
            cancelledCount: cancelled,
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

      this.stats.totalReconciled++;
      this.stats.lastDurationMs = Date.now() - startTime;
      this.stats.lastReconciliationAt = now;

      logger.info(
        `📊 [CampaignReconciliation] Campaign ${campaignId} counters rebuilt authoritatively`,
        { tenantId: String(tenantId), counters: rebuiltCounters }
      );

      return rebuiltCounters;
    } catch (err: any) {
      this.stats.totalFailures++;
      this.stats.lastDurationMs = Date.now() - startTime;
      logger.error(`❌ [CampaignReconciliation] Error reconciling campaign ${campaignId}: ${err.message}`);
      throw err;
    }
  }

  /**
   * Sweeps and reconciles all active or recently updated campaigns across tenants.
   */
  public async reconcileAllActiveCampaigns(): Promise<{ reconciled: number; errors: number }> {
    let reconciled = 0;
    let errors = 0;

    try {
      const activeCampaigns = await Campaign.find({
        status: { $in: ['DISPATCHING', 'SCHEDULED', 'PAUSED', 'COMPLETED'] },
        updatedAt: { $gte: new Date(Date.now() - 48 * 60 * 60 * 1000) },
      }).select('_id tenantId status').lean();

      for (const camp of activeCampaigns) {
        try {
          await this.reconcileCampaign(camp.tenantId, camp._id);
          reconciled++;
        } catch {
          errors++;
        }
      }
    } catch (sweepErr: any) {
      logger.error('Error sweeping active campaigns for reconciliation:', sweepErr);
    }

    return { reconciled, errors };
  }

  /**
   * Operational metrics getter for health signals.
   */
  public getReconciliationStats(): CampaignReconciliationStats {
    return { ...this.stats };
  }
}

export const campaignReconciliationService = new CampaignReconciliationService();
