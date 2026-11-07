import path from 'path';
import { Types } from 'mongoose';
import {
  WhatsAppNumber,
  WhatsAppAccount,
  Contact,
  Conversation,
  Message,
  Template,
  TemplateMediaAsset,
  OutboundIdempotencyLedger,
  renderTemplateText,
} from '../../models';
import { templateMediaStorageService } from '../templates/templateMediaStorage.service';
import {
  whatsappCloudApiService,
  WhatsAppCloudApiError,
} from '../whatsapp/whatsappCloudApi.service';
import {
  outboundEligibilityService,
  OutboundEligibilityError,
} from './outboundEligibility.service';
export { OutboundEligibilityError };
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
  uploadedAt?: Date;
  uploadProvenance?: 'OXIRIO_OUTBOUND_UPLOAD' | string;
}

export type OutboundBlockReason =
  | 'INTERNAL_ELIGIBILITY_REJECTION'
  | 'QUEUE_REJECTION'
  | 'WORKER_FAILURE'
  | 'META_API_REJECTION'
  | 'WHATSAPP_DELIVERY_FAILURE';

export interface OutboundDiagnosticMetadata {
  blockedBeforeMeta: boolean;
  blockReason: OutboundBlockReason;
  eligibilityRule?: string;
  messageCategory: string;
  messageOrigin: string;
  templateName?: string;
  conversationId?: string;
  workspaceId: string;
  wabaAccountId?: string;
  phoneNumberId?: string;
  metaErrorCode?: number;
  reason?: string;
}

export function logOutboundDiagnostic(meta: OutboundDiagnosticMetadata): void {
  logger.warn('📊 [OutboundDiagnostics] Outbound message blocked or rejected', {
    blockedBeforeMeta: meta.blockedBeforeMeta,
    blockReason: meta.blockReason,
    eligibilityRule: meta.eligibilityRule,
    messageCategory: meta.messageCategory,
    messageOrigin: meta.messageOrigin,
    templateName: meta.templateName,
    conversationId: meta.conversationId,
    workspaceId: meta.workspaceId,
    wabaAccountId: meta.wabaAccountId,
    phoneNumberId: meta.phoneNumberId,
    metaErrorCode: meta.metaErrorCode,
    reason: meta.reason,
  });
}

export interface OutboundCarouselCardOption {
  cardIndex: number;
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
  carouselCards?: OutboundCarouselCardOption[];
  limitedTimeOffer?: {
    expirationTimeMs?: number;
  };
  couponCode?: string;
  buttons?: Array<{
    type?: string;
    subType?: string;
    index?: number | string;
    couponCode?: string;
    payload?: string;
    text?: string;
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
   * Authoritative Media ID Ownership and Lifetime Validation:
   * 1. Non-empty string check.
   * 2. Strict Tenant Isolation: Every local record referencing this media ID must belong to tenantObjectId.
   * 3. Strict Sender-Phone Scoping: Every local record referencing this media ID must belong to numberObjectId
   *    (either directly on record.whatsappNumberId or via its referenced conversation.whatsappNumberId).
   *    Fails closed if the record cannot be affirmatively verified for this phone number.
   * 4. Inbound Customer Media Rejection: If any matching record is an inbound customer message
   *    (direction === 'INBOUND' or uploadProvenance === 'INBOUND_CUSTOMER_MEDIA'), it is rejected.
   * 5. Authoritative Upload Provenance: The media ID must have been created through Oxiro's trusted
   *    upload flow (an OutboundIdempotencyLedger record with providerMediaId, or an outbound media
   *    message with type IMAGE|VIDEO|AUDIO|DOCUMENT and content.media.mediaId). Messages of type TEMPLATE
   *    merely reference headers/cards and do not establish upload provenance.
   * 6. Trustworthy Upload Timestamp & 30-Day Expiry:
   *    The upload timestamp is extracted from record.mediaUploadedAt or msg.content.media.uploadedAt
   *    (or the initial upload message's creation timestamp). Subsequent messages referencing the media
   *    do not refresh the lifetime. Fails closed if no verifiable timestamp exists or if >30 days old.
   * 7. Fail Closed: Provider metadata lookup (GET /{media_id}) returns only asset binary properties
   *    and does not return uploading phone number. Unknown media IDs without local provenance strictly fail closed.
   */
  private async validateMediaIdOwnershipAndLifetime(
    mediaId: string,
    tenantObjectId: Types.ObjectId,
    numberObjectId: Types.ObjectId,
    now: Date,
    authContext?: { accessToken?: string; phoneNumberId?: string }
  ): Promise<void> {
    const cleanId = String(mediaId).trim();
    if (!cleanId) {
      throw new Error('Media ID must be a non-empty string');
    }

    // 1. Retrieve all local database records referencing this media ID
    const [ledgerRecords, messageRecords, templateAssetRecords] = await Promise.all([
      OutboundIdempotencyLedger.find({ providerMediaId: cleanId }).sort({ createdAt: 1 }),
      Message.find({
        $or: [
          { 'content.media.mediaId': cleanId },
          { 'content.mediaId': cleanId },
        ],
      }).sort({ createdAt: 1 }),
      TemplateMediaAsset.find({ whatsappMediaId: cleanId }),
    ]);

    // 2. Strict Tenant Isolation Check across all matching records
    for (const record of ledgerRecords) {
      if (!record.tenantId.equals(tenantObjectId)) {
        throw new Error('Media does not belong to the authenticated tenant');
      }
    }
    for (const msg of messageRecords) {
      if (!msg.tenantId.equals(tenantObjectId)) {
        throw new Error('Media does not belong to the authenticated tenant');
      }
    }
    for (const asset of templateAssetRecords) {
      if (!asset.tenantId.equals(tenantObjectId)) {
        throw new Error('Media does not belong to the authenticated tenant');
      }
    }

    // 3. Strict Sender-Phone Scoping Check
    // Every record must be verified to belong to the exact sending WhatsApp phone number.
    for (const record of ledgerRecords) {
      if (record.whatsappNumberId) {
        if (!record.whatsappNumberId.equals(numberObjectId)) {
          throw new Error('Media does not belong to the sending WhatsApp phone number');
        }
      } else if (record.conversationId) {
        const conv = await Conversation.findById(record.conversationId);
        if (!conv || !conv.whatsappNumberId || !conv.whatsappNumberId.equals(numberObjectId)) {
          throw new Error('Media does not belong to the sending WhatsApp phone number');
        }
      } else {
        // Cannot affirmatively establish sending phone number ownership
        throw new Error('Media does not belong to the sending WhatsApp phone number');
      }
    }

    for (const msg of messageRecords) {
      if (msg.whatsappNumberId) {
        if (!msg.whatsappNumberId.equals(numberObjectId)) {
          throw new Error('Media does not belong to the sending WhatsApp phone number');
        }
      } else if (msg.conversationId) {
        const conv = await Conversation.findById(msg.conversationId);
        if (!conv || !conv.whatsappNumberId || !conv.whatsappNumberId.equals(numberObjectId)) {
          throw new Error('Media does not belong to the sending WhatsApp phone number');
        }
      } else {
        throw new Error('Media does not belong to the sending WhatsApp phone number');
      }
    }

    for (const asset of templateAssetRecords) {
      if (asset.whatsappMediaPhoneNumberId && authContext?.phoneNumberId) {
        if (asset.whatsappMediaPhoneNumberId !== authContext.phoneNumberId) {
          throw new Error('Media does not belong to the sending WhatsApp phone number');
        }
      }
    }

    // 4. Inbound Customer Media Rejection
    // An inbound customer's media cannot be repurposed as an outbound media reference.
    const hasInboundMedia = messageRecords.some(
      (m) => m.direction === 'INBOUND' || m.content?.media?.uploadProvenance === 'INBOUND_CUSTOMER_MEDIA'
    );
    if (hasInboundMedia) {
      throw new Error(
        'Inbound customer media cannot be used for outbound dispatches; media must be uploaded by the authenticated sending number'
      );
    }

    // 5. Authoritative Upload Provenance Verification
    // A record must prove the media was uploaded through Oxiro's trusted outbound upload flow.
    //
    // A qualifying OutboundIdempotencyLedger record must establish:
    // - Exact tenantId (verified in step 2)
    // - Exact sending whatsappNumberId (verified in step 3)
    // - Matching providerMediaId === cleanId
    // - Explicit trusted outbound provenance: uploadProvenance === 'OXIRIO_OUTBOUND_UPLOAD'
    // - Non-null, valid upload-completion timestamp: mediaUploadedAt
    const qualifyingLedgers = ledgerRecords.filter((record) => {
      if (record.providerMediaId !== cleanId) return false;
      if (record.uploadProvenance !== 'OXIRIO_OUTBOUND_UPLOAD') return false;
      if (!record.mediaUploadedAt) return false;
      const t = new Date(record.mediaUploadedAt).getTime();
      return !isNaN(t);
    });

    // A qualifying outbound Message record must establish:
    // - Exact tenantId (verified in step 2)
    // - Exact sending whatsappNumberId (verified in step 3)
    // - direction === 'OUTBOUND'
    // - Actual media type (IMAGE, VIDEO, AUDIO, DOCUMENT - not TEMPLATE)
    // - Matching content.media.mediaId === cleanId
    // - Explicit trusted outbound provenance: content.media.uploadProvenance === 'OXIRIO_OUTBOUND_UPLOAD'
    // - Non-null, valid upload-completion timestamp on the media record: content.media.uploadedAt
    const qualifyingMessages = messageRecords.filter((msg) => {
      if (msg.direction !== 'OUTBOUND') return false;
      if (msg.type === 'TEMPLATE') return false;
      if (!['IMAGE', 'VIDEO', 'AUDIO', 'DOCUMENT'].includes(String(msg.type).toUpperCase())) return false;
      if (msg.content?.media?.mediaId !== cleanId) return false;
      if (msg.content?.media?.uploadProvenance !== 'OXIRIO_OUTBOUND_UPLOAD') return false;
      if (!msg.content?.media?.uploadedAt) return false;
      const t = new Date(msg.content.media.uploadedAt).getTime();
      return !isNaN(t);
    });

    const qualifyingAssets = templateAssetRecords.filter((asset) => {
      if (asset.whatsappMediaId !== cleanId) return false;
      if (asset.storageStatus !== 'STORED') return false;
      if (authContext?.phoneNumberId && asset.whatsappMediaPhoneNumberId && asset.whatsappMediaPhoneNumberId !== authContext.phoneNumberId) {
        return false;
      }
      return true;
    });

    if (qualifyingLedgers.length === 0 && qualifyingMessages.length === 0 && qualifyingAssets.length === 0) {
      throw new Error(
        `Media ID "${cleanId}" validity or ownership could not be established: No authoritative upload record found for this tenant and sending number`
      );
    }

    // 6. Trustworthy Non-Refreshing Expiry Check
    // Determine authoritative upload timestamps exclusively from proven upload operations.
    // Subsequent outbound messages referencing the same media ID must NOT refresh its 30-day lifetime.
    const uploadTimestamps: number[] = [];
    for (const record of qualifyingLedgers) {
      const t = new Date(record.mediaUploadedAt!).getTime();
      uploadTimestamps.push(t);
    }
    for (const msg of qualifyingMessages) {
      const t = new Date(msg.content.media!.uploadedAt!).getTime();
      uploadTimestamps.push(t);
    }
    for (const asset of qualifyingAssets) {
      const t = new Date(asset.updatedAt || asset.createdAt).getTime();
      if (!isNaN(t)) {
        uploadTimestamps.push(t);
      }
    }

    uploadTimestamps.sort((a, b) => a - b);
    const earliestUploadTime = uploadTimestamps[0];

    // Clock sanity check: upload timestamp cannot be more than 60 seconds in the future
    if (earliestUploadTime - now.getTime() > 60000) {
      throw new Error(
        `Authoritative upload timestamp for media ID "${cleanId}" is invalid (dated in the future)`
      );
    }

    // Precise 30-day boundary check:
    // WhatsApp Cloud API media expires after 30 days (2592000000 ms).
    // If elapsed time is greater than or equal to 30 days, the media ID is expired.
    const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
    const elapsedMs = now.getTime() - earliestUploadTime;
    if (elapsedMs >= THIRTY_DAYS_MS) {
      throw new Error('Media ID has expired (WhatsApp Cloud API media expires after 30 days)');
    }
  }

  /**
   * Resolves an outbound template media header (IMAGE, VIDEO, or DOCUMENT)
   * or a carousel card media header.
   *
   * Distinguishes between:
   * 1. Public HTTPS URL -> { link: url }
   * 2. Oxiro GridFS TemplateMediaAsset (mediaAssetId) -> loads binary, checks/caches Meta media ID, returns { id: whatsappMediaId }
   * 3. Pre-uploaded Meta Cloud API Media ID -> validates ownership & lifetime, returns { id: mediaId }
   */
  private async resolveOutboundMediaHeader(
    format: 'IMAGE' | 'VIDEO' | 'DOCUMENT',
    input: { mediaUrl?: string; link?: string; mediaId?: string; id?: string; filename?: string } | undefined,
    defaultMedia: { mediaUrl?: string; mediaId?: string; originalFilename?: string } | undefined,
    context: {
      tenantObjectId: Types.ObjectId;
      numberObjectId: Types.ObjectId;
      whatsappNumber: any;
      accessToken: string;
      now: Date;
      conversation: any;
    },
    errorPrefix: string
  ): Promise<{ link?: string; id?: string; filename?: string; mediaAssetId?: string }> {
    let rawUrl = input?.mediaUrl || input?.link;
    let rawId = input?.mediaId || input?.id;

    if (!rawUrl && !rawId && defaultMedia) {
      rawUrl = defaultMedia.mediaUrl;
      rawId = defaultMedia.mediaId;
    }

    const isCarousel = errorPrefix.startsWith('Carousel');
    const anOrA = format === 'IMAGE' ? 'an' : 'a';
    const capFormat = format.charAt(0).toUpperCase() + format.slice(1).toLowerCase();

    if (!rawUrl && !rawId) {
      if (!input) {
        if (isCarousel) {
          throw new Error(`${errorPrefix} requires ${anOrA} ${format.toLowerCase()} header`);
        }
        throw new Error(`${errorPrefix} requires ${anOrA} ${format.toLowerCase()} header, but no ${format.toLowerCase()} was provided`);
      }
      throw new Error(`${errorPrefix} requires ${anOrA} ${format.toLowerCase()} header with either mediaUrl or mediaId`);
    }

    if (rawUrl && typeof rawUrl === 'string') {
      const trimmedUrl = rawUrl.trim();

      // Check if rawUrl is an internal GridFS reference like /api/templates/media/:assetId
      const apiMatch = trimmedUrl.match(/\/api\/templates\/media\/([0-9a-fA-F]{24})/);
      if (apiMatch && !rawId) {
        rawId = apiMatch[1];
      } else if (!rawId && !trimmedUrl.startsWith('blob:')) {
        let parsedUrl: URL;
        try {
          parsedUrl = new URL(trimmedUrl);
        } catch {
          if (isCarousel) {
            throw new Error(`${errorPrefix} invalid ${format.toLowerCase()} URL format`);
          }
          throw new Error(`Invalid ${format.toLowerCase()} header URL format`);
        }
        if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
          if (isCarousel) {
            throw new Error(`${errorPrefix} ${format.toLowerCase()} URL protocol "${parsedUrl.protocol}" is not supported. Must be http: or https:`);
          }
          throw new Error(`${capFormat} header URL protocol "${parsedUrl.protocol}" is not supported. Must be http: or https:`);
        }
        const ext = path.extname(parsedUrl.pathname).toLowerCase();
        const disallowedExts = ['.exe', '.sh', '.bat', '.cmd', '.js', '.ts', '.py', '.bin', '.php'];
        if (disallowedExts.includes(ext)) {
          if (isCarousel) {
            throw new Error(`${errorPrefix} ${format.toLowerCase()} URL references a disallowed file extension: "${ext}"`);
          }
          throw new Error(`${capFormat} header URL references a disallowed file extension: "${ext}"`);
        }
        return {
          link: trimmedUrl,
          ...(format === 'DOCUMENT' ? { filename: input?.filename || defaultMedia?.originalFilename } : {}),
        };
      }
    }

    if (!rawId) {
      throw new Error(`${errorPrefix} requires ${anOrA} ${format.toLowerCase()} header with either mediaUrl or mediaId`);
    }

    const cleanId = String(rawId).trim();
    if (!cleanId) {
      throw new Error(`${isCarousel ? `${errorPrefix} ` : `${capFormat} header `}mediaId must be a non-empty string`);
    }

    // Check if cleanId is a local TemplateMediaAsset ObjectId
    if (Types.ObjectId.isValid(cleanId)) {
      const assetObjectId = new Types.ObjectId(cleanId);
      const asset = await TemplateMediaAsset.findOne({
        _id: assetObjectId,
        tenantId: context.tenantObjectId,
        storageStatus: 'STORED',
      });

      if (!asset) {
        // Enforce tenant isolation: check if asset belongs to another tenant
        const crossTenant = await TemplateMediaAsset.findById(assetObjectId);
        if (crossTenant && !crossTenant.tenantId.equals(context.tenantObjectId)) {
          throw new Error('Media does not belong to the authenticated tenant');
        }
        throw new Error(`Media asset "${cleanId}" not found for this tenant`);
      }

      // Check if asset already has a valid, non-expired WhatsApp media ID for this phone number
      const hasValidCached =
        asset.whatsappMediaId &&
        asset.whatsappMediaPhoneNumberId === context.whatsappNumber.phoneNumberId &&
        asset.whatsappMediaExpiresAt &&
        asset.whatsappMediaExpiresAt.getTime() > context.now.getTime();

      if (hasValidCached) {
        const cachedMediaId = asset.whatsappMediaId!;
        const existingLedger = await OutboundIdempotencyLedger.findOne({
          tenantId: context.tenantObjectId,
          whatsappNumberId: context.numberObjectId,
          providerMediaId: cachedMediaId,
        });
        if (!existingLedger) {
          await OutboundIdempotencyLedger.create({
            tenantId: context.tenantObjectId,
            whatsappNumberId: context.numberObjectId,
            conversationId: context.conversation._id,
            idempotencyKey: `tpl-asset-${asset._id}-${context.numberObjectId}-${cachedMediaId}`,
            requestFingerprint: `asset-${asset._id}`,
            status: 'COMPLETED',
            claimId: `asset-claim-${Date.now()}`,
            leaseExpiresAt: asset.whatsappMediaExpiresAt,
            providerMediaId: cachedMediaId,
            mediaUploadedAt: asset.updatedAt || context.now,
            uploadProvenance: 'OXIRIO_OUTBOUND_UPLOAD',
          });
        }
        return {
          id: cachedMediaId,
          link: rawUrl || `/api/templates/media/${asset._id}`,
          mediaAssetId: String(asset._id),
          ...(format === 'DOCUMENT' ? { filename: input?.filename || defaultMedia?.originalFilename || asset.originalFilename } : {}),
        };
      }

      // Buffer retrieval from GridFS
      const { buffer } = await templateMediaStorageService.getMediaBuffer(
        asset._id,
        context.tenantObjectId
      );

      // Upload binary to Meta Cloud API
      const mimeType =
        asset.detectedMimeType ||
        (format === 'IMAGE' ? 'image/jpeg' : format === 'VIDEO' ? 'video/mp4' : 'application/pdf');

      const uploadRes = await whatsappCloudApiService.uploadMedia({
        phoneNumberId: context.whatsappNumber.phoneNumberId,
        accessToken: context.accessToken,
        fileBuffer: buffer,
        filename: asset.originalFilename || `media_${asset._id}`,
        mimeType,
      });

      const newMediaId = uploadRes.mediaId;

      // Register provenance in OutboundIdempotencyLedger
      await OutboundIdempotencyLedger.create({
        tenantId: context.tenantObjectId,
        whatsappNumberId: context.numberObjectId,
        conversationId: context.conversation._id,
        idempotencyKey: `tpl-asset-upload-${asset._id}-${context.numberObjectId}-${Date.now()}`,
        requestFingerprint: `asset-upload-${asset._id}-${Date.now()}`,
        status: 'COMPLETED',
        claimId: `asset-claim-${Date.now()}`,
        leaseExpiresAt: new Date(context.now.getTime() + 29 * 24 * 3600 * 1000),
        providerMediaId: newMediaId,
        mediaUploadedAt: context.now,
        uploadProvenance: 'OXIRIO_OUTBOUND_UPLOAD',
      });

      // Cache on TemplateMediaAsset
      asset.whatsappMediaId = newMediaId;
      asset.whatsappMediaPhoneNumberId = context.whatsappNumber.phoneNumberId;
      asset.whatsappMediaExpiresAt = new Date(context.now.getTime() + 29 * 24 * 3600 * 1000);
      await asset.save();

      return {
        id: newMediaId,
        link: rawUrl || `/api/templates/media/${asset._id}`,
        mediaAssetId: String(asset._id),
        ...(format === 'DOCUMENT' ? { filename: input?.filename || defaultMedia?.originalFilename || asset.originalFilename } : {}),
      };
    }

    // CleanId is a WhatsApp Cloud API Media ID
    await this.validateMediaIdOwnershipAndLifetime(
      cleanId,
      context.tenantObjectId,
      context.numberObjectId,
      context.now,
      { accessToken: context.accessToken, phoneNumberId: context.whatsappNumber.phoneNumberId }
    );

    return {
      id: cleanId,
      ...(rawUrl ? { link: rawUrl } : {}),
      ...(format === 'DOCUMENT' ? { filename: input?.filename || defaultMedia?.originalFilename } : {}),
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
      whatsappAccount,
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
        category: options.category || 'UTILITY',
        whatsappNumberId: numberObjectId,
      });

      if (!eligibility.allowed) {
        logOutboundDiagnostic({
          blockedBeforeMeta: true,
          blockReason: 'INTERNAL_ELIGIBILITY_REJECTION',
          eligibilityRule: eligibility.rule,
          messageCategory: options.category || 'UTILITY',
          messageOrigin: options.source || 'HUMAN_AGENT',
          conversationId: String(conversation._id),
          workspaceId: String(tenantObjectId),
          wabaAccountId: String(whatsappAccount?._id || ''),
          phoneNumberId: String(whatsappNumber.phoneNumberId),
          reason: eligibility.reason,
        });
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
        isWindowOpen: eligibility.isWindowOpen,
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
      logOutboundDiagnostic({
        blockedBeforeMeta: !(sendErr instanceof WhatsAppCloudApiError),
        blockReason: sendErr instanceof WhatsAppCloudApiError ? 'META_API_REJECTION' : 'INTERNAL_ELIGIBILITY_REJECTION',
        eligibilityRule: sendErr.rule || (sendErr instanceof WhatsAppCloudApiError ? 'META_API_ERROR' : undefined),
        messageCategory: options.category || 'UTILITY',
        messageOrigin: options.source || 'HUMAN_AGENT',
        conversationId: conversation ? String(conversation._id) : undefined,
        workspaceId: String(tenantObjectId),
        wabaAccountId: whatsappAccount ? String(whatsappAccount._id) : undefined,
        phoneNumberId: whatsappNumber ? String(whatsappNumber.phoneNumberId) : undefined,
        metaErrorCode: sendErr.providerCode || sendErr.statusCode,
        reason: sendErr.message,
      });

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
      whatsappAccount,
      accessToken,
      contact,
      conversation,
      now,
    } = await this.resolveOutboundContext({ tenantId, whatsappNumberId, to });

    if (mediaId) {
      await this.validateMediaIdOwnershipAndLifetime(
        mediaId,
        tenantObjectId,
        numberObjectId,
        now,
        { accessToken, phoneNumberId: whatsappNumber.phoneNumberId }
      );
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
      category: options.category || 'UTILITY',
      whatsappNumberId: numberObjectId,
    });

    if (!eligibility.allowed) {
      logOutboundDiagnostic({
        blockedBeforeMeta: true,
        blockReason: 'INTERNAL_ELIGIBILITY_REJECTION',
        eligibilityRule: eligibility.rule,
        messageCategory: options.category || 'UTILITY',
        messageOrigin: options.source || 'HUMAN_AGENT',
        conversationId: String(conversation._id),
        workspaceId: String(tenantObjectId),
        wabaAccountId: String(whatsappAccount?._id || ''),
        phoneNumberId: String(whatsappNumber.phoneNumberId),
        reason: eligibility.reason,
      });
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
      isWindowOpen: eligibility.isWindowOpen,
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

    const media: Record<string, unknown> = {};
    if (mediaId) {
      media.mediaId = mediaId;
      if (options.uploadedAt) {
        media.uploadedAt = options.uploadedAt;
      }
      if (options.uploadProvenance) {
        media.uploadProvenance = options.uploadProvenance;
      }
    }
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
          if (cardHeaderFormat !== 'IMAGE' && cardHeaderFormat !== 'VIDEO') {
            throw new Error(
              `Carousel card at index ${i} has an unsupported "${cardHeader.format}" header format. Only IMAGE and VIDEO cards are supported.`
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

      let resolvedCarouselCards = options.carouselCards;
      if (!resolvedCarouselCards || !Array.isArray(resolvedCarouselCards) || resolvedCarouselCards.length === 0) {
        if (template.defaults?.carouselCards && template.defaults.carouselCards.length === templateCards.length) {
          resolvedCarouselCards = template.defaults.carouselCards.map((c: any) => ({
            cardIndex: c.cardIndex,
            headerImage: c.headerMedia?.type === 'IMAGE' ? {
              mediaUrl: c.headerMedia.url,
              mediaId: c.headerMedia.mediaAssetId,
            } : undefined,
            headerVideo: c.headerMedia?.type === 'VIDEO' ? {
              mediaUrl: c.headerMedia.url,
              mediaId: c.headerMedia.mediaAssetId,
            } : undefined,
            parameters: c.variables
              ? Object.entries(c.variables)
                  .sort(([a], [b]) => Number(a) - Number(b))
                  .map(([, v]) => v)
              : undefined,
          }));
        }
      }

      if (!resolvedCarouselCards || !Array.isArray(resolvedCarouselCards)) {
        throw new Error(
          `Template "${template.name}" requires carouselCards configuration for all ${templateCards.length} cards`
        );
      }

      if (resolvedCarouselCards.length !== templateCards.length) {
        throw new Error(
          `Template "${template.name}" requires ${templateCards.length} carousel cards, but received ${resolvedCarouselCards.length}`
        );
      }

      normalizedCarouselCards = [];

      for (let i = 0; i < templateCards.length; i++) {
        const templateCard = templateCards[i];
        const inputCard = resolvedCarouselCards[i];
        if (!inputCard) {
          throw new Error(`Missing carousel card configuration at index ${i}`);
        }

        const cardIdx = typeof inputCard.cardIndex === 'number' ? inputCard.cardIndex : i;

        const cardHeaderComp = (templateCard.components || []).find((c: any) => c.type === 'HEADER');
        const cardHeaderFormat = String(cardHeaderComp?.format || 'IMAGE').toUpperCase();

        let normalizedCardImg: { link?: string; id?: string } | undefined = undefined;
        let normalizedCardVid: { link?: string; id?: string } | undefined = undefined;

        if (cardHeaderFormat === 'IMAGE') {
          const defCard = template.defaults?.carouselCards?.find((c: any) => c.cardIndex === i);
          const defaultMedia = defCard?.headerMedia?.type === 'IMAGE' ? {
            mediaUrl: defCard.headerMedia.url,
            mediaId: defCard.headerMedia.mediaAssetId,
          } : undefined;

          normalizedCardImg = await this.resolveOutboundMediaHeader(
            'IMAGE',
            inputCard.headerImage,
            defaultMedia,
            { tenantObjectId, numberObjectId, whatsappNumber, accessToken, now, conversation },
            `Carousel card at index ${i}`
          );
        } else if (cardHeaderFormat === 'VIDEO') {
          const defCard = template.defaults?.carouselCards?.find((c: any) => c.cardIndex === i);
          const defaultMedia = defCard?.headerMedia?.type === 'VIDEO' ? {
            mediaUrl: defCard.headerMedia.url,
            mediaId: defCard.headerMedia.mediaAssetId,
          } : undefined;

          normalizedCardVid = await this.resolveOutboundMediaHeader(
            'VIDEO',
            inputCard.headerVideo,
            defaultMedia,
            { tenantObjectId, numberObjectId, whatsappNumber, accessToken, now, conversation },
            `Carousel card at index ${i}`
          );
        }

        // Validate card body variables if any
        const cardBody = (templateCard.components || []).find((c: any) => c.type === 'BODY');
        let cardParams: string[] | undefined = undefined;
        if (cardBody && typeof cardBody.text === 'string') {
          const matches = cardBody.text.match(/\{\{(\d+)\}\}/g);
          const reqCount = matches ? new Set(matches).size : 0;
          if (reqCount > 0) {
            const inputParams = Array.isArray(inputCard.parameters) ? inputCard.parameters : [];
            const resolvedCardParams: string[] = [];
            const defCard = template.defaults?.carouselCards?.find((c: any) => c.cardIndex === i);

            for (let pIdx = 0; pIdx < reqCount; pIdx++) {
              const pVal = inputParams[pIdx];
              if (pVal !== undefined && pVal !== null && String(pVal).trim() !== '') {
                resolvedCardParams.push(String(pVal).trim());
              } else if (defCard?.variables?.[String(pIdx + 1)]) {
                resolvedCardParams.push(String(defCard.variables[String(pIdx + 1)]).trim());
              }
            }

            if (resolvedCardParams.length < reqCount) {
              throw new Error(
                `Carousel card at index ${i} requires ${reqCount} body parameter(s), but received ${resolvedCardParams.length}`
              );
            }
            cardParams = resolvedCardParams;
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
          ...(normalizedCardImg ? { headerImage: normalizedCardImg } : {}),
          ...(normalizedCardVid ? { headerVideo: normalizedCardVid } : {}),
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
    let normalizedHeaderVideo: { link?: string; id?: string } | undefined = undefined;
    let normalizedHeaderDocument: { link?: string; id?: string; filename?: string } | undefined = undefined;

    if (headerComp) {
      const format = String(headerComp.format || 'TEXT').toUpperCase();
      if (format === 'IMAGE') {
        const defaultMedia = template.defaults?.headerMedia?.type === 'IMAGE'
          ? {
              mediaUrl: template.defaults.headerMedia.url,
              mediaId: template.defaults.headerMedia.mediaAssetId,
            }
          : (template.mediaAssetId || template.mediaAsset)
          ? {
              mediaUrl: template.mediaAsset?.url,
              mediaId: template.mediaAssetId || template.mediaAsset?.mediaAssetId,
            }
          : undefined;

        normalizedHeaderImage = await this.resolveOutboundMediaHeader(
          'IMAGE',
          options.headerImage,
          defaultMedia,
          { tenantObjectId, numberObjectId, whatsappNumber, accessToken, now, conversation },
          `Template "${template.name}"`
        );
      } else if (format === 'VIDEO') {
        const defaultMedia = template.defaults?.headerMedia?.type === 'VIDEO'
          ? {
              mediaUrl: template.defaults.headerMedia.url,
              mediaId: template.defaults.headerMedia.mediaAssetId,
            }
          : undefined;

        if (!options.headerVideo && !defaultMedia) {
          throw new Error(`Template "${template.name}" has a VIDEO header. Video-header templates are not supported without a headerVideo parameter.`);
        }

        normalizedHeaderVideo = await this.resolveOutboundMediaHeader(
          'VIDEO',
          options.headerVideo,
          defaultMedia,
          { tenantObjectId, numberObjectId, whatsappNumber, accessToken, now, conversation },
          `Template "${template.name}"`
        );
      } else if (format === 'DOCUMENT') {
        const defaultMedia = template.defaults?.headerMedia?.type === 'DOCUMENT'
          ? {
              mediaUrl: template.defaults.headerMedia.url,
              mediaId: template.defaults.headerMedia.mediaAssetId,
              originalFilename: template.defaults.headerMedia.originalFilename,
            }
          : undefined;

        if (!options.headerDocument && !defaultMedia) {
          throw new Error(`Template "${template.name}" has a DOCUMENT header. Document-header templates are not supported without a headerDocument parameter.`);
        }

        normalizedHeaderDocument = await this.resolveOutboundMediaHeader(
          'DOCUMENT',
          options.headerDocument,
          defaultMedia,
          { tenantObjectId, numberObjectId, whatsappNumber, accessToken, now, conversation },
          `Template "${template.name}"`
        );
      } else if (format !== 'TEXT') {
        throw new Error(`Template "${template.name}" has an unsupported ${format} header format.`);
      } else if (options.headerImage) {
        throw new Error(`Template "${template.name}" does not support an image header`);
      } else if (options.headerVideo) {
        throw new Error(`Template "${template.name}" does not support a video header`);
      } else if (options.headerDocument) {
        throw new Error(`Template "${template.name}" does not support a document header`);
      }
    } else if (options.headerImage) {
      throw new Error(`Template "${template.name}" does not support an image header`);
    } else if (options.headerVideo) {
      throw new Error(`Template "${template.name}" does not support a video header`);
    } else if (options.headerDocument) {
      throw new Error(`Template "${template.name}" does not support a document header`);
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

    // 5. Parameter validation (with template defaults fallback)
    const rawParamList = Array.isArray(parameters) ? parameters : [];
    const requiredCount = template.variableCount || 0;
    const resolvedParameters: string[] = [];

    for (let i = 0; i < requiredCount; i++) {
      const inputVal = rawParamList[i];
      if (inputVal !== undefined && inputVal !== null && String(inputVal).trim() !== '') {
        resolvedParameters.push(String(inputVal).trim());
      } else if (template.defaults?.variables?.[String(i + 1)]) {
        resolvedParameters.push(String(template.defaults.variables[String(i + 1)]).trim());
      } else {
        const bodyComp = (template.components || []).find((c: any) => c.type === 'BODY');
        const fallbackExample = bodyComp?.example?.body_text?.[0]?.[i];
        if (fallbackExample && typeof fallbackExample === 'string' && fallbackExample.trim() !== '') {
          resolvedParameters.push(fallbackExample.trim());
        }
      }
    }

    if (resolvedParameters.length < requiredCount) {
      throw new Error(`Template "${template.name}" requires ${requiredCount} parameter(s), but only ${resolvedParameters.length} were provided.`);
    }
    if (resolvedParameters.length > requiredCount) {
      throw new Error(`Template "${template.name}" requires ${requiredCount} parameter(s), but ${resolvedParameters.length} were provided.`);
    }

    const paramList = resolvedParameters;

    for (let i = 0; i < paramList.length; i++) {
      const param = paramList[i];
      if (typeof param !== 'string' || param.trim() === '') {
        throw new Error(`Template parameter at index ${i + 1} cannot be empty`);
      }
      if (param.length > 1024) {
        throw new Error(`Template parameter at index ${i + 1} exceeds maximum length of 1024 characters`);
      }
    }

    // Limited-time offer component validation
    const ltoComp = (template.components || []).find(
      (c: any) => String(c.type || '').toUpperCase() === 'LIMITED_TIME_OFFER'
    );
    let normalizedLto: { expirationTimeMs: number } | undefined = undefined;

    if (ltoComp) {
      if (String(template.category || '').toUpperCase() !== 'MARKETING') {
        throw new Error(
          `Limited-time offer template "${template.name}" must have category "MARKETING", but has category "${template.category}".`
        );
      }

      let expMs = options.limitedTimeOffer?.expirationTimeMs;
      if (typeof expMs !== 'number' || isNaN(expMs) || expMs <= now.getTime()) {
        throw new Error(
          `Template "${template.name}" has a limited-time offer component and requires a valid future expirationTimeMs.`
        );
      }
      normalizedLto = { expirationTimeMs: expMs };
    } else if (options.limitedTimeOffer) {
      throw new Error(`Template "${template.name}" does not support limited_time_offer`);
    }

    // Button components validation (including COPY_CODE buttons)
    const buttonsComp = (template.components || []).find(
      (c: any) => String(c.type || '').toUpperCase() === 'BUTTONS'
    );
    let normalizedButtons: Array<{
      type?: string;
      subType?: string;
      index: number | string;
      couponCode?: string;
      payload?: string;
      text?: string;
    }> | undefined = undefined;

    if (buttonsComp && Array.isArray(buttonsComp.buttons)) {
      const copyCodeBtnIdx = buttonsComp.buttons.findIndex(
        (b: any) => String(b.type || '').toUpperCase() === 'COPY_CODE'
      );
      if (copyCodeBtnIdx !== -1) {
        const code =
          options.couponCode ||
          options.buttons?.find(
            (b) => String(b.type || b.subType || '').toLowerCase() === 'copy_code'
          )?.couponCode;
        if (!code || typeof code !== 'string' || code.trim() === '') {
          throw new Error(
            `Template "${template.name}" has a COPY_CODE button at index ${copyCodeBtnIdx} and requires a valid couponCode.`
          );
        }
        if (code.length > 25) {
          throw new Error(`Coupon code "${code}" exceeds maximum allowed length of 25 characters.`);
        }
        normalizedButtons = [
          {
            type: 'button',
            subType: 'copy_code',
            index: copyCodeBtnIdx,
            couponCode: code.trim(),
          },
        ];
      }
    } else if (options.couponCode) {
      throw new Error(`Template "${template.name}" does not have a copy_code button`);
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
        headerVideo: normalizedHeaderVideo || options.headerVideo,
        headerDocument: normalizedHeaderDocument || options.headerDocument,
        carouselCards: normalizedCarouselCards || options.carouselCards,
        limitedTimeOffer: normalizedLto || options.limitedTimeOffer,
        couponCode: options.couponCode,
        buttons: normalizedButtons || options.buttons,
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
      const templateCategory = (template.category || options.category || 'UTILITY').toUpperCase();
      const eligibility = outboundEligibilityService.evaluateOutboundEligibility({
        tenantId: tenantObjectId,
        contactId: contact._id,
        contact,
        conversation,
        messageType: 'TEMPLATE',
        template,
        currentTime: now,
        category: templateCategory,
        whatsappNumberId: numberObjectId,
      });

      if (!eligibility.allowed) {
        logOutboundDiagnostic({
          blockedBeforeMeta: true,
          blockReason: 'INTERNAL_ELIGIBILITY_REJECTION',
          eligibilityRule: eligibility.rule,
          messageCategory: templateCategory,
          messageOrigin: options.source || 'HUMAN_AGENT',
          templateName: template.name,
          conversationId: String(conversation._id),
          workspaceId: String(tenantObjectId),
          wabaAccountId: String(whatsappAccount?._id || ''),
          phoneNumberId: String(whatsappNumber.phoneNumberId),
          reason: eligibility.reason,
        });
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
        category: templateCategory,
        idempotencyKey: options.idempotencyKey,
        rateLimitOptions: options.rateLimitOptions,
        isWindowOpen: eligibility.isWindowOpen,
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
        headerVideo: normalizedHeaderVideo,
        headerDocument: normalizedHeaderDocument,
        carouselCards: normalizedCarouselCards,
        limitedTimeOffer: normalizedLto,
        buttons: normalizedButtons,
        context: options.context,
      });

      // Render text with substituted parameters for client display and searchability
      const renderedBody = renderTemplateText(template.components as any, paramList);

      // Enrich carousel cards with card body text and buttons for rich message rendering
      const carouselComponent = (template.components || []).find(
        (c: any) => String(c.type).toUpperCase() === 'CAROUSEL'
      );
      const rawTemplateCards = Array.isArray(carouselComponent?.cards) ? carouselComponent.cards : [];
      const persistedCarouselCards = normalizedCarouselCards
        ? normalizedCarouselCards.map((nc, idx) => {
            const tCard = rawTemplateCards[idx];
            const cBody = (tCard?.components || []).find((c: any) => c.type === 'BODY');
            let cBodyText = cBody?.text;
            if (cBodyText && nc.parameters && nc.parameters.length > 0) {
              cBodyText = cBodyText.replace(/\{\{(\d+)\}\}/g, (_match: string, digits: string) => {
                const pIdx = parseInt(digits, 10) - 1;
                return nc.parameters![pIdx] !== undefined ? nc.parameters![pIdx] : _match;
              });
            }
            const cBtns = (tCard?.components || []).find((c: any) => c.type === 'BUTTONS');
            return {
              ...nc,
              buttons: nc.buttons && nc.buttons.length > 0 ? nc.buttons : cBtns?.buttons || [],
              bodyText: cBodyText,
            };
          })
        : undefined;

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
            headerVideo: normalizedHeaderVideo,
            headerDocument: normalizedHeaderDocument,
            carouselCards: persistedCarouselCards || normalizedCarouselCards,
            limitedTimeOffer: normalizedLto,
            buttons: normalizedButtons,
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
      const templateCategory = (template?.category || options.category || 'UTILITY').toUpperCase();
      const isMarketing = templateCategory === 'MARKETING';

      if (isMarketing) {
        // Rollback frequency cap so failed sends (Meta error, network timeout, pre-dispatch fail) do NOT exhaust quota
        await outboundRateLimiterService.rollbackMarketingFrequencyCap({
          tenantId: tenantObjectId,
          contactId: contact._id,
          idempotencyKey: options.idempotencyKey,
        });
      }

      logOutboundDiagnostic({
        blockedBeforeMeta: !(sendErr instanceof WhatsAppCloudApiError),
        blockReason: sendErr instanceof WhatsAppCloudApiError ? 'META_API_REJECTION' : 'INTERNAL_ELIGIBILITY_REJECTION',
        eligibilityRule: sendErr.rule || (sendErr instanceof WhatsAppCloudApiError ? 'META_API_ERROR' : undefined),
        messageCategory: templateCategory,
        messageOrigin: options.source || 'HUMAN_AGENT',
        templateName: template?.name,
        conversationId: conversation ? String(conversation._id) : undefined,
        workspaceId: String(tenantObjectId),
        wabaAccountId: whatsappAccount ? String(whatsappAccount._id) : undefined,
        phoneNumberId: whatsappNumber ? String(whatsappNumber.phoneNumberId) : undefined,
        metaErrorCode: sendErr.providerCode || sendErr.statusCode,
        reason: sendErr.message,
      });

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
      whatsappAccount,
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
      category: options.category || 'UTILITY',
      whatsappNumberId: numberObjectId,
    });

    if (!eligibility.allowed) {
      logOutboundDiagnostic({
        blockedBeforeMeta: true,
        blockReason: 'INTERNAL_ELIGIBILITY_REJECTION',
        eligibilityRule: eligibility.rule,
        messageCategory: options.category || 'UTILITY',
        messageOrigin: options.source || 'HUMAN_AGENT',
        conversationId: String(conversation._id),
        workspaceId: String(tenantObjectId),
        phoneNumberId: String(whatsappNumber.phoneNumberId),
        reason: eligibility.reason,
      });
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
      isWindowOpen: eligibility.isWindowOpen,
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
      logOutboundDiagnostic({
        blockedBeforeMeta: !(sendErr instanceof WhatsAppCloudApiError),
        blockReason: sendErr instanceof WhatsAppCloudApiError ? 'META_API_REJECTION' : 'INTERNAL_ELIGIBILITY_REJECTION',
        eligibilityRule: sendErr.rule || (sendErr instanceof WhatsAppCloudApiError ? 'META_API_ERROR' : undefined),
        messageCategory: options.category || 'UTILITY',
        messageOrigin: options.source || 'HUMAN_AGENT',
        conversationId: conversation ? String(conversation._id) : undefined,
        workspaceId: String(tenantObjectId),
        wabaAccountId: whatsappAccount ? String(whatsappAccount._id) : undefined,
        phoneNumberId: whatsappNumber ? String(whatsappNumber.phoneNumberId) : undefined,
        metaErrorCode: sendErr.providerCode || sendErr.statusCode,
        reason: sendErr.message,
      });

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


