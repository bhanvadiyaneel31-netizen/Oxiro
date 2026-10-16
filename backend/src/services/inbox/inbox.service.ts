import { Types } from 'mongoose';
import { Conversation, IConversation } from '../../models/Conversation';
import { Message, IMessage } from '../../models/Message';
import { Contact } from '../../models/Contact';
import { WhatsAppNumber } from '../../models/WhatsAppNumber';
import { Agent } from '../../models/Agent';
import { conversationHandoffService } from './conversationHandoff.service';
import { assignmentService } from './assignment.service';
import { inboxEventsService } from './inboxEvents.service';
import {
  whatsappOutboundService,
  SendTextMessageResponse,
} from '../outbound/whatsappOutbound.service';
import { logger } from '../../utils/logger';

export interface ListConversationsFilter {
  status?: 'OPEN' | 'CLOSED';
  assignmentStatus?: 'UNASSIGNED' | 'ASSIGNED';
  assignedAgentId?: string;
  unreadOnly?: boolean;
  cursor?: string;
  limit?: number;
}

export interface SendHumanMessageDto {
  type?: 'TEXT' | 'IMAGE' | 'VIDEO' | 'AUDIO' | 'DOCUMENT' | 'TEMPLATE';
  message?: string;
  mediaUrl?: string;
  templateId?: string;
  templateName?: string;
  language?: string;
  parameters?: string[];
  idempotencyKey?: string;
}

export class InboxService {
  /**
   * Retrieves a paginated list of conversations scoped strictly to a tenant.
   * Uses indexed cursor pagination on lastMessageAt.
   */
  public async listConversations(
    tenantId: string | Types.ObjectId,
    filter: ListConversationsFilter = {}
  ): Promise<{ conversations: IConversation[]; nextCursor: string | null; hasMore: boolean }> {
    const tenantObjectId = new Types.ObjectId(String(tenantId));
    const limit = Math.min(Math.max(filter.limit || 20, 1), 100);

    const query: any = { tenantId: tenantObjectId };

    if (filter.status) {
      query.status = filter.status;
    }
    if (filter.assignmentStatus) {
      query.assignmentStatus = filter.assignmentStatus;
    }
    if (filter.assignedAgentId) {
      query.assignedAgentId = new Types.ObjectId(String(filter.assignedAgentId));
    }
    if (filter.unreadOnly) {
      query.unreadCount = { $gt: 0 };
    }
    if (filter.cursor) {
      const cursorDate = new Date(filter.cursor);
      if (!isNaN(cursorDate.getTime())) {
        query.lastMessageAt = { $lt: cursorDate };
      }
    }

    const conversations = await Conversation.find(query)
      .populate('contactId', 'phone name stage tags optedOut')
      .populate('assignedAgentId', 'displayName email status isOnline')
      .sort({ lastMessageAt: -1, _id: -1 })
      .limit(limit + 1);

    const hasMore = conversations.length > limit;
    const items = hasMore ? conversations.slice(0, limit) : conversations;
    const nextCursor =
      hasMore && items.length > 0 && items[items.length - 1].lastMessageAt
        ? items[items.length - 1].lastMessageAt?.toISOString() || null
        : null;

    return {
      conversations: items,
      nextCursor,
      hasMore,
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
   */
  public async listMessages(
    tenantId: string | Types.ObjectId,
    conversationId: string | Types.ObjectId,
    options: { cursor?: string; limit?: number } = {}
  ): Promise<{ messages: IMessage[]; nextCursor: string | null; hasMore: boolean }> {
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
      const cursorDate = new Date(options.cursor);
      if (!isNaN(cursorDate.getTime())) {
        query.createdAt = { $lt: cursorDate };
      }
    }

    const messages = await Message.find(query)
      .sort({ createdAt: -1 })
      .limit(limit + 1);

    const hasMore = messages.length > limit;
    const items = hasMore ? messages.slice(0, limit) : messages;
    const nextCursor =
      hasMore && items.length > 0
        ? items[items.length - 1].createdAt.toISOString()
        : null;

    return {
      messages: items.reverse(), // Return chronological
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
  ): Promise<SendTextMessageResponse> {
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

    // 2. Dispatch via centralized outbound gateway
    let sendResult: SendTextMessageResponse;

    const messageType = dto.type || 'TEXT';
    if (messageType === 'TEMPLATE') {
      sendResult = await whatsappOutboundService.sendTemplateMessage({
        tenantId: tenantObjectId,
        whatsappNumberId: conversation.whatsappNumberId,
        to: contact.phone,
        templateId: dto.templateId,
        templateName: dto.templateName,
        language: dto.language,
        parameters: dto.parameters,
        idempotencyKey: dto.idempotencyKey,
        source: 'HUMAN_AGENT',
        agentId: agentObjectId,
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
      });
    }

    // 3. Reset unread count on agent reply
    await Conversation.findByIdAndUpdate(conversationObjectId, {
      $set: { unreadCount: 0, unreadInboundMessageIds: [], lastReadAt: new Date() },
    });

    // 4. Emit realtime event to tenant
    inboxEventsService.emitToTenant(tenantObjectId, 'message.sent', {
      conversationId: String(conversationObjectId),
      messageId: sendResult.messageId,
      agentId: String(agentObjectId),
    });

    return sendResult;
  }

  /**
   * Resets the unread count for a conversation when an agent marks it as read.
   */
  public async markConversationRead(
    tenantId: string | Types.ObjectId,
    conversationId: string | Types.ObjectId
  ): Promise<IConversation> {
    const tenantObjectId = new Types.ObjectId(String(tenantId));
    const conversationObjectId = new Types.ObjectId(String(conversationId));

    const updated = await Conversation.findOneAndUpdate(
      { _id: conversationObjectId, tenantId: tenantObjectId },
      { $set: { unreadCount: 0, unreadInboundMessageIds: [], lastReadAt: new Date() } },
      { new: true }
    );
    if (!updated) {
      throw new Error('Conversation not found for tenant');
    }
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
}

export const inboxService = new InboxService();
