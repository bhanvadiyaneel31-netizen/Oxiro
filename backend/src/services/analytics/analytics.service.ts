import { Types } from 'mongoose';
import { Campaign } from '../../models/Campaign';
import { Contact } from '../../models/Contact';
import { Segment } from '../../models/Segment';
import { Response as CustomerResponse } from '../../models/Response';
import { FollowUp } from '../../models/FollowUp';
import { logger } from '../../utils/logger';

export type AnalyticsPreset = 'today' | 'yesterday' | 'last7days' | 'last30days' | 'custom';

export interface DateRangeOptions {
  preset?: AnalyticsPreset;
  customFrom?: Date | string;
  customTo?: Date | string;
}

export interface ResolvedDateRange {
  preset: AnalyticsPreset;
  from: Date;
  to: Date;
}

export interface CampaignRateSummary {
  totalCampaigns: number;
  targeted: number;
  sent: number;
  delivered: number;
  read: number;
  replied: number;
  failed: number;
  deliveryRate: number;
  readRate: number;
  replyRate: number;
  failureRate: number;
}

export interface CampaignComparisonItem {
  id: string;
  name: string;
  status: string;
  createdAt: string;
  templateName: string;
  templateId?: string;
  targeted: number;
  sent: number;
  delivered: number;
  read: number;
  replied: number;
  failed: number;
  deliveryRate: number;
  readRate: number;
  replyRate: number;
  failureRate: number;
}

export interface CampaignAnalyticsResult {
  dateRange: ResolvedDateRange;
  summary: CampaignRateSummary;
  campaigns: CampaignComparisonItem[];
  pagination: {
    total: number;
    page: number;
    limit: number;
    totalPages: number;
  };
}

export interface AudienceAnalyticsResult {
  dateRange: ResolvedDateRange;
  totalContacts: number;
  newContactsInPeriod: number;
  stageDistribution: Record<string, number>;
  compliance: {
    optedOut: number;
    nonOptedOut: number;
    marketingConsentGiven: number;
    marketingConsentNotRecorded: number;
  };
  segments: Array<{
    id: string;
    name: string;
    type: string;
    contactCount: number;
    lastCalculatedAt?: string;
  }>;
}

export interface ResponseAnalyticsResult {
  dateRange: ResolvedDateRange;
  responses: {
    total: number;
    attributedToCampaigns: number;
    organic: number;
    byIntent: Record<string, number>;
    bySentiment: Record<string, number>;
  };
  followUps: {
    totalCreatedInPeriod: number;
    byStatus: Record<string, number>;
    overdueTasks: number;
    completionRate: number;
  };
}

export interface AnalyticsOverviewResult {
  dateRange: ResolvedDateRange;
  campaigns: CampaignRateSummary;
  audience: {
    totalContacts: number;
    newContactsInPeriod: number;
    optedOutCount: number;
    activeMarketingConsentCount: number;
  };
  responses: {
    totalInPeriod: number;
    campaignAttributedCount: number;
    campaignAttributionRate: number;
  };
  followUps: {
    totalCreatedInPeriod: number;
    completedCount: number;
    overdueCount: number;
    completionRate: number;
  };
}

const EXCLUDED_PRELAUNCH_STATUSES = ['DRAFT', 'VALIDATING', 'PENDING_TEST', 'TEST_SENT'];

export class AnalyticsService {
  /**
   * Resolves a date preset or custom range into deterministic UTC boundaries.
   * Throws an actionable error if dates are invalid or from > to.
   */
  public resolveDateRange(options: DateRangeOptions = {}): ResolvedDateRange {
    const preset = options.preset || 'last30days';
    const now = new Date();
    const todayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0, 0));

    switch (preset) {
      case 'today': {
        const from = todayStart;
        const to = new Date(todayStart.getTime() + 86400000 - 1);
        return { preset, from, to };
      }
      case 'yesterday': {
        const from = new Date(todayStart.getTime() - 86400000);
        const to = new Date(todayStart.getTime() - 1);
        return { preset, from, to };
      }
      case 'last7days': {
        const from = new Date(todayStart.getTime() - 6 * 86400000);
        return { preset, from, to: now };
      }
      case 'last30days': {
        const from = new Date(todayStart.getTime() - 29 * 86400000);
        return { preset, from, to: now };
      }
      case 'custom': {
        if (!options.customFrom || !options.customTo) {
          throw new Error("Both 'from' and 'to' date parameters are required for custom date range");
        }
        const from = new Date(options.customFrom);
        const to = new Date(options.customTo);

        if (isNaN(from.getTime()) || isNaN(to.getTime())) {
          throw new Error("Invalid date format supplied for 'from' or 'to'");
        }
        if (from > to) {
          throw new Error("Invalid date range: 'from' date must be before or equal to 'to' date");
        }

        // If 'to' is supplied as a date without explicit time (midnight UTC), make it inclusive through end of that day
        if (to.getUTCHours() === 0 && to.getUTCMinutes() === 0 && to.getUTCSeconds() === 0 && to.getUTCMilliseconds() === 0) {
          to.setUTCHours(23, 59, 59, 999);
        }

        return { preset, from, to };
      }
      default:
        throw new Error(`Unknown analytics date preset: ${preset}`);
    }
  }

  /**
   * Calculates rate with explicit zero-denominator protection.
   */
  private calculateRate(numerator: number, denominator: number): number {
    if (!denominator || denominator <= 0) return 0;
    return Number(((numerator / denominator) * 100).toFixed(2));
  }

  /**
   * Retrieves campaign performance aggregates and comparison cohort for a tenant.
   */
  public async getCampaignAnalytics(
    tenantId: Types.ObjectId | string,
    options: DateRangeOptions & {
      page?: number;
      limit?: number;
      sortBy?: string;
      sortOrder?: 'asc' | 'desc';
    } = {}
  ): Promise<CampaignAnalyticsResult> {
    const tenantObjectId = typeof tenantId === 'string' ? new Types.ObjectId(tenantId) : tenantId;
    const dateRange = this.resolveDateRange(options);

    const page = Math.max(1, Number(options.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(options.limit) || 10));
    const skip = (page - 1) * limit;

    const baseFilter = {
      tenantId: tenantObjectId,
      status: { $nin: EXCLUDED_PRELAUNCH_STATUSES },
      createdAt: { $gte: dateRange.from, $lte: dateRange.to },
    };

    // 1. Single aggregation pass for tenant-wide cohort totals
    const summaryAgg = await Campaign.aggregate([
      { $match: baseFilter },
      {
        $group: {
          _id: null,
          totalCampaigns: { $sum: 1 },
          targeted: { $sum: { $ifNull: ['$counters.targeted', 0] } },
          sent: { $sum: { $ifNull: ['$counters.sent', 0] } },
          delivered: { $sum: { $ifNull: ['$counters.delivered', 0] } },
          read: { $sum: { $ifNull: ['$counters.read', 0] } },
          replied: { $sum: { $ifNull: ['$counters.replied', 0] } },
          failed: { $sum: { $ifNull: ['$counters.failed', 0] } },
        },
      },
    ]);

    const rawSummary = summaryAgg[0] || {
      totalCampaigns: 0,
      targeted: 0,
      sent: 0,
      delivered: 0,
      read: 0,
      replied: 0,
      failed: 0,
    };

    // Mutually exclusive attempt outcomes: sent + failed
    const totalAttempts = rawSummary.sent + rawSummary.failed;

    const summary: CampaignRateSummary = {
      totalCampaigns: rawSummary.totalCampaigns,
      targeted: rawSummary.targeted,
      sent: rawSummary.sent,
      delivered: rawSummary.delivered,
      read: rawSummary.read,
      replied: rawSummary.replied,
      failed: rawSummary.failed,
      deliveryRate: this.calculateRate(rawSummary.delivered, rawSummary.sent),
      readRate: this.calculateRate(rawSummary.read, rawSummary.delivered),
      replyRate: this.calculateRate(rawSummary.replied, rawSummary.delivered),
      failureRate: this.calculateRate(rawSummary.failed, totalAttempts),
    };

    // 2. Fetch total count of matching campaigns for pagination
    const totalMatching = rawSummary.totalCampaigns;
    const totalPages = Math.ceil(totalMatching / limit) || 1;

    // 3. Allowed sorting fields mapping with deterministic tie-breaker (_id)
    const sortField = options.sortBy || 'createdAt';
    const sortDir = options.sortOrder === 'asc' ? 1 : -1;

    const mongoSort: Record<string, 1 | -1> = {};
    if (sortField === 'name') {
      mongoSort['name'] = sortDir;
    } else if (sortField === 'status') {
      mongoSort['status'] = sortDir;
    } else if (['targeted', 'sent', 'delivered', 'read', 'replied', 'failed'].includes(sortField)) {
      mongoSort[`counters.${sortField}`] = sortDir;
    } else {
      mongoSort['createdAt'] = sortDir;
    }
    mongoSort['_id'] = 1; // Deterministic tie-breaker

    // 4. Query paginated list of campaigns
    const campaignDocs = await Campaign.find(baseFilter)
      .select('name status createdAt templateName templateId counters')
      .sort(mongoSort)
      .skip(skip)
      .limit(limit)
      .lean();

    const campaigns: CampaignComparisonItem[] = campaignDocs.map((c: any) => {
      const targeted = c.counters?.targeted || 0;
      const sent = c.counters?.sent || 0;
      const delivered = c.counters?.delivered || 0;
      const read = c.counters?.read || 0;
      const replied = c.counters?.replied || 0;
      const failed = c.counters?.failed || 0;
      const attempts = sent + failed;

      return {
        id: String(c._id),
        name: c.name || 'Untitled Campaign',
        status: c.status,
        createdAt: c.createdAt ? new Date(c.createdAt).toISOString() : new Date().toISOString(),
        templateName: c.templateName || 'Custom Message',
        templateId: c.templateId ? String(c.templateId) : undefined,
        targeted,
        sent,
        delivered,
        read,
        replied,
        failed,
        deliveryRate: this.calculateRate(delivered, sent),
        readRate: this.calculateRate(read, delivered),
        replyRate: this.calculateRate(replied, delivered),
        failureRate: this.calculateRate(failed, attempts),
      };
    });

    return {
      dateRange,
      summary,
      campaigns,
      pagination: {
        total: totalMatching,
        page,
        limit,
        totalPages,
      },
    };
  }

  /**
   * Retrieves contact and audience analytics for a tenant.
   */
  public async getAudienceAnalytics(
    tenantId: Types.ObjectId | string,
    options: DateRangeOptions = {}
  ): Promise<AudienceAnalyticsResult> {
    const tenantObjectId = typeof tenantId === 'string' ? new Types.ObjectId(tenantId) : tenantId;
    const dateRange = this.resolveDateRange(options);

    // Run parallel aggregation over Contact and Segment collections
    const [contactAgg, activeSegments] = await Promise.all([
      Contact.aggregate([
        { $match: { tenantId: tenantObjectId } },
        {
          $facet: {
            total: [{ $count: 'count' }],
            newInPeriod: [
              { $match: { createdAt: { $gte: dateRange.from, $lte: dateRange.to } } },
              { $count: 'count' },
            ],
            byStage: [{ $group: { _id: '$stage', count: { $sum: 1 } } }],
            compliance: [
              {
                $group: {
                  _id: null,
                  optedOut: { $sum: { $cond: ['$optedOut', 1, 0] } },
                  nonOptedOut: { $sum: { $cond: ['$optedOut', 0, 1] } },
                  marketingConsentGiven: {
                    $sum: { $cond: [{ $and: [{ $not: '$optedOut' }, { $eq: ['$marketingConsent', true] }] }, 1, 0] },
                  },
                  marketingConsentNotRecorded: {
                    $sum: { $cond: [{ $and: [{ $not: '$optedOut' }, { $ne: ['$marketingConsent', true] }] }, 1, 0] },
                  },
                },
              },
            ],
          },
        },
      ]),
      Segment.find({ tenantId: tenantObjectId, status: 'ACTIVE' })
        .select('name type contactCount lastCalculatedAt')
        .sort({ contactCount: -1, _id: 1 })
        .limit(10)
        .lean(),
    ]);

    const facets = contactAgg[0] || {};
    const totalContacts = facets.total?.[0]?.count || 0;
    const newContactsInPeriod = facets.newInPeriod?.[0]?.count || 0;

    const standardStages = ['NEW_LEAD', 'LEAD', 'CONTACTED', 'DEMO', 'CLIENT', 'NOT_INTERESTED'];
    const stageDistribution: Record<string, number> = {};
    for (const stage of standardStages) {
      stageDistribution[stage] = 0;
    }
    (facets.byStage || []).forEach((item: { _id: string; count: number }) => {
      if (item._id) {
        stageDistribution[item._id] = item.count;
      }
    });

    const compFacet = facets.compliance?.[0] || {
      optedOut: 0,
      nonOptedOut: 0,
      marketingConsentGiven: 0,
      marketingConsentNotRecorded: 0,
    };

    const segments = activeSegments.map((s: any) => ({
      id: String(s._id),
      name: s.name,
      type: s.type,
      contactCount: s.contactCount || 0,
      lastCalculatedAt: s.lastCalculatedAt ? new Date(s.lastCalculatedAt).toISOString() : undefined,
    }));

    return {
      dateRange,
      totalContacts,
      newContactsInPeriod,
      stageDistribution,
      compliance: {
        optedOut: compFacet.optedOut,
        nonOptedOut: compFacet.nonOptedOut,
        marketingConsentGiven: compFacet.marketingConsentGiven,
        marketingConsentNotRecorded: compFacet.marketingConsentNotRecorded,
      },
      segments,
    };
  }

  /**
   * Retrieves response attribution and follow-up outcome statistics.
   */
  public async getResponseAnalytics(
    tenantId: Types.ObjectId | string,
    options: DateRangeOptions = {}
  ): Promise<ResponseAnalyticsResult> {
    const tenantObjectId = typeof tenantId === 'string' ? new Types.ObjectId(tenantId) : tenantId;
    const dateRange = this.resolveDateRange(options);
    const now = new Date();

    const [respAgg, followUpAgg, overdueCount] = await Promise.all([
      // 1. Response facet aggregation
      CustomerResponse.aggregate([
        {
          $match: {
            tenantId: tenantObjectId,
            receivedAt: { $gte: dateRange.from, $lte: dateRange.to },
          },
        },
        {
          $facet: {
            total: [{ $count: 'count' }],
            attributed: [
              {
                $group: {
                  _id: { $cond: [{ $ne: ['$campaignId', null] }, 'campaign', 'organic'] },
                  count: { $sum: 1 },
                },
              },
            ],
            byIntent: [{ $group: { _id: '$intent', count: { $sum: 1 } } }],
            bySentiment: [{ $group: { _id: '$sentiment', count: { $sum: 1 } } }],
          },
        },
      ]),
      // 2. FollowUp status breakdown for records created in the selected period
      FollowUp.aggregate([
        {
          $match: {
            tenantId: tenantObjectId,
            createdAt: { $gte: dateRange.from, $lte: dateRange.to },
          },
        },
        {
          $group: {
            _id: '$status',
            count: { $sum: 1 },
          },
        },
      ]),
      // 3. Count of follow-ups created in period that are currently overdue (pending/in_progress with dueAt < now)
      FollowUp.countDocuments({
        tenantId: tenantObjectId,
        createdAt: { $gte: dateRange.from, $lte: dateRange.to },
        status: { $in: ['PENDING', 'IN_PROGRESS'] },
        dueAt: { $lt: now },
      }),
    ]);

    const respFacet = respAgg[0] || {};
    const totalResponses = respFacet.total?.[0]?.count || 0;

    let attributedToCampaigns = 0;
    let organic = 0;
    (respFacet.attributed || []).forEach((item: { _id: string; count: number }) => {
      if (item._id === 'campaign') attributedToCampaigns = item.count;
      if (item._id === 'organic') organic = item.count;
    });

    const standardIntents = ['INTERESTED', 'NOT_INTERESTED', 'QUESTION', 'SUPPORT', 'OPT_OUT', 'GENERAL'];
    const byIntent: Record<string, number> = {};
    for (const intent of standardIntents) {
      byIntent[intent] = 0;
    }
    (respFacet.byIntent || []).forEach((item: { _id: string; count: number }) => {
      if (item._id) byIntent[item._id] = item.count;
    });

    const standardSentiments = ['POSITIVE', 'NEUTRAL', 'NEGATIVE', 'QUESTION'];
    const bySentiment: Record<string, number> = {};
    for (const sent of standardSentiments) {
      bySentiment[sent] = 0;
    }
    (respFacet.bySentiment || []).forEach((item: { _id: string; count: number }) => {
      if (item._id) bySentiment[item._id] = item.count;
    });

    // Follow-up status distribution
    const standardFollowUpStatuses = ['PENDING', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED', 'SNOOZED'];
    const byStatus: Record<string, number> = {};
    let totalFollowUps = 0;
    for (const st of standardFollowUpStatuses) {
      byStatus[st] = 0;
    }
    followUpAgg.forEach((item: { _id: string; count: number }) => {
      if (item._id) {
        byStatus[item._id] = item.count;
        totalFollowUps += item.count;
      }
    });

    const completed = byStatus['COMPLETED'] || 0;
    // Actionable denominator excludes cancelled follow-ups
    const actionableFollowUps = totalFollowUps - (byStatus['CANCELLED'] || 0);
    const completionRate = this.calculateRate(completed, actionableFollowUps);

    return {
      dateRange,
      responses: {
        total: totalResponses,
        attributedToCampaigns,
        organic,
        byIntent,
        bySentiment,
      },
      followUps: {
        totalCreatedInPeriod: totalFollowUps,
        byStatus,
        overdueTasks: overdueCount,
        completionRate,
      },
    };
  }

  /**
   * Retrieves high-level overview metrics across campaigns, audience, responses, and tasks.
   * Guarantees mathematical agreement with the detailed endpoints.
   */
  public async getOverviewAnalytics(
    tenantId: Types.ObjectId | string,
    options: DateRangeOptions = {}
  ): Promise<AnalyticsOverviewResult> {
    const [campaignsResult, audienceResult, responseResult] = await Promise.all([
      this.getCampaignAnalytics(tenantId, { ...options, page: 1, limit: 1 }),
      this.getAudienceAnalytics(tenantId, options),
      this.getResponseAnalytics(tenantId, options),
    ]);

    const campaignAttributionRate = this.calculateRate(
      responseResult.responses.attributedToCampaigns,
      responseResult.responses.total
    );

    return {
      dateRange: campaignsResult.dateRange,
      campaigns: campaignsResult.summary,
      audience: {
        totalContacts: audienceResult.totalContacts,
        newContactsInPeriod: audienceResult.newContactsInPeriod,
        optedOutCount: audienceResult.compliance.optedOut,
        activeMarketingConsentCount: audienceResult.compliance.marketingConsentGiven,
      },
      responses: {
        totalInPeriod: responseResult.responses.total,
        campaignAttributedCount: responseResult.responses.attributedToCampaigns,
        campaignAttributionRate,
      },
      followUps: {
        totalCreatedInPeriod: responseResult.followUps.totalCreatedInPeriod,
        completedCount: responseResult.followUps.byStatus['COMPLETED'] || 0,
        overdueCount: responseResult.followUps.overdueTasks,
        completionRate: responseResult.followUps.completionRate,
      },
    };
  }
}

export const analyticsService = new AnalyticsService();
