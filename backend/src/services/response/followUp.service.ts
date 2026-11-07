import { Types } from 'mongoose';
import {
  FollowUp,
  IFollowUp,
  FollowUpPriority,
  FollowUpStatus,
  FollowUpType,
  Response,
  Contact,
  Conversation,
  Agent,
  Campaign,
} from '../../models';
import { inboxEventsService } from '../inbox/inboxEvents.service';
import { logger } from '../../utils/logger';

export interface CreateFollowUpParams {
  tenantId: Types.ObjectId | string;
  contactId: Types.ObjectId | string;
  conversationId?: Types.ObjectId | string;
  campaignId?: Types.ObjectId | string | null;
  responseId?: Types.ObjectId | string | null;
  assignedAgentId?: Types.ObjectId | string | null;
  title: string;
  description?: string;
  dueAt: Date | string;
  priority?: FollowUpPriority;
  type?: FollowUpType;
  idempotencyKey?: string;
  metadata?: Record<string, unknown>;
}

export interface ListFollowUpsOptions {
  page?: number;
  limit?: number;
  filter?: 'all' | 'pending' | 'overdue' | 'today' | 'upcoming' | 'completed' | 'snoozed' | 'cancelled';
  status?: FollowUpStatus;
  priority?: FollowUpPriority;
  type?: FollowUpType;
  assignedAgentId?: string;
  contactId?: string;
  responseId?: string;
  search?: string;
  sortBy?: string;
  sortOrder?: 'asc' | 'desc';
}

export interface ListFollowUpsResult {
  followUps: IFollowUp[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export interface FollowUpStats {
  total: number;
  pending: number;
  inProgress: number;
  overdue: number;
  dueToday: number;
  completed: number;
  snoozed: number;
  cancelled: number;
  urgentOrHighCount: number;
}

export class FollowUpService {
  /**
   * Creates a new follow-up task with full tenant isolation,
   * validates foreign references, updates any linked response status,
   * and emits a real-time SSE event.
   */
  public async createFollowUp(params: CreateFollowUpParams): Promise<IFollowUp> {
    const tenantObjectId = typeof params.tenantId === 'string' ? new Types.ObjectId(params.tenantId) : params.tenantId;
    const contactObjectId = typeof params.contactId === 'string' ? new Types.ObjectId(params.contactId) : params.contactId;

    // Verify contact belongs to tenant
    const contactDoc = await Contact.findOne({ _id: contactObjectId, tenantId: tenantObjectId });
    if (!contactDoc) {
      throw new Error('Contact not found or does not belong to this tenant');
    }

    // 2. Validate dueAt date
    if (!params.dueAt) {
      throw new Error('dueAt is required');
    }
    const dueDate = new Date(params.dueAt);
    if (isNaN(dueDate.getTime())) {
      throw new Error('Invalid dueAt date format');
    }

    // 3. Resolve or find conversationId if not explicitly provided, strictly verifying tenant and contact
    let conversationObjectId: Types.ObjectId;
    if (params.conversationId) {
      if (!Types.ObjectId.isValid(params.conversationId)) {
        throw new Error('Invalid conversationId format');
      }
      const conv = await Conversation.findOne({
        _id: new Types.ObjectId(params.conversationId),
        tenantId: tenantObjectId,
        contactId: contactObjectId,
      });
      if (!conv) {
        throw new Error('Conversation not found or does not belong to this tenant and contact');
      }
      conversationObjectId = conv._id;
    } else {
      const conv = await Conversation.findOne({ tenantId: tenantObjectId, contactId: contactObjectId }).sort({ updatedAt: -1 });
      if (!conv) {
        throw new Error('No active conversation found for this contact. conversationId must be provided.');
      }
      conversationObjectId = conv._id;
    }

    // 4. Validate assignedAgentId strictly scoped to tenant
    let assignedAgentObjectId: Types.ObjectId | null = null;
    if (params.assignedAgentId) {
      if (!Types.ObjectId.isValid(params.assignedAgentId)) {
        throw new Error('Invalid assignedAgentId format');
      }
      const agent = await Agent.findOne({
        _id: new Types.ObjectId(params.assignedAgentId),
        tenantId: tenantObjectId,
      });
      if (!agent) {
        throw new Error('Assigned agent does not exist or does not belong to this tenant');
      }
      assignedAgentObjectId = agent._id;
    }

    // 5. Validate campaignId strictly scoped to tenant
    let campaignObjectId: Types.ObjectId | null = null;
    if (params.campaignId) {
      if (!Types.ObjectId.isValid(params.campaignId)) {
        throw new Error('Invalid campaignId format');
      }
      const campaign = await Campaign.findOne({
        _id: new Types.ObjectId(params.campaignId),
        tenantId: tenantObjectId,
      });
      if (!campaign) {
        throw new Error('Campaign not found or does not belong to this tenant');
      }
      campaignObjectId = campaign._id;
    }

    // 6. Validate responseId strictly scoped to tenant
    let responseObjectId: Types.ObjectId | null = null;
    if (params.responseId) {
      if (!Types.ObjectId.isValid(params.responseId)) {
        throw new Error('Invalid responseId format');
      }
      const responseDoc = await Response.findOne({
        _id: new Types.ObjectId(params.responseId),
        tenantId: tenantObjectId,
      });
      if (!responseDoc) {
        throw new Error('Response not found or does not belong to this tenant');
      }
      responseObjectId = responseDoc._id;
    }

    const cleanIdempotencyKey = params.idempotencyKey && typeof params.idempotencyKey === 'string' && params.idempotencyKey.trim() !== ''
      ? params.idempotencyKey.trim()
      : undefined;

    if (cleanIdempotencyKey) {
      const existing = await FollowUp.findOne({
        tenantId: tenantObjectId,
        idempotencyKey: cleanIdempotencyKey,
      })
        .populate('contactId', 'name phone email avatar')
        .populate('assignedAgentId', 'name displayName email role')
        .lean();

      if (existing) {
        logger.info(`📋 [FollowUpService] Idempotent hit: Follow-up already exists for key ${cleanIdempotencyKey}`);
        return existing as unknown as IFollowUp;
      }
    }

    const followUp = new FollowUp({
      tenantId: tenantObjectId,
      contactId: contactObjectId,
      conversationId: conversationObjectId,
      campaignId: campaignObjectId,
      responseId: responseObjectId,
      assignedAgentId: assignedAgentObjectId,
      title: params.title.trim(),
      description: params.description?.trim(),
      dueAt: dueDate,
      priority: params.priority || 'MEDIUM',
      status: 'PENDING',
      type: params.type || 'MANUAL_FOLLOWUP',
      idempotencyKey: cleanIdempotencyKey,
      metadata: params.metadata || {},
    });

    try {
      await followUp.save();
    } catch (saveErr: any) {
      if (saveErr?.code === 11000 && cleanIdempotencyKey) {
        const existing = await FollowUp.findOne({
          tenantId: tenantObjectId,
          idempotencyKey: cleanIdempotencyKey,
        })
          .populate('contactId', 'name phone email avatar')
          .populate('assignedAgentId', 'name displayName email role')
          .lean();
        if (existing) {
          return existing as unknown as IFollowUp;
        }
      }
      throw saveErr;
    }

    // If attached to a Response, transition the Response to FOLLOW_UP_SCHEDULED and link followUpId
    if (followUp.responseId) {
      await Response.updateOne(
        { _id: followUp.responseId, tenantId: tenantObjectId },
        {
          $set: {
            status: 'FOLLOW_UP_SCHEDULED',
            followUpId: followUp._id,
          },
        }
      );
      inboxEventsService.emitToTenant(tenantObjectId, 'response.updated', {
        responseId: String(followUp.responseId),
        status: 'FOLLOW_UP_SCHEDULED',
        followUpId: String(followUp._id),
      });
    }

    const populated = await FollowUp.findById(followUp._id)
      .populate('contactId', 'name phone email avatar')
      .populate('assignedAgentId', 'name displayName email role')
      .lean();

    inboxEventsService.emitToTenant(tenantObjectId, 'followup.created', populated || followUp);

    logger.info(`📋 [FollowUpService] Created follow-up ${followUp._id} for tenant ${tenantObjectId}`);
    return (populated || followUp) as unknown as IFollowUp;
  }

  /**
   * Lists follow-ups with preset status/time filters, pagination, and tenant isolation.
   */
  public async listFollowUps(
    tenantId: Types.ObjectId | string,
    options: ListFollowUpsOptions = {}
  ): Promise<ListFollowUpsResult> {
    const tenantObjectId = typeof tenantId === 'string' ? new Types.ObjectId(tenantId) : tenantId;
    const page = Math.max(1, Number(options.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(options.limit) || 20));
    const skip = (page - 1) * limit;

    const query: Record<string, any> = { tenantId: tenantObjectId };
    const now = new Date();

    const startOfToday = new Date(now);
    startOfToday.setHours(0, 0, 0, 0);

    const endOfToday = new Date(now);
    endOfToday.setHours(23, 59, 59, 999);

    // Apply preset filters
    if (options.filter) {
      switch (options.filter) {
        case 'pending':
          query.status = { $in: ['PENDING', 'IN_PROGRESS'] };
          break;
        case 'overdue':
          query.status = { $in: ['PENDING', 'IN_PROGRESS'] };
          query.dueAt = { $lt: now };
          break;
        case 'today':
          query.status = { $in: ['PENDING', 'IN_PROGRESS'] };
          query.dueAt = { $gte: startOfToday, $lte: endOfToday };
          break;
        case 'upcoming':
          query.status = { $in: ['PENDING', 'IN_PROGRESS'] };
          query.dueAt = { $gt: endOfToday };
          break;
        case 'completed':
          query.status = 'COMPLETED';
          break;
        case 'snoozed':
          query.status = 'SNOOZED';
          break;
        case 'cancelled':
          query.status = 'CANCELLED';
          break;
        case 'all':
        default:
          break;
      }
    } else if (options.status) {
      query.status = options.status;
    }

    if (options.priority) {
      query.priority = options.priority;
    }

    if (options.type) {
      query.type = options.type;
    }

    if (options.assignedAgentId) {
      if (options.assignedAgentId === 'unassigned') {
        query.assignedAgentId = null;
      } else if (Types.ObjectId.isValid(options.assignedAgentId)) {
        query.assignedAgentId = new Types.ObjectId(options.assignedAgentId);
      }
    }

    if (options.contactId && Types.ObjectId.isValid(options.contactId)) {
      query.contactId = new Types.ObjectId(options.contactId);
    }

    if (options.responseId && Types.ObjectId.isValid(options.responseId)) {
      query.responseId = new Types.ObjectId(options.responseId);
    }

    if (options.search && options.search.trim()) {
      const sanitized = options.search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      query.$or = [
        { title: new RegExp(sanitized, 'i') },
        { description: new RegExp(sanitized, 'i') },
      ];
    }

    const sortField = options.sortBy || 'dueAt';
    const sortDir = options.sortOrder === 'desc' ? -1 : 1;
    const sort: Record<string, 1 | -1> = { [sortField]: sortDir };

    const [followUps, total] = await Promise.all([
      FollowUp.find(query)
        .populate('contactId', 'name phone email avatar tags')
        .populate('conversationId', 'status unreadCount lastMessageAt')
        .populate('campaignId', 'name type')
        .populate('responseId', 'responseText receivedAt intent sentiment status')
        .populate('assignedAgentId', 'name displayName email role')
        .populate('completedBy', 'name email')
        .sort(sort)
        .skip(skip)
        .limit(limit)
        .lean(),
      FollowUp.countDocuments(query),
    ]);

    return {
      followUps: followUps as unknown as IFollowUp[],
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit) || 1,
    };
  }

  /**
   * Retrieves a single follow-up by ID with tenant verification.
   */
  public async getFollowUpById(
    tenantId: Types.ObjectId | string,
    followUpId: Types.ObjectId | string
  ): Promise<IFollowUp | null> {
    const tenantObjectId = typeof tenantId === 'string' ? new Types.ObjectId(tenantId) : tenantId;

    if (!Types.ObjectId.isValid(followUpId)) {
      return null;
    }

    return FollowUp.findOne({ _id: new Types.ObjectId(followUpId), tenantId: tenantObjectId })
      .populate('contactId', 'name phone email avatar tags')
      .populate('conversationId', 'status unreadCount lastMessageAt')
      .populate('campaignId', 'name type')
      .populate('responseId', 'responseText receivedAt intent sentiment status')
      .populate('assignedAgentId', 'name displayName email role')
      .populate('completedBy', 'name email')
      .lean() as unknown as Promise<IFollowUp | null>;
  }

  /**
   * Modifies follow-up fields (title, description, due date, priority, type, assigned agent).
   */
  public async updateFollowUp(
    tenantId: Types.ObjectId | string,
    followUpId: Types.ObjectId | string,
    updateData: {
      title?: string;
      description?: string;
      dueAt?: Date | string;
      priority?: FollowUpPriority;
      type?: FollowUpType;
      assignedAgentId?: string | null;
      status?: FollowUpStatus;
    }
  ): Promise<IFollowUp | null> {
    const tenantObjectId = typeof tenantId === 'string' ? new Types.ObjectId(tenantId) : tenantId;

    if (!Types.ObjectId.isValid(followUpId)) {
      return null;
    }

    const existing = await FollowUp.findOne({
      _id: new Types.ObjectId(followUpId),
      tenantId: tenantObjectId,
    });
    if (!existing) {
      return null;
    }

    // Terminal State Rule: COMPLETED and CANCELLED follow-ups cannot be updated or transitioned
    if (existing.status === 'COMPLETED' || existing.status === 'CANCELLED') {
      throw new Error(`Cannot modify follow-up in terminal state "${existing.status}"`);
    }

    const $set: Record<string, any> = {};

    if (updateData.title !== undefined) $set.title = updateData.title.trim();
    if (updateData.description !== undefined) $set.description = updateData.description.trim();

    if (updateData.dueAt !== undefined) {
      const parsedDue = new Date(updateData.dueAt);
      if (isNaN(parsedDue.getTime())) {
        throw new Error('Invalid dueAt date format');
      }
      $set.dueAt = parsedDue;
    }

    if (updateData.priority !== undefined) {
      const VALID_PRIORITIES: FollowUpPriority[] = ['LOW', 'MEDIUM', 'HIGH', 'URGENT'];
      if (!VALID_PRIORITIES.includes(updateData.priority)) {
        throw new Error(`Invalid priority "${updateData.priority}". Supported: ${VALID_PRIORITIES.join(', ')}`);
      }
      $set.priority = updateData.priority;
    }

    if (updateData.type !== undefined) {
      const VALID_TYPES: FollowUpType[] = ['MANUAL_FOLLOWUP', 'CALL', 'WHATSAPP_MESSAGE', 'CAMPAIGN_RESPONSE', 'ORDER_ISSUE'];
      if (!VALID_TYPES.includes(updateData.type)) {
        throw new Error(`Invalid type "${updateData.type}". Supported: ${VALID_TYPES.join(', ')}`);
      }
      $set.type = updateData.type;
    }

    if (updateData.status !== undefined) {
      const VALID_STATUSES: FollowUpStatus[] = ['PENDING', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED', 'SNOOZED'];
      if (!VALID_STATUSES.includes(updateData.status)) {
        throw new Error(`Invalid status "${updateData.status}". Supported: ${VALID_STATUSES.join(', ')}`);
      }
      $set.status = updateData.status;
      if (updateData.status === 'COMPLETED') {
        $set.completedAt = new Date();
      } else if (updateData.status === 'CANCELLED') {
        $set.cancelledAt = new Date();
      }
    }

    if (updateData.assignedAgentId !== undefined) {
      if (updateData.assignedAgentId === null || updateData.assignedAgentId === '') {
        $set.assignedAgentId = null;
      } else {
        if (!Types.ObjectId.isValid(updateData.assignedAgentId)) {
          throw new Error('Invalid assignedAgentId format');
        }
        const agent = await Agent.findOne({
          _id: new Types.ObjectId(updateData.assignedAgentId),
          tenantId: tenantObjectId,
        });
        if (!agent) {
          throw new Error('Assigned agent does not exist or does not belong to this tenant');
        }
        $set.assignedAgentId = agent._id;
      }
    }

    const updated = await FollowUp.findOneAndUpdate(
      { _id: new Types.ObjectId(followUpId), tenantId: tenantObjectId },
      { $set },
      { new: true }
    )
      .populate('contactId', 'name phone email avatar')
      .populate('assignedAgentId', 'name displayName email role')
      .lean();

    if (updated) {
      inboxEventsService.emitToTenant(tenantObjectId, 'followup.updated', updated);
    }

    return updated as unknown as IFollowUp | null;
  }

  /**
   * Marks follow-up task as COMPLETED.
   * If linked to a response, marks response status as HANDLED.
   */
  public async completeFollowUp(
    tenantId: Types.ObjectId | string,
    followUpId: Types.ObjectId | string,
    completedByUserId?: Types.ObjectId | string,
    notes?: string
  ): Promise<IFollowUp | null> {
    const tenantObjectId = typeof tenantId === 'string' ? new Types.ObjectId(tenantId) : tenantId;

    if (!Types.ObjectId.isValid(followUpId)) {
      return null;
    }

    const existing = await FollowUp.findOne({
      _id: new Types.ObjectId(followUpId),
      tenantId: tenantObjectId,
    });
    if (!existing) {
      return null;
    }

    // Terminal State Rule: CANCELLED tasks cannot be completed
    if (existing.status === 'CANCELLED') {
      throw new Error('Cannot complete a cancelled follow-up');
    }

    // Idempotent completion if already COMPLETED
    if (existing.status === 'COMPLETED') {
      const populated = await FollowUp.findById(existing._id)
        .populate('contactId', 'name phone email avatar')
        .populate('assignedAgentId', 'name displayName email role')
        .lean();
      return (populated || existing) as unknown as IFollowUp;
    }

    const completedBy =
      completedByUserId && Types.ObjectId.isValid(completedByUserId)
        ? new Types.ObjectId(completedByUserId)
        : null;

    const followUp = await FollowUp.findOneAndUpdate(
      { _id: new Types.ObjectId(followUpId), tenantId: tenantObjectId },
      {
        $set: {
          status: 'COMPLETED',
          completedAt: new Date(),
          completedBy,
          completionNotes: notes?.trim() || '',
        },
      },
      { new: true }
    )
      .populate('contactId', 'name phone email avatar')
      .populate('assignedAgentId', 'name displayName email role')
      .lean();

    if (followUp) {
      if (followUp.responseId) {
        await Response.updateOne(
          { _id: followUp.responseId, tenantId: tenantObjectId },
          { $set: { status: 'HANDLED' } }
        );
        inboxEventsService.emitToTenant(tenantObjectId, 'response.updated', {
          responseId: String(followUp.responseId),
          status: 'HANDLED',
        });
      }

      inboxEventsService.emitToTenant(tenantObjectId, 'followup.updated', followUp);
    }

    return followUp as unknown as IFollowUp | null;
  }

  /**
   * Snoozes a follow-up until a specified future date/time.
   */
  public async snoozeFollowUp(
    tenantId: Types.ObjectId | string,
    followUpId: Types.ObjectId | string,
    snoozedUntil: Date | string
  ): Promise<IFollowUp | null> {
    const tenantObjectId = typeof tenantId === 'string' ? new Types.ObjectId(tenantId) : tenantId;

    if (!Types.ObjectId.isValid(followUpId)) {
      return null;
    }

    const existing = await FollowUp.findOne({
      _id: new Types.ObjectId(followUpId),
      tenantId: tenantObjectId,
    });
    if (!existing) {
      return null;
    }

    // Terminal State Rule: COMPLETED and CANCELLED follow-ups cannot be snoozed
    if (existing.status === 'COMPLETED' || existing.status === 'CANCELLED') {
      throw new Error(`Cannot snooze follow-up in terminal state "${existing.status}"`);
    }

    const snoozeDate = new Date(snoozedUntil);
    if (isNaN(snoozeDate.getTime()) || snoozeDate.getTime() <= Date.now()) {
      throw new Error('snoozedUntil must be a valid timestamp in the future');
    }

    const updated = await FollowUp.findOneAndUpdate(
      { _id: new Types.ObjectId(followUpId), tenantId: tenantObjectId },
      {
        $set: {
          status: 'SNOOZED',
          snoozedUntil: snoozeDate,
          dueAt: snoozeDate,
        },
        $inc: { snoozeCount: 1 },
      },
      { new: true }
    )
      .populate('contactId', 'name phone email avatar')
      .populate('assignedAgentId', 'name displayName email role')
      .lean();

    if (updated) {
      inboxEventsService.emitToTenant(tenantObjectId, 'followup.updated', updated);
    }

    return updated as unknown as IFollowUp | null;
  }

  /**
   * Cancels a follow-up task with reason.
   */
  public async cancelFollowUp(
    tenantId: Types.ObjectId | string,
    followUpId: Types.ObjectId | string,
    reason?: string
  ): Promise<IFollowUp | null> {
    const tenantObjectId = typeof tenantId === 'string' ? new Types.ObjectId(tenantId) : tenantId;

    if (!Types.ObjectId.isValid(followUpId)) {
      return null;
    }

    const existing = await FollowUp.findOne({
      _id: new Types.ObjectId(followUpId),
      tenantId: tenantObjectId,
    });
    if (!existing) {
      return null;
    }

    // Terminal State Rule: COMPLETED tasks cannot be cancelled
    if (existing.status === 'COMPLETED') {
      throw new Error('Cannot cancel an already completed follow-up');
    }

    // Idempotent cancellation if already CANCELLED
    if (existing.status === 'CANCELLED') {
      const populated = await FollowUp.findById(existing._id)
        .populate('contactId', 'name phone email avatar')
        .populate('assignedAgentId', 'name displayName email role')
        .lean();
      return (populated || existing) as unknown as IFollowUp;
    }

    const updated = await FollowUp.findOneAndUpdate(
      { _id: new Types.ObjectId(followUpId), tenantId: tenantObjectId },
      {
        $set: {
          status: 'CANCELLED',
          cancelledAt: new Date(),
          cancelledReason: reason?.trim() || '',
        },
      },
      { new: true }
    )
      .populate('contactId', 'name phone email avatar')
      .populate('assignedAgentId', 'name displayName email role')
      .lean();

    if (updated) {
      inboxEventsService.emitToTenant(tenantObjectId, 'followup.updated', updated);
    }

    return updated as unknown as IFollowUp | null;
  }

  /**
   * Deletes a follow-up task and unlinks from any response.
   */
  public async deleteFollowUp(
    tenantId: Types.ObjectId | string,
    followUpId: Types.ObjectId | string
  ): Promise<boolean> {
    const tenantObjectId = typeof tenantId === 'string' ? new Types.ObjectId(tenantId) : tenantId;

    if (!Types.ObjectId.isValid(followUpId)) {
      return false;
    }

    const followUp = await FollowUp.findOneAndDelete({
      _id: new Types.ObjectId(followUpId),
      tenantId: tenantObjectId,
    });

    if (!followUp) {
      return false;
    }

    if (followUp.responseId) {
      await Response.updateOne(
        { _id: followUp.responseId, tenantId: tenantObjectId },
        { $unset: { followUpId: 1 } }
      );
    }

    inboxEventsService.emitToTenant(tenantObjectId, 'followup.deleted', {
      followUpId: String(followUp._id),
    });

    return true;
  }

  /**
   * Returns comprehensive counts and status distribution for tenant follow-ups.
   */
  public async getFollowUpStats(tenantId: Types.ObjectId | string): Promise<FollowUpStats> {
    const tenantObjectId = typeof tenantId === 'string' ? new Types.ObjectId(tenantId) : tenantId;
    const now = new Date();

    const startOfToday = new Date(now);
    startOfToday.setHours(0, 0, 0, 0);

    const endOfToday = new Date(now);
    endOfToday.setHours(23, 59, 59, 999);

    const [statusAgg, overdueCount, dueTodayCount, urgentOrHighCount, total] = await Promise.all([
      FollowUp.aggregate([
        { $match: { tenantId: tenantObjectId } },
        { $group: { _id: '$status', count: { $sum: 1 } } },
      ]),
      FollowUp.countDocuments({
        tenantId: tenantObjectId,
        status: { $in: ['PENDING', 'IN_PROGRESS'] },
        dueAt: { $lt: now },
      }),
      FollowUp.countDocuments({
        tenantId: tenantObjectId,
        status: { $in: ['PENDING', 'IN_PROGRESS'] },
        dueAt: { $gte: startOfToday, $lte: endOfToday },
      }),
      FollowUp.countDocuments({
        tenantId: tenantObjectId,
        status: { $in: ['PENDING', 'IN_PROGRESS'] },
        priority: { $in: ['HIGH', 'URGENT'] },
      }),
      FollowUp.countDocuments({ tenantId: tenantObjectId }),
    ]);

    const statusCounts: Record<string, number> = {};
    statusAgg.forEach((item) => {
      statusCounts[item._id] = item.count;
    });

    return {
      total,
      pending: statusCounts['PENDING'] || 0,
      inProgress: statusCounts['IN_PROGRESS'] || 0,
      overdue: overdueCount,
      dueToday: dueTodayCount,
      completed: statusCounts['COMPLETED'] || 0,
      snoozed: statusCounts['SNOOZED'] || 0,
      cancelled: statusCounts['CANCELLED'] || 0,
      urgentOrHighCount,
    };
  }
}

export const followUpService = new FollowUpService();
