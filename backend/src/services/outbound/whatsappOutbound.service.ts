import path from 'path';
import { Types } from 'mongoose';
import {
  WhatsAppNumber,
  WhatsAppAccount,
  Contact,
  Conversation,
  Message,
  Template,
  renderTemplateText,
} from '../../models';
import {
  whatsappCloudApiService,
  WhatsAppCloudApiError,
} from '../whatsapp/whatsappCloudApi.service';
import {
  outboundEligibilityService,
  OutboundEligibilityError,
} from './outboundEligibility.service';
import {
  outboundRateLimiterService,
  OutboundRateLimitOptions,
} from '../limiter/outboundRateLimiter.service';
import { conversationHandoffService } from '../inbox/conversationHandoff.service';
import {
  outboundIdempotencyService,
  OutboundClaimResult,
} from './outboundIdempotency.service';
import { logger } from '../../utils/logger';

export interface SendTextMessageOptions {
  tenantId: string | Types.ObjectId;
  whatsappNumberId: string | Types.ObjectId;
  to: string;
  message: string;
  idempotencyKey?: string;
  category?: 'MARKETING' | 'UTILITY' | 'AUTHENTICATION' | string;
  rateLimitOptions?: OutboundRateLimitOptions;
  source?: 'HUMAN_AGENT' | 'BOT' | 'AUTOMATION' | 'SYSTEM' | string;
  agentId?: string | Types.ObjectId;
  campaignId?: string | Types.ObjectId;
  context?: {
    message_id: string;
  };
  replyToMessageId?: string | Types.ObjectId;
}

export interface SendMediaMessageOptions {
  tenantId: string | Types.ObjectId;
  whatsappNumberId: string | Types.ObjectId;
  to: string;
  mediaUrl?: string;
  mediaId?: string;
  caption?: string;
  filename?: string;
  idempotencyKey?: string;
  category?: 'MARKETING' | 'UTILITY' | 'AUTHENTICATION' | string;
  rateLimitOptions?: OutboundRateLimitOptions;
  source?: 'HUMAN_AGENT' | 'BOT' | 'AUTOMATION' | 'SYSTEM' | string;
  agentId?: string | Types.ObjectId;
  campaignId?: string | Types.ObjectId;
  context?: {
    message_id: string;
  };
  replyToMessageId?: string | Types.ObjectId;
}

export interface OutboundCarouselCardOption {
  cardIndex: number;
  headerImage?: {
    mediaUrl?: string;
    mediaId?: string;
    link?: string;
    id?: string;
  };
  parameters?: string[];
  buttons?: Array<{
    type?: string;
    subType?: string;
    index?: number | string;
    payload?: string;
    text?: string;
  }>;
}

export interface SendTemplateMessageOptions {
  tenantId: string | Types.ObjectId;
  whatsappNumberId: string | Types.ObjectId;
  to: string;
  templateId?: string | Types.ObjectId;
  templateName?: string;
  language?: string;
  parameters?: string[];
  headerImage?: {
    mediaUrl?: string;
    mediaId?: string;
    link?: string;
    id?: string;
  };
  carouselCards?: OutboundCarouselCardOption[];
  idempotencyKey?: string;
  category?: 'MARKETING' | 'UTILITY' | 'AUTHENTICATION' | string;
  rateLimitOptions?: OutboundRateLimitOptions;
  source?: 'HUMAN_AGENT' | 'BOT' | 'AUTOMATION' | 'SYSTEM' | string;
  agentId?: string | Types.ObjectId;
  campaignId?: string | Types.ObjectId;
  context?: {
    message_id: string;
  };
  replyToMessageId?: string | Types.ObjectId;
}

export interface SendInteractiveButtonMessageOptions {
  tenantId: string | Types.ObjectId;
  whatsappNumberId: string | Types.ObjectId;
  to: string;
  bodyText: string;
  headerText?: string;
  footerText?: string;
  buttons: Array<{
    id: string;
    title: string;
  }>;
  idempotencyKey?: string;
  category?: 'MARKETING' | 'UTILITY' | 'AUTHENTICATION' | string;
  rateLimitOptions?: OutboundRateLimitOptions;
  source?: 'HUMAN_AGENT' | 'BOT' | 'AUTOMATION' | 'SYSTEM' | string;
  agentId?: string | Types.ObjectId;
  campaignId?: string | Types.ObjectId;
  context?: {
    message_id: string;
  };
  replyToMessageId?: string | Types.ObjectId;
}

export interface SendTextMessageResponse {
  success: boolean;
  messageId: string;
  status: string;
  internalMessageId?: Types.ObjectId;
  conversationId?: Types.ObjectId;
  contactId?: Types.ObjectId;
}

/**
 * ============================================================================
 * OUTBOUND MESSAGING GATEWAY SERVICE
 * ============================================================================
 * Centralized gateway for all outbound WhatsApp messages in Oxiro.
 * 
 * Architectural Invariant:
 * All outbound messages (Manual Send, Automations, Campaigns, Notifications)
 * MUST pass through this service to ensure:
 * 1. Multi-tenant scoping and authorization
 * 2. Secure credential loading
 * 3. Consistent Contact and Conversation lifecycle management
 * 4. Comprehensive audit logging and MongoDB message persistence
 * ============================================================================
 */
export class WhatsAppOutboundService {
  /**
   * Helper to resolve and validate tenant context, credentials, contact, and conversation.
   * Strictly tenant-scoped: tenantId is required on all entity queries.
   */
  private async resolveOutboundContext(params: {
    tenantId: string | Types.ObjectId;
    whatsappNumberId: string | Types.ObjectId;
    to: string;
  }) {
    const { tenantId, whatsappNumberId, to } = params;

    if (!tenantId || !Types.ObjectId.isValid(String(tenantId))) {
      throw new Error('Valid tenantId is required');
    }

    if (!whatsappNumberId || !Types.ObjectId.isValid(String(whatsappNumberId))) {
      throw new Error('Valid whatsappNumberId is required');
    }

    if (!to || typeof to !== 'string' || to.trim() === '') {
      throw new Error('Recipient phone number ("to") is required');
    }

    const tenantObjectId = new Types.ObjectId(String(tenantId));
    const numberObjectId = new Types.ObjectId(String(whatsappNumberId));
    const normalizedPhone = to.replace(/[^0-9]/g, '');

    // 1. Resolve WhatsAppNumber (strictly tenant-scoped)
    const whatsappNumber = await WhatsAppNumber.findOne({
      _id: numberObjectId,
      tenantId: tenantObjectId,
    });

    if (!whatsappNumber) {
      throw new Error(`WhatsAppNumber ${whatsappNumberId} not found for tenant ${tenantId}`);
    }

    // 2. Resolve WhatsAppAccount with securely loaded accessToken (+accessToken)
    const whatsappAccount = await WhatsAppAccount.findOne({
      _id: whatsappNumber.whatsappAccountId,
      tenantId: tenantObjectId,
    }).select('+accessToken');

    if (!whatsappAccount) {
      throw new Error(`WhatsAppAccount not found for WhatsAppNumber ${whatsappNumberId}`);
    }

    // Invariant: If WhatsAppAccount is disconnected or requires reconnection, fail fast immediately
    if (whatsappAccount.status === 'DISCONNECTED' || whatsappAccount.health?.reconnectionRequired) {
      const reason =
        whatsappAccount.health?.reconnectionReason ||
        'WhatsApp account is disconnected or requires reconnection. Outbound messaging suspended.';
      logger.warn('[Outbound] Blocked send: WhatsApp account requires reconnection', {
        tenantId: String(tenantObjectId),
        whatsappAccountId: String(whatsappAccount._id),
        wabaId: whatsappAccount.wabaId,
        status: whatsappAccount.status,
        reconnectionReason: reason,
      });
      throw new Error(`WhatsApp account requires reconnection: ${reason}`);
    }

    // Read accessToken strictly from the internal tenant-scoped WhatsAppAccount
    let accessToken: string;
    try {
      accessToken = whatsappAccount.getDecryptedAccessToken();
    } catch (decryptErr: any) {
      logger.error(`[Outbound] Failed to decrypt accessToken for tenant: ${tenantId}, number: ${whatsappNumberId}`);
      throw new Error('WhatsApp access token could not be decrypted for this account. Please reconnect via Embedded Signup.');
    }

    if (!accessToken || accessToken.trim() === '') {
      logger.error(`[Outbound] Missing accessToken for tenant: ${tenantId}, number: ${whatsappNumberId}`);
      throw new Error('WhatsApp access token is not configured for this account. Please reconnect via Embedded Signup.');
    }

    const now = new Date();

    // 3. Contact resolution or creation (strictly tenant-scoped)
    let contact = await Contact.findOne({
      tenantId: tenantObjectId,
      phone: normalizedPhone,
    });

    if (!contact) {
      /**
       * Truthful consent rule:
       * An outbound test message does NOT automatically grant proactive marketing consent.
       * We create the contact with marketingConsent = false and document the outbound source.
       */
      contact = await Contact.create({
        tenantId: tenantObjectId,
        phone: normalizedPhone,
        stage: 'NEW_LEAD',
        tags: ['outbound_direct'],
        consent: {
          source: 'OUTBOUND_DIRECT_SEND',
          timestamp: now,
          proof: 'Outbound message initiated via Oxiro API',
        },
        optedOut: false,
        marketingConsent: false,
        utilityConsent: false,
        authenticationConsent: false,
      });
      logger.info(`👤 [Outbound] Created Contact: ${contact.phone} (ID: ${contact._id})`);
    }

    if (!contact) {
      throw new Error(`Failed to resolve or create Contact for phone: ${normalizedPhone}`);
    }

    // 4. Conversation resolution or creation (strictly tenant-scoped)
    let conversation = await Conversation.findOne({
      tenantId: tenantObjectId,
      contactId: contact._id,
      whatsappNumberId: numberObjectId,
    });

    if (!conversation) {
      conversation = await Conversation.create({
        tenantId: tenantObjectId,
        contactId: contact._id,
        whatsappNumberId: numberObjectId,
        status: 'OPEN',
      });
      logger.info(`💬 [Outbound] Created Conversation: ID ${conversation._id}`);
    }

    if (!conversation) {
      throw new Error(`Failed to resolve or create Conversation for contact: ${contact._id}`);
    }

    return {
      tenantObjectId,
      numberObjectId,
      normalizedPhone,
      whatsappNumber,
      whatsappAccount,
      accessToken,
      contact,
      conversation,
      now,
    };
  }

  /**
   * Authoritatively verifies tenant ownership, phone-number compatibility,
   * and provider-documented media lifetime for a WhatsApp media ID.
   */
  private async validateMediaIdOwnershipAndLifetime(
    mediaId: string,
    tenantObjectId: Types.ObjectId,
    numberObjectId: Types.ObjectId,
    now: Date
  ): Promise<void> {
    const cleanId = String(mediaId).trim();
    if (!cleanId) {
      throw new Error('Media ID must be a non-empty string');
    }

    const existingMediaMsg = await Message.findOne({
      $or: [
        { 'content.media.mediaId': cleanId },
        { 'content.mediaId': cleanId },
        { 'provider.messageId': cleanId },
      ],
    });

    if (existingMediaMsg) {
      if (!existingMediaMsg.tenantId.equals(tenantObjectId)) {
        throw new Error('Media does not belong to the authenticated tenant');
      }
      if (existingMediaMsg.whatsappNumberId && !existingMediaMsg.whatsappNumberId.equals(numberObjectId)) {
        throw new Error('Media does not belong to the sending WhatsApp phone number');
      }
      if (existingMediaMsg.createdAt) {
        const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
        if (now.getTime() - new Date(existingMediaMsg.createdAt).getTime() > THIRTY_DAYS_MS) {
          throw new Error('Media ID has expired (WhatsApp Cloud API media expires after 30 days)');
        }
      }
    }
  }

  /**
   * Sends a single outbound text message to a WhatsApp recipient.
   */
  public async sendTextMessage(
    options: SendTextMessageOptions
  ): Promise<SendTextMessageResponse> {
    const { tenantId, whatsappNumberId, to, message } = options;

    if (!message || typeof message !== 'string' || message.trim() === '') {
      throw new Error('Message text content cannot be empty');
    }

    const {
      tenantObjectId,
      numberObjectId,
      normalizedPhone,
      whatsappNumber,
      accessToken,
      contact,
      conversation,
      now,
    } = await this.resolveOutboundContext({ tenantId, whatsappNumberId, to });

    // 0. Atomic Idempotency Claim Reservation
    let claimResult: OutboundClaimResult | undefined;
    if (options.idempotencyKey) {
      const requestFingerprint = outboundIdempotencyService.computeRequestFingerprint({
        tenantId: tenantObjectId,
        conversationId: conversation._id,
        type: 'TEXT',
        text: message,
        replyToMessageId: options.replyToMessageId,
      });

      claimResult = await outboundIdempotencyService.acquireClaim({
        tenantId: tenantObjectId,
        idempotencyKey: options.idempotencyKey,
        conversationId: conversation._id,
        requestFingerprint,
        agentId: options.agentId ? new Types.ObjectId(String(options.agentId)) : undefined,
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
        logger.info('[Outbound] Idempotent send hit: Message already dispatched', {
          tenantId: String(tenantObjectId),
          idempotencyKey: options.idempotencyKey,
        });
        return claimResult.response as unknown as SendTextMessageResponse;
      }

      if (claimResult.status === 'IN_PROGRESS') {
        const err: any = new Error('A message send with this idempotency key is already in progress');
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
      // 0b. Bot handoff interceptor
      if (options.source === 'BOT' || options.source === 'AUTOMATION') {
        await conversationHandoffService.assertBotCanSend(tenantObjectId, conversation._id, now);
      } else if (options.source === 'HUMAN_AGENT') {
        await conversationHandoffService.pauseBotForHuman(
          tenantObjectId,
          conversation._id,
          conversation.handoffWindowMinutes || 30
        );
        if (conversation.firstInboundAt && !conversation.firstResponseAt) {
          const responseTimeSec = Math.max(0, Math.round((now.getTime() - conversation.firstInboundAt.getTime()) / 1000));
          await Conversation.findByIdAndUpdate(conversation._id, {
            $set: {
              firstResponseAt: now,
              'metadata.firstResponseTimeSeconds': responseTimeSec,
            },
          });
        }
      }

      // Centralized Outbound Eligibility Evaluation
      const eligibility = outboundEligibilityService.evaluateOutboundEligibility({
        tenantId: tenantObjectId,
        contactId: contact._id,
        contact,
        conversation,
        messageType: 'TEXT',
        currentTime: now,
      });

      if (!eligibility.allowed) {
        logger.warn('[Outbound] Text message blocked by eligibility engine', {
          tenantId: String(tenantObjectId),
          recipient: normalizedPhone,
          rule: eligibility.rule,
          reason: eligibility.reason,
        });
        throw new OutboundEligibilityError(eligibility);
      }

      // Centralized Outbound Rate Limiting & Frequency Capping Check (Before Provider Dispatch)
      await outboundRateLimiterService.assertOutboundRateLimit({
        tenantId: tenantObjectId,
        whatsappNumberId: numberObjectId,
        contactId: contact._id,
        category: options.category || 'UTILITY',
        idempotencyKey: options.idempotencyKey,
        rateLimitOptions: options.rateLimitOptions,
      });

      // Atomically mark DISPATCHING before invoking Meta Cloud API send endpoint
      if (options.idempotencyKey && claimResult && claimResult.status === 'CLAIMED') {
        await outboundIdempotencyService.markDispatching({
          tenantId: tenantObjectId,
          idempotencyKey: options.idempotencyKey,
          claimId: claimResult.claimId,
        });
        isDispatching = true;
      }

      // Send message through provider adapter
      const providerResult = await whatsappCloudApiService.sendTextMessage({
        phoneNumberId: whatsappNumber.phoneNumberId,
        accessToken,
        to: normalizedPhone,
        text: message,
        context: options.context,
      });

      // Store outbound message in MongoDB Message collection
      const messageDoc = await Message.create({
        tenantId: tenantObjectId,
        conversationId: conversation._id,
        contactId: contact._id,
        whatsappNumberId: numberObjectId,
        campaignId: options.campaignId ? new Types.ObjectId(String(options.campaignId)) : undefined,
        direction: 'OUTBOUND',
        type: 'TEXT',
        content: {
          text: message,
        },
        provider: {
          messageId: providerResult.messageId,
          status: providerResult.status || 'accepted',
          timestamp: now,
        },
        context: options.context ? { messageId: options.context.message_id } : undefined,
        replyToMessageId: options.replyToMessageId ? new Types.ObjectId(String(options.replyToMessageId)) : undefined,
        idempotencyKey: options.idempotencyKey || undefined,
        source: options.source,
        agentId: options.agentId ? new Types.ObjectId(String(options.agentId)) : undefined,
      });

      // Update contact and conversation activity timestamps on successful dispatch
      await Promise.all([
        Contact.findByIdAndUpdate(contact._id, {
          $set: {
            lastOutboundAt: now,
            lastActivityAt: now,
          },
        }),
        Conversation.findByIdAndUpdate(conversation._id, {
          $set: {
            lastMessageAt: now,
            status: 'OPEN',
          },
        }),
      ]);

      const responsePayload: SendTextMessageResponse = {
        success: true,
        messageId: providerResult.messageId,
        status: providerResult.status,
        internalMessageId: messageDoc._id,
        conversationId: conversation._id,
        contactId: contact._id,
      };

      if (options.idempotencyKey && claimResult && claimResult.status === 'CLAIMED') {
        await outboundIdempotencyService.completeClaim({
          tenantId: tenantObjectId,
          idempotencyKey: options.idempotencyKey,
          claimId: claimResult.claimId,
          messageId: providerResult.messageId,
          internalMessageId: messageDoc._id,
          responsePayload: responsePayload as unknown as Record<string, unknown>,
        });
      }

      // Operational logging (zero secret exposure)
      logger.info('[Outbound] Text message dispatched successfully', {
        tenantId: String(tenantObjectId),
        whatsappNumberId: String(numberObjectId),
        recipient: normalizedPhone,
        messageId: providerResult.messageId,
        providerStatus: providerResult.status,
      });

      return responsePayload;
    } catch (sendErr: any) {
      if (options.idempotencyKey && claimResult && claimResult.status === 'CLAIMED') {
        if (isDispatching) {
          await outboundIdempotencyService.markUncertain({
            tenantId: tenantObjectId,
            idempotencyKey: options.idempotencyKey,
            claimId: claimResult.claimId,
            error: sendErr?.message || 'Outbound dispatch outcome is uncertain',
          });
        } else {
          await outboundIdempotencyService.failClaim({
            tenantId: tenantObjectId,
            idempotencyKey: options.idempotencyKey,
            claimId: claimResult.claimId,
            error: sendErr?.message || 'Pre-dispatch failure',
          });
        }
      }
      throw sendErr;
    }
  }

  /**
   * Sends an outbound media message (IMAGE, VIDEO, AUDIO, DOCUMENT) through the centralized gateway.
   */
  public async sendMediaMessage(
    type: 'IMAGE' | 'VIDEO' | 'AUDIO' | 'DOCUMENT',
    options: SendMediaMessageOptions
  ): Promise<SendTextMessageResponse> {
    const { tenantId, whatsappNumberId, to, mediaUrl, mediaId, caption, filename } = options;

    const validTypes = ['IMAGE', 'VIDEO', 'AUDIO', 'DOCUMENT'];
    if (!validTypes.includes(type)) {
      throw new Error(`Invalid media type: "${type}". Supported: ${validTypes.join(', ')}`);
    }

    if (!mediaUrl && !mediaId) {
      throw new Error('Either mediaUrl or mediaId must be provided for media messages');
    }

    const {
      tenantObjectId,
      numberObjectId,
      normalizedPhone,
      whatsappNumber,
      accessToken,
      contact,
      conversation,
      now,
    } = await this.resolveOutboundContext({ tenantId, whatsappNumberId, to });

    if (mediaId) {
      await this.validateMediaIdOwnershipAndLifetime(mediaId, tenantObjectId, numberObjectId, now);
    }

    // 0. Idempotency Check: return existing result if already dispatched
    if (options.idempotencyKey) {
      const existingMessage = await Message.findOne({
        tenantId: tenantObjectId,
        idempotencyKey: options.idempotencyKey,
      });
      if (existingMessage) {
        logger.info('[Outbound] Idempotent send hit: Message already dispatched', {
          tenantId: String(tenantObjectId),
          idempotencyKey: options.idempotencyKey,
          messageId: existingMessage.provider?.messageId,
        });
        return {
          success: true,
          messageId: existingMessage.provider?.messageId || '',
          status: existingMessage.provider?.status || 'accepted',
          internalMessageId: existingMessage._id,
          conversationId: existingMessage.conversationId,
          contactId: existingMessage.contactId,
        };
      }
    }

    // 0b. Bot handoff interceptor
    if (options.source === 'BOT' || options.source === 'AUTOMATION') {
      await conversationHandoffService.assertBotCanSend(tenantObjectId, conversation._id, now);
    } else if (options.source === 'HUMAN_AGENT') {
      await conversationHandoffService.pauseBotForHuman(
        tenantObjectId,
        conversation._id,
        conversation.handoffWindowMinutes || 30
      );
      if (conversation.firstInboundAt && !conversation.firstResponseAt) {
        const responseTimeSec = Math.max(0, Math.round((now.getTime() - conversation.firstInboundAt.getTime()) / 1000));
        await Conversation.findByIdAndUpdate(conversation._id, {
          $set: {
            firstResponseAt: now,
            'metadata.firstResponseTimeSeconds': responseTimeSec,
          },
        });
      }
    }

    // Centralized Outbound Eligibility Evaluation
    const eligibility = outboundEligibilityService.evaluateOutboundEligibility({
      tenantId: tenantObjectId,
      contactId: contact._id,
      contact,
      conversation,
      messageType: type,
      currentTime: now,
    });

    if (!eligibility.allowed) {
      logger.warn(`[Outbound] ${type} message blocked by eligibility engine`, {
        tenantId: String(tenantObjectId),
        recipient: normalizedPhone,
        rule: eligibility.rule,
        reason: eligibility.reason,
      });
      throw new OutboundEligibilityError(eligibility);
    }

    // Centralized Outbound Rate Limiting & Frequency Capping Check (Before Provider Dispatch)
    await outboundRateLimiterService.assertOutboundRateLimit({
      tenantId: tenantObjectId,
      whatsappNumberId: numberObjectId,
      contactId: contact._id,
      category: options.category || 'UTILITY',
      idempotencyKey: options.idempotencyKey,
      rateLimitOptions: options.rateLimitOptions,
    });

    // Provider type is lowercase
    const providerType = type.toLowerCase() as 'image' | 'video' | 'audio' | 'document';

    // Dispatch to provider adapter
    const providerResult = await whatsappCloudApiService.sendMediaMessage({
      phoneNumberId: whatsappNumber.phoneNumberId,
      accessToken,
      to: normalizedPhone,
      type: providerType,
      mediaUrl,
      mediaId,
      // Audio does not support captions in WhatsApp Cloud API
      caption: type === 'AUDIO' ? undefined : caption,
      // Filename is only applicable to documents
      filename: type === 'DOCUMENT' ? filename : undefined,
      context: options.context,
    });

    // Construct persisted content
    const content: Record<string, unknown> = {};

    // Caption for image, video, document
    if (['IMAGE', 'VIDEO', 'DOCUMENT'].includes(type) && caption) {
      content.caption = caption;
    }

    if (mediaUrl) {
      content.mediaUrl = mediaUrl;
    }

    const media: Record<string, string> = {};
    if (mediaId) media.mediaId = mediaId;
    if (type === 'DOCUMENT' && filename) media.filename = filename;
    if (Object.keys(media).length > 0) {
      content.media = media;
    }

    // Persist outbound Message in MongoDB
    const messageDoc = await Message.create({
      tenantId: tenantObjectId,
      conversationId: conversation._id,
      contactId: contact._id,
      whatsappNumberId: numberObjectId,
      campaignId: options.campaignId ? new Types.ObjectId(String(options.campaignId)) : undefined,
      direction: 'OUTBOUND',
      type,
      content,
      provider: {
        messageId: providerResult.messageId,
        status: providerResult.status || 'accepted',
        timestamp: now,
      },
      context: options.context ? { messageId: options.context.message_id } : undefined,
      replyToMessageId: options.replyToMessageId ? new Types.ObjectId(String(options.replyToMessageId)) : undefined,
      idempotencyKey: options.idempotencyKey || undefined,
      source: options.source,
      agentId: options.agentId ? new Types.ObjectId(String(options.agentId)) : undefined,
    });

    // Update contact and conversation activity timestamps on successful dispatch
    await Promise.all([
      Contact.findByIdAndUpdate(contact._id, {
        $set: {
          lastOutboundAt: now,
          lastActivityAt: now,
        },
      }),
      Conversation.findByIdAndUpdate(conversation._id, {
        $set: {
          lastMessageAt: now,
          status: 'OPEN',
        },
      }),
    ]);

    logger.info(`[Outbound] ${type} message dispatched successfully`, {
      tenantId: String(tenantObjectId),
      whatsappNumberId: String(numberObjectId),
      recipient: normalizedPhone,
      messageId: providerResult.messageId,
      providerStatus: providerResult.status,
      type,
    });

    return {
      success: true,
      messageId: providerResult.messageId,
      status: providerResult.status,
      internalMessageId: messageDoc._id,
      conversationId: conversation._id,
      contactId: contact._id,
    };
  }

  /**
   * Convenience helper to send an Image message.
   */
  public async sendImage(options: SendMediaMessageOptions): Promise<SendTextMessageResponse> {
    return this.sendMediaMessage('IMAGE', options);
  }

  /**
   * Convenience helper to send a Video message.
   */
  public async sendVideo(options: SendMediaMessageOptions): Promise<SendTextMessageResponse> {
    return this.sendMediaMessage('VIDEO', options);
  }

  /**
   * Convenience helper to send an Audio message.
   */
  public async sendAudio(options: SendMediaMessageOptions): Promise<SendTextMessageResponse> {
    return this.sendMediaMessage('AUDIO', options);
  }

  /**
   * Convenience helper to send a Document message.
   */
  public async sendDocument(options: SendMediaMessageOptions): Promise<SendTextMessageResponse> {
    return this.sendMediaMessage('DOCUMENT', options);
  }

  /**
   * Sends an outbound WhatsApp Template message through the centralized gateway.
   * Enforces:
   * 1. Multi-tenant scoping and authorization
   * 2. Template exists and belongs to tenant
   * 3. Template status is strictly APPROVED
   * 4. Parameter count matches template placeholder count
   * 5. Message persistence with type: TEMPLATE and template audit metadata
   */
  public async sendTemplateMessage(
    options: SendTemplateMessageOptions
  ): Promise<SendTextMessageResponse> {
    const { tenantId, whatsappNumberId, to, templateId, templateName, language, parameters } = options;

    if (!templateId && !templateName) {
      throw new Error('Either templateId or templateName must be provided to send a template message');
    }

    // 1. Resolve tenant context, number, account credentials, contact, and conversation
    const {
      tenantObjectId,
      numberObjectId,
      normalizedPhone,
      whatsappNumber,
      whatsappAccount,
      accessToken,
      contact,
      conversation,
      now,
    } = await this.resolveOutboundContext({ tenantId, whatsappNumberId, to });

    // 2. Load tenant-owned Template (strictly tenant-scoped)
    const templateQuery: Record<string, unknown> = {
      tenantId: tenantObjectId,
    };

    if (templateId) {
      if (!Types.ObjectId.isValid(String(templateId))) {
        throw new Error('Invalid templateId format');
      }
      templateQuery._id = new Types.ObjectId(String(templateId));
    } else {
      templateQuery.name = templateName;
      if (language) {
        templateQuery.language = language;
      }
    }

    const template = await Template.findOne(templateQuery);
    if (!template) {
      throw new Error(`Template not found for tenant: ${tenantId}`);
    }

    // Status check: Template must be strictly APPROVED
    if (template.status !== 'APPROVED') {
      throw new Error(`Template "${template.name}" is not APPROVED by Meta (current status: ${template.status})`);
    }

    // Carousel component validation
    const carouselComp = (template.components || []).find(
      (c: any) => String(c.type).toUpperCase() === 'CAROUSEL'
    );
    let normalizedCarouselCards: Array<{
      cardIndex: number;
      headerImage?: { link?: string; id?: string };
      parameters?: string[];
      buttons?: Array<{
        type?: string;
        subType?: string;
        index: number | string;
        payload?: string;
        text?: string;
      }>;
    }> | undefined = undefined;

    if (carouselComp) {
      if (String(template.category || '').toUpperCase() !== 'MARKETING') {
        throw new Error(
          `Carousel template "${template.name}" has category "${template.category}". Only MARKETING carousel templates are supported.`
        );
      }

      const templateCards = Array.isArray(carouselComp.cards) ? carouselComp.cards : [];
      if (templateCards.length < 2 || templateCards.length > 10) {
        throw new Error(
          `Carousel template "${template.name}" must contain between 2 and 10 cards (current: ${templateCards.length})`
        );
      }

      for (let i = 0; i < templateCards.length; i++) {
        const card = templateCards[i];
        const cardHeader = (card.components || []).find((c: any) => c.type === 'HEADER');
        if (cardHeader) {
          const cardHeaderFormat = String(cardHeader.format || '').toUpperCase();
          if (cardHeaderFormat === 'VIDEO') {
            throw new Error(`Carousel card at index ${i} has a VIDEO header. Video carousels are not supported.`);
          }
          if (cardHeaderFormat !== 'IMAGE') {
            throw new Error(
              `Carousel card at index ${i} has an unsupported "${cardHeader.format}" header format. Only IMAGE cards are supported.`
            );
          }
        } else {
          throw new Error(`Carousel card at index ${i} missing required HEADER component.`);
        }
      }

      // Verify card component structure consistency across all cards
      const baseCardCompTypes = (templateCards[0].components || [])
        .map((c: any) => String(c.type || '').toUpperCase())
        .sort()
        .join(',');
      for (let i = 1; i < templateCards.length; i++) {
        const currentTypes = (templateCards[i].components || [])
          .map((c: any) => String(c.type || '').toUpperCase())
          .sort()
          .join(',');
        if (currentTypes !== baseCardCompTypes) {
          throw new Error(
            `Carousel template "${template.name}" has inconsistent card components across cards (card 0 has [${baseCardCompTypes}], card ${i} has [${currentTypes}])`
          );
        }
      }

      // Verify button definitions within template cards
      for (let i = 0; i < templateCards.length; i++) {
        const card = templateCards[i];
        const cardButtonsComp = (card.components || []).find((c: any) => c.type === 'BUTTONS');
        if (cardButtonsComp && Array.isArray(cardButtonsComp.buttons)) {
          if (cardButtonsComp.buttons.length > 2) {
            throw new Error(
              `Carousel card at index ${i} has ${cardButtonsComp.buttons.length} buttons. Meta allows a maximum of 2 buttons per carousel card.`
            );
          }
          for (let bIdx = 0; bIdx < cardButtonsComp.buttons.length; bIdx++) {
            const b = cardButtonsComp.buttons[bIdx];
            const bType = String(b.type || '').toUpperCase();
            if (bType !== 'QUICK_REPLY' && bType !== 'URL') {
              throw new Error(
                `Carousel card at index ${i} has unsupported button type "${b.type}". Only QUICK_REPLY and URL buttons are supported in carousel cards.`
              );
            }
          }
        }
      }

      if (!options.carouselCards || !Array.isArray(options.carouselCards)) {
        throw new Error(
          `Template "${template.name}" requires carouselCards configuration for all ${templateCards.length} cards`
        );
      }

      if (options.carouselCards.length !== templateCards.length) {
        throw new Error(
          `Template "${template.name}" requires ${templateCards.length} carousel cards, but received ${options.carouselCards.length}`
        );
      }

      normalizedCarouselCards = [];

      for (let i = 0; i < templateCards.length; i++) {
        const templateCard = templateCards[i];
        const inputCard = options.carouselCards[i];
        if (!inputCard) {
          throw new Error(`Missing carousel card configuration at index ${i}`);
        }

        const cardIdx = typeof inputCard.cardIndex === 'number' ? inputCard.cardIndex : i;

        // Validate card header image
        const headerImgInput = inputCard.headerImage;
        if (!headerImgInput) {
          throw new Error(`Carousel card at index ${i} requires an image header`);
        }
        const rawUrl = headerImgInput.mediaUrl || headerImgInput.link;
        const rawId = headerImgInput.mediaId || headerImgInput.id;

        if (!rawUrl && !rawId) {
          throw new Error(`Carousel card at index ${i} requires an image header with either mediaUrl or mediaId`);
        }

        let normalizedCardImg: { link?: string; id?: string };
        if (rawUrl) {
          if (typeof rawUrl !== 'string' || rawUrl.trim() === '') {
            throw new Error(`Carousel card at index ${i} image mediaUrl must be a non-empty string`);
          }
          let parsedUrl: URL;
          try {
            parsedUrl = new URL(rawUrl.trim());
          } catch {
            throw new Error(`Carousel card at index ${i} invalid image URL format`);
          }
          if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
            throw new Error(
              `Carousel card at index ${i} image URL protocol "${parsedUrl.protocol}" is not supported. Must be http: or https:`
            );
          }
          const ext = path.extname(parsedUrl.pathname).toLowerCase();
          const disallowedExts = ['.exe', '.sh', '.bat', '.cmd', '.js', '.ts', '.py', '.bin', '.php'];
          if (disallowedExts.includes(ext)) {
            throw new Error(`Carousel card at index ${i} image URL references a disallowed file extension: "${ext}"`);
          }
          normalizedCardImg = { link: rawUrl.trim() };
        } else {
          const cleanId = String(rawId).trim();
          if (!cleanId) {
            throw new Error(`Carousel card at index ${i} mediaId must be a non-empty string`);
          }
          await this.validateMediaIdOwnershipAndLifetime(cleanId, tenantObjectId, numberObjectId, now);
          normalizedCardImg = { id: cleanId };
        }

        // Validate card body variables if any
        const cardBody = (templateCard.components || []).find((c: any) => c.type === 'BODY');
        let cardParams: string[] | undefined = undefined;
        if (cardBody && typeof cardBody.text === 'string') {
          const matches = cardBody.text.match(/\{\{(\d+)\}\}/g);
          const reqCount = matches ? new Set(matches).size : 0;
          if (reqCount > 0) {
            const inputParams = Array.isArray(inputCard.parameters) ? inputCard.parameters : [];
            if (inputParams.length < reqCount) {
              throw new Error(
                `Carousel card at index ${i} requires ${reqCount} body parameter(s), but received ${inputParams.length}`
              );
            }
            cardParams = inputParams.map(String);
          }
        }

        // Card buttons validation
        let cardButtons: Array<{
          type?: string;
          subType?: string;
          index: number | string;
          payload?: string;
          text?: string;
        }> | undefined = undefined;

        if (inputCard.buttons && Array.isArray(inputCard.buttons)) {
          if (inputCard.buttons.length > 2) {
            throw new Error(
              `Carousel card at index ${i} cannot have more than 2 buttons (received: ${inputCard.buttons.length})`
            );
          }
          cardButtons = [];
          for (let bIdx = 0; bIdx < inputCard.buttons.length; bIdx++) {
            const b = inputCard.buttons[bIdx];
            const bType = String(b.type || b.subType || 'quick_reply').toLowerCase();
            if (bType !== 'quick_reply' && bType !== 'url') {
              throw new Error(
                `Carousel card at index ${i} button at index ${bIdx} has unsupported type "${b.type || b.subType}". Only quick_reply and url buttons are supported.`
              );
            }
            if (bType === 'quick_reply' && (!b.payload || typeof b.payload !== 'string' || b.payload.trim() === '')) {
              throw new Error(
                `Carousel card at index ${i} quick_reply button at index ${bIdx} requires a non-empty payload`
              );
            }
            if (bType === 'url' && (!b.text || typeof b.text !== 'string' || b.text.trim() === '')) {
              throw new Error(
                `Carousel card at index ${i} url button at index ${bIdx} requires a non-empty parameter value`
              );
            }
            cardButtons.push({
              type: b.type,
              subType: b.subType || b.type || 'quick_reply',
              index: b.index !== undefined ? b.index : bIdx,
              payload: b.payload,
              text: b.text,
            });
          }
        }

        normalizedCarouselCards.push({
          cardIndex: cardIdx,
          headerImage: normalizedCardImg,
          parameters: cardParams,
          buttons: cardButtons,
        });
      }
    } else if (options.carouselCards) {
      throw new Error(`Template "${template.name}" does not support carousel cards`);
    }

    // Header component validation
    const headerComp = (template.components || []).find((c: any) => c.type === 'HEADER');
    let normalizedHeaderImage: { link?: string; id?: string } | undefined = undefined;

    if (headerComp) {
      const format = String(headerComp.format || 'TEXT').toUpperCase();
      if (format === 'IMAGE') {
        if (!options.headerImage) {
          throw new Error(`Template "${template.name}" requires an image header, but no image was provided`);
        }
        const rawUrl = options.headerImage.mediaUrl || options.headerImage.link;
        const rawId = options.headerImage.mediaId || options.headerImage.id;

        if (!rawUrl && !rawId) {
          throw new Error(`Template "${template.name}" requires an image header with either mediaUrl or mediaId`);
        }

        if (rawUrl) {
          if (typeof rawUrl !== 'string' || rawUrl.trim() === '') {
            throw new Error('Image header mediaUrl must be a non-empty string');
          }
          let parsedUrl: URL;
          try {
            parsedUrl = new URL(rawUrl.trim());
          } catch {
            throw new Error('Invalid image header URL format');
          }
          if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
            throw new Error(`Image header URL protocol "${parsedUrl.protocol}" is not supported. Must be http: or https:`);
          }
          const ext = path.extname(parsedUrl.pathname).toLowerCase();
          const disallowedExts = ['.exe', '.sh', '.bat', '.cmd', '.js', '.ts', '.py', '.bin', '.php'];
          if (disallowedExts.includes(ext)) {
            throw new Error(`Image header URL references a disallowed file extension: "${ext}"`);
          }
          normalizedHeaderImage = { link: rawUrl.trim() };
        } else if (rawId) {
          if (typeof rawId !== 'string' || rawId.trim() === '') {
            throw new Error('Image header mediaId must be a non-empty string');
          }
          const cleanId = rawId.trim();
          await this.validateMediaIdOwnershipAndLifetime(cleanId, tenantObjectId, numberObjectId, now);
          normalizedHeaderImage = { id: cleanId };
        }
      } else if (format === 'VIDEO') {
        throw new Error(`Template "${template.name}" has a VIDEO header. Video-header templates are not supported.`);
      } else if (format === 'DOCUMENT') {
        throw new Error(`Template "${template.name}" has a DOCUMENT header. Document-header templates are not supported.`);
      } else if (format !== 'TEXT') {
        throw new Error(`Template "${template.name}" has an unsupported ${format} header format.`);
      } else if (options.headerImage) {
        throw new Error(`Template "${template.name}" does not support an image header`);
      }
    } else if (options.headerImage) {
      throw new Error(`Template "${template.name}" does not support an image header`);
    }

    // WABA association check: If template has a wabaId and account has a wabaId, they must match
    if (template.wabaId && whatsappAccount?.wabaId && template.wabaId !== whatsappAccount.wabaId) {
      throw new Error(`Template WABA ID "${template.wabaId}" does not match WhatsApp Account WABA ID "${whatsappAccount.wabaId}"`);
    }

    // 4. Target language check
    const targetLanguage = language || template.language || 'en_US';
    if (language && template.language && language !== template.language) {
      throw new Error(`Requested language "${language}" does not match template language "${template.language}"`);
    }

    // 5. Parameter validation (count and string non-empty <= 1024 chars)
    const paramList = Array.isArray(parameters) ? parameters : [];
    const requiredCount = template.variableCount || 0;
    if (paramList.length < requiredCount) {
      throw new Error(`Template "${template.name}" requires ${requiredCount} parameter(s), but only ${paramList.length} were provided.`);
    }
    if (paramList.length > requiredCount) {
      throw new Error(`Template "${template.name}" requires ${requiredCount} parameter(s), but ${paramList.length} were provided.`);
    }

    for (let i = 0; i < paramList.length; i++) {
      const param = paramList[i];
      if (typeof param !== 'string' || param.trim() === '') {
        throw new Error(`Template parameter at index ${i + 1} cannot be empty`);
      }
      if (param.length > 1024) {
        throw new Error(`Template parameter at index ${i + 1} exceeds maximum length of 1024 characters`);
      }
    }

    // 0. Atomic Idempotency Claim Reservation
    let claimResult: OutboundClaimResult | undefined;
    if (options.idempotencyKey) {
      const requestFingerprint = outboundIdempotencyService.computeRequestFingerprint({
        tenantId: tenantObjectId,
        conversationId: conversation._id,
        type: 'TEMPLATE',
        templateName: template.name,
        language: targetLanguage,
        parameters: paramList,
        headerImage: normalizedHeaderImage || options.headerImage,
        carouselCards: normalizedCarouselCards || options.carouselCards,
        replyToMessageId: options.replyToMessageId,
      });

      claimResult = await outboundIdempotencyService.acquireClaim({
        tenantId: tenantObjectId,
        idempotencyKey: options.idempotencyKey,
        conversationId: conversation._id,
        requestFingerprint,
        agentId: options.agentId ? new Types.ObjectId(String(options.agentId)) : undefined,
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
        logger.info('[Outbound] Idempotent send hit: Template already dispatched', {
          tenantId: String(tenantObjectId),
          idempotencyKey: options.idempotencyKey,
        });
        return claimResult.response as unknown as SendTextMessageResponse;
      }

      if (claimResult.status === 'IN_PROGRESS') {
        const err: any = new Error('A template message send with this idempotency key is already in progress');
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
      // 0b. Bot handoff interceptor
      if (options.source === 'BOT' || options.source === 'AUTOMATION') {
        await conversationHandoffService.assertBotCanSend(tenantObjectId, conversation._id, now);
      } else if (options.source === 'HUMAN_AGENT') {
        await conversationHandoffService.pauseBotForHuman(
          tenantObjectId,
          conversation._id,
          conversation.handoffWindowMinutes || 30
        );
        if (conversation.firstInboundAt && !conversation.firstResponseAt) {
          const responseTimeSec = Math.max(0, Math.round((now.getTime() - conversation.firstInboundAt.getTime()) / 1000));
          await Conversation.findByIdAndUpdate(conversation._id, {
            $set: {
              firstResponseAt: now,
              'metadata.firstResponseTimeSeconds': responseTimeSec,
            },
          });
        }
      }

      // 3. Centralized Outbound Eligibility Evaluation
      const eligibility = outboundEligibilityService.evaluateOutboundEligibility({
        tenantId: tenantObjectId,
        contactId: contact._id,
        contact,
        conversation,
        messageType: 'TEMPLATE',
        template,
        currentTime: now,
      });

      if (!eligibility.allowed) {
        logger.warn('[Outbound] Template message blocked by eligibility engine', {
          tenantId: String(tenantObjectId),
          recipient: normalizedPhone,
          templateName: template.name,
          rule: eligibility.rule,
          reason: eligibility.reason,
        });
        throw new OutboundEligibilityError(eligibility);
      }

      // Centralized Outbound Rate Limiting & Frequency Capping Check (Before Provider Dispatch)
      await outboundRateLimiterService.assertOutboundRateLimit({
        tenantId: tenantObjectId,
        whatsappNumberId: numberObjectId,
        contactId: contact._id,
        category: template.category || options.category || 'UTILITY',
        idempotencyKey: options.idempotencyKey,
        rateLimitOptions: options.rateLimitOptions,
      });

      // Atomically mark DISPATCHING before invoking Meta Cloud API send endpoint
      if (options.idempotencyKey && claimResult && claimResult.status === 'CLAIMED') {
        await outboundIdempotencyService.markDispatching({
          tenantId: tenantObjectId,
          idempotencyKey: options.idempotencyKey,
          claimId: claimResult.claimId,
        });
        isDispatching = true;
      }

      // 6. Dispatch to provider adapter
      const providerResult = await whatsappCloudApiService.sendTemplateMessage({
        phoneNumberId: whatsappNumber.phoneNumberId,
        accessToken,
        to: normalizedPhone,
        templateName: template.name,
        languageCode: targetLanguage,
        parameters: paramList,
        headerImage: normalizedHeaderImage,
        carouselCards: normalizedCarouselCards,
        context: options.context,
      });

      // Render text with substituted parameters for client display and searchability
      const renderedBody = renderTemplateText(template.components as any, paramList);

      // 7. Persist outbound Message with type: TEMPLATE and audit metadata
      const messageDoc = await Message.create({
        tenantId: tenantObjectId,
        conversationId: conversation._id,
        contactId: contact._id,
        whatsappNumberId: numberObjectId,
        campaignId: options.campaignId ? new Types.ObjectId(String(options.campaignId)) : undefined,
        direction: 'OUTBOUND',
        type: 'TEMPLATE',
        content: {
          text: renderedBody,
          template: {
            templateId: template._id,
            name: template.name,
            language: targetLanguage,
            parameters: paramList,
            headerImage: normalizedHeaderImage,
            carouselCards: normalizedCarouselCards,
          },
        },
        provider: {
          messageId: providerResult.messageId,
          status: providerResult.status || 'accepted',
          timestamp: now,
        },
        context: options.context ? { messageId: options.context.message_id } : undefined,
        replyToMessageId: options.replyToMessageId ? new Types.ObjectId(String(options.replyToMessageId)) : undefined,
        idempotencyKey: options.idempotencyKey || undefined,
        source: options.source,
        agentId: options.agentId ? new Types.ObjectId(String(options.agentId)) : undefined,
      });

      // Update contact and conversation activity timestamps on successful dispatch
      await Promise.all([
        Contact.findByIdAndUpdate(contact._id, {
          $set: {
            lastOutboundAt: now,
            lastActivityAt: now,
          },
        }),
        Conversation.findByIdAndUpdate(conversation._id, {
          $set: {
            lastMessageAt: now,
            status: 'OPEN',
          },
        }),
      ]);

      const responsePayload: SendTextMessageResponse = {
        success: true,
        messageId: providerResult.messageId,
        status: providerResult.status,
        internalMessageId: messageDoc._id,
        conversationId: conversation._id,
        contactId: contact._id,
      };

      if (options.idempotencyKey && claimResult && claimResult.status === 'CLAIMED') {
        await outboundIdempotencyService.completeClaim({
          tenantId: tenantObjectId,
          idempotencyKey: options.idempotencyKey,
          claimId: claimResult.claimId,
          messageId: providerResult.messageId,
          internalMessageId: messageDoc._id,
          responsePayload: responsePayload as unknown as Record<string, unknown>,
        });
      }

      logger.info('[Outbound] Template message dispatched successfully', {
        tenantId: String(tenantObjectId),
        whatsappNumberId: String(numberObjectId),
        recipient: normalizedPhone,
        templateName: template.name,
        messageId: providerResult.messageId,
        providerStatus: providerResult.status,
      });

      return responsePayload;
    } catch (sendErr: any) {
      if (options.idempotencyKey && claimResult && claimResult.status === 'CLAIMED') {
        if (isDispatching) {
          await outboundIdempotencyService.markUncertain({
            tenantId: tenantObjectId,
            idempotencyKey: options.idempotencyKey,
            claimId: claimResult.claimId,
            error: sendErr?.message || 'Outbound dispatch outcome is uncertain',
          });
        } else {
          await outboundIdempotencyService.failClaim({
            tenantId: tenantObjectId,
            idempotencyKey: options.idempotencyKey,
            claimId: claimResult.claimId,
            error: sendErr?.message || 'Pre-dispatch failure',
          });
        }
      }
      throw sendErr;
    }
  }

  /**
   * Sends an outbound interactive button message (welcome message with up to 3 quick-reply buttons).
   * Enforces:
   * 1. Multi-tenant scoping and authorization
   * 2. Encrypted tenant credential resolution (no global token fallback)
   * 3. 24-hour service window policy for non-template interactive messages
   * 4. Outbound idempotency check & claim management
   * 5. Rate limiting
   * 6. MongoDB Message persistence with type: 'INTERACTIVE'
   */
  public async sendInteractiveButtonMessage(
    options: SendInteractiveButtonMessageOptions
  ): Promise<SendTextMessageResponse> {
    const { tenantId, whatsappNumberId, to, bodyText, headerText, footerText, buttons } = options;

    if (!bodyText || typeof bodyText !== 'string' || bodyText.trim() === '') {
      throw new Error('bodyText is required for interactive button message');
    }

    if (!Array.isArray(buttons) || buttons.length === 0 || buttons.length > 3) {
      throw new Error('Interactive button message requires between 1 and 3 buttons');
    }

    // 1. Resolve tenant context, number, account credentials, contact, and conversation
    const {
      tenantObjectId,
      numberObjectId,
      normalizedPhone,
      whatsappNumber,
      accessToken,
      contact,
      conversation,
      now,
    } = await this.resolveOutboundContext({ tenantId, whatsappNumberId, to });

    // 2. Bot handoff / agent assignment check
    if (options.source === 'BOT' || options.source === 'AUTOMATION') {
      await conversationHandoffService.assertBotCanSend(tenantObjectId, conversation._id, now);
    } else if (options.source === 'HUMAN_AGENT') {
      await conversationHandoffService.pauseBotForHuman(
        tenantObjectId,
        conversation._id,
        conversation.handoffWindowMinutes || 30
      );
    }

    // 3. Centralized Outbound Eligibility Evaluation (interactive messages require active 24h window)
    const eligibility = outboundEligibilityService.evaluateOutboundEligibility({
      tenantId: tenantObjectId,
      contactId: contact._id,
      contact,
      conversation,
      messageType: 'INTERACTIVE',
      currentTime: now,
    });

    if (!eligibility.allowed) {
      logger.warn('[Outbound] Interactive button message blocked by eligibility engine', {
        tenantId: String(tenantObjectId),
        recipient: normalizedPhone,
        rule: eligibility.rule,
        reason: eligibility.reason,
      });
      throw new OutboundEligibilityError(eligibility);
    }

    // 4. Rate limiting
    await outboundRateLimiterService.assertOutboundRateLimit({
      tenantId: tenantObjectId,
      whatsappNumberId: numberObjectId,
      contactId: contact._id,
      category: options.category || 'UTILITY',
      idempotencyKey: options.idempotencyKey,
      rateLimitOptions: options.rateLimitOptions,
    });

    // 5. Idempotency claim reservation
    let claimResult: OutboundClaimResult | undefined;
    if (options.idempotencyKey) {
      const requestFingerprint = outboundIdempotencyService.computeRequestFingerprint({
        tenantId: tenantObjectId,
        conversationId: conversation._id,
        type: 'INTERACTIVE',
        text: bodyText,
        replyToMessageId: options.replyToMessageId,
      });

      claimResult = await outboundIdempotencyService.acquireClaim({
        tenantId: tenantObjectId,
        idempotencyKey: options.idempotencyKey,
        conversationId: conversation._id,
        requestFingerprint,
        agentId: options.agentId ? new Types.ObjectId(String(options.agentId)) : undefined,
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
        logger.info('[Outbound] Idempotent send hit: Interactive message already dispatched', {
          tenantId: String(tenantObjectId),
          idempotencyKey: options.idempotencyKey,
        });
        return claimResult.response as unknown as SendTextMessageResponse;
      }

      if (claimResult.status === 'IN_PROGRESS') {
        const err: any = new Error('An interactive message send with this idempotency key is already in progress');
        err.code = 'IDEMPOTENCY_IN_PROGRESS';
        err.statusCode = 409;
        throw err;
      }

      if (claimResult.status === 'UNCERTAIN') {
        const err: any = new Error('Previous interactive send outcome is UNCERTAIN. Automatic resend is blocked.');
        err.code = 'IDEMPOTENCY_UNCERTAIN';
        err.statusCode = 409;
        throw err;
      }
    }

    let isDispatching = false;
    try {
      isDispatching = true;
      const providerResult = await whatsappCloudApiService.sendInteractiveButtonMessage({
        phoneNumberId: whatsappNumber.phoneNumberId,
        accessToken,
        to: normalizedPhone,
        bodyText,
        headerText,
        footerText,
        buttons,
        context: options.context,
      });
      isDispatching = false;

      // 6. Persist outbound Message in MongoDB
      const messageDoc = await Message.create({
        tenantId: tenantObjectId,
        conversationId: conversation._id,
        contactId: contact._id,
        whatsappNumberId: numberObjectId,
        campaignId: options.campaignId ? new Types.ObjectId(String(options.campaignId)) : undefined,
        direction: 'OUTBOUND',
        type: 'INTERACTIVE',
        content: {
          text: bodyText,
          interactive: {
            type: 'button',
            header: headerText,
            body: bodyText,
            footer: footerText,
            buttons,
          },
        },
        provider: {
          messageId: providerResult.messageId,
          status: providerResult.status || 'accepted',
          timestamp: now,
        },
        context: options.context ? { messageId: options.context.message_id } : undefined,
        replyToMessageId: options.replyToMessageId ? new Types.ObjectId(String(options.replyToMessageId)) : undefined,
        idempotencyKey: options.idempotencyKey || undefined,
        source: options.source || 'AUTOMATION',
        agentId: options.agentId ? new Types.ObjectId(String(options.agentId)) : undefined,
      });

      // 7. Update contact and conversation
      await Promise.all([
        Contact.findByIdAndUpdate(contact._id, {
          $set: {
            lastOutboundAt: now,
            lastActivityAt: now,
          },
        }),
        Conversation.findByIdAndUpdate(conversation._id, {
          $set: {
            lastMessageAt: now,
            status: 'OPEN',
          },
        }),
      ]);

      const responsePayload: SendTextMessageResponse = {
        success: true,
        messageId: providerResult.messageId,
        status: providerResult.status,
        internalMessageId: messageDoc._id,
        conversationId: conversation._id,
        contactId: contact._id,
      };

      if (options.idempotencyKey && claimResult && claimResult.status === 'CLAIMED') {
        await outboundIdempotencyService.completeClaim({
          tenantId: tenantObjectId,
          idempotencyKey: options.idempotencyKey,
          claimId: claimResult.claimId,
          messageId: providerResult.messageId,
          internalMessageId: messageDoc._id,
          responsePayload: responsePayload as unknown as Record<string, unknown>,
        });
      }

      logger.info('[Outbound] Interactive button message dispatched successfully', {
        tenantId: String(tenantObjectId),
        whatsappNumberId: String(numberObjectId),
        recipient: normalizedPhone,
        messageId: providerResult.messageId,
        providerStatus: providerResult.status,
      });

      return responsePayload;
    } catch (sendErr: any) {
      if (options.idempotencyKey && claimResult && claimResult.status === 'CLAIMED') {
        if (isDispatching) {
          await outboundIdempotencyService.markUncertain({
            tenantId: tenantObjectId,
            idempotencyKey: options.idempotencyKey,
            claimId: claimResult.claimId,
            error: sendErr?.message || 'Outbound dispatch outcome is uncertain',
          });
        } else {
          await outboundIdempotencyService.failClaim({
            tenantId: tenantObjectId,
            idempotencyKey: options.idempotencyKey,
            claimId: claimResult.claimId,
            error: sendErr?.message || 'Pre-dispatch failure',
          });
        }
      }
      throw sendErr;
    }
  }
}

export const whatsappOutboundService = new WhatsAppOutboundService();


