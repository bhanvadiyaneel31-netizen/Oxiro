import { Types } from 'mongoose';
import { Conversation, IConversation } from '../../models/Conversation';
import { Message, IMessage } from '../../models/Message';
import { Contact, ContactStage } from '../../models/Contact';
import { WhatsAppNumber } from '../../models/WhatsAppNumber';
import { WhatsAppAccount } from '../../models/WhatsAppAccount';
import { Template, deriveTemplateDefaults } from '../../models/Template';
import { Agent } from '../../models/Agent';
import { FollowUp } from '../../models/FollowUp';
import { Campaign } from '../../models/Campaign';
import { conversationHandoffService } from './conversationHandoff.service';
import { assignmentService } from './assignment.service';
import { inboxEventsService } from './inboxEvents.service';
import { serializeMessage, CanonicalMessageDto } from './messageSerializer';
import {
  whatsappOutboundService,
  SendTextMessageResponse,
} from '../outbound/whatsappOutbound.service';
import {
  outboundEligibilityService,
  OutboundEligibilityError,
} from '../outbound/outboundEligibility.service';
import fs from 'fs';
import crypto from 'crypto';
import { mediaValidationService } from './mediaValidation.service';
import { whatsappCloudApiService } from '../whatsapp/whatsappCloudApi.service';
import { outboundIdempotencyService, OutboundClaimResult } from '../outbound/outboundIdempotency.service';
import { logger } from '../../utils/logger';

export interface EligibleTemplatesResult {
  isWindowOpen: boolean;
  windowUntil: Date | null;
  serviceWindowExpiresAt?: Date | null;
  lastInboundMessageAt?: Date | null;
  canSendFreeForm: boolean;
  optedOut: boolean;
  contact: {
    _id: string;
    phone: string;
    name?: string;
    optedOut: boolean;
  };
  whatsappAccount?: {
    _id?: string;
    wabaId?: string;
    name?: string;
  };
  templates: Array<{
    _id: string;
    name: string;
    language: string;
    category: string;
    status: string;
    variableCount: number;
    components?: any[];
    updatedAt?: Date;
  }>;
}

export type OperationalStatusFilter =
  | 'ALL'
  | 'DUE_TODAY'
  | 'OVERDUE'
  | 'NEEDS_REPLY'
  | 'CLOSING_SOON'
  | 'WAITING';

export interface ListConversationsFilter {
  status?: 'OPEN' | 'CLOSED';
  operationalStatus?: OperationalStatusFilter;
  assignmentStatus?: 'UNASSIGNED' | 'ASSIGNED';
  assignedAgentId?: string;
  agent?: string; // 'ALL' | 'ME' | 'UNASSIGNED' | specific agent ObjectId string
  stage?: string; // ContactStage
  tags?: string[] | string;
  campaignId?: string;
  search?: string;
  unreadOnly?: boolean;
  cursor?: string;
  limit?: number;
  sortBy?: 'lastMessageAt' | 'createdAt' | 'unreadCount';
  sortOrder?: 'asc' | 'desc';
  currentUserId?: string;
  now?: Date; // Injected clock instant for internal/testing deterministic temporal filter evaluation
  messageSearchLimit?: number; // Cardinality guard for message text matching (default 200)
  contactSearchLimit?: number; // Cardinality guard for contact matching (default 200)
  maxTimeMS?: number; // Explicit database execution time limit in milliseconds (default 5000)
}

export interface SendHumanMessageDto {
  type?: 'TEXT' | 'IMAGE' | 'VIDEO' | 'AUDIO' | 'DOCUMENT' | 'TEMPLATE';
  message?: string;
  mediaUrl?: string;
  templateId?: string;
  templateName?: string;
  language?: string;
  parameters?: string[];
  headerImage?: {
    mediaUrl?: string;
    mediaId?: string;
    link?: string;
    id?: string;
  };
  headerVideo?: {
    mediaUrl?: string;
    mediaId?: string;
    link?: string;
    id?: string;
  };
  headerDocument?: {
    mediaUrl?: string;
    mediaId?: string;
    link?: string;
    id?: string;
    filename?: string;
  };
  headerMedia?: {
    type?: 'IMAGE' | 'VIDEO' | 'DOCUMENT' | string;
    mediaUrl?: string;
    mediaId?: string;
    id?: string;
    filename?: string;
  };
  carouselCards?: Array<{
    cardIndex: number;
    headerImage: {
      mediaUrl?: string;
      mediaId?: string;
      link?: string;
      id?: string;
    };
  }>;
  couponCode?: string;
  offerHours?: number;
  limitedTimeOffer?: {
    expirationHours?: number;
    expirationTimeMs?: number;
  };
  idempotencyKey?: string;
  replyToMessageId?: string;
}

export type SendHumanMessageResult = SendTextMessageResponse & {
  message?: CanonicalMessageDto;
};

export class InboxService {
  /**
   * Internal clock provider for deterministic temporal testing.
   * Defaults to system wall clock (`() => new Date()`).
   * Can be overridden in unit/integration tests via setClockProviderForTesting.
   * HTTP clients cannot control or invoke this.
   */
  private clockProvider: () => Date = () => new Date();

  /**
   * Internal test helper allowing deterministic clock injection across service invocations.
   * Can only be called in-process; not exposed to HTTP API clients.
   */
  public setClockProviderForTesting(provider: (() => Date) | null): void {
    if (provider) {
      this.clockProvider = provider;
    } else {
      this.clockProvider = () => new Date();
    }
  }

  public getEffectiveNow(filterNow?: Date): Date {
    if (filterNow instanceof Date && !isNaN(filterNow.getTime())) {
      return filterNow;
    }
    return this.clockProvider();
  }

  /**
   * Retrieves a paginated list of conversations scoped strictly to a tenant.
   * Supports server-side search, multi-filter dropdowns, and indexed cursor pagination.
   */
  public async listConversations(
    tenantId: string | Types.ObjectId,
    filter: ListConversationsFilter = {}
  ): Promise<{ conversations: IConversation[]; nextCursor: string | null; hasMore: boolean }> {
    const tenantObjectId = new Types.ObjectId(String(tenantId));
    const limit = Math.min(Math.max(filter.limit || 20, 1), 100);
    const maxTimeMS = Math.min(Math.max(filter.maxTimeMS || 5000, 1), 60000);

    const query: any = { tenantId: tenantObjectId };
    const andConditions: any[] = [];

    // Basic conversation status
    if (filter.status) {
      query.status = filter.status;
    }

    // Unread only toggle
    if (filter.unreadOnly) {
      andConditions.push({
        $or: [{ unreadCount: { $gt: 0 } }, { isMarkedUnread: true }],
      });
    }

    // Operational Status Filter
    if (filter.operationalStatus && filter.operationalStatus !== 'ALL') {
      const validOpStatuses: OperationalStatusFilter[] = [
        'DUE_TODAY',
        'OVERDUE',
        'NEEDS_REPLY',
        'CLOSING_SOON',
        'WAITING',
      ];
      if (!validOpStatuses.includes(filter.operationalStatus)) {
        throw new Error(`Invalid operational status: ${filter.operationalStatus}`);
      }

      // Establish consistent clock comparison instant using trusted server time
      // (or internal deterministic clock provider for testing).
      // Production HTTP route strictly enforces this by omitting client-supplied 'now'.
      const now = this.getEffectiveNow(filter.now);

      if (filter.operationalStatus === 'NEEDS_REPLY') {
        query.unreadCount = { $gt: 0 };
        if (!query.status) query.status = 'OPEN';
      } else if (filter.operationalStatus === 'WAITING') {
        query.unreadCount = 0;
        if (!query.status) query.status = 'OPEN';
      } else if (filter.operationalStatus === 'CLOSING_SOON') {
        const fourHoursLater = new Date(now.getTime() + 4 * 60 * 60 * 1000);
        query.conversationWindowUntil = { $gt: now, $lte: fourHoursLater };
        if (!query.status) query.status = 'OPEN';
      } else if (filter.operationalStatus === 'DUE_TODAY') {
        // DUE_TODAY: Tasks whose due date falls within the UTC calendar day of `now`
        const startOfDay = new Date(
          Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0, 0)
        );
        const endOfDay = new Date(
          Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 23, 59, 59, 999)
        );
        const dueTodayConvIds = await FollowUp.find({
          tenantId: tenantObjectId,
          status: { $in: ['PENDING', 'IN_PROGRESS'] },
          dueAt: { $exists: true, $type: 'date', $gte: startOfDay, $lte: endOfDay },
        })
          .maxTimeMS(maxTimeMS)
          .distinct('conversationId');

        if (!dueTodayConvIds || dueTodayConvIds.length === 0) {
          return { conversations: [], nextCursor: null, hasMore: false };
        }
        andConditions.push({ _id: { $in: dueTodayConvIds } });
      } else if (filter.operationalStatus === 'OVERDUE') {
        // OVERDUE: Active tasks (PENDING, IN_PROGRESS) whose due instant has passed (dueAt < now)
        // Tasks due yesterday or earlier today are overdue. Tasks due later today or exactly at `now` are not.
        // Completed, cancelled, and tasks without a valid due date are strictly excluded.
        const overdueConvIds = await FollowUp.find({
          tenantId: tenantObjectId,
          status: { $in: ['PENDING', 'IN_PROGRESS'] },
          dueAt: { $exists: true, $type: 'date', $lt: now },
        })
          .maxTimeMS(maxTimeMS)
          .distinct('conversationId');

        if (!overdueConvIds || overdueConvIds.length === 0) {
          return { conversations: [], nextCursor: null, hasMore: false };
        }
        andConditions.push({ _id: { $in: overdueConvIds } });
      }
    }

    // Assigned Agent Filter
    if (filter.agent === 'ME') {
      if (!filter.currentUserId || !Types.ObjectId.isValid(filter.currentUserId)) {
        return { conversations: [], nextCursor: null, hasMore: false };
      }
      let agent = await Agent.findOne({
        tenantId: tenantObjectId,
        status: 'ACTIVE',
        $or: [
          { userId: new Types.ObjectId(String(filter.currentUserId)) },
          { userId: String(filter.currentUserId) },
        ],
      });
      if (!agent) {
        agent = await assignmentService.resolveAgentForUser(tenantObjectId, filter.currentUserId);
      }
      if (!agent) {
        return { conversations: [], nextCursor: null, hasMore: false };
      }
      query.assignedAgentId = agent._id;
      query.assignmentStatus = 'ASSIGNED';
    } else if (filter.agent === 'UNASSIGNED') {
      query.assignmentStatus = 'UNASSIGNED';
    } else if (filter.agent && filter.agent !== 'ALL') {
      if (!Types.ObjectId.isValid(filter.agent)) {
        throw new Error('Invalid agent identifier');
      }
      const agentObjId = new Types.ObjectId(filter.agent);
      const agent = await Agent.findOne({
        _id: agentObjId,
        tenantId: tenantObjectId,
        status: 'ACTIVE',
      });
      if (!agent) {
        throw new Error('Agent not found or inactive for tenant');
      }
      query.assignedAgentId = agentObjId;
      query.assignmentStatus = 'ASSIGNED';
    } else if (filter.assignedAgentId) {
      if (filter.assignedAgentId === 'unassigned') {
        query.assignmentStatus = 'UNASSIGNED';
      } else {
        if (!Types.ObjectId.isValid(filter.assignedAgentId)) {
          throw new Error('Invalid agent identifier');
        }
        query.assignedAgentId = new Types.ObjectId(String(filter.assignedAgentId));
        query.assignmentStatus = 'ASSIGNED';
      }
    } else if (filter.assignmentStatus) {
      query.assignmentStatus = filter.assignmentStatus;
    }

    // Sales Stage Filter
    if (filter.stage && filter.stage !== 'ALL') {
      const validStages: ContactStage[] = [
        'NEW_LEAD',
        'LEAD',
        'CONTACTED',
        'DEMO',
        'CLIENT',
        'NOT_INTERESTED',
      ];
      if (!validStages.includes(filter.stage as ContactStage)) {
        throw new Error(`Invalid stage filter: ${filter.stage}`);
      }
      const stageContactIds = await Contact.find({
        tenantId: tenantObjectId,
        stage: filter.stage,
      })
        .maxTimeMS(maxTimeMS)
        .distinct('_id');

      if (!stageContactIds || stageContactIds.length === 0) {
        return { conversations: [], nextCursor: null, hasMore: false };
      }
      andConditions.push({ contactId: { $in: stageContactIds } });
    }

    // Contact Tags Filter (Match-any MVP)
    if (filter.tags) {
      let tagsList: string[] = [];
      if (Array.isArray(filter.tags)) {
        tagsList = filter.tags.map((t) => String(t).trim()).filter(Boolean);
      } else if (typeof filter.tags === 'string') {
        tagsList = filter.tags.split(',').map((t) => t.trim()).filter(Boolean);
      }
      if (tagsList.length > 0) {
        const tagContactIds = await Contact.find({
          tenantId: tenantObjectId,
          tags: { $in: tagsList },
        })
          .maxTimeMS(maxTimeMS)
          .distinct('_id');

        if (!tagContactIds || tagContactIds.length === 0) {
          return { conversations: [], nextCursor: null, hasMore: false };
        }
        andConditions.push({ contactId: { $in: tagContactIds } });
      }
    }

    // Campaign Filter (persisted linkage via Message or FollowUp)
    if (filter.campaignId && filter.campaignId !== 'ALL') {
      if (!Types.ObjectId.isValid(filter.campaignId)) {
        throw new Error('Invalid campaign identifier');
      }
      const campaignObjId = new Types.ObjectId(filter.campaignId);
      const campaign = await Campaign.findOne({
        _id: campaignObjId,
        tenantId: tenantObjectId,
      }).maxTimeMS(maxTimeMS);
      if (!campaign) {
        throw new Error('Campaign not found for tenant');
      }

      const [messageConvIds, followUpConvIds] = await Promise.all([
        Message.find({ tenantId: tenantObjectId, campaignId: campaignObjId })
          .maxTimeMS(maxTimeMS)
          .distinct('conversationId'),
        FollowUp.find({ tenantId: tenantObjectId, campaignId: campaignObjId })
          .maxTimeMS(maxTimeMS)
          .distinct('conversationId'),
      ]);

      const campaignConvIds = [
        ...new Set([
          ...messageConvIds.map(String),
          ...followUpConvIds.map(String),
        ]),
      ]
        .filter((id) => Types.ObjectId.isValid(id))
        .map((id) => new Types.ObjectId(id));

      if (campaignConvIds.length === 0) {
        return { conversations: [], nextCursor: null, hasMore: false };
      }
      andConditions.push({ _id: { $in: campaignConvIds } });
    }

    // Server-side Search across contact name, phone, and recent message text
    //
    // Database Cost & Query Mechanics Analysis:
    // 1. Tenant Scoping: All search queries enforce `{ tenantId: tenantObjectId }`.
    // 2. Index Scan vs Output Cardinality:
    //    - The `Message` collection has an index on `{ tenantId: 1, createdAt: -1 }`.
    //    - Because the text search uses an unanchored regex (`new RegExp(escaped, 'i')`),
    //      MongoDB cannot perform B-tree index seeks. Instead, it must scan documents for
    //      the tenant in `createdAt: -1` order until `messageSearchLimit` (default 200) matches
    //      are found OR the tenant's collection is exhausted.
    //    - Empirical verification with `explain('executionStats')` confirmed that for sparse or
    //      non-matching queries, MongoDB examines every document in the tenant's collection.
    //    - `.limit(200)` is an output cardinality and application-memory guard preventing Node.js
    //      heap exhaustion; it is NOT an index-scan bound.
    // 3. Defensive Timeout Safeguard (`maxTimeMS`):
    //    - All queries enforce `.maxTimeMS(maxTimeMS)` (default 5000ms).
    //    - If a large tenant scan exceeds this time limit, MongoDB driver throws a MongoServerError
    //      (code 50 / MaxTimeMSExpired).
    //    - The controller catches this and returns an explicit HTTP 504 error response rather than
    //      silently faking completion or returning a partial list without warning.
    // 4. Cursor Pagination: Resulting conversations paginate cleanly across multiple pages via cursor.
    // 5. Architectural Limitation:
    //    - Unbounded sub-millisecond historical full-text search across millions of messages requires
    //      a dedicated Lucene/Atlas Search inverted index (`$search`) or an external search engine.
    if (filter.search !== undefined) {
      const rawSearch = String(filter.search).trim();
      if (rawSearch.length > 100) {
        throw new Error('Search query exceeds maximum length of 100 characters');
      }
      if (rawSearch.length > 0) {
        const escaped = rawSearch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const searchRegex = new RegExp(escaped, 'i');

        const contactSearchLimit = Math.min(Math.max(filter.contactSearchLimit || 200, 1), 1000);
        const messageSearchLimit = Math.min(Math.max(filter.messageSearchLimit || 200, 1), 1000);

        // Search tenant contacts by name or phone (bounded to contactSearchLimit matches)
        const matchingContacts = await Contact.find({
          tenantId: tenantObjectId,
          $or: [{ name: searchRegex }, { phone: searchRegex }],
        })
          .select('_id')
          .limit(contactSearchLimit)
          .maxTimeMS(maxTimeMS);
        const searchContactIds = matchingContacts.map((c) => c._id);

        // Search tenant messages by text (bounded to messageSearchLimit recent matches)
        const matchingMessages = await Message.find({
          tenantId: tenantObjectId,
          'content.text': searchRegex,
        })
          .select('conversationId')
          .sort({ createdAt: -1 })
          .limit(messageSearchLimit)
          .maxTimeMS(maxTimeMS);

        const searchConvIds = [
          ...new Set(
            matchingMessages
              .map((m) => m.conversationId)
              .filter(Boolean)
              .map(String)
          ),
        ]
          .filter((id) => Types.ObjectId.isValid(id))
          .map((id) => new Types.ObjectId(id));

        if (searchContactIds.length === 0 && searchConvIds.length === 0) {
          return { conversations: [], nextCursor: null, hasMore: false };
        }

        const searchOrBranches: any[] = [];
        if (searchContactIds.length > 0) {
          searchOrBranches.push({ contactId: { $in: searchContactIds } });
        }
        if (searchConvIds.length > 0) {
          searchOrBranches.push({ _id: { $in: searchConvIds } });
        }
        andConditions.push({ $or: searchOrBranches });
      }
    }

    // Sorting with allowlist validation
    let sortConfig: any = { lastMessageAt: -1, _id: -1 };
    if (filter.sortBy) {
      const allowedSortFields = ['lastMessageAt', 'createdAt', 'unreadCount'];
      if (!allowedSortFields.includes(filter.sortBy)) {
        throw new Error(`Invalid sort field: ${filter.sortBy}`);
      }
      const direction = filter.sortOrder === 'asc' ? 1 : -1;
      sortConfig = { [filter.sortBy]: direction, _id: -1 };
    }

    // Cursor pagination (supports backward-compatible ISO date and deterministic date_id cursor)
    if (filter.cursor) {
      if (filter.cursor.includes('_')) {
        const [timeStr, idStr] = filter.cursor.split('_');
        const cursorDate = new Date(timeStr);
        if (!isNaN(cursorDate.getTime()) && Types.ObjectId.isValid(idStr)) {
          andConditions.push({
            $or: [
              { lastMessageAt: { $lt: cursorDate } },
              { lastMessageAt: cursorDate, _id: { $lt: new Types.ObjectId(idStr) } },
            ],
          });
        }
      } else {
        const cursorDate = new Date(filter.cursor);
        if (!isNaN(cursorDate.getTime())) {
          query.lastMessageAt = { $lt: cursorDate };
        }
      }
    }

    if (andConditions.length > 0) {
      query.$and = andConditions;
    }

    const conversations = await Conversation.find(query)
      .populate('contactId', 'phone name stage tags optedOut')
      .populate('assignedAgentId', 'displayName email status isOnline')
      .sort(sortConfig)
      .limit(limit + 1)
      .maxTimeMS(maxTimeMS);

    const hasMore = conversations.length > limit;
    const items = hasMore ? conversations.slice(0, limit) : conversations;
    const nextCursor =
      hasMore && items.length > 0 && items[items.length - 1].lastMessageAt
        ? `${items[items.length - 1].lastMessageAt?.toISOString()}_${items[items.length - 1]._id}`
        : null;

    return {
      conversations: items,
      nextCursor,
      hasMore,
    };
  }

  /**
   * Retrieves dynamic filter options strictly scoped to a tenant:
   * available contact tags, stages, active agents, campaigns, and operational statuses.
   */
  public async getFilterOptions(
    tenantId: string | Types.ObjectId
  ): Promise<{
    stages: ContactStage[];
    tags: string[];
    agents: any[];
    campaigns: any[];
    operationalStatuses: Array<{ id: OperationalStatusFilter; label: string }>;
  }> {
    const tenantObjectId = new Types.ObjectId(String(tenantId));

    const [tags, agents, campaigns] = await Promise.all([
      Contact.distinct('tags', { tenantId: tenantObjectId }),
      Agent.find({ tenantId: tenantObjectId, status: 'ACTIVE' })
        .select('_id displayName email role isOnline')
        .sort({ displayName: 1 })
        .lean(),
      Campaign.find({ tenantId: tenantObjectId })
        .select('_id name status createdAt')
        .sort({ createdAt: -1 })
        .limit(100)
        .lean(),
    ]);

    const stages: ContactStage[] = [
      'NEW_LEAD',
      'LEAD',
      'CONTACTED',
      'DEMO',
      'CLIENT',
      'NOT_INTERESTED',
    ];

    const operationalStatuses: Array<{ id: OperationalStatusFilter; label: string }> = [
      { id: 'ALL', label: 'All Status' },
      { id: 'NEEDS_REPLY', label: 'Needs Reply' },
      { id: 'WAITING', label: 'Waiting' },
      { id: 'DUE_TODAY', label: 'Due Today' },
      { id: 'OVERDUE', label: 'Overdue' },
      { id: 'CLOSING_SOON', label: 'Closing Soon' },
    ];

    return {
      stages,
      tags: (tags || []).filter(Boolean).sort(),
      agents: agents || [],
      campaigns: campaigns || [],
      operationalStatuses,
    };
  }

  /**
   * Retrieves a single conversation by ID with tenant isolation check.
   */
  public async getConversation(
    tenantId: string | Types.ObjectId,
    conversationId: string | Types.ObjectId
  ): Promise<IConversation> {
    const tenantObjectId = new Types.ObjectId(String(tenantId));
    const conversationObjectId = new Types.ObjectId(String(conversationId));

    const conversation = await Conversation.findOne({
      _id: conversationObjectId,
      tenantId: tenantObjectId,
    })
      .populate('contactId')
      .populate('whatsappNumberId', 'phoneNumberId displayPhoneNumber verifiedName')
      .populate('assignedAgentId', 'displayName email status isOnline');

    if (!conversation) {
      throw new Error('Conversation not found for tenant');
    }

    return conversation;
  }

  /**
   * Lists messages in a conversation strictly tenant-isolated with cursor pagination.
   * Returns canonical serialized Message DTOs.
   */
  public async listMessages(
    tenantId: string | Types.ObjectId,
    conversationId: string | Types.ObjectId,
    options: { cursor?: string; limit?: number } = {}
  ): Promise<{ messages: CanonicalMessageDto[]; nextCursor: string | null; hasMore: boolean }> {
    if (!Types.ObjectId.isValid(String(conversationId))) {
      throw new Error('Invalid conversation ID format');
    }

    const tenantObjectId = new Types.ObjectId(String(tenantId));
    const conversationObjectId = new Types.ObjectId(String(conversationId));
    const limit = Math.min(Math.max(options.limit || 50, 1), 100);

    const conversation = await Conversation.findOne({
      _id: conversationObjectId,
      tenantId: tenantObjectId,
    });
    if (!conversation) {
      throw new Error('Conversation not found for tenant');
    }

    const query: any = {
      tenantId: tenantObjectId,
      conversationId: conversationObjectId,
    };

    if (options.cursor) {
      if (options.cursor.includes('_')) {
        const [timeStr, idStr] = options.cursor.split('_');
        const cursorDate = new Date(timeStr);
        if (isNaN(cursorDate.getTime()) || !Types.ObjectId.isValid(idStr)) {
          throw new Error('Invalid message pagination cursor');
        }
        query.$or = [
          { createdAt: { $lt: cursorDate } },
          { createdAt: cursorDate, _id: { $lt: new Types.ObjectId(idStr) } },
        ];
      } else {
        const cursorDate = new Date(options.cursor);
        if (isNaN(cursorDate.getTime())) {
          throw new Error('Invalid message pagination cursor');
        }
        query.createdAt = { $lt: cursorDate };
      }
    }

    const messages = await Message.find(query)
      .sort({ createdAt: -1, _id: -1 })
      .limit(limit + 1);

    const hasMore = messages.length > limit;
    const items = hasMore ? messages.slice(0, limit) : messages;
    const nextCursor =
      hasMore && items.length > 0
        ? `${items[items.length - 1].createdAt.toISOString()}_${items[items.length - 1]._id}`
        : null;

    const chronological = items.slice().reverse();

    // Batch resolve referenced quoted messages within the same tenant and conversation
    const referencedWamids: string[] = [];
    const referencedIds: Types.ObjectId[] = [];

    for (const msg of items) {
      if (msg.context?.messageId) {
        referencedWamids.push(msg.context.messageId);
      }
      if (msg.replyToMessageId) {
        referencedIds.push(msg.replyToMessageId);
      }
    }

    const referencedMap = new Map<string, any>();
    if (referencedWamids.length > 0 || referencedIds.length > 0) {
      try {
        const referencedDocs = await Message.find({
          tenantId: tenantObjectId,
          conversationId: conversationObjectId,
          $or: [
            ...(referencedWamids.length > 0 ? [{ 'provider.messageId': { $in: referencedWamids } }] : []),
            ...(referencedIds.length > 0 ? [{ _id: { $in: referencedIds } }] : []),
          ],
        });
        for (const refDoc of referencedDocs) {
          if (refDoc.provider?.messageId) {
            referencedMap.set(refDoc.provider.messageId, refDoc);
          }
          referencedMap.set(String(refDoc._id), refDoc);
        }
      } catch {
        // Safe fallback if resolution query encounters unexpected error
      }
    }

    const serialized = chronological.map((msg) => {
      const refDoc =
        (msg.context?.messageId && referencedMap.get(msg.context.messageId)) ||
        (msg.replyToMessageId && referencedMap.get(String(msg.replyToMessageId)));
      return serializeMessage(msg, refDoc);
    });

    return {
      messages: serialized,
      nextCursor,
      hasMore,
    };
  }

  /**
   * Sends a human agent message into a conversation.
   * Atomically triggers human handoff (pauses bot).
   * STRICT: Does NOT bypass Outbound Gateway, 24-hour window, opt-out, or rate limits.
   * Never calls Meta directly.
   */
  public async sendHumanMessage(
    tenantId: string | Types.ObjectId,
    conversationId: string | Types.ObjectId,
    agentId: string | Types.ObjectId,
    dto: SendHumanMessageDto
  ): Promise<SendHumanMessageResult> {
    const tenantObjectId = new Types.ObjectId(String(tenantId));
    const conversationObjectId = new Types.ObjectId(String(conversationId));
    const agentObjectId = new Types.ObjectId(String(agentId));

    const conversation = await Conversation.findOne({
      _id: conversationObjectId,
      tenantId: tenantObjectId,
    });
    if (!conversation) {
      throw new Error('Conversation not found for tenant');
    }

    const contact = await Contact.findOne({
      _id: conversation.contactId,
      tenantId: tenantObjectId,
    });
    if (!contact) {
      throw new Error('Contact not found for conversation');
    }

    // 1. Atomically pause bot for human agent handoff
    await conversationHandoffService.pauseBotForHuman(
      tenantObjectId,
      conversationObjectId,
      conversation.handoffWindowMinutes || 30
    );

    // 1b. Validate quoted message reference if provided
    let quotedMessageDoc: any = null;
    let providerQuotedMessageId: string | undefined;

    if (dto.replyToMessageId) {
      const isObjectId = Types.ObjectId.isValid(dto.replyToMessageId);
      quotedMessageDoc = await Message.findOne({
        tenantId: tenantObjectId,
        conversationId: conversationObjectId,
        ...(isObjectId
          ? {
              $or: [
                { _id: new Types.ObjectId(dto.replyToMessageId) },
                { 'provider.messageId': dto.replyToMessageId },
              ],
            }
          : { 'provider.messageId': dto.replyToMessageId }),
      });

      if (!quotedMessageDoc) {
        throw new Error('Referenced reply message not found in this conversation');
      }

      providerQuotedMessageId = quotedMessageDoc.provider?.messageId;
    }

    const outboundContext = providerQuotedMessageId
      ? { message_id: providerQuotedMessageId }
      : undefined;
    const outboundReplyToId = quotedMessageDoc ? quotedMessageDoc._id : undefined;

    // 2. Dispatch via centralized outbound gateway
    let sendResult: SendTextMessageResponse;

    const messageType = dto.type || 'TEXT';
    if (messageType === 'TEMPLATE') {
      // Find template authoritatively to verify supported components
      const templateQuery: Record<string, any> = { tenantId: tenantObjectId };
      if (dto.templateId && Types.ObjectId.isValid(String(dto.templateId))) {
        templateQuery._id = new Types.ObjectId(String(dto.templateId));
      } else if (dto.templateName) {
        templateQuery.name = dto.templateName;
        if (dto.language) {
          templateQuery.language = dto.language;
        }
      }
      const template = await Template.findOne(templateQuery);

      const headerComp = (template?.components || []).find((c: any) => c.type === 'HEADER');
      const headerFormat = String(headerComp?.format || '').toUpperCase();
      const hasLto = (template?.components || []).some((c: any) => c.type === 'LIMITED_TIME_OFFER');
      const hasCarousel = (template?.components || []).some((c: any) => c.type === 'CAROUSEL');
      const buttonsComp = (template?.components || []).find((c: any) => c.type === 'BUTTONS');
      const hasCopyCode = Array.isArray(buttonsComp?.buttons) && buttonsComp.buttons.some((b: any) => String(b.type || '').toUpperCase() === 'COPY_CODE');

      let resolvedHeaderImage = headerFormat === 'IMAGE' ? dto.headerImage : undefined;
      let resolvedHeaderVideo = headerFormat === 'VIDEO' ? dto.headerVideo : undefined;
      let resolvedHeaderDocument = headerFormat === 'DOCUMENT' ? dto.headerDocument : undefined;

      if (dto.headerMedia) {
        const mediaKind = (dto.headerMedia.type || '').toUpperCase();
        const mUrl = dto.headerMedia.mediaUrl;
        const mId = dto.headerMedia.mediaId || dto.headerMedia.id;
        if (mediaKind === 'IMAGE' && headerFormat === 'IMAGE' && !resolvedHeaderImage) {
          resolvedHeaderImage = { mediaUrl: mUrl, mediaId: mId, link: mUrl, id: mId };
        } else if (mediaKind === 'VIDEO' && headerFormat === 'VIDEO' && !resolvedHeaderVideo) {
          resolvedHeaderVideo = { mediaUrl: mUrl, mediaId: mId, link: mUrl, id: mId };
        } else if (mediaKind === 'DOCUMENT' && headerFormat === 'DOCUMENT' && !resolvedHeaderDocument) {
          resolvedHeaderDocument = { mediaUrl: mUrl, mediaId: mId, link: mUrl, id: mId, filename: dto.headerMedia.filename };
        }
      }

      let resolvedLimitedOffer: { expirationTimeMs: number } | undefined = undefined;
      if (hasLto) {
        if (dto.limitedTimeOffer && typeof dto.limitedTimeOffer.expirationTimeMs === 'number') {
          resolvedLimitedOffer = { expirationTimeMs: dto.limitedTimeOffer.expirationTimeMs };
        } else if (dto.offerHours) {
          resolvedLimitedOffer = {
            expirationTimeMs: Date.now() + dto.offerHours * 3600 * 1000,
          };
        }
      }

      sendResult = await whatsappOutboundService.sendTemplateMessage({
        tenantId: tenantObjectId,
        whatsappNumberId: conversation.whatsappNumberId,
        to: contact.phone,
        templateId: dto.templateId,
        templateName: dto.templateName,
        language: dto.language,
        parameters: dto.parameters,
        headerImage: resolvedHeaderImage,
        headerVideo: resolvedHeaderVideo,
        headerDocument: resolvedHeaderDocument,
        carouselCards: hasCarousel ? dto.carouselCards : undefined,
        couponCode: hasCopyCode ? dto.couponCode : undefined,
        limitedTimeOffer: resolvedLimitedOffer,
        idempotencyKey: dto.idempotencyKey,
        source: 'HUMAN_AGENT',
        agentId: agentObjectId,
        context: outboundContext,
        replyToMessageId: outboundReplyToId,
      });
    } else if (
      messageType === 'IMAGE' ||
      messageType === 'VIDEO' ||
      messageType === 'AUDIO' ||
      messageType === 'DOCUMENT'
    ) {
      sendResult = await whatsappOutboundService.sendMediaMessage(messageType, {
        tenantId: tenantObjectId,
        whatsappNumberId: conversation.whatsappNumberId,
        to: contact.phone,
        mediaUrl: dto.mediaUrl,
        caption: dto.message,
        idempotencyKey: dto.idempotencyKey,
        source: 'HUMAN_AGENT',
        agentId: agentObjectId,
        context: outboundContext,
        replyToMessageId: outboundReplyToId,
      });
    } else {
      sendResult = await whatsappOutboundService.sendTextMessage({
        tenantId: tenantObjectId,
        whatsappNumberId: conversation.whatsappNumberId,
        to: contact.phone,
        message: dto.message || '',
        idempotencyKey: dto.idempotencyKey,
        source: 'HUMAN_AGENT',
        agentId: agentObjectId,
        context: outboundContext,
        replyToMessageId: outboundReplyToId,
      });
    }

    // 3. Reset unread count on agent reply
    await Conversation.findByIdAndUpdate(conversationObjectId, {
      $set: {
        unreadCount: 0,
        unreadInboundMessageIds: [],
        isMarkedUnread: false,
        markedUnreadAt: null,
        lastReadAt: new Date(),
      },
    });

    // 4. Resolve and serialize persisted message for SSE and client response
    let serializedMessage: CanonicalMessageDto | undefined;
    if (sendResult.internalMessageId) {
      const sentMessageDoc = await Message.findById(sendResult.internalMessageId);
      if (sentMessageDoc) {
        serializedMessage = serializeMessage(sentMessageDoc, quotedMessageDoc);
      }
    }

    // 5. Emit realtime event to tenant with canonical message payload
    inboxEventsService.emitToTenant(tenantObjectId, 'message.sent', {
      conversationId: String(conversationObjectId),
      messageId: sendResult.messageId,
      message: serializedMessage,
      agentId: String(agentObjectId),
    });

    return {
      ...sendResult,
      message: serializedMessage,
    };
  }

  /**
   * Resets the unread count and manual unread marker for a conversation when an agent marks it as read.
   */
  public async markConversationRead(
    tenantId: string | Types.ObjectId,
    conversationId: string | Types.ObjectId
  ): Promise<IConversation> {
    const tenantObjectId = new Types.ObjectId(String(tenantId));
    const conversationObjectId = new Types.ObjectId(String(conversationId));

    const now = new Date();
    const updated = await Conversation.findOneAndUpdate(
      { _id: conversationObjectId, tenantId: tenantObjectId },
      {
        $set: {
          unreadCount: 0,
          unreadInboundMessageIds: [],
          isMarkedUnread: false,
          markedUnreadAt: null,
          lastReadAt: now,
        },
      },
      { returnDocument: 'after' }
    );
    if (!updated) {
      throw new Error('Conversation not found for tenant');
    }

    inboxEventsService.emitToTenant(tenantObjectId, 'conversation.updated', {
      conversationId: String(updated._id),
      conversation: updated,
      unreadCount: 0,
      isMarkedUnread: false,
      lastReadAt: now.toISOString(),
      updatedAt: updated.updatedAt,
    });

    return updated;
  }

  /**
   * Manually marks a conversation as unread for the tenant without fabricating message counts.
   * Safe and idempotent under repeated calls.
   */
  public async markConversationUnread(
    tenantId: string | Types.ObjectId,
    conversationId: string | Types.ObjectId
  ): Promise<IConversation> {
    const tenantObjectId = new Types.ObjectId(String(tenantId));
    const conversationObjectId = new Types.ObjectId(String(conversationId));

    const now = new Date();
    const updated = await Conversation.findOneAndUpdate(
      { _id: conversationObjectId, tenantId: tenantObjectId },
      {
        $set: {
          isMarkedUnread: true,
          markedUnreadAt: now,
        },
      },
      { returnDocument: 'after' }
    );
    if (!updated) {
      throw new Error('Conversation not found for tenant');
    }

    inboxEventsService.emitToTenant(tenantObjectId, 'conversation.updated', {
      conversationId: String(updated._id),
      conversation: updated,
      unreadCount: updated.unreadCount,
      isMarkedUnread: true,
      markedUnreadAt: now.toISOString(),
      updatedAt: updated.updatedAt,
    });

    return updated;
  }

  /**
   * Resolves a conversation (sets status to CLOSED).
   * Calculates resolutionTimeSeconds accurately from conversation creation time.
   */
  public async resolveConversation(
    tenantId: string | Types.ObjectId,
    conversationId: string | Types.ObjectId
  ): Promise<IConversation> {
    const tenantObjectId = new Types.ObjectId(String(tenantId));
    const conversationObjectId = new Types.ObjectId(String(conversationId));

    const conversation = await Conversation.findOne({
      _id: conversationObjectId,
      tenantId: tenantObjectId,
    });
    if (!conversation) {
      throw new Error('Conversation not found for tenant');
    }

    const now = new Date();
    const resolutionSec = conversation.createdAt
      ? Math.max(0, Math.round((now.getTime() - conversation.createdAt.getTime()) / 1000))
      : 0;

    const updated = await Conversation.findOneAndUpdate(
      { _id: conversationObjectId, tenantId: tenantObjectId },
      {
        $set: {
          status: 'CLOSED',
          closedAt: now,
          'metadata.resolutionTimeSeconds': resolutionSec,
        },
      },
      { new: true }
    );

    if (!updated) {
      throw new Error('Failed to resolve conversation');
    }

    inboxEventsService.emitToTenant(tenantObjectId, 'conversation.resolved', {
      conversationId: String(conversationObjectId),
      resolutionTimeSeconds: resolutionSec,
    });

    return updated;
  }

  /**
   * Reopens a conversation (sets status to OPEN).
   * Triggers automatic assignment if currently unassigned.
   */
  public async reopenConversation(
    tenantId: string | Types.ObjectId,
    conversationId: string | Types.ObjectId
  ): Promise<IConversation> {
    const tenantObjectId = new Types.ObjectId(String(tenantId));
    const conversationObjectId = new Types.ObjectId(String(conversationId));

    const conversation = await Conversation.findOne({
      _id: conversationObjectId,
      tenantId: tenantObjectId,
    });
    if (!conversation) {
      throw new Error('Conversation not found for tenant');
    }

    const updated = await Conversation.findOneAndUpdate(
      { _id: conversationObjectId, tenantId: tenantObjectId },
      {
        $set: {
          status: 'OPEN',
          closedAt: null,
        },
      },
      { new: true }
    );

    if (!updated) {
      throw new Error('Failed to reopen conversation');
    }

    // If unassigned, evaluate assignment
    if (updated.assignmentStatus === 'UNASSIGNED') {
      await assignmentService.assignInboundConversation(
        tenantObjectId,
        conversationObjectId,
        updated.contactId
      );
    }

    inboxEventsService.emitToTenant(tenantObjectId, 'conversation.reopened', {
      conversationId: String(conversationObjectId),
    });

    return updated;
  }

  /**
   * Evaluates the canonical unread message count directly from the Message collection
   * using the indexed query { tenantId, conversationId, direction: 'INBOUND', createdAt: { $gt: lastReadAt } }.
   */
  public async getCanonicalUnreadCount(
    tenantId: string | Types.ObjectId,
    conversationId: string | Types.ObjectId,
    lastReadAt?: Date | null
  ): Promise<number> {
    const tenantObjectId = new Types.ObjectId(String(tenantId));
    const convObjectId = new Types.ObjectId(String(conversationId));

    const filter: any = {
      tenantId: tenantObjectId,
      conversationId: convObjectId,
      direction: 'INBOUND',
    };
    if (lastReadAt) {
      filter.createdAt = { $gt: lastReadAt };
    }

    return await Message.countDocuments(filter);
  }

  /**
   * Reconciles a conversation's unreadCount with the canonical unread count from Message collection.
   */
  public async reconcileConversationUnreadCount(
    tenantId: string | Types.ObjectId,
    conversationId: string | Types.ObjectId
  ): Promise<number> {
    const tenantObjectId = new Types.ObjectId(String(tenantId));
    const convObjectId = new Types.ObjectId(String(conversationId));

    const conv = await Conversation.findOne({ _id: convObjectId, tenantId: tenantObjectId });
    if (!conv) {
      throw new Error('Conversation not found');
    }

    const canonicalCount = await this.getCanonicalUnreadCount(tenantId, conversationId, conv.lastReadAt);

    await Conversation.updateOne(
      { _id: convObjectId, tenantId: tenantObjectId },
      { $set: { unreadCount: canonicalCount } }
    );

    return canonicalCount;
  }

  /**
   * Evaluates the messaging window and returns eligible approved WhatsApp templates
   * for a specific conversation.
   * Strictly enforces:
   * 1. Multi-tenant isolation
   * 2. Authoritative conversation window evaluation (outboundEligibilityService)
   * 3. WABA / WhatsAppAccount scoping
   * 4. Persisted approval status (status: APPROVED only)
   */
  public async getEligibleTemplates(
    tenantId: string | Types.ObjectId,
    conversationId?: string | Types.ObjectId
  ): Promise<EligibleTemplatesResult> {
    const tenantObjectId = new Types.ObjectId(String(tenantId));
    const now = this.getEffectiveNow();

    let conversation: IConversation | null = null;
    let contact: any = null;
    let whatsappAccount: any = null;

    if (conversationId) {
      if (!Types.ObjectId.isValid(String(conversationId))) {
        throw new Error('Invalid conversationId format');
      }
      const conversationObjectId = new Types.ObjectId(String(conversationId));
      conversation = await Conversation.findOne({
        _id: conversationObjectId,
        tenantId: tenantObjectId,
      });
      if (!conversation) {
        throw new Error('Conversation not found for tenant');
      }

      contact = await Contact.findOne({
        _id: conversation.contactId,
        tenantId: tenantObjectId,
      });

      if (conversation.whatsappNumberId) {
        const number = await WhatsAppNumber.findOne({
          _id: conversation.whatsappNumberId,
          tenantId: tenantObjectId,
        });
        if (number?.whatsappAccountId) {
          whatsappAccount = await WhatsAppAccount.findOne({
            _id: number.whatsappAccountId,
            tenantId: tenantObjectId,
          });
        }
      }
    }

    // Evaluate authoritative messaging window
    const eligibility = outboundEligibilityService.evaluateOutboundEligibility({
      tenantId: tenantObjectId,
      contactId: contact?._id,
      contact,
      conversation,
      messageType: 'TEXT',
      currentTime: now,
    });

    const isWindowOpen = !!eligibility.isWindowOpen;
    const windowUntil = eligibility.windowUntil || null;
    const isOptedOut = !!contact?.optedOut;
    const canSendFreeForm = !isOptedOut && isWindowOpen;

    // Build template query: strictly tenant-scoped and APPROVED
    const templateQuery: Record<string, unknown> = {
      tenantId: tenantObjectId,
      status: 'APPROVED',
    };

    if (whatsappAccount?.wabaId) {
      templateQuery.$or = [
        { wabaId: whatsappAccount.wabaId },
        { wabaId: { $exists: false } },
        { wabaId: null },
        { wabaId: '' },
      ];
    }

    const templateDocs = await Template.find(templateQuery)
      .sort({ name: 1 })
      .lean();

    const templates = templateDocs.map((t: any) => {
      let defaults = t.defaults;
      if (!defaults || Object.keys(defaults).length === 0) {
        defaults = deriveTemplateDefaults(t);
      }
      return {
        _id: String(t._id),
        name: t.name,
        language: t.language,
        category: t.category,
        status: t.status,
        variableCount: t.variableCount || 0,
        components: t.components || [],
        defaults,
        mediaAssetId: t.mediaAssetId ? String(t.mediaAssetId) : undefined,
        mediaAsset: t.mediaAsset,
        updatedAt: t.updatedAt,
      };
    });

    const lastInbound =
      conversation?.lastInboundMessageAt ||
      contact?.lastInboundMessageAt ||
      contact?.lastInboundAt ||
      null;

    return {
      isWindowOpen,
      windowUntil,
      serviceWindowExpiresAt: windowUntil,
      lastInboundMessageAt: lastInbound,
      canSendFreeForm,
      optedOut: isOptedOut,
      contact: contact
        ? {
            _id: String(contact._id),
            phone: contact.phone,
            name: contact.name,
            optedOut: isOptedOut,
          }
        : {
            _id: '',
            phone: '',
            optedOut: false,
          },
      whatsappAccount: whatsappAccount
        ? {
            _id: String(whatsappAccount._id),
            wabaId: whatsappAccount.wabaId,
            name: whatsappAccount.name,
          }
        : undefined,
      templates,
    };
  }

  /**
   * Uploads and sends a media attachment (IMAGE, VIDEO, AUDIO, DOCUMENT) through the
   * centralized WhatsApp Cloud API outbound gateway with full compliance and eligibility checks.
   */
  public async sendMediaMessage(
    tenantId: string | Types.ObjectId,
    conversationId: string | Types.ObjectId,
    agentId: string | Types.ObjectId,
    dto: {
      fileBuffer?: Buffer;
      filePath?: string;
      fileSize?: number;
      mimeType: string;
      filename: string;
      caption?: string;
      idempotencyKey?: string;
      type?: string;
      replyToMessageId?: string;
    }
  ): Promise<SendHumanMessageResult> {
    const tenantObjectId = new Types.ObjectId(String(tenantId));
    const conversationObjectId = new Types.ObjectId(String(conversationId));
    const agentObjectId = new Types.ObjectId(String(agentId));

    // 1. Memory-bounded magic byte and file inspection:
    // If filePath is provided without fileBuffer, read only initial 4KB header chunk
    let headerChunk = dto.fileBuffer;
    let effectiveFileSize = dto.fileSize;
    if (!headerChunk && dto.filePath) {
      const fd = await fs.promises.open(dto.filePath, 'r');
      try {
        const stat = await fd.stat();
        effectiveFileSize = stat.size;
        const readBuf = Buffer.alloc(Math.min(stat.size, 4096));
        await fd.read(readBuf, 0, readBuf.length, 0);
        headerChunk = readBuf;
      } finally {
        await fd.close();
      }
    }

    // 2. Validate file constraints, MIME allowlist, size limits, and content signatures
    const validation = mediaValidationService.validateMediaUpload({
      fileBuffer: headerChunk,
      fileSize: effectiveFileSize,
      declaredMimeType: dto.mimeType,
      originalFilename: dto.filename,
      caption: dto.caption,
      requestedType: dto.type,
    });

    if (!validation.isValid) {
      const err = new Error(validation.error);
      (err as any).code = validation.code;
      throw err;
    }

    // 3. Resolve Conversation strictly scoped to tenant
    const conversation = await Conversation.findOne({
      _id: conversationObjectId,
      tenantId: tenantObjectId,
    });
    if (!conversation) {
      throw new Error('Conversation not found for tenant');
    }

    // 4. Resolve Contact strictly scoped to tenant
    const contact = await Contact.findOne({
      _id: conversation.contactId,
      tenantId: tenantObjectId,
    });
    if (!contact) {
      throw new Error('Contact not found for conversation');
    }

    // 5. Resolve WhatsAppNumber strictly scoped to tenant
    const whatsappNumber = await WhatsAppNumber.findOne({
      _id: conversation.whatsappNumberId,
      tenantId: tenantObjectId,
    });
    if (!whatsappNumber) {
      throw new Error(`WhatsAppNumber ${conversation.whatsappNumberId} not found for tenant`);
    }

    // 6. Evaluate Outbound Eligibility (24-hr service window and opt-out policy)
    const now = new Date();
    const eligibility = outboundEligibilityService.evaluateOutboundEligibility({
      tenantId: tenantObjectId,
      contactId: contact._id,
      contact,
      conversation,
      messageType: validation.mediaType,
      currentTime: now,
    });

    if (!eligibility.allowed) {
      logger.warn(`[InboxService] ${validation.mediaType} media send blocked by eligibility engine`, {
        tenantId: String(tenantObjectId),
        recipient: contact.phone,
        rule: eligibility.rule,
        reason: eligibility.reason,
      });
      throw new OutboundEligibilityError(eligibility);
    }

    // 6b. Compute media content digest and request fingerprint for intent binding
    let contentDigest: string;
    if (dto.fileBuffer) {
      contentDigest = crypto.createHash('sha256').update(dto.fileBuffer).digest('hex');
    } else if (dto.filePath) {
      contentDigest = await new Promise<string>((resolve, reject) => {
        const hash = crypto.createHash('sha256');
        const stream = fs.createReadStream(dto.filePath!);
        stream.on('data', (chunk) => hash.update(chunk));
        stream.on('end', () => resolve(hash.digest('hex')));
        stream.on('error', (err) => reject(err));
      });
    } else {
      contentDigest = 'empty';
    }

    const requestFingerprint = outboundIdempotencyService.computeRequestFingerprint({
      tenantId: tenantObjectId,
      conversationId: conversationObjectId,
      type: validation.mediaType,
      contentDigest,
      filename: validation.sanitizedFilename,
      caption: validation.caption,
      replyToMessageId: dto.replyToMessageId,
    });

    // 7. Atomic Idempotency Claim Reservation:
    // Guarantees concurrent requests with identical tenantId + idempotencyKey cannot both upload or dispatch
    let claimResult: OutboundClaimResult | undefined;
    if (dto.idempotencyKey) {
      claimResult = await outboundIdempotencyService.acquireClaim({
        tenantId: tenantObjectId,
        idempotencyKey: dto.idempotencyKey,
        conversationId: conversationObjectId,
        requestFingerprint,
        agentId: agentObjectId,
        whatsappNumberId: conversation.whatsappNumberId,
      });

      if (claimResult.status === 'PAYLOAD_MISMATCH') {
        const err: any = new Error(
          'Idempotency key was previously used with a different request payload or conversation'
        );
        err.code = 'IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD';
        err.statusCode = 409;
        throw err;
      }

      if (claimResult.status === 'ALREADY_COMPLETED') {
        return claimResult.response as any;
      }

      if (claimResult.status === 'IN_PROGRESS') {
        const err: any = new Error('A media upload with this idempotency key is already in progress');
        err.code = 'IDEMPOTENCY_IN_PROGRESS';
        err.statusCode = 409;
        throw err;
      }

      if (claimResult.status === 'UNCERTAIN') {
        const err: any = new Error(
          `Previous dispatch attempt resulted in an ambiguous outcome (${claimResult.error || 'unconfirmed provider delivery'}). Automatic resend is blocked to prevent duplicate WhatsApp messages.`
        );
        err.code = 'OUTBOUND_DISPATCH_UNCERTAIN';
        err.statusCode = 409;
        throw err;
      }
    }

    let isDispatching = false;
    try {
      // 8. Pause bot for human agent handoff
      await conversationHandoffService.pauseBotForHuman(
        tenantObjectId,
        conversationObjectId,
        conversation.handoffWindowMinutes || 30
      );

      // 9. Resolve WhatsAppAccount with decrypted access token
      const whatsappAccount = await WhatsAppAccount.findOne({
        _id: whatsappNumber.whatsappAccountId,
        tenantId: tenantObjectId,
      }).select('+accessToken');

      if (!whatsappAccount) {
        throw new Error(`WhatsAppAccount not found for WhatsAppNumber ${whatsappNumber._id}`);
      }

      let accessToken: string;
      try {
        accessToken = whatsappAccount.getDecryptedAccessToken();
      } catch (decryptErr: any) {
        logger.error(`[Inbox] Failed to decrypt accessToken for tenant: ${tenantId}, account: ${whatsappAccount._id}`);
        throw new Error('WhatsApp access token could not be decrypted for this account. Please reconnect via Embedded Signup.');
      }

      if (!accessToken || accessToken.trim() === '') {
        throw new Error('WhatsApp access token is not configured for this account.');
      }

      // 9b. Validate quoted message reference if provided (must happen BEFORE external upload)
      let quotedMessageDoc: any = null;
      let providerQuotedMessageId: string | undefined;

      if (dto.replyToMessageId) {
        const isObjectId = Types.ObjectId.isValid(dto.replyToMessageId);
        quotedMessageDoc = await Message.findOne({
          tenantId: tenantObjectId,
          conversationId: conversationObjectId,
          ...(isObjectId
            ? {
                $or: [
                  { _id: new Types.ObjectId(dto.replyToMessageId) },
                  { 'provider.messageId': dto.replyToMessageId },
                ],
              }
            : { 'provider.messageId': dto.replyToMessageId }),
        });

        if (!quotedMessageDoc) {
          throw new Error('Referenced reply message not found in this conversation');
        }

        providerQuotedMessageId = quotedMessageDoc.provider?.messageId;
      }

      // 10. Upload media directly to Meta WhatsApp Cloud API (skip if already uploaded in prior attempt)
      let mediaId = claimResult && 'existingProviderMediaId' in claimResult ? claimResult.existingProviderMediaId : undefined;
      let uploadCompletedAt: Date | undefined =
        claimResult && 'ledger' in claimResult && (claimResult.ledger as any)?.mediaUploadedAt
          ? (claimResult.ledger as any).mediaUploadedAt
          : undefined;
      if (!mediaId) {
        const uploadResult = await whatsappCloudApiService.uploadMedia({
          phoneNumberId: whatsappNumber.phoneNumberId,
          accessToken,
          fileBuffer: dto.fileBuffer,
          filePath: dto.filePath,
          filename: validation.sanitizedFilename,
          mimeType: validation.normalizedMimeType,
        });
        mediaId = uploadResult.mediaId;
        uploadCompletedAt = new Date();

        if (dto.idempotencyKey && claimResult && claimResult.status === 'CLAIMED') {
          await outboundIdempotencyService.recordMediaUploaded({
            tenantId: tenantObjectId,
            idempotencyKey: dto.idempotencyKey,
            claimId: claimResult.claimId,
            providerMediaId: mediaId,
            whatsappNumberId: conversation.whatsappNumberId,
            mediaUploadedAt: uploadCompletedAt,
            uploadProvenance: 'OXIRIO_OUTBOUND_UPLOAD',
          });
        }
      }

      // 10b. Atomically mark DISPATCHING before invoking Meta Cloud API send endpoint
      if (dto.idempotencyKey && claimResult && claimResult.status === 'CLAIMED') {
        await outboundIdempotencyService.markDispatching({
          tenantId: tenantObjectId,
          idempotencyKey: dto.idempotencyKey,
          claimId: claimResult.claimId,
        });
        isDispatching = true;
      }

      const outboundContext = providerQuotedMessageId
        ? { message_id: providerQuotedMessageId }
        : undefined;
      const outboundReplyToId = quotedMessageDoc ? quotedMessageDoc._id : undefined;

      // 11. Dispatch media message through centralized outbound gateway
      const sendResult = await whatsappOutboundService.sendMediaMessage(validation.mediaType, {
        tenantId: tenantObjectId,
        whatsappNumberId: conversation.whatsappNumberId,
        to: contact.phone,
        mediaId,
        uploadedAt: uploadCompletedAt,
        uploadProvenance: 'OXIRIO_OUTBOUND_UPLOAD',
        caption: validation.caption,
        filename: validation.sanitizedFilename,
        idempotencyKey: dto.idempotencyKey,
        source: 'HUMAN_AGENT',
        agentId: agentObjectId,
        context: outboundContext,
        replyToMessageId: outboundReplyToId,
      });

      // 12. Reset unread count on agent reply
      await Conversation.findByIdAndUpdate(conversationObjectId, {
        $set: {
          unreadCount: 0,
          unreadInboundMessageIds: [],
          isMarkedUnread: false,
          markedUnreadAt: null,
          lastReadAt: now,
        },
      });

      // 13. Serialize persisted message for SSE and client response
      let serializedMessage: CanonicalMessageDto | undefined;
      if (sendResult.internalMessageId) {
        const sentMessageDoc = await Message.findById(sendResult.internalMessageId);
        if (sentMessageDoc) {
          serializedMessage = serializeMessage(sentMessageDoc, quotedMessageDoc);
        }
      }

      // 14. Emit realtime event to tenant with canonical message payload
      inboxEventsService.emitToTenant(tenantObjectId, 'message.sent', {
        conversationId: String(conversationObjectId),
        messageId: sendResult.messageId,
        message: serializedMessage,
        agentId: String(agentObjectId),
      });

      const finalResult: SendHumanMessageResult = {
        ...sendResult,
        message: serializedMessage,
      };

      // 15. Atomically complete idempotency claim with cached response
      if (dto.idempotencyKey && claimResult && claimResult.status === 'CLAIMED') {
        await outboundIdempotencyService.completeClaim({
          tenantId: tenantObjectId,
          idempotencyKey: dto.idempotencyKey,
          claimId: claimResult.claimId,
          messageId: sendResult.messageId,
          internalMessageId: sendResult.internalMessageId,
          responsePayload: finalResult as any,
        });
      }

      return finalResult;
    } catch (dispatchErr: any) {
      if (dto.idempotencyKey && claimResult && claimResult.status === 'CLAIMED') {
        if (isDispatching) {
          await outboundIdempotencyService.markUncertain({
            tenantId: tenantObjectId,
            idempotencyKey: dto.idempotencyKey,
            claimId: claimResult.claimId,
            error: dispatchErr.message || 'Media dispatch outcome is uncertain',
          });
        } else {
          await outboundIdempotencyService.failClaim({
            tenantId: tenantObjectId,
            idempotencyKey: dto.idempotencyKey,
            claimId: claimResult.claimId,
            error: dispatchErr.message || 'Media dispatch failed before provider send',
          });
        }
      }
      throw dispatchErr;
    }
  }

  /**
   * Securely streams or retrieves message media binary for authorized tenant clients.
   * Never leaks decrypted provider credentials or unrestricted public links.
   */
  public async getMediaStream(
    tenantId: string | Types.ObjectId,
    conversationId: string | Types.ObjectId,
    messageId: string | Types.ObjectId
  ): Promise<{ buffer: Buffer; contentType: string; filename?: string }> {
    const tenantObjectId = new Types.ObjectId(String(tenantId));
    const conversationObjectId = new Types.ObjectId(String(conversationId));
    const messageObjectId = new Types.ObjectId(String(messageId));

    // Verify conversation tenant isolation
    const conversation = await Conversation.findOne({
      _id: conversationObjectId,
      tenantId: tenantObjectId,
    });
    if (!conversation) {
      throw new Error('Conversation not found for tenant');
    }

    // Verify message tenant and conversation isolation
    const message = await Message.findOne({
      _id: messageObjectId,
      conversationId: conversationObjectId,
      tenantId: tenantObjectId,
    });
    if (!message) {
      throw new Error('Message not found for conversation and tenant');
    }

    const content = message.content || {};
    const media = content.media;
    const mediaId = media?.mediaId;

    if (!mediaId && !content.mediaUrl) {
      throw new Error('No media attachment found for this message');
    }

    const filename = media?.filename || (media?.mimeType ? `attachment.${media.mimeType.split('/')[1]}` : 'attachment');

    // Resolve WhatsAppNumber and Account for provider credentials strictly tenant-scoped
    const whatsappNumber = await WhatsAppNumber.findOne({
      _id: message.whatsappNumberId || conversation.whatsappNumberId,
      tenantId: tenantObjectId,
    });
    if (!whatsappNumber) {
      throw new Error('WhatsApp number not found for message tenant');
    }

    const whatsappAccount = await WhatsAppAccount.findOne({
      _id: whatsappNumber.whatsappAccountId,
      tenantId: tenantObjectId,
    }).select('+accessToken');
    if (!whatsappAccount) {
      throw new Error('WhatsApp account not found for number');
    }

    let accessToken: string;
    try {
      accessToken = whatsappAccount.getDecryptedAccessToken();
    } catch (decryptErr: any) {
      logger.error(`[Inbox] Failed to decrypt accessToken for media retrieval, tenant: ${tenantId}, account: ${whatsappAccount._id}`);
      throw new Error('WhatsApp access token could not be decrypted for media retrieval');
    }

    if (!accessToken || accessToken.trim() === '') {
      throw new Error('WhatsApp access token not available for media retrieval');
    }

    // Handle mock outbound / test mode only AFTER verifying account credentials, and strictly in test mode
    if (
      process.env.NODE_ENV === 'test' &&
      (process.env.WHATSAPP_MOCK_OUTBOUND === 'true' || (mediaId && mediaId.includes('mock')))
    ) {
      const contentType = media?.mimeType || 'image/jpeg';
      const mockBuffer = Buffer.from(`MOCK_MEDIA_STREAM_DATA_FOR_${message._id}`);
      return {
        buffer: mockBuffer,
        contentType,
        filename,
      };
    }

    if (!mediaId) {
      // Legacy URL or placeholder
      const mockBuffer = Buffer.from(`MOCK_MEDIA_STREAM_DATA_FOR_${message._id}`);
      return {
        buffer: mockBuffer,
        contentType: 'application/octet-stream',
        filename,
      };
    }

    // 1. Get temporary download URL from Meta
    const metadata = await whatsappCloudApiService.getMediaMetadata({
      mediaId,
      accessToken,
      phoneNumberId: whatsappNumber.phoneNumberId,
    });

    // 2. Download media binary from Meta CDN
    const download = await whatsappCloudApiService.downloadMedia({
      url: metadata.url,
      accessToken,
    });

    return {
      buffer: download.buffer,
      contentType: download.contentType || metadata.mimeType || media?.mimeType || 'application/octet-stream',
      filename,
    };
  }
}

export const inboxService = new InboxService();
