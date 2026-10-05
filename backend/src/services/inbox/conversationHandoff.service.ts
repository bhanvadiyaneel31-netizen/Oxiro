import { Types } from 'mongoose';
import { Conversation, IConversation } from '../../models/Conversation';
import {
  OutboundEligibilityError,
  OutboundEligibilityResult,
} from '../outbound/outboundEligibility.service';
import { logger } from '../../utils/logger';

export class ConversationHandoffService {
  /**
   * Atomically pauses automated/bot messaging for a conversation when a human agent replies.
   * Enforces tenant scoping and validates handoff window bounds (5–120 minutes).
   */
  public async pauseBotForHuman(
    tenantId: string | Types.ObjectId,
    conversationId: string | Types.ObjectId,
    handoffWindowMinutes: number = 30
  ): Promise<IConversation | null> {
    const tenantObjectId = new Types.ObjectId(String(tenantId));
    const conversationObjectId = new Types.ObjectId(String(conversationId));

    // Clamp handoff window to valid safe range [5, 120] minutes
    const clampedWindow = Math.min(Math.max(handoffWindowMinutes, 5), 120);
    const now = new Date();
    const botPausedUntil = new Date(now.getTime() + clampedWindow * 60 * 1000);

    const updated = await Conversation.findOneAndUpdate(
      {
        _id: conversationObjectId,
        tenantId: tenantObjectId,
      },
      {
        $set: {
          isBotPaused: true,
          botPausedUntil,
          handoffWindowMinutes: clampedWindow,
        },
      },
      { new: true }
    );

    if (updated) {
      logger.info('🤖⏸️ [Handoff] Bot paused for human agent', {
        tenantId: String(tenantObjectId),
        conversationId: String(conversationObjectId),
        botPausedUntil: botPausedUntil.toISOString(),
        windowMinutes: clampedWindow,
      });
    }

    return updated;
  }

  /**
   * Pure evaluation of whether a conversation object currently has an active bot pause.
   */
  public isBotPaused(conversation: IConversation | null | undefined, currentTime: Date = new Date()): boolean {
    if (!conversation || !conversation.isBotPaused) {
      return false;
    }
    if (!conversation.botPausedUntil) {
      return false;
    }
    return conversation.botPausedUntil.getTime() > currentTime.getTime();
  }

  /**
   * Lazily and atomically clears expired bot pause states.
   * Avoids destructive MongoDB TTL indexes on conversation documents.
   */
  public async clearExpiredBotPause(
    tenantId: string | Types.ObjectId,
    conversationId: string | Types.ObjectId,
    currentTime: Date = new Date()
  ): Promise<boolean> {
    const tenantObjectId = new Types.ObjectId(String(tenantId));
    const conversationObjectId = new Types.ObjectId(String(conversationId));

    const result = await Conversation.findOneAndUpdate(
      {
        _id: conversationObjectId,
        tenantId: tenantObjectId,
        isBotPaused: true,
        botPausedUntil: { $lte: currentTime },
      },
      {
        $set: {
          isBotPaused: false,
          botPausedUntil: null,
        },
      },
      { new: true }
    );

    if (result) {
      logger.info('🤖▶️ [Handoff] Cleared expired bot pause state', {
        tenantId: String(tenantObjectId),
        conversationId: String(conversationObjectId),
      });
      return true;
    }

    return false;
  }

  /**
   * Intercepts bot/automation outbound sends.
   * Blocks automated dispatches if human handoff is currently active.
   * Throws OutboundEligibilityError with rule BOT_PAUSED_FOR_HUMAN_HANDOFF.
   */
  public async assertBotCanSend(
    tenantId: string | Types.ObjectId,
    conversationId: string | Types.ObjectId,
    currentTime: Date = new Date()
  ): Promise<boolean> {
    const tenantObjectId = new Types.ObjectId(String(tenantId));
    const conversationObjectId = new Types.ObjectId(String(conversationId));

    const conversation = await Conversation.findOne({
      _id: conversationObjectId,
      tenantId: tenantObjectId,
    });

    if (!conversation) {
      // If conversation doesn't exist yet, it's not paused
      return true;
    }

    if (this.isBotPaused(conversation, currentTime)) {
      logger.warn('🚫 [Handoff] Bot outbound send blocked by human handoff', {
        tenantId: String(tenantObjectId),
        conversationId: String(conversationObjectId),
        botPausedUntil: conversation.botPausedUntil?.toISOString(),
      });

      const eligibilityResult: OutboundEligibilityResult = {
        allowed: false,
        rule: 'BOT_PAUSED_FOR_HUMAN_HANDOFF',
        reason: 'Bot/automated message blocked: Conversation is currently paused for human agent handoff.',
        isWindowOpen: false,
        windowUntil: conversation.botPausedUntil,
      };

      throw new OutboundEligibilityError(eligibilityResult);
    }

    // If bot was paused in the past, clean up expired state lazily
    if (conversation.isBotPaused && conversation.botPausedUntil && conversation.botPausedUntil.getTime() <= currentTime.getTime()) {
      await this.clearExpiredBotPause(tenantObjectId, conversationObjectId, currentTime);
    }

    return true;
  }
}

export const conversationHandoffService = new ConversationHandoffService();
