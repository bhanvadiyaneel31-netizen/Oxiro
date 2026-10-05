import { Types } from 'mongoose';
import { Segment, ISegment, ISegmentCondition, SegmentMatchType, SegmentType } from '../../models/Segment';
import { Contact, IContact } from '../../models/Contact';
import { segmentQueryService } from './segmentQuery.service';
import { validateSegmentConditions } from './segmentValidator';
import { logger } from '../../utils/logger';

export interface CreateSegmentDTO {
  name: string;
  description?: string;
  type?: SegmentType;
  matchType?: SegmentMatchType;
  conditions: ISegmentCondition[];
}

export interface UpdateSegmentDTO {
  name?: string;
  description?: string;
  type?: SegmentType;
  matchType?: SegmentMatchType;
  conditions?: ISegmentCondition[];
  status?: 'ACTIVE' | 'ARCHIVED';
}

export interface SegmentPreviewResult {
  segmentId: Types.ObjectId;
  name: string;
  totalMatching: number;
  sampleSize: number;
  sample: Array<{
    contactId: Types.ObjectId;
    name?: string;
    phone: string;
    email?: string;
    stage: string;
    tags: string[];
    optedOut: boolean;
    marketingConsent: boolean;
    createdAt: Date;
  }>;
}

export interface SegmentContactsResult {
  contacts: IContact[];
  nextCursor?: Types.ObjectId;
  hasMore: boolean;
  totalCount?: number;
}

/**
 * ============================================================================
 * SEGMENT SERVICE
 * ============================================================================
 * Centralized business logic for CRM segmentation lifecycle.
 *
 * Guarantees:
 * - 100% tenant-isolated operations.
 * - Dynamic condition compilation into safe indexed queries.
 * - Memory-safe previews and cursor pagination.
 * - Audit recording for compliance.
 * ============================================================================
 */
export class SegmentService {
  /**
   * Creates a new Segment with strict condition validation and baseline calculation.
   */
  public async createSegment(
    tenantId: Types.ObjectId | string,
    dto: CreateSegmentDTO,
    userId?: Types.ObjectId | string
  ): Promise<ISegment> {
    const tenantObjectId = new Types.ObjectId(tenantId);

    if (!dto.name || !dto.name.trim()) {
      throw new Error('Segment name is required');
    }

    const conditions = dto.conditions || [];
    validateSegmentConditions(conditions);

    // Calculate initial contact count
    const query = segmentQueryService.buildQuery(tenantObjectId, conditions, dto.matchType || 'ALL');
    const contactCount = await Contact.countDocuments(query);

    const segment = new Segment({
      tenantId: tenantObjectId,
      name: dto.name.trim(),
      description: dto.description?.trim(),
      type: dto.type || 'DYNAMIC',
      matchType: dto.matchType || 'ALL',
      conditions,
      status: 'ACTIVE',
      contactCount,
      lastCalculatedAt: new Date(),
      createdBy: userId ? new Types.ObjectId(userId) : undefined,
    });

    await segment.save();

    logger.info('📋 [SegmentAudit] SEGMENT_CREATED', {
      tenantId: String(tenantObjectId),
      segmentId: String(segment._id),
      name: segment.name,
      contactCount,
    });

    return segment;
  }

  /**
   * Retrieves a single segment strictly scoped to the tenant.
   */
  public async getSegment(
    tenantId: Types.ObjectId | string,
    segmentId: Types.ObjectId | string
  ): Promise<ISegment> {
    const tenantObjectId = new Types.ObjectId(tenantId);
    const segmentObjectId = new Types.ObjectId(segmentId);

    const segment = await Segment.findOne({
      _id: segmentObjectId,
      tenantId: tenantObjectId,
    });

    if (!segment) {
      throw new Error(`Segment ${segmentId} not found or access denied for this tenant.`);
    }

    return segment;
  }

  /**
   * Lists segments for a tenant with optional filtering.
   */
  public async listSegments(
    tenantId: Types.ObjectId | string,
    options?: { status?: string; limit?: number; offset?: number }
  ): Promise<{ segments: ISegment[]; total: number }> {
    const tenantObjectId = new Types.ObjectId(tenantId);
    const filter: Record<string, any> = { tenantId: tenantObjectId };

    if (options?.status) {
      filter.status = options.status;
    }

    const limit = Math.max(1, Math.min(options?.limit ?? 50, 100));
    const offset = Math.max(0, options?.offset ?? 0);

    const [segments, total] = await Promise.all([
      Segment.find(filter).sort({ createdAt: -1 }).skip(offset).limit(limit),
      Segment.countDocuments(filter),
    ]);

    return { segments, total };
  }

  /**
   * Updates an existing segment with re-validation and count recalculation.
   */
  public async updateSegment(
    tenantId: Types.ObjectId | string,
    segmentId: Types.ObjectId | string,
    dto: UpdateSegmentDTO,
    userId?: Types.ObjectId | string
  ): Promise<ISegment> {
    const segment = await this.getSegment(tenantId, segmentId);

    if (dto.name !== undefined) {
      if (!dto.name.trim()) throw new Error('Segment name cannot be empty');
      segment.name = dto.name.trim();
    }

    if (dto.description !== undefined) {
      segment.description = dto.description.trim();
    }

    if (dto.matchType !== undefined) {
      segment.matchType = dto.matchType;
    }

    if (dto.status !== undefined) {
      segment.status = dto.status;
    }

    if (dto.conditions !== undefined) {
      validateSegmentConditions(dto.conditions);
      segment.conditions = dto.conditions;
    }

    if (userId) {
      segment.updatedBy = new Types.ObjectId(userId);
    }

    // Recalculate count
    const query = segmentQueryService.buildQuery(
      segment.tenantId,
      segment.conditions,
      segment.matchType
    );
    segment.contactCount = await Contact.countDocuments(query);
    segment.lastCalculatedAt = new Date();

    await segment.save();

    logger.info('📋 [SegmentAudit] SEGMENT_UPDATED', {
      tenantId: String(segment.tenantId),
      segmentId: String(segment._id),
      name: segment.name,
      contactCount: segment.contactCount,
    });

    return segment;
  }

  /**
   * Deletes a segment (archives or removes) strictly within tenant scope.
   */
  public async deleteSegment(
    tenantId: Types.ObjectId | string,
    segmentId: Types.ObjectId | string
  ): Promise<boolean> {
    const tenantObjectId = new Types.ObjectId(tenantId);
    const segmentObjectId = new Types.ObjectId(segmentId);

    const result = await Segment.findOneAndDelete({
      _id: segmentObjectId,
      tenantId: tenantObjectId,
    });

    if (!result) {
      throw new Error(`Segment ${segmentId} not found or access denied for this tenant.`);
    }

    logger.info('📋 [SegmentAudit] SEGMENT_DELETED', {
      tenantId: String(tenantObjectId),
      segmentId: String(segmentObjectId),
    });

    return true;
  }

  /**
   * Previews matching contacts with a bounded sample without loading entire dataset into RAM.
   */
  public async previewSegment(
    tenantId: Types.ObjectId | string,
    segmentId: Types.ObjectId | string,
    sampleLimit: number = 20
  ): Promise<SegmentPreviewResult> {
    const segment = await this.getSegment(tenantId, segmentId);
    const query = segmentQueryService.buildQuery(
      segment.tenantId,
      segment.conditions,
      segment.matchType
    );

    const boundedLimit = Math.max(1, Math.min(sampleLimit, 50));

    // Parallel countDocuments + bounded sample retrieval
    const [totalMatching, rawSample] = await Promise.all([
      Contact.countDocuments(query),
      Contact.find(query)
        .sort({ _id: 1 })
        .limit(boundedLimit)
        .select('_id name phone email stage tags optedOut marketingConsent createdAt'),
    ]);

    // Refresh cached count on segment document
    await Segment.findByIdAndUpdate(segment._id, {
      contactCount: totalMatching,
      lastCalculatedAt: new Date(),
    });

    const sample = rawSample.map((c) => ({
      contactId: c._id,
      name: c.name,
      phone: c.phone,
      email: c.email,
      stage: c.stage,
      tags: c.tags,
      optedOut: c.optedOut,
      marketingConsent: c.marketingConsent,
      createdAt: c.createdAt,
    }));

    logger.info('📋 [SegmentAudit] SEGMENT_PREVIEWED', {
      tenantId: String(segment.tenantId),
      segmentId: String(segment._id),
      totalMatching,
      sampleRetrieved: sample.length,
    });

    return {
      segmentId: segment._id,
      name: segment.name,
      totalMatching,
      sampleSize: sample.length,
      sample,
    };
  }

  /**
   * Streams segment contacts using indexed cursor pagination (_id > cursor, sort _id: 1).
   */
  public async getSegmentContacts(
    tenantId: Types.ObjectId | string,
    segmentId: Types.ObjectId | string,
    options?: { cursor?: string; limit?: number }
  ): Promise<SegmentContactsResult> {
    const segment = await this.getSegment(tenantId, segmentId);
    const baseQuery = segmentQueryService.buildQuery(
      segment.tenantId,
      segment.conditions,
      segment.matchType
    );

    const limit = Math.max(1, Math.min(options?.limit ?? 50, 200));
    const query: Record<string, any> = { ...baseQuery };

    if (options?.cursor) {
      query._id = { $gt: new Types.ObjectId(options.cursor) };
    }

    const contacts = await Contact.find(query)
      .sort({ _id: 1 })
      .limit(limit)
      .select('_id name phone email stage tags optedOut marketingConsent utilityConsent createdAt');

    const nextCursor = contacts.length > 0 ? (contacts[contacts.length - 1]._id as Types.ObjectId) : undefined;
    const hasMore = contacts.length === limit;

    return {
      contacts,
      nextCursor,
      hasMore,
      totalCount: segment.contactCount,
    };
  }
}

export const segmentService = new SegmentService();
