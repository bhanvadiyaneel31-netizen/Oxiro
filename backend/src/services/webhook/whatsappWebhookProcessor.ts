import { Types } from 'mongoose';
import {
  WebhookEvent,
  Contact,
  Conversation,
  Message,
  MessageType,
  IMessageContent,
} from '../../models';
import { logger } from '../../utils/logger';
import { tenantResolverService } from './tenantResolver';
import { ParsedMessageEvent } from '../whatsappWebhook.service';
import { optOutService } from '../compliance/optOut.service';
import { assignmentService } from '../inbox/assignment.service';
import { inboxEventsService } from '../inbox/inboxEvents.service';

/**
 * ============================================================================
 * WHATSAPP WEBHOOK PROCESSOR
 * ============================================================================
 * Ingests incoming WhatsApp messages and persists them into MongoDB:
 * 
 * 1. WebhookEvent record (with idempotency check on provider + providerEventId)
 * 2. Multi-tenant context resolution (phone_number_id -> WhatsAppNumber -> tenantId)
 * 3. Contact lookup/creation (tenantId + phone)
 * 4. Conversation lookup/creation (tenantId + contactId + whatsappNumberId)
 * 5. Inbound Message record creation (TEXT, IMAGE, AUDIO, VIDEO, DOCUMENT, LOCATION, CONTACT, etc.)
 * 6. Contact and Conversation activity & 24h window update
 * 7. WebhookEvent marked as processed
 * ============================================================================
 */
export class WhatsAppWebhookProcessor {
  /**
   * Process a parsed incoming WhatsApp message event
   */
  public async processIncomingMessage(event: ParsedMessageEvent): Promise<void> {
    const {
      messageId,
      senderWaId,
      senderProfileName,
      phoneNumberId,
      displayPhoneNumber,
      wabaId,
      timestamp,
      messageType,
      textBody,
      rawMessage,
    } = event;

    if (!messageId) {
      logger.warn('Skipping webhook processing: messageId is missing.');
      return;
    }

    logger.info(`📩 Incoming WhatsApp message from ${senderWaId}: "${textBody ?? messageType}" (ID: ${messageId})`);

    // ------------------------------------------------------------------------
    // 1. WEBHOOK EVENT & IDEMPOTENCY CHECK
    // ------------------------------------------------------------------------
    let webhookEvent = await WebhookEvent.findOne({
      provider: 'WHATSAPP',
      providerEventId: messageId,
    });

    if (webhookEvent) {
      logger.info(`🔁 [Idempotency] WebhookEvent with providerEventId "${messageId}" already exists. Skipping duplicate.`);
      return;
    }

    try {
      webhookEvent = await WebhookEvent.create({
        provider: 'WHATSAPP',
        eventType: messageType || 'messages',
        providerEventId: messageId,
        payload: rawMessage,
        processed: false,
      });
    } catch (createErr: unknown) {
      // Handle MongoDB unique index duplicate key error (code 11000) for concurrent delivery
      if (
        typeof createErr === 'object' &&
        createErr !== null &&
        'code' in createErr &&
        (createErr as { code: number }).code === 11000
      ) {
        logger.info(`🔁 [Idempotency] Duplicate WebhookEvent detected during insert: ${messageId}. Skipping duplicate.`);
        return;
      }
      logger.error(`Failed to record WebhookEvent for message ${messageId}:`, createErr);
      throw createErr;
    }

    try {
      // ----------------------------------------------------------------------
      // 2. TENANT RESOLUTION
      // ----------------------------------------------------------------------
      const tenantContext = await tenantResolverService.resolveByPhoneNumberId({
        phoneNumberId,
        displayPhoneNumber,
        wabaId,
      });

      if (!tenantContext) {
        throw new Error(`Failed to resolve tenant context for phone_number_id: "${phoneNumberId}"`);
      }

      const { tenantId, whatsappNumberId } = tenantContext;

      // Update WebhookEvent with resolved tenantId
      webhookEvent.tenantId = tenantId;
      await webhookEvent.save();

      // Parse timestamp (Meta sends Unix seconds as a string)
      const parsedTimestampMs = timestamp
        ? !isNaN(Number(timestamp)) && Number(timestamp) < 1e11
          ? Number(timestamp) * 1000
          : Number(timestamp)
        : Date.now();
      const messageDate = new Date(parsedTimestampMs);

      // Meta 24-hour customer service conversation window
      const conversationWindowUntil = new Date(messageDate.getTime() + 24 * 60 * 60 * 1000);

      // ----------------------------------------------------------------------
      // 3. CONTACT FIND OR CREATE & COMPLIANCE EVALUATION
      // ----------------------------------------------------------------------
      const optOutResult = optOutService.detectOptOut(textBody);
      const reOptInResult = optOutService.detectReOptIn(textBody);

      let contact = await Contact.findOne({
        tenantId,
        phone: senderWaId,
      });

      if (contact) {
        const updates: Record<string, unknown> = {
          lastInboundAt: messageDate,
          lastActivityAt: messageDate,
          conversationWindowUntil,
        };

        if (senderProfileName && (!contact.name || contact.name !== senderProfileName)) {
          updates.name = senderProfileName;
        }

        let consentHistoryPush: any = null;

        // 1. Opt-out takes precedence if detected
        if (optOutResult.isOptOut) {
          updates.optedOut = true;
          updates.optOutAt = messageDate;
          updates.optedOutAt = messageDate;
          updates.optOutSource = 'INBOUND_WHATSAPP_MESSAGE';
          updates.optOutProof = messageId;
          updates.marketingConsent = false;
          updates.utilityConsent = false;
          updates.authenticationConsent = false;
          consentHistoryPush = {
            type: 'OPT_OUT',
            source: 'INBOUND_WHATSAPP_MESSAGE',
            timestamp: messageDate,
            proof: messageId,
            directive: optOutResult.keyword,
            previousOptedOutState: contact.optedOut,
            newOptedOutState: true,
          };
          logger.info(`🛑 [Compliance] Inbound opt-out instruction detected (${optOutResult.keyword}) for contact ${contact.phone}`);
        } else if (reOptInResult.isReOptIn) {
          // 2. Explicit re-opt-in directive (e.g. START, UNSTOP)
          updates.optedOut = false;
          updates.reOptInAt = messageDate;
          updates.reOptInSource = 'INBOUND_WHATSAPP_MESSAGE';
          updates.reOptInProof = messageId;
          updates.reOptInDirective = reOptInResult.directive;
          // IMPORTANT: Do NOT erase historical optOutAt, optOutSource, optOutProof
          // IMPORTANT: Do NOT automatically set marketingConsent = true
          consentHistoryPush = {
            type: 'RE_OPT_IN',
            source: 'INBOUND_WHATSAPP_MESSAGE',
            timestamp: messageDate,
            proof: messageId,
            directive: reOptInResult.directive,
            previousOptedOutState: contact.optedOut,
            newOptedOutState: false,
          };
          logger.info(`🟢 [Compliance] Inbound explicit re-opt-in detected (${reOptInResult.directive}) for contact ${contact.phone}`);
        } else {
          // 3. Normal conversation message ("Hello", "Yes", "start the order", etc.)
          // CRITICAL COMPLIANCE RULE:
          // A customer sending a normal message does NOT revoke an opt-out.
          // contact.optedOut remains true if it was already opted out.
        }

        const mongoUpdate: Record<string, unknown> = { $set: updates };
        if (consentHistoryPush) {
          mongoUpdate.$push = { consentHistory: consentHistoryPush };
        }

        contact = await Contact.findByIdAndUpdate(
          contact._id,
          mongoUpdate,
          { returnDocument: 'after' }
        );
        logger.info(`👤 Contact found: ${contact?.phone} (ID: ${contact?._id})`);
      } else {
        /**
         * Consent Handling:
         * We do NOT fabricate marketing consent.
         * The contact is created because the customer initiated inbound communication.
         * Marketing, utility, and authentication consent are kept strictly false.
         */
        const initialConsentHistory = [];
        if (optOutResult.isOptOut) {
          initialConsentHistory.push({
            type: 'OPT_OUT' as const,
            source: 'INBOUND_WHATSAPP_MESSAGE',
            timestamp: messageDate,
            proof: messageId,
            directive: optOutResult.keyword,
            previousOptedOutState: false,
            newOptedOutState: true,
          });
        } else if (reOptInResult.isReOptIn) {
          initialConsentHistory.push({
            type: 'RE_OPT_IN' as const,
            source: 'INBOUND_WHATSAPP_MESSAGE',
            timestamp: messageDate,
            proof: messageId,
            directive: reOptInResult.directive,
            previousOptedOutState: false,
            newOptedOutState: false,
          });
        }

        contact = await Contact.create({
          tenantId,
          phone: senderWaId,
          name: senderProfileName,
          stage: 'NEW_LEAD',
          tags: ['whatsapp_inbound'],
          consent: {
            source: 'INBOUND_WHATSAPP_MESSAGE',
            timestamp: messageDate,
            proof: `Inbound Meta message ID: ${messageId}`,
          },
          optedOut: optOutResult.isOptOut,
          optOutAt: optOutResult.isOptOut ? messageDate : undefined,
          optedOutAt: optOutResult.isOptOut ? messageDate : undefined,
          optOutSource: optOutResult.isOptOut ? 'INBOUND_WHATSAPP_MESSAGE' : undefined,
          optOutProof: optOutResult.isOptOut ? messageId : undefined,
          reOptInAt: reOptInResult.isReOptIn ? messageDate : undefined,
          reOptInSource: reOptInResult.isReOptIn ? 'INBOUND_WHATSAPP_MESSAGE' : undefined,
          reOptInProof: reOptInResult.isReOptIn ? messageId : undefined,
          reOptInDirective: reOptInResult.isReOptIn ? reOptInResult.directive : undefined,
          consentHistory: initialConsentHistory,
          marketingConsent: false,
          utilityConsent: false,
          authenticationConsent: false,
          lastInboundAt: messageDate,
          lastOutboundAt: undefined,
          conversationWindowUntil,
          lastActivityAt: messageDate,
        });
        if (optOutResult.isOptOut) {
          logger.info(`🛑 [Compliance] New contact initiated with opt-out instruction (${optOutResult.keyword}): ${contact.phone}`);
        } else if (reOptInResult.isReOptIn) {
          logger.info(`🟢 [Compliance] New contact initiated with re-opt-in directive (${reOptInResult.directive}): ${contact.phone}`);
        } else {
          logger.info(`👤 Contact created: ${contact.phone} (ID: ${contact._id})`);
        }
      }

      if (!contact) {
        throw new Error(`Failed to resolve or create Contact for sender: ${senderWaId}`);
      }

      // ----------------------------------------------------------------------
      // 4. CONVERSATION FIND OR CREATE & INBOX ASSIGNMENT
      // ----------------------------------------------------------------------
      let conversation = await Conversation.findOne({
        tenantId,
        contactId: contact._id,
        whatsappNumberId,
      });

      if (conversation) {
        conversation = await Conversation.findByIdAndUpdate(
          conversation._id,
          {
            $set: {
              lastMessageAt: messageDate,
              conversationWindowUntil,
              status: 'OPEN',
              ...(conversation.firstInboundAt ? {} : { firstInboundAt: messageDate }),
            },
            $inc: { unreadCount: 1 },
          },
          { returnDocument: 'after' }
        );
        logger.info(`💬 Conversation found: ID ${conversation?._id}`);
      } else {
        conversation = await Conversation.create({
          tenantId,
          contactId: contact._id,
          whatsappNumberId,
          status: 'OPEN',
          lastMessageAt: messageDate,
          conversationWindowUntil,
          unreadCount: 1,
          firstInboundAt: messageDate,
        });
        logger.info(`💬 Conversation created: ID ${conversation._id}`);
      }

      if (!conversation) {
        throw new Error(`Failed to resolve or create Conversation for contact: ${contact._id}`);
      }

      // Automatic Inbound Assignment Engine Evaluation
      try {
        await assignmentService.assignInboundConversation(tenantId, conversation._id, contact._id);
      } catch (assignError) {
        logger.error('Assignment engine error on inbound message:', assignError);
      }

      // ----------------------------------------------------------------------
      // 5. MESSAGE STORE (IDEMPOTENT & MULTI-TYPE)
      // ----------------------------------------------------------------------
      const existingMessage = await Message.findOne({
        tenantId,
        'provider.messageId': messageId,
      });

      if (existingMessage) {
        logger.info(`🔁 [Idempotency] Message with provider.messageId "${messageId}" already exists. Skipping duplicate.`);
      } else {
        // Map message type cleanly to our MessageType enum
        const upperType = messageType?.toUpperCase();
        const normalizedType: MessageType =
          upperType === 'TEXT'
            ? 'TEXT'
            : upperType === 'IMAGE'
            ? 'IMAGE'
            : upperType === 'VIDEO'
            ? 'VIDEO'
            : upperType === 'AUDIO'
            ? 'AUDIO'
            : upperType === 'DOCUMENT'
            ? 'DOCUMENT'
            : upperType === 'LOCATION'
            ? 'LOCATION'
            : upperType === 'CONTACT' || upperType === 'CONTACTS'
            ? 'CONTACT'
            : upperType === 'STICKER'
            ? 'STICKER'
            : upperType === 'INTERACTIVE'
            ? 'INTERACTIVE'
            : 'UNKNOWN';

        const content: IMessageContent = {};

        switch (normalizedType) {
          case 'TEXT':
            if (textBody !== undefined) content.text = textBody;
            break;

          case 'IMAGE': {
            const img = rawMessage.image;
            if (img) {
              content.media = {
                mediaId: img.id,
                mimeType: img.mime_type,
                sha256: img.sha256,
              };
              if (img.caption) content.caption = img.caption;
            }
            break;
          }

          case 'AUDIO': {
            const aud = rawMessage.audio;
            if (aud) {
              content.media = {
                mediaId: aud.id,
                mimeType: aud.mime_type,
                sha256: aud.sha256,
              };
            }
            break;
          }

          case 'VIDEO': {
            const vid = rawMessage.video;
            if (vid) {
              content.media = {
                mediaId: vid.id,
                mimeType: vid.mime_type,
                sha256: vid.sha256,
              };
              if (vid.caption) content.caption = vid.caption;
            }
            break;
          }

          case 'DOCUMENT': {
            const doc = rawMessage.document;
            if (doc) {
              content.media = {
                mediaId: doc.id,
                mimeType: doc.mime_type,
                filename: doc.filename,
                sha256: doc.sha256,
              };
              if (doc.caption) content.caption = doc.caption;
            }
            break;
          }

          case 'LOCATION': {
            const loc = rawMessage.location;
            if (loc) {
              const lat = typeof loc.latitude === 'number' ? loc.latitude : Number(loc.latitude);
              const lng = typeof loc.longitude === 'number' ? loc.longitude : Number(loc.longitude);
              if (Number.isFinite(lat) && Number.isFinite(lng)) {
                content.location = {
                  latitude: lat,
                  longitude: lng,
                  ...(loc.name ? { name: loc.name } : {}),
                  ...(loc.address ? { address: loc.address } : {}),
                };
              } else {
                logger.warn(`Invalid or non-finite coordinates in location message: lat=${loc.latitude}, lng=${loc.longitude}`);
              }
            }
            break;
          }

          case 'CONTACT': {
            if (Array.isArray(rawMessage.contacts)) {
              content.contacts = rawMessage.contacts;
            } else if (rawMessage.contacts) {
              content.contacts = [rawMessage.contacts];
            }
            break;
          }

          default:
            if (textBody !== undefined) content.text = textBody;
            break;
        }

        const messageDoc = await Message.create({
          tenantId,
          conversationId: conversation._id,
          contactId: contact._id,
          whatsappNumberId,
          direction: 'INBOUND',
          type: normalizedType,
          content,
          provider: {
            messageId,
            status: 'received',
            timestamp: messageDate,
          },
        });
        logger.info(`📝 Message stored: ID ${messageDoc._id} (Meta ID: ${messageId}, Type: ${normalizedType})`);

        // Emit realtime message event to tenant
        inboxEventsService.emitToTenant(tenantId, 'message.received', {
          conversationId: String(conversation._id),
          messageId: String(messageDoc._id),
          direction: 'INBOUND',
          type: normalizedType,
        });
        inboxEventsService.emitToTenant(tenantId, 'conversation.updated', {
          conversationId: String(conversation._id),
          unreadCount: conversation.unreadCount,
          lastMessageAt: conversation.lastMessageAt,
        });
      }

      // ----------------------------------------------------------------------
      // 6. MARK WEBHOOK EVENT PROCESSED
      // ----------------------------------------------------------------------
      await WebhookEvent.findByIdAndUpdate(webhookEvent._id, {
        $set: {
          processed: true,
          processedAt: new Date(),
          error: undefined,
        },
      });
      logger.info(`✅ Webhook event processed: ${messageId}`);
    } catch (processingError) {
      const errorMessage =
        processingError instanceof Error ? processingError.message : String(processingError);
      logger.error(`❌ Webhook processing failed for message ${messageId}:`, errorMessage);

      // Record error state in WebhookEvent
      if (webhookEvent?._id) {
        await WebhookEvent.findByIdAndUpdate(webhookEvent._id, {
          $set: {
            processed: false,
            error: errorMessage,
          },
        }).catch((err) => {
          logger.error('Failed to update WebhookEvent error status:', err);
        });
      }
    }
  }
}

export const whatsappWebhookProcessor = new WhatsAppWebhookProcessor();
