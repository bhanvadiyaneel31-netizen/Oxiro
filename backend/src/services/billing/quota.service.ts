import { Types } from 'mongoose';
import { Contact, User, CampaignRecipient } from '../../models';
import { IPlanConfig } from '../../config/plans.config';
import { logger } from '../../utils/logger';

export interface IQuotaMetric {
  current: number;
  limit: number | null;
  isConfigured: boolean;
  isUnlimited: boolean;
  remainingCapacity: number | null;
  percentUsed: number | null;
  warning: boolean;
}

export interface ITenantUsageSummary {
  contacts: IQuotaMetric;
  activeSeats: IQuotaMetric;
  monthlyCampaignMessages: IQuotaMetric;
  period: {
    start: Date;
    end: Date;
  };
}

export class QuotaService {
  /**
   * Helper to format a metric with configured vs unconfigured limits
   */
  private formatMetric(current: number, configuredLimit?: number): IQuotaMetric {
    const isConfigured = typeof configuredLimit === 'number' && configuredLimit >= 0;
    const isUnlimited = configuredLimit === -1;

    if (!isConfigured) {
      return {
        current,
        limit: null,
        isConfigured: false,
        isUnlimited: false,
        remainingCapacity: null,
        percentUsed: null,
        warning: false,
      };
    }

    if (isUnlimited) {
      return {
        current,
        limit: null,
        isConfigured: true,
        isUnlimited: true,
        remainingCapacity: null,
        percentUsed: null,
        warning: false,
      };
    }

    const limit = configuredLimit as number;
    const remainingCapacity = Math.max(0, limit - current);
    const percentUsed = limit > 0 ? Math.min(100, Math.round((current / limit) * 100)) : 100;
    const warning = percentUsed >= 80;

    return {
      current,
      limit,
      isConfigured: true,
      isUnlimited: false,
      remainingCapacity,
      percentUsed,
      warning,
    };
  }

  /**
   * Calculate live tenant-scoped usage across contacts, seats, and monthly sent messages
   */
  public async getTenantUsage(
    tenantId: Types.ObjectId,
    planConfig?: IPlanConfig
  ): Promise<ITenantUsageSummary> {
    try {
      const now = new Date();

      // Calendar month in UTC
      const startOfMonthUTC = new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0, 0)
      );
      const endOfMonthUTC = new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1, 0, 0, 0, 0)
      );

      // Concurrent tenant-scoped queries
      const [contactCount, activeSeatCount, monthlySentMessages] = await Promise.all([
        Contact.countDocuments({ tenantId }),
        User.countDocuments({ tenantId, status: 'ACTIVE' }),
        // Authoritative dispatched count: CampaignRecipient records with sentAt within the current UTC month.
        // Once sentAt is stamped, transitions to DELIVERED, READ, or REPLIED do not duplicate the count.
        CampaignRecipient.countDocuments({
          tenantId,
          sentAt: {
            $gte: startOfMonthUTC,
            $lt: endOfMonthUTC,
          },
        }),
      ]);

      const limits = planConfig?.limits || {};

      return {
        contacts: this.formatMetric(contactCount, limits.maxContacts),
        activeSeats: this.formatMetric(activeSeatCount, limits.maxActiveAgents),
        monthlyCampaignMessages: this.formatMetric(
          monthlySentMessages,
          limits.maxCampaignMessagesPerMonth
        ),
        period: {
          start: startOfMonthUTC,
          end: endOfMonthUTC,
        },
      };
    } catch (err: any) {
      logger.error('Failed to compute tenant quota usage', {
        tenantId: tenantId.toString(),
        error: err?.message,
      });
      throw err;
    }
  }
}

export const quotaService = new QuotaService();
export default quotaService;
