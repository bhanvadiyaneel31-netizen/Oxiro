import { Types } from 'mongoose';
import {
  WhatsAppNumber,
  WhatsAppAccount,
  Contact,
  Conversation,
  Message,
  Template,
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
}

export interface SendTemplateMessageOptions {
  tenantId: string | Types.ObjectId;
  whatsappNumberId: string | Types.ObjectId;
  to: string;
  templateId?: string | Types.ObjectId;
  templateName?: string;
  language?: string;
  parameters?: string[];
  idempotencyKey?: string;
  category?: 'MARKETING' | 'UTILITY' | 'AUTHENTICATION' | string;
  rateLimitOptions?: OutboundRateLimitOptions;
  source?: 'HUMAN_AGENT' | 'BOT' | 'AUTOMATION' | 'SYSTEM' | string;
  agentId?: string | Types.ObjectId;
  campaignId?: string | Types.ObjectId;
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

    // Read accessToken strictly from the internal tenant-scoped WhatsAppAccount (with dev fallback)
    let accessToken = whatsappAccount.getDecryptedAccessToken() || process.env.WHATSAPP_ACCESS_TOKEN;
    if (!accessToken || accessToken.trim() === '') {
      // In explicit mock outbound mode, allow a safe simulated token without credentials
      if (process.env.WHATSAPP_MOCK_OUTBOUND === 'true') {
        accessToken = 'mock_outbound_simulated_token';
      } else {
        logger.error(`[Outbound] Missing accessToken for tenant: ${tenantId}, number: ${whatsappNumberId}`);
        throw new Error('WhatsApp access token is not configured for this account. Please configure it in your account settings or environment.');
      }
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
      accessToken,
      contact,
      conversation,
      now,
    };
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

    // Send message through provider adapter
    const providerResult = await whatsappCloudApiService.sendTextMessage({
      phoneNumberId: whatsappNumber.phoneNumberId,
      accessToken,
      to: normalizedPhone,
      text: message,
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
      idempotencyKey: options.idempotencyKey || undefined,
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

    // Operational logging (zero secret exposure)
    logger.info('[Outbound] Text message dispatched successfully', {
      tenantId: String(tenantObjectId),
      whatsappNumberId: String(numberObjectId),
      recipient: normalizedPhone,
      messageId: providerResult.messageId,
      providerStatus: providerResult.status,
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
      idempotencyKey: options.idempotencyKey || undefined,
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

    // 4. Target language check
    const targetLanguage = language || template.language || 'en_US';
    if (language && template.language && language !== template.language) {
      throw new Error(`Requested language "${language}" does not match template language "${template.language}"`);
    }

    // 5. Parameter count validation
    const paramList = Array.isArray(parameters) ? parameters : [];
    const requiredCount = template.variableCount || 0;
    if (paramList.length < requiredCount) {
      throw new Error(`Template "${template.name}" requires ${requiredCount} parameter(s), but only ${paramList.length} were provided.`);
    }
    if (paramList.length > requiredCount) {
      throw new Error(`Template "${template.name}" requires ${requiredCount} parameter(s), but ${paramList.length} were provided.`);
    }

    // Centralized Outbound Rate Limiting & Frequency Capping Check (Before Provider Dispatch)
    // Template category (e.g. MARKETING vs UTILITY/AUTHENTICATION) determines frequency capping
    await outboundRateLimiterService.assertOutboundRateLimit({
      tenantId: tenantObjectId,
      whatsappNumberId: numberObjectId,
      contactId: contact._id,
      category: template.category || options.category || 'UTILITY',
      idempotencyKey: options.idempotencyKey,
      rateLimitOptions: options.rateLimitOptions,
    });

    // 6. Dispatch to provider adapter
    const providerResult = await whatsappCloudApiService.sendTemplateMessage({
      phoneNumberId: whatsappNumber.phoneNumberId,
      accessToken,
      to: normalizedPhone,
      templateName: template.name,
      languageCode: targetLanguage,
      parameters: paramList,
    });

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
        template: {
          templateId: template._id,
          name: template.name,
          language: targetLanguage,
          parameters: paramList,
        },
      },
      provider: {
        messageId: providerResult.messageId,
        status: providerResult.status || 'accepted',
        timestamp: now,
      },
      idempotencyKey: options.idempotencyKey || undefined,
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

    logger.info('[Outbound] Template message dispatched successfully', {
      tenantId: String(tenantObjectId),
      whatsappNumberId: String(numberObjectId),
      recipient: normalizedPhone,
      templateName: template.name,
      messageId: providerResult.messageId,
      providerStatus: providerResult.status,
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
}

export const whatsappOutboundService = new WhatsAppOutboundService();


