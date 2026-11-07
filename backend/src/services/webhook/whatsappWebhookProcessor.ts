import mongoose, { ClientSession, Types } from 'mongoose';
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
import { webhookClaimManager } from './webhookClaimManager';
import { inboundLedgerService } from './inboundLedger.service';
import { ParsedMessageEvent } from '../whatsappWebhook.service';
import { optOutService } from '../compliance/optOut.service';
import { assignmentService } from '../inbox/assignment.service';
import { inboxEventsService } from '../inbox/inboxEvents.service';
import { serializeMessage } from '../inbox/messageSerializer';
import { responseCorrelationService } from '../response/responseCorrelation.service';
import { autoReplyService } from '../autoreply/autoReply.service';
import { interactiveExperienceService } from '../interactive/interactiveExperience.service';

export interface WebhookProcessorTestHooks {
  beforeBusinessWrites?: (claimId: string, messageId: string) => Promise<void>;
  afterClaimActiveCheck?: (claimId: string, messageId: string) => Promise<void>;
  beforeConversationUpdate?: (claimId: string, messageId: string) => Promise<void>;
  afterConversationUpdate?: (claimId: string, messageId: string) => Promise<void>;
  afterConversationUpdateBeforeLedger?: (claimId: string, messageId: string) => Promise<void>;
  beforeMessageCreate?: (claimId: string, messageId: string) => Promise<void>;
  afterMessageCreate?: (claimId: string, messageId: string) => Promise<void>;
  afterMessageCreateBeforeDownstream?: (claimId: string, messageId: string) => Promise<void>;
  beforeTransactionCommit?: (claimId: string, messageId: string) => Promise<void>;
  beforeClaimComplete?: (claimId: string, messageId: string) => Promise<void>;
}

export class WebhookRetryableError extends Error {
  public readonly statusCode: number;
  public readonly retryable = true;

  constructor(message: string, statusCode = 429) {
    super(message);
    this.name = 'WebhookRetryableError';
    this.statusCode = statusCode;
  }
}

export interface ProcessIncomingMessageOptions {
  throwOnInFlight?: boolean;
  throwOnError?: boolean;
}

export interface ProcessIncomingMessageResult {
  status: 'PROCESSED' | 'IN_FLIGHT' | 'ALREADY_PROCESSED' | 'RETRY_EXHAUSTED';
}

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
  private testHooks?: WebhookProcessorTestHooks;

  public setTestHooks(hooks?: WebhookProcessorTestHooks): void {
    this.testHooks = hooks;
  }

  /**
   * Process a parsed incoming WhatsApp message event
   */
  public async processIncomingMessage(
    event: ParsedMessageEvent,
    options?: ProcessIncomingMessageOptions
  ): Promise<ProcessIncomingMessageResult | void> {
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
    // 1. DURABLE ATOMIC CLAIM ACQUISITION (CROSS-INSTANCE IDEMPOTENCY)
    // ------------------------------------------------------------------------
    const claimResult = await webhookClaimManager.acquireClaim({
      provider: 'WHATSAPP',
      providerEventId: messageId,
      eventType: messageType || 'messages',
      payload: rawMessage,
    });

    if (claimResult.status !== 'CLAIMED') {
      if (claimResult.status === 'ALREADY_PROCESSED') {
        logger.info(`🔁 [Idempotency] Message ${messageId} was already processed. Skipping duplicate delivery.`);
        return { status: 'ALREADY_PROCESSED' };
      } else if (claimResult.status === 'RETRY_EXHAUSTED') {
        logger.warn(`⛔ [Terminal] Message ${messageId} has reached terminal retry limit. Dropping duplicate.`);
        return { status: 'RETRY_EXHAUSTED' };
      } else {
        logger.info(`⏳ [Concurrency] Message ${messageId} is currently being processed by another worker.`);
        if (options?.throwOnInFlight) {
          throw new WebhookRetryableError(`Message ${messageId} is currently in-flight by another worker`, 429);
        }
        return { status: 'IN_FLIGHT' };
      }
    }

    const { claimId, event: webhookEvent } = claimResult;

    // ------------------------------------------------------------------------
    // 1.1 DURABLE INBOUND IDEMPOTENCY LEDGER CLAIM ACQUISITION
    // ------------------------------------------------------------------------
    const ledgerClaim = await inboundLedgerService.acquireLedgerClaim({
      provider: 'WHATSAPP',
      providerMessageId: messageId,
      claimId,
    });

    if (ledgerClaim.status === 'ALREADY_COMPLETED') {
      logger.info(`🔁 [InboundLedger] Message ${messageId} is already COMPLETED in ledger. Completing claim with zero duplicate side effects.`);
      await webhookClaimManager.completeClaim(webhookEvent._id, claimId, { tenantId: ledgerClaim.ledger.tenantId });
      return;
    }

    if (ledgerClaim.status === 'IN_FLIGHT') {
      logger.info(`⏳ [InboundLedger] Message ${messageId} is currently being processed by another worker. Releasing webhook event claim.`);
      await webhookClaimManager.releaseClaim(webhookEvent._id, claimId);
      if (options?.throwOnInFlight) {
        throw new WebhookRetryableError(`Inbound ledger for message ${messageId} is currently in-flight`, 429);
      }
      return { status: 'IN_FLIGHT' };
    }

    const ledger = ledgerClaim.ledger;

    // Distinguish recovery state:
    // If message document already exists in DB:
    const existingMessageDoc = await Message.findOne({ 'provider.messageId': messageId });
    if (existingMessageDoc) {
      ledger.conversationUpdated = true;
      ledger.messageCreated = true;

      // If downstream was also completed (or ledger is completed), complete claim cleanly
      if (ledger.downstreamCompleted || ledger.status === 'COMPLETED') {
        logger.info(`🔁 [Idempotency] Message with provider.messageId "${messageId}" already exists and all downstream effects completed. Completing claim.`);
        await inboundLedgerService.markCompleted(messageId, claimId, existingMessageDoc.tenantId);
        await webhookClaimManager.completeClaim(webhookEvent._id, claimId, { tenantId: existingMessageDoc.tenantId });
        return;
      }
    }

    let session: ClientSession | undefined;
    const heartbeat = webhookClaimManager.createHeartbeat(webhookEvent._id, claimId, {
      intervalMs: 10000,
      extensionMs: 30000,
      messageId,
      onClaimLost: () => {
        logger.warn(`⚠️ [WebhookProcessor] Heartbeat lease lost for event ${webhookEvent._id} (claim: ${claimId})`);
      },
    });
    heartbeat.start();

    try {
      if (this.testHooks?.beforeBusinessWrites) {
        await this.testHooks.beforeBusinessWrites(claimId, messageId);
      }

      // Guard: Stale worker pre-check before any business writes
      if (!(await webhookClaimManager.isClaimActive(webhookEvent._id, claimId))) {
        logger.warn(`⚠️ [WebhookProcessor] Stale worker detected: lease expired or claim lost for message ${messageId} (claimId: ${claimId}). Aborting before business writes.`);
        return;
      }

      if (this.testHooks?.afterClaimActiveCheck) {
        await this.testHooks.afterClaimActiveCheck(claimId, messageId);
      }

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

      // Update WebhookEvent with resolved tenantId (fenced with claimId)
      await WebhookEvent.updateOne(
        { _id: webhookEvent._id, claimId, status: 'PROCESSING' },
        { $set: { tenantId } }
      );

      // Parse timestamp explicitly (Meta sends Unix seconds as a string)
      // Requirements:
      // - Handle missing, invalid, delayed, and equal-precision provider timestamps explicitly.
      // - Do not replace an invalid timestamp with the current time and then treat it as reliable provider evidence.
      let isProviderTimestampValid = false;
      let parsedTimestampMs: number;
      const numTimestamp = Number(timestamp);
      const nowMs = Date.now();
      const webhookReceiptMs = webhookEvent.createdAt ? new Date(webhookEvent.createdAt).getTime() : nowMs;

      if (timestamp && !isNaN(numTimestamp) && numTimestamp > 0) {
        parsedTimestampMs = numTimestamp < 1e11 ? numTimestamp * 1000 : numTimestamp;
        // Verify realistic range: after 2020-01-01 and not future by more than 24 hours
        if (parsedTimestampMs >= 1577836800000 && parsedTimestampMs <= nowMs + 86400 * 1000) {
          isProviderTimestampValid = true;
        } else {
          // Unrealistic timestamp; fallback to durable webhook receipt time
          parsedTimestampMs = webhookReceiptMs;
        }
      } else {
        // Missing, NaN, or non-positive timestamp; use durable webhook receipt time
        parsedTimestampMs = webhookReceiptMs;
      }
      const messageDate = new Date(parsedTimestampMs);

      // Meta 24-hour customer service conversation window
      const conversationWindowUntil = new Date(messageDate.getTime() + 24 * 60 * 60 * 1000);
      const serviceWindowExpiresAt = conversationWindowUntil;

      // ----------------------------------------------------------------------
      // TRANSACTION INITIALIZATION (MANDATORY IN PRODUCTION)
      // ----------------------------------------------------------------------
      heartbeat.pauseLedger();
      const canTransact = await inboundLedgerService.supportsTransactions();
      if (canTransact) {
        try {
          session = await mongoose.startSession();
          session.startTransaction();
        } catch (startErr: any) {
          logger.error(
            `❌ [WebhookProcessor] Transaction initialization failed (${startErr?.message}). Rejecting without fallback.`
          );
          inboundLedgerService.resetTopologyCache();
          if (session) {
            await session.endSession().catch(() => {});
            session = undefined;
          }
          throw new WebhookRetryableError(
            `Transaction initialization failed: ${startErr?.message}`,
            500
          );
        }
      } else {
        if (process.env.NODE_ENV === 'production' || process.env.ENFORCE_TRANSACTIONS === 'true') {
          throw new Error('Production requires MongoDB replica set with multi-document transaction support.');
        }
        logger.warn(
          '⚠️ [WebhookProcessor] Standalone MongoDB topology: multi-document transactions unavailable. Relying on document-level atomic guards.'
        );
      }

      // ----------------------------------------------------------------------
      // 3. CONTACT FIND OR CREATE & COMPLIANCE EVALUATION
      // ----------------------------------------------------------------------
      const optOutResult = optOutService.detectOptOut(textBody);
      const reOptInResult = optOutService.detectReOptIn(textBody);

      // Candidate matching: Meta sends wa_id as pure digits (e.g. "919426722427"),
      // while contacts may be stored with or without leading "+".
      const cleanDigits = senderWaId ? senderWaId.replace(/\D/g, '') : '';
      const phoneCandidates: string[] = [];
      if (senderWaId) phoneCandidates.push(senderWaId);
      if (cleanDigits && !phoneCandidates.includes(cleanDigits)) {
        phoneCandidates.push(cleanDigits);
      }
      if (cleanDigits && !phoneCandidates.includes('+' + cleanDigits)) {
        phoneCandidates.push('+' + cleanDigits);
      }

      let contact = await Contact.findOne(
        {
          tenantId,
          phone: { $in: phoneCandidates },
        },
        null,
        session ? { session } : {}
      );

      if (contact) {
        const updates: Record<string, unknown> = {
          lastActivityAt: messageDate,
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
        }

        if (consentHistoryPush) {
          // Durable idempotency: Only push consent history if proof (messageId) is not already recorded
          await Contact.updateOne(
            { _id: contact._id, 'consentHistory.proof': { $ne: messageId } },
            { $push: { consentHistory: consentHistoryPush } },
            session ? { session } : {}
          );
        }

        // Monotonic forward-only window update using $max to guard against out-of-order regression
        const updatedContact = await Contact.findOneAndUpdate(
          {
            _id: contact._id,
          },
          {
            $set: updates,
            $max: {
              lastInboundAt: messageDate,
              lastInboundMessageAt: messageDate,
              conversationWindowUntil,
              serviceWindowExpiresAt,
            },
          },
          { returnDocument: 'after', ...(session ? { session } : {}) }
        );
        if (updatedContact) {
          contact = updatedContact;
        } else {
          contact = await Contact.findById(contact._id, null, session ? { session } : {});
        }
        logger.info(`👤 Contact found: ${contact?.phone} (ID: ${contact?._id})`);
      } else {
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

        try {
          const newContact = new Contact({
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
            lastInboundMessageAt: messageDate,
            lastOutboundAt: undefined,
            conversationWindowUntil,
            serviceWindowExpiresAt,
            lastActivityAt: messageDate,
          });
          await newContact.save(session ? { session } : {});
          contact = newContact;
        } catch (contactErr: any) {
          if (contactErr?.code === 11000) {
            contact = await Contact.findOne(
              { tenantId, phone: { $in: phoneCandidates } },
              null,
              session ? { session } : {}
            );
          } else {
            throw contactErr;
          }
        }

        if (optOutResult.isOptOut) {
          logger.info(`🛑 [Compliance] New contact initiated with opt-out instruction (${optOutResult.keyword}): ${contact?.phone}`);
        } else if (reOptInResult.isReOptIn) {
          logger.info(`🟢 [Compliance] New contact initiated with re-opt-in directive (${reOptInResult.directive}): ${contact?.phone}`);
        } else {
          logger.info(`👤 Contact created: ${contact?.phone} (ID: ${contact?._id})`);
        }
      }

      if (!contact) {
        throw new Error(`Failed to resolve or create Contact for sender: ${senderWaId}`);
      }

      // FENCING: Record Contact updated with claimId check
      const contactRecorded = await inboundLedgerService.recordContactUpdated(
        messageId,
        claimId,
        contact._id,
        session
      );
      if (!contactRecorded) {
        logger.warn(`⚠️ [WebhookProcessor] Fencing: Stale worker lost claim for message ${messageId} at recordContactUpdated. Aborting.`);
        if (session && session.inTransaction()) {
          await session.abortTransaction();
        }
        if (session) {
          await session.endSession();
          session = undefined;
        }
        return;
      }
      ledger.contactUpdated = true;

      if (this.testHooks?.beforeConversationUpdate) {
        await this.testHooks.beforeConversationUpdate(claimId, messageId);
      }

      // Guard: Check claim validity before Conversation update
      if (!(await webhookClaimManager.isClaimActive(webhookEvent._id, claimId))) {
        logger.warn(`⚠️ [WebhookProcessor] Stale worker detected: lease expired or claim lost for message ${messageId} before conversation update.`);
        if (session && session.inTransaction()) {
          await session.abortTransaction();
        }
        if (session) {
          await session.endSession();
          session = undefined;
        }
        return;
      }

      // ----------------------------------------------------------------------
      // 4. CONVERSATION FIND OR CREATE (DURABLY IDEMPOTENT UNREAD COUNT)
      // ----------------------------------------------------------------------
      let conversation = await Conversation.findOne(
        {
          tenantId,
          contactId: contact._id,
          whatsappNumberId,
        },
        null,
        session ? { session } : {}
      );

      if (conversation) {
        // Secondary guard against duplicate replay:
        // Even if evicted from unreadInboundMessageIds ring buffer (>500 items),
        // check if message is already recorded in Message collection for this tenant and provider messageId!
        const existingMessageRecord = await Message.findOne(
          { tenantId, 'provider.messageId': messageId },
          { _id: 1, createdAt: 1 },
          session ? { session } : {}
        );

        if (existingMessageRecord) {
          logger.info(`💬 [ConversationGuard] Message ${messageId} already exists in Message collection. Skipping duplicate unreadCount increment.`);
          ledger.conversationUpdated = true;
          ledger.messageCreated = true;
        }

        // Atomic guard: ONLY increment unreadCount if ledger indicates conversation was not yet updated for this message!
        if (!ledger.conversationUpdated) {
          const isAlreadyRead = Boolean(
            conversation.lastReadAt && messageDate <= conversation.lastReadAt
          );

          if (isAlreadyRead) {
            // Message was sent prior to or at conversation mark-as-read / reply timestamp.
            // Do NOT increment unreadCount; update conversation metadata and record in ring buffer.
            const updatedConv = await Conversation.findOneAndUpdate(
              {
                _id: conversation._id,
                processedInboundMessageIds: { $ne: messageId },
              },
              {
                $set: {
                  status: 'OPEN',
                  ...(messageDate >= (conversation.lastInboundMessageAt || conversation.lastMessageAt || 0)
                    ? { lastInboundMessageId: messageId }
                    : {}),
                },
                $max: {
                  lastMessageAt: messageDate,
                  lastInboundMessageAt: messageDate,
                  conversationWindowUntil,
                  serviceWindowExpiresAt,
                },
                $push: {
                  processedInboundMessageIds: {
                    $each: [messageId],
                    $slice: -100,
                  },
                },
              },
              { returnDocument: 'after', ...(session ? { session } : {}) }
            );

            if (updatedConv) {
              conversation = updatedConv;
            } else {
              const existingConv = await Conversation.findById(
                conversation._id,
                null,
                session ? { session } : {}
              );
              if (existingConv) conversation = existingConv;
            }
          } else {
            // ATOMIC SINGLE-DOCUMENT GUARD: Must include unreadInboundMessageIds and processedInboundMessageIds.
            // Bounded with $slice: -500 to guarantee defensible O(1) memory and document size bounds.
            const updatedConv = await Conversation.findOneAndUpdate(
              {
                _id: conversation._id,
                unreadInboundMessageIds: { $ne: messageId },
                processedInboundMessageIds: { $ne: messageId },
              },
              {
                $set: {
                  status: 'OPEN',
                  ...(messageDate >= (conversation.lastInboundMessageAt || conversation.lastMessageAt || 0)
                    ? { lastInboundMessageId: messageId }
                    : {}),
                  ...(conversation.firstInboundAt ? {} : { firstInboundAt: messageDate }),
                },
                $max: {
                  lastMessageAt: messageDate,
                  lastInboundMessageAt: messageDate,
                  conversationWindowUntil,
                  serviceWindowExpiresAt,
                },
                $inc: { unreadCount: 1 },
                $push: {
                  unreadInboundMessageIds: {
                    $each: [messageId],
                    $slice: -500,
                  },
                  processedInboundMessageIds: {
                    $each: [messageId],
                    $slice: -100,
                  },
                },
              },
              { returnDocument: 'after', ...(session ? { session } : {}) }
            );

            if (updatedConv) {
              conversation = updatedConv;
              logger.info(`💬 Conversation unreadCount incremented for ID ${conversation._id}`);
            } else {
              logger.info(
                `💬 [ConversationGuard] Conversation ${conversation._id} already has message ${messageId} in processedInboundMessageIds. Skipping unreadCount increment.`
              );
              const existingConv = await Conversation.findById(
                conversation._id,
                null,
                session ? { session } : {}
              );
              if (existingConv) conversation = existingConv;
            }
          }

          if (this.testHooks?.afterConversationUpdateBeforeLedger) {
            await this.testHooks.afterConversationUpdateBeforeLedger(claimId, messageId);
          }

          // FENCING: Record Conversation updated with claimId check
          const convRecorded = await inboundLedgerService.recordConversationUpdated(
            messageId,
            claimId,
            conversation._id,
            session
          );
          if (!convRecorded) {
            logger.warn(
              `⚠️ [WebhookProcessor] Fencing: Stale worker lost claim for message ${messageId} at recordConversationUpdated. Aborting.`
            );
            if (session && session.inTransaction()) {
              await session.abortTransaction();
            }
            if (session) {
              await session.endSession();
              session = undefined;
            }
            return;
          }
          ledger.conversationUpdated = true;
        } else {
          logger.info(`💬 [InboundLedger] Conversation ${conversation._id} already updated for message ${messageId}. Skipping duplicate unreadCount increment.`);
        }
      } else {
        try {
          const newConv = new Conversation({
            tenantId,
            contactId: contact._id,
            whatsappNumberId,
            status: 'OPEN',
            lastMessageAt: messageDate,
            lastInboundMessageAt: messageDate,
            conversationWindowUntil,
            serviceWindowExpiresAt,
            unreadCount: 1,
            unreadInboundMessageIds: [messageId],
            firstInboundAt: messageDate,
            lastInboundMessageId: messageId,
            processedInboundMessageIds: [messageId],
          });
          await newConv.save(session ? { session } : {});
          conversation = newConv;
          logger.info(`💬 Conversation created: ID ${conversation._id}`);

          if (this.testHooks?.afterConversationUpdateBeforeLedger) {
            await this.testHooks.afterConversationUpdateBeforeLedger(claimId, messageId);
          }

          const convRecorded = await inboundLedgerService.recordConversationUpdated(
            messageId,
            claimId,
            conversation._id,
            session
          );
          if (!convRecorded) {
            logger.warn(
              `⚠️ [WebhookProcessor] Fencing: Stale worker lost claim for message ${messageId} at recordConversationUpdated (create). Aborting.`
            );
            if (session && session.inTransaction()) {
              await session.abortTransaction();
            }
            if (session) {
              await session.endSession();
              session = undefined;
            }
            return;
          }
          ledger.conversationUpdated = true;
        } catch (convErr: any) {
          if (convErr?.code === 11000) {
            conversation = await Conversation.findOne(
              {
                tenantId,
                contactId: contact._id,
                whatsappNumberId,
              },
              null,
              session ? { session } : {}
            );
            if (conversation && !ledger.conversationUpdated) {
              const isAlreadyRead = Boolean(
                conversation.lastReadAt && messageDate <= conversation.lastReadAt
              );

              if (isAlreadyRead) {
                const updatedConv = await Conversation.findOneAndUpdate(
                  {
                    _id: conversation._id,
                    processedInboundMessageIds: { $ne: messageId },
                  },
                  {
                    $set: {
                      status: 'OPEN',
                      ...(messageDate >= (conversation.lastInboundMessageAt || conversation.lastMessageAt || 0)
                        ? { lastInboundMessageId: messageId }
                        : {}),
                    },
                    $max: {
                      lastMessageAt: messageDate,
                      lastInboundMessageAt: messageDate,
                      conversationWindowUntil,
                      serviceWindowExpiresAt,
                    },
                    $push: {
                      processedInboundMessageIds: {
                        $each: [messageId],
                        $slice: -100,
                      },
                    },
                  },
                  { returnDocument: 'after', ...(session ? { session } : {}) }
                );
                if (updatedConv) conversation = updatedConv;
              } else {
                const updatedConv = await Conversation.findOneAndUpdate(
                  {
                    _id: conversation._id,
                    unreadInboundMessageIds: { $ne: messageId },
                    processedInboundMessageIds: { $ne: messageId },
                  },
                  {
                    $set: {
                      status: 'OPEN',
                      ...(messageDate >= (conversation.lastInboundMessageAt || conversation.lastMessageAt || 0)
                        ? { lastInboundMessageId: messageId }
                        : {}),
                      ...(conversation.firstInboundAt ? {} : { firstInboundAt: messageDate }),
                    },
                    $max: {
                      lastMessageAt: messageDate,
                      lastInboundMessageAt: messageDate,
                      conversationWindowUntil,
                      serviceWindowExpiresAt,
                    },
                    $inc: { unreadCount: 1 },
                    $push: {
                      unreadInboundMessageIds: {
                        $each: [messageId],
                        $slice: -500,
                      },
                      processedInboundMessageIds: {
                        $each: [messageId],
                        $slice: -100,
                      },
                    },
                  },
                  { returnDocument: 'after', ...(session ? { session } : {}) }
                );
                if (updatedConv) conversation = updatedConv;
              }

              const convRecorded = await inboundLedgerService.recordConversationUpdated(
                messageId,
                claimId,
                conversation._id,
                session
              );
              if (!convRecorded) {
                if (session && session.inTransaction()) {
                  await session.abortTransaction();
                }
                if (session) {
                  await session.endSession();
                  session = undefined;
                }
                return;
              }
              ledger.conversationUpdated = true;
            }
          } else {
            throw convErr;
          }
        }
      }

      if (!conversation) {
        throw new Error(`Failed to resolve or create Conversation for contact: ${contact._id}`);
      }

      if (this.testHooks?.afterConversationUpdate) {
        await this.testHooks.afterConversationUpdate(claimId, messageId);
      }

      // ----------------------------------------------------------------------
      // 5. MESSAGE STORE (IDEMPOTENT & MULTI-TYPE)
      // ----------------------------------------------------------------------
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
          : upperType === 'INTERACTIVE' || upperType === 'BUTTON'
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
              uploadProvenance: 'INBOUND_CUSTOMER_MEDIA',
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
              uploadProvenance: 'INBOUND_CUSTOMER_MEDIA',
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
              uploadProvenance: 'INBOUND_CUSTOMER_MEDIA',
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
              uploadProvenance: 'INBOUND_CUSTOMER_MEDIA',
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

        case 'INTERACTIVE': {
          let interactiveText = textBody;
          if (rawMessage?.interactive) {
            if (rawMessage.interactive.type === 'button_reply' && rawMessage.interactive.button_reply) {
              const br = rawMessage.interactive.button_reply;
              interactiveText = br.title || br.id;
              content.interactive = {
                type: 'button_reply',
                buttonReply: { id: br.id, title: br.title },
              };
            } else if (rawMessage.interactive.type === 'list_reply' && rawMessage.interactive.list_reply) {
              const lr = rawMessage.interactive.list_reply;
              interactiveText = lr.title || lr.id;
              content.interactive = {
                type: 'list_reply',
                listReply: { id: lr.id, title: lr.title, description: lr.description },
              };
            }
          } else if ((rawMessage as any)?.button) {
            const rawBtn = (rawMessage as any).button;
            interactiveText = rawBtn.text || rawBtn.payload;
            content.interactive = {
              type: 'button_reply',
              buttonReply: {
                id: rawBtn.payload || rawBtn.text,
                title: rawBtn.text,
              },
            };
          }
          if (interactiveText !== undefined) {
            content.text = interactiveText;
          }
          break;
        }

        default:
          if (textBody !== undefined) content.text = textBody;
          break;
      }

      if (this.testHooks?.beforeMessageCreate) {
        await this.testHooks.beforeMessageCreate(claimId, messageId);
      }

      // Guard: Verify active claim before Message write
      if (!(await webhookClaimManager.isClaimActive(webhookEvent._id, claimId))) {
        logger.warn(`⚠️ [WebhookProcessor] Stale worker detected: lease expired or claim lost for message ${messageId} before message creation. Aborting.`);
        if (session && session.inTransaction()) {
          await session.abortTransaction();
        }
        if (session) {
          await session.endSession();
          session = undefined;
        }
        return;
      }

      let messageDoc = await Message.findOne(
        {
          tenantId,
          'provider.messageId': messageId,
        },
        null,
        session ? { session } : {}
      );

      let isNewlyCreated = false;

      if (!messageDoc) {
        try {
          let inboundContext: any = undefined;
          let replyToMessageId: Types.ObjectId | undefined = undefined;

          if (rawMessage.context && rawMessage.context.id) {
            inboundContext = {
              messageId: rawMessage.context.id,
              from: rawMessage.context.from,
              forwarded: Boolean(rawMessage.context.forwarded),
              frequentlyForwarded: Boolean(rawMessage.context.frequently_forwarded),
            };

            // Resolve referenced message strictly within the active tenant and conversation
            const referencedMsg = await Message.findOne(
              {
                tenantId,
                conversationId: conversation._id,
                'provider.messageId': rawMessage.context.id,
              },
              null,
              session ? { session } : {}
            );
            if (referencedMsg) {
              replyToMessageId = referencedMsg._id;
            }
          }

          const newMsg = new Message({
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
            context: inboundContext,
            replyToMessageId,
          });
          await newMsg.save(session ? { session } : {});
          messageDoc = newMsg;
          isNewlyCreated = true;
          logger.info(`📝 Message stored: ID ${messageDoc._id} (Meta ID: ${messageId}, Type: ${normalizedType})`);
        } catch (createMsgErr: any) {
          if (createMsgErr?.code === 11000) {
            logger.info(`🔁 [Idempotency] Duplicate message insert prevented by unique index for Meta ID: ${messageId}`);
            messageDoc = await Message.findOne(
              { 'provider.messageId': messageId },
              null,
              session ? { session } : {}
            );
          } else {
            throw createMsgErr;
          }
        }
      } else {
        logger.info(`📝 [Idempotency] Message already stored: ID ${messageDoc._id} (Meta ID: ${messageId})`);
      }

      if (messageDoc) {
        const msgRecorded = await inboundLedgerService.recordMessageCreated(
          messageId,
          claimId,
          {
            messageDocId: messageDoc._id,
            conversationId: conversation._id,
            contactId: contact._id,
          },
          session
        );
        if (!msgRecorded) {
          logger.warn(
            `⚠️ [WebhookProcessor] Fencing: Stale worker lost claim for message ${messageId} at recordMessageCreated. Aborting.`
          );
          if (session && session.inTransaction()) {
            await session.abortTransaction();
          }
          if (session) {
            await session.endSession();
            session = undefined;
          }
          return;
        }
        ledger.messageCreated = true;
      }

      if (this.testHooks?.afterMessageCreate) {
        await this.testHooks.afterMessageCreate(claimId, messageId);
      }

      // ----------------------------------------------------------------------
      // COMMIT DATABASE TRANSACTION BEFORE DOWNSTREAM EFFECTS
      // SSE and external side effects MUST execute only post-commit.
      // ----------------------------------------------------------------------
      if (this.testHooks?.beforeTransactionCommit) {
        await this.testHooks.beforeTransactionCommit(claimId, messageId);
      }

      // Guard: Stale worker fencing pre-commit check
      if (!heartbeat.isActive() || !(await webhookClaimManager.isClaimActive(webhookEvent._id, claimId))) {
        logger.warn(`⚠️ [WebhookProcessor] Fencing: Stale worker lost claim before commit for message ${messageId}. Aborting.`);
        if (session && session.inTransaction()) {
          await session.abortTransaction();
        }
        return;
      }

      if (session && session.inTransaction()) {
        await session.commitTransaction();
      }
      if (session) {
        await session.endSession();
        session = undefined;
      }
      heartbeat.resumeLedger();

      if (this.testHooks?.afterMessageCreateBeforeDownstream) {
        await this.testHooks.afterMessageCreateBeforeDownstream(claimId, messageId);
      }

      // Trigger assignment and emit realtime SSE events if newly created OR if recovering from incomplete downstream
      if ((isNewlyCreated || !ledger.downstreamCompleted) && messageDoc) {
        // Automatic Inbound Assignment Engine Evaluation
        try {
          await assignmentService.assignInboundConversation(tenantId, conversation._id, contact._id);
        } catch (assignError) {
          logger.error('Assignment engine error on inbound message:', assignError);
        }

        // Process response correlation & attribution
        try {
          await responseCorrelationService.processInboundResponse({
            tenantId,
            contact,
            conversation,
            messageDoc,
          });
        } catch (responseErr) {
          logger.error('Response correlation error on inbound message:', responseErr);
        }

        // ----------------------------------------------------------------------
        // DETERMINISTIC AUTOMATION ROUTING & PRECEDENCE BARRIER
        // ----------------------------------------------------------------------
        // 1. Check if the inbound message is an interactive button reply.
        //    If a valid replyId exists, Interactive Experience routes the button click
        //    with highest precedence, and Auto-Reply rules are bypassed so they do not
        //    misinterpret button titles or payloads as arbitrary free text.
        // 2. If the message is a plain text/content message:
        //    Evaluate Auto-Reply rules first.
        //    If an Auto-Reply rule triggered an automated text reply (SEND_REPLY) or has stopProcessing: true,
        //    the message is already answered: suppress interactive welcome evaluation to prevent conflicting dual-replies.
        //    If no Auto-Reply rule triggered an automated text reply, evaluate Interactive Experience trigger keywords.
        // 3. Robust failure recovery: if downstream automation throws an unexpected operational error,
        //    do NOT swallow it to mark the claim completed. Propagate to outer catch to fail the claim,
        //    enabling durable retry recovery without silent permanent loss.
        // ----------------------------------------------------------------------
        const replyId = interactiveExperienceService.extractReplyId(rawMessage, messageDoc);

        if (replyId) {
          logger.info(`✨ [AutomationPrecedence] Inbound button reply detected ("${replyId}"). Routing directly to Interactive Experiences.`);
          await interactiveExperienceService.processInboundExperience({
            tenantId,
            contact,
            conversation,
            messageDoc,
            whatsappNumberId,
            rawMessage,
          });
        } else {
          // Inbound plain text or media message
          const autoReplyResult = await autoReplyService.processInboundAutoReply({
            tenantId,
            contact,
            conversation,
            messageDoc,
            whatsappNumberId,
          });

          const autoReplyDispatchedReply =
            autoReplyResult?.triggered &&
            Array.isArray(autoReplyResult.actionsExecuted) &&
            autoReplyResult.actionsExecuted.includes('SEND_REPLY');

          if (!autoReplyDispatchedReply) {
            // No automated message reply was sent by AutoReply rules.
            // Check if trigger keywords match an active Interactive Experience journey.
            await interactiveExperienceService.processInboundExperience({
              tenantId,
              contact,
              conversation,
              messageDoc,
              whatsappNumberId,
              rawMessage,
            });
          } else {
            logger.info(
              `ℹ️ [AutomationPrecedence] Interactive welcome journey bypassed: AutoReply rule "${autoReplyResult?.ruleName}" already dispatched reply.`
            );
          }
        }

        // Resolve quoted message preview if referenced
        let resolvedQuotedMsg: any = undefined;
        if (messageDoc.context?.messageId || messageDoc.replyToMessageId) {
          try {
            resolvedQuotedMsg = await Message.findOne({
              tenantId,
              conversationId: conversation._id,
              ...(messageDoc.replyToMessageId
                ? { _id: messageDoc.replyToMessageId }
                : { 'provider.messageId': messageDoc.context?.messageId }),
            });
          } catch {
            // Safe fallback if resolution query fails
          }
        }

        const effectiveWindowUntil =
          conversation.serviceWindowExpiresAt ||
          conversation.conversationWindowUntil ||
          conversationWindowUntil;
        const isServiceWindowOpen = Boolean(
          effectiveWindowUntil && new Date(effectiveWindowUntil).getTime() > Date.now()
        );
        const effectiveLastInboundAt = conversation.lastInboundMessageAt || messageDate;

        // Developer diagnostics logging (strictly zero secret & zero PII exposure)
        const maskedSender = senderWaId
          ? `${senderWaId.slice(0, 4)}***${senderWaId.slice(-3)}`
          : 'UNKNOWN';
        logger.info(`🔍 [WebhookDiagnostics] Inbound message evaluated:`, {
          wabaId,
          phoneNumberId,
          maskedSender,
          messageId,
          messageType: normalizedType,
          messageDateUTC: messageDate.toISOString(),
          serviceWindowExpiresAtUTC: effectiveWindowUntil.toISOString(),
          isServiceWindowOpen,
        });

        // Emit realtime message event to tenant (strictly post-commit)
        inboxEventsService.emitToTenant(tenantId, 'message.received', {
          conversationId: String(conversation._id),
          messageId: String(messageDoc._id),
          message: serializeMessage(messageDoc, resolvedQuotedMsg),
          direction: 'INBOUND',
          type: normalizedType,
          conversationWindowUntil: effectiveWindowUntil,
          serviceWindowExpiresAt: effectiveWindowUntil,
          lastInboundMessageAt: effectiveLastInboundAt,
          isServiceWindowOpen,
        });
        inboxEventsService.emitToTenant(tenantId, 'conversation.updated', {
          conversationId: String(conversation._id),
          unreadCount: conversation.unreadCount,
          lastMessageAt: conversation.lastMessageAt,
          conversationWindowUntil: effectiveWindowUntil,
          serviceWindowExpiresAt: effectiveWindowUntil,
          lastInboundMessageAt: effectiveLastInboundAt,
          isServiceWindowOpen,
          isMarkedUnread: conversation.isMarkedUnread || false,
          updatedAt: conversation.updatedAt,
        });

        const downstreamRecorded = await inboundLedgerService.recordDownstreamCompleted(messageId, claimId);
        if (!downstreamRecorded) {
          logger.warn(`⚠️ [WebhookProcessor] Fencing: Stale worker lost claim for message ${messageId} at recordDownstreamCompleted. Aborting.`);
          return;
        }
        ledger.downstreamCompleted = true;
      }

      if (this.testHooks?.beforeClaimComplete) {
        await this.testHooks.beforeClaimComplete(claimId, messageId);
      }

      // ----------------------------------------------------------------------
      // 6. ATOMIC CLAIM & LEDGER COMPLETION (FENCED WITH claimId)
      // ----------------------------------------------------------------------
      const markCompletedResult = await inboundLedgerService.markCompleted(messageId, claimId, tenantId);
      if (!markCompletedResult) {
        logger.warn(`⚠️ [WebhookProcessor] Fencing: Stale worker lost claim for message ${messageId} at markCompleted. Aborting.`);
        return;
      }
      await webhookClaimManager.completeClaim(webhookEvent._id, claimId, { tenantId });
      logger.info(`✅ Webhook event processed: ${messageId}`);
    } catch (processingError) {
      if (session && session.inTransaction()) {
        try {
          await session.abortTransaction();
        } catch (abortErr) {
          logger.error('Failed to abort transaction:', abortErr);
        }
      }
      if (session) {
        try {
          await session.endSession();
        } catch (endErr) {
          logger.error('Failed to end session:', endErr);
        }
        session = undefined;
      }

      const errorMessage =
        processingError instanceof Error ? processingError.message : String(processingError);
      logger.error(`❌ Webhook processing failed for message ${messageId}:`, errorMessage);

      // Record error state in InboundMessageLedger & WebhookEvent with fenced failClaim
      if (messageId && claimId) {
        await inboundLedgerService.markFailed(messageId, claimId, errorMessage).catch((err) => {
          logger.error('Failed to update InboundMessageLedger error status:', err);
        });
      }
      if (webhookEvent?._id && claimId) {
        await webhookClaimManager.failClaim(webhookEvent._id, claimId, errorMessage).catch((err) => {
          logger.error('Failed to update WebhookEvent error status:', err);
        });
      }

      if (options?.throwOnError) {
        throw processingError;
      }
    } finally {
      heartbeat.stop();
    }
  }
}

export const whatsappWebhookProcessor = new WhatsAppWebhookProcessor();
