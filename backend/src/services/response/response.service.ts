import { Types } from 'mongoose';
import {
  Response,
  IResponse,
  ResponseStatus,
  ResponseIntent,
  ResponseSentiment,
} from '../../models';
import { inboxEventsService } from '../inbox/inboxEvents.service';
import { logger } from '../../utils/logger';

export interface ListResponsesOptions {
  page?: number;
  limit?: number;
  status?: ResponseStatus;
  intent?: ResponseIntent;
  sentiment?: ResponseSentiment;
  campaignId?: string;
  assignedAgentId?: string;
  search?: string;
  startDate?: string | Date;
  endDate?: string | Date;
  sortBy?: string;
  sortOrder?: 'asc' | 'desc';
}

export interface ListResponsesResult {
  responses: IResponse[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export interface ResponseStats {
  total: number;
  byStatus: Record<ResponseStatus, number>;
  byIntent: Record<ResponseIntent, number>;
  bySentiment: Record<ResponseSentiment, number>;
  campaignAttributedCount: number;
  organicCount: number;
}

export class ResponseService {
  /**
   * Lists customer responses with tenant isolation, flexible filtering,
   * search across contact and text, and pagination.
   */
  public async listResponses(
    tenantId: Types.ObjectId | string,
    options: ListResponsesOptions = {}
  ): Promise<ListResponsesResult> {
    const tenantObjectId = typeof tenantId === 'string' ? new Types.ObjectId(tenantId) : tenantId;
    const page = Math.max(1, Number(options.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(options.limit) || 20));
    const skip = (page - 1) * limit;

    const query: Record<string, any> = { tenantId: tenantObjectId };

    if (options.status) {
      query.status = options.status;
    }

    if (options.intent) {
      query.intent = options.intent;
    }

    if (options.sentiment) {
      query.sentiment = options.sentiment;
    }

    if (options.campaignId) {
      if (options.campaignId === 'none' || options.campaignId === 'null') {
        query.campaignId = null;
      } else if (Types.ObjectId.isValid(options.campaignId)) {
        query.campaignId = new Types.ObjectId(options.campaignId);
      }
    }

    if (options.assignedAgentId) {
      if (options.assignedAgentId === 'unassigned') {
        query.assignedAgentId = null;
      } else if (Types.ObjectId.isValid(options.assignedAgentId)) {
        query.assignedAgentId = new Types.ObjectId(options.assignedAgentId);
      }
    }

    if (options.startDate || options.endDate) {
      query.receivedAt = {};
      if (options.startDate) {
        query.receivedAt.$gte = new Date(options.startDate);
      }
      if (options.endDate) {
        query.receivedAt.$lte = new Date(options.endDate);
      }
    }

    if (options.search && options.search.trim()) {
      const sanitized = options.search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const searchRegex = new RegExp(sanitized, 'i');
      query.$or = [
        { contactPhone: searchRegex },
        { contactName: searchRegex },
        { responseText: searchRegex },
        { campaignName: searchRegex },
      ];
    }

    const sortField = options.sortBy || 'receivedAt';
    const sortDir = options.sortOrder === 'asc' ? 1 : -1;
    const sort: Record<string, 1 | -1> = { [sortField]: sortDir };

    const [responses, total] = await Promise.all([
      Response.find(query)
        .populate('contactId', 'name phone email avatar tags status')
        .populate('conversationId', 'status unreadCount lastMessageAt')
        .populate('assignedAgentId', 'name email role')
        .populate('followUpId', 'title dueAt priority status')
        .sort(sort)
        .skip(skip)
        .limit(limit)
        .lean(),
      Response.countDocuments(query),
    ]);

    return {
      responses: responses as unknown as IResponse[],
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit) || 1,
    };
  }

  /**
   * Retrieves a single response by ID with strict tenant isolation.
   */
  public async getResponseById(
    tenantId: Types.ObjectId | string,
    responseId: Types.ObjectId | string
  ): Promise<IResponse | null> {
    const tenantObjectId = typeof tenantId === 'string' ? new Types.ObjectId(tenantId) : tenantId;

    if (!Types.ObjectId.isValid(responseId)) {
      return null;
    }

    return Response.findOne({
      _id: new Types.ObjectId(responseId),
      tenantId: tenantObjectId,
    })
      .populate('contactId', 'name phone email avatar tags status')
      .populate('conversationId', 'status unreadCount lastMessageAt')
      .populate('assignedAgentId', 'name email role')
      .populate('followUpId')
      .lean() as unknown as Promise<IResponse | null>;
  }

  /**
   * Updates response status, notes, or assignment with tenant isolation and real-time SSE event.
   */
  public async updateResponse(
    tenantId: Types.ObjectId | string,
    responseId: Types.ObjectId | string,
    updateData: {
      status?: ResponseStatus;
      assignedAgentId?: string | null;
      followUpId?: string | null;
      intent?: ResponseIntent;
      sentiment?: ResponseSentiment;
      metadata?: Record<string, unknown>;
    }
  ): Promise<IResponse | null> {
    const tenantObjectId = typeof tenantId === 'string' ? new Types.ObjectId(tenantId) : tenantId;

    if (!Types.ObjectId.isValid(responseId)) {
      return null;
    }

    const $set: Record<string, any> = {};

    if (updateData.status) {
      $set.status = updateData.status;
    }

    if (updateData.assignedAgentId !== undefined) {
      $set.assignedAgentId =
        updateData.assignedAgentId && Types.ObjectId.isValid(updateData.assignedAgentId)
          ? new Types.ObjectId(updateData.assignedAgentId)
          : null;
    }

    if (updateData.followUpId !== undefined) {
      $set.followUpId =
        updateData.followUpId && Types.ObjectId.isValid(updateData.followUpId)
          ? new Types.ObjectId(updateData.followUpId)
          : null;
    }

    if (updateData.intent) {
      $set.intent = updateData.intent;
    }

    if (updateData.sentiment) {
      $set.sentiment = updateData.sentiment;
    }

    if (updateData.metadata) {
      $set.metadata = updateData.metadata;
    }

    const updated = await Response.findOneAndUpdate(
      { _id: new Types.ObjectId(responseId), tenantId: tenantObjectId },
      { $set },
      { new: true }
    )
      .populate('contactId', 'name phone email avatar')
      .populate('assignedAgentId', 'name email')
      .populate('followUpId', 'title dueAt priority status')
      .lean();

    if (updated) {
      inboxEventsService.emitToTenant(tenantObjectId, 'response.updated', {
        responseId: String(updated._id),
        status: updated.status,
        intent: updated.intent,
        sentiment: updated.sentiment,
        assignedAgentId: updated.assignedAgentId ? String(updated.assignedAgentId) : null,
        followUpId: updated.followUpId ? String(updated.followUpId) : null,
      });
    }

    return updated as unknown as IResponse | null;
  }

  /**
   * Computes aggregate statistics for tenant responses.
   */
  public async getResponseStats(tenantId: Types.ObjectId | string): Promise<ResponseStats> {
    const tenantObjectId = typeof tenantId === 'string' ? new Types.ObjectId(tenantId) : tenantId;

    const statsAgg = await Response.aggregate([
      { $match: { tenantId: tenantObjectId } },
      {
        $facet: {
          total: [{ $count: 'count' }],
          byStatus: [{ $group: { _id: '$status', count: { $sum: 1 } } }],
          byIntent: [{ $group: { _id: '$intent', count: { $sum: 1 } } }],
          bySentiment: [{ $group: { _id: '$sentiment', count: { $sum: 1 } } }],
          attributed: [
            {
              $group: {
                _id: { $cond: [{ $ne: ['$campaignId', null] }, 'campaign', 'organic'] },
                count: { $sum: 1 },
              },
            },
          ],
        },
      },
    ]);

    const facet = statsAgg[0] || {};

    const total = facet.total?.[0]?.count || 0;

    const byStatus: Record<ResponseStatus, number> = {
      NEW: 0,
      ASSIGNED: 0,
      FOLLOW_UP_SCHEDULED: 0,
      HANDLED: 0,
      ARCHIVED: 0,
    };
    (facet.byStatus || []).forEach((item: { _id: ResponseStatus; count: number }) => {
      if (item._id && byStatus[item._id] !== undefined) {
        byStatus[item._id] = item.count;
      }
    });

    const byIntent: Record<ResponseIntent, number> = {
      INTERESTED: 0,
      NOT_INTERESTED: 0,
      QUESTION: 0,
      SUPPORT: 0,
      OPT_OUT: 0,
      GENERAL: 0,
    };
    (facet.byIntent || []).forEach((item: { _id: ResponseIntent; count: number }) => {
      if (item._id && byIntent[item._id] !== undefined) {
        byIntent[item._id] = item.count;
      }
    });

    const bySentiment: Record<ResponseSentiment, number> = {
      POSITIVE: 0,
      NEUTRAL: 0,
      NEGATIVE: 0,
      QUESTION: 0,
    };
    (facet.bySentiment || []).forEach((item: { _id: ResponseSentiment; count: number }) => {
      if (item._id && bySentiment[item._id] !== undefined) {
        bySentiment[item._id] = item.count;
      }
    });

    let campaignAttributedCount = 0;
    let organicCount = 0;
    (facet.attributed || []).forEach((item: { _id: string; count: number }) => {
      if (item._id === 'campaign') campaignAttributedCount = item.count;
      if (item._id === 'organic') organicCount = item.count;
    });

    return {
      total,
      byStatus,
      byIntent,
      bySentiment,
      campaignAttributedCount,
      organicCount,
    };
  }
}

export const responseService = new ResponseService();
