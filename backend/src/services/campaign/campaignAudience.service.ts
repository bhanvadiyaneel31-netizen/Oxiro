import { Types } from 'mongoose';
import { Contact, IContact } from '../../models/Contact';
import { ICampaignAudience } from '../../models/Campaign';
import { Segment } from '../../models/Segment';
import { segmentQueryService } from '../segment/segmentQuery.service';

export interface CursorPaginationResult {
  contacts: IContact[];
  nextCursor?: Types.ObjectId;
  hasMore: boolean;
}

/**
 * ============================================================================
 * CAMPAIGN AUDIENCE SERVICE
 * ============================================================================
 * Handles tenant-scoped audience query construction and cursor-based pagination.
 *
 * Performance Guarantees:
 * - Uses indexed _id cursor pagination (_id > lastCursor, sort _id: 1)
 * - Supports direct filters OR centralized reusable CRM Segment resolution
 * - NEVER uses skip + limit for bulk audience streaming
 * - Avoids loading entire contact sets into RAM
 * ============================================================================
 */
export class CampaignAudienceService {
  /**
   * Resolves a campaign audience into a tenant-scoped MongoDB filter query.
   * If audience references a segmentId, it loads the Segment and delegates to SegmentQueryService.
   * Otherwise, it builds the query from structured audience filter properties.
   */
  public async resolveAudienceQuery(
    tenantId: Types.ObjectId,
    audience?: ICampaignAudience
  ): Promise<Record<string, any>> {
    const tenantObjectId = new Types.ObjectId(tenantId);
    const baseQuery: Record<string, any> = {
      tenantId: tenantObjectId,
      phone: { $exists: true, $ne: '' },
    };

    if (!audience) return baseQuery;

    // Check for Segment ID integration
    if (audience.segmentId || audience.audienceType === 'SEGMENT') {
      if (!audience.segmentId) {
        throw new Error('audience.segmentId is required when audienceType is SEGMENT');
      }

      const segment = await Segment.findOne({
        _id: audience.segmentId,
        tenantId: tenantObjectId,
      });

      if (!segment) {
        throw new Error(`Segment ${audience.segmentId} not found or access denied for this tenant.`);
      }

      if (segment.status === 'ARCHIVED') {
        throw new Error(`Segment ${audience.segmentId} is ARCHIVED and cannot be used for campaigns.`);
      }

      const segmentFilter = segmentQueryService.buildQuery(
        tenantObjectId,
        segment.conditions,
        segment.matchType
      );

      // Merge baseline phone constraint with segment filter
      return {
        ...segmentFilter,
        phone: { $exists: true, $ne: '' },
      };
    }

    return this.buildAudienceQuery(tenantObjectId, audience);
  }

  /**
   * Constructs a tenant-scoped MongoDB filter query based on direct campaign audience definition.
   */
  public buildAudienceQuery(
    tenantId: Types.ObjectId,
    audience?: ICampaignAudience
  ): Record<string, any> {
    const query: Record<string, any> = {
      tenantId,
      // Default baseline: Contact must have a phone number
      phone: { $exists: true, $ne: '' },
    };

    if (!audience) return query;

    // Filter by Tags (Include)
    const includeTags = audience.tagsInclude || audience.tags;
    if (includeTags && includeTags.length > 0) {
      query.tags = { $in: includeTags };
    }

    // Filter by Tags (Exclude)
    if (audience.tagsExclude && audience.tagsExclude.length > 0) {
      if (query.tags) {
        query.tags = { ...query.tags, $nin: audience.tagsExclude };
      } else {
        query.tags = { $nin: audience.tagsExclude };
      }
    }

    // Filter by Lead/Client Stage
    if (audience.stage && audience.stage.length > 0) {
      query.stage = { $in: audience.stage };
    }

    // Filter by Active contacts (must have recent inbound or outbound activity)
    if (audience.onlyActiveContacts) {
      query.lastActivityAt = { $exists: true };
    }

    // Activity date boundaries
    if (audience.lastInboundAfter) {
      query.lastInboundAt = { $gte: new Date(audience.lastInboundAfter) };
    }
    if (audience.lastOutboundAfter) {
      query.lastOutboundAt = { $gte: new Date(audience.lastOutboundAfter) };
    }
    if (audience.createdAtAfter || audience.createdAtBefore) {
      query.createdAt = {};
      if (audience.createdAtAfter) {
        query.createdAt.$gte = new Date(audience.createdAtAfter);
      }
      if (audience.createdAtBefore) {
        query.createdAt.$lte = new Date(audience.createdAtBefore);
      }
    }

    // Custom Query extension (strictly merged within tenant scope)
    if (audience.customQuery && typeof audience.customQuery === 'object') {
      Object.assign(query, audience.customQuery);
      // Ensure tenantId cannot be overridden by custom query
      query.tenantId = tenantId;
    }

    return query;
  }

  /**
   * Counts total matching contacts for an audience configuration.
   */
  public async countAudience(
    tenantId: Types.ObjectId,
    audience: ICampaignAudience
  ): Promise<number> {
    const query = await this.resolveAudienceQuery(tenantId, audience);
    return Contact.countDocuments(query);
  }

  /**
   * Fetches a batch of contacts using cursor-based pagination (_id > lastCursor).
   * Streams contacts in small, bounded chunks to prevent high memory consumption.
   */
  public async fetchBatch(
    tenantId: Types.ObjectId,
    audience: ICampaignAudience,
    lastCursor?: Types.ObjectId,
    batchSize: number = 100
  ): Promise<CursorPaginationResult> {
    const baseQuery = await this.resolveAudienceQuery(tenantId, audience);

    const query: Record<string, any> = { ...baseQuery };
    if (lastCursor) {
      query._id = { $gt: lastCursor };
    }

    const limit = Math.max(1, Math.min(batchSize, 500));

    // Execute indexed cursor query
    const contacts = await Contact.find(query)
      .sort({ _id: 1 })
      .limit(limit)
      .select('_id phone name optedOut marketingConsent utilityConsent tags stage');

    const nextCursor = contacts.length > 0 ? (contacts[contacts.length - 1]._id as Types.ObjectId) : undefined;
    const hasMore = contacts.length === limit;

    return {
      contacts,
      nextCursor,
      hasMore,
    };
  }
}

export const campaignAudienceService = new CampaignAudienceService();
