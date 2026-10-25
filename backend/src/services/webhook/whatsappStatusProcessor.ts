import mongoose, { ClientSession, Types } from 'mongoose';
import { Message, WebhookEvent, Campaign, CampaignRecipient } from '../../models';
import { logger } from '../../utils/logger';
import { tenantResolverService } from './tenantResolver';
import { webhookClaimManager, InFlightHeartbeat } from './webhookClaimManager';
import { inboundLedgerService } from './inboundLedger.service';
import { ParsedStatusEvent } from '../whatsappWebhook.service';
import { inboxEventsService } from '../inbox/inboxEvents.service';
import { WebhookRetryableError } from './whatsappWebhookProcessor';

/**
 * Deterministic status progression ranking:
 * accepted (1) -> sent (2) -> delivered (3) -> read (4)
 * failed (5) is a terminal delivery state.
 */
const STATUS_RANK: Record<string, number> = {
  accepted: 1,
  sent: 2,
  delivered: 3,
  read: 4,
  failed: 5,
};

const MAX_STATUS_RETRIES = 5;

export interface StatusProcessorTestHooks {
  beforeMessageLookup?: (claimId: string, messageId: string) => Promise<void>;
  beforeStatusUpdate?: (claimId: string, messageId: string) => Promise<void>;
  afterRecipientUpdateBeforeCampaignUpdate?: (claimId: string, messageId: string) => Promise<void>;
  afterCampaignUpdateBeforeRecipientRecoveryFlag?: (claimId: string, messageId: string) => Promise<void>;
  beforeClaimComplete?: (claimId: string, messageId: string) => Promise<void>;
}

/**
 * ============================================================================
 * WHATSAPP STATUS PROCESSOR
 * ============================================================================
 * Handles Meta WhatsApp message delivery receipts and read statuses:
 * - sent
 * - delivered
 * - read
 * - failed
 * 
 * Enforces:
 * 1. Multi-tenant scoping for Message lookups
 * 2. Deterministic status progression (prevents status regression like read -> delivered)
 * 3. Idempotent processing with WebhookEvent deduplication
 * 4. Structured provider error capture for failures (zero secret leakage)
 * 5. Safe handling of unknown message IDs (no fake message creation)
 * 6. Tenant-scoped realtime SSE event emission to connected Team Inbox clients
 * 7. Idempotent reconciliation of CampaignRecipient state and Campaign aggregate counters
 * ============================================================================
 */
export class WhatsAppStatusProcessor {
  private testHooks?: StatusProcessorTestHooks;

  public setTestHooks(hooks?: StatusProcessorTestHooks): void {
    this.testHooks = hooks;
  }

  /**
   * Processes an incoming WhatsApp status event.
   */
  public async processMessageStatus(event: ParsedStatusEvent): Promise<void> {
    const {
      wabaId,
      displayPhoneNumber,
      phoneNumberId,
      messageId,
      status: rawStatus,
      timestamp,
      errors,
      rawStatus: rawPayload,
    } = event;

    if (!messageId) {
      logger.warn('[WhatsApp Status] Received status update without messageId. Skipping.');
      return;
    }

    const normalizedStatus = (rawStatus || '').toLowerCase();
    const statusKey = `status:${messageId}:${normalizedStatus}:${timestamp}`;

    // ------------------------------------------------------------------------
    // 1. DURABLE ATOMIC CLAIM ACQUISITION (CROSS-INSTANCE IDEMPOTENCY)
    // ------------------------------------------------------------------------
    const claimResult = await webhookClaimManager.acquireClaim({
      provider: 'WHATSAPP',
      providerEventId: statusKey,
      eventType: `status:${normalizedStatus}`,
      payload: rawPayload,
    });

    if (claimResult.status !== 'CLAIMED') {
      if (claimResult.status === 'ALREADY_PROCESSED') {
        logger.info(`[Idempotency] Status event already processed: "${statusKey}". Skipping duplicate.`);
      } else if (claimResult.status === 'RETRY_EXHAUSTED') {
        logger.warn(`⛔ [Terminal] Status event "${statusKey}" reached terminal retry limit. Dropping.`);
      } else {
        logger.info(`⏳ [Concurrency] Status event "${statusKey}" is currently being processed by another worker. Skipping.`);
      }
      return;
    }

    const { claimId, event: webhookEvent } = claimResult;
    let heartbeat: InFlightHeartbeat | undefined;

    try {
      heartbeat = webhookClaimManager.createHeartbeat(webhookEvent._id, claimId, {
        intervalMs: 10000,
        extensionMs: 30000,
      });
      heartbeat.start();

      if (this.testHooks?.beforeMessageLookup) {
        await this.testHooks.beforeMessageLookup(claimId, messageId);
      }

      // Guard: Stale worker check before processing
      if (!(await webhookClaimManager.isClaimActive(webhookEvent._id, claimId))) {
        logger.warn(`⚠️ [WhatsApp Status] Stale worker detected: lease expired or claim lost for status event "${statusKey}". Aborting.`);
        return;
      }

      // ----------------------------------------------------------------------
      // 2. TENANT RESOLUTION
      // ----------------------------------------------------------------------
      const tenantContext = await tenantResolverService.resolveByPhoneNumberId({
        phoneNumberId,
        displayPhoneNumber,
        wabaId,
      });

      const tenantId = tenantContext?.tenantId;
      if (tenantId) {
        await WebhookEvent.updateOne(
          { _id: webhookEvent._id, claimId, status: 'PROCESSING' },
          { $set: { tenantId } }
        );
      }

      // ----------------------------------------------------------------------
      // 3. MESSAGE LOOKUP (TENANT-SCOPED)
      // ----------------------------------------------------------------------
      let message = tenantId
        ? await Message.findOne({ tenantId, 'provider.messageId': messageId })
        : null;

      // Fallback: If tenant could not be resolved from metadata, lookup by provider.messageId
      if (!message) {
        message = await Message.findOne({ 'provider.messageId': messageId });
        if (message && !tenantId) {
          await WebhookEvent.updateOne(
            { _id: webhookEvent._id, claimId, status: 'PROCESSING' },
            { $set: { tenantId: message.tenantId } }
          );
        }
      }

      // Unknown provider.messageId: bounded retry/deferral policy (NEVER mark PROCESSED)
      if (!message) {
        const attempts = webhookEvent.attempts || 1;
        if (attempts >= MAX_STATUS_RETRIES) {
          logger.warn(`⛔ [WhatsApp Status] Message with provider.messageId "${messageId}" not found after ${attempts}/${MAX_STATUS_RETRIES} attempts. Marking terminally FAILED.`);
          await webhookClaimManager.failClaim(
            webhookEvent._id,
            claimId,
            `TERMINAL_UNMATCHED_MESSAGE: Message "${messageId}" not found after ${attempts} attempts.`,
            { isTerminal: true }
          );
        } else {
          logger.info(`⏳ [WhatsApp Status] Message with provider.messageId "${messageId}" not yet found on attempt ${attempts}/${MAX_STATUS_RETRIES}. Deferring for retry.`);
          await webhookClaimManager.failClaim(
            webhookEvent._id,
            claimId,
            `DEFERRED_MESSAGE_NOT_YET_FOUND: Attempt ${attempts}/${MAX_STATUS_RETRIES}`,
            { isTerminal: false }
          );
        }
        return;
      }

      // ----------------------------------------------------------------------
      // 4. STATUS ORDERING & REGRESSION PROTECTION
      // ----------------------------------------------------------------------
      const currentStatus = (message.provider?.status || 'accepted').toLowerCase();
      const currentRank = STATUS_RANK[currentStatus] || 0;
      const newRank = STATUS_RANK[normalizedStatus] || 0;

      // Parse status timestamp (Meta sends Unix seconds)
      const parsedTimestampMs = timestamp
        ? !isNaN(Number(timestamp)) && Number(timestamp) < 1e11
          ? Number(timestamp) * 1000
          : Number(timestamp)
        : Date.now();
      const statusDate = new Date(parsedTimestampMs);

      // Rule: Terminal failure state cannot be overridden by non-failed statuses
      if (currentStatus === 'failed' && normalizedStatus !== 'failed') {
        logger.info(
          `[WhatsApp Status] Ignoring status update for terminal failed message ${messageId}: received "${normalizedStatus}".`
        );
        await webhookClaimManager.completeClaim(webhookEvent._id, claimId, { tenantId: webhookEvent.tenantId });
        return;
      }

      // Rule: Late failure cannot overwrite a message that was already delivered or read
      if ((currentStatus === 'read' || currentStatus === 'delivered') && normalizedStatus === 'failed') {
        logger.info(
          `[WhatsApp Status] Ignoring late failure for message ${messageId}: current status is already "${currentStatus}".`
        );
        await webhookClaimManager.completeClaim(webhookEvent._id, claimId, { tenantId: webhookEvent.tenantId });
        return;
      }

      // Rule: Late failure cannot overwrite a recipient that was already delivered, read, or replied
      if (normalizedStatus === 'failed') {
        const advancedRecipient = await CampaignRecipient.findOne({
          tenantId: message.tenantId,
          providerMessageId: messageId,
          status: { $in: ['DELIVERED', 'READ', 'REPLIED'] },
        });
        if (advancedRecipient) {
          logger.info(
            `[WhatsApp Status] Ignoring late failure for message ${messageId}: recipient is already "${advancedRecipient.status}".`
          );
          await webhookClaimManager.completeClaim(webhookEvent._id, claimId, { tenantId: webhookEvent.tenantId });
          return;
        }
      }

      // Rule: Once a message is 'read', older status events (like 'delivered' or 'sent') must NOT move it backwards
      if (currentStatus === 'read' && normalizedStatus !== 'read') {
        logger.info(
          `[WhatsApp Status] Ignoring status regression for message ${messageId}: current is "read", received "${normalizedStatus}". Status remains "read".`
        );
        await webhookClaimManager.completeClaim(webhookEvent._id, claimId, { tenantId: webhookEvent.tenantId });
        return;
      }

      let safeError: Record<string, unknown> | undefined;
      if (normalizedStatus === 'failed') {
        const errorItem = Array.isArray(errors) && errors.length > 0 ? errors[0] : undefined;
        safeError = {
          code: errorItem?.code,
          title: errorItem?.title,
          message: errorItem?.message,
          details:
            errorItem?.error_data?.details ||
            (typeof (errorItem as any)?.details === 'string' ? (errorItem as any).details : undefined),
        };
      }

      // Rule: Idempotent duplicate: no state transition occurs if status is already the same
      if (currentStatus === normalizedStatus) {
        // Ensure any interrupted campaign recipient reconciliation completes before exiting
        await this.reconcileCampaignRecipientStatus({
          tenantId: message.tenantId,
          providerMessageId: messageId,
          normalizedStatus,
          statusDate,
          error: safeError,
          claimId,
        });

        logger.info(
          `[WhatsApp Status] Duplicate status receipt: message ${messageId} is already in status "${currentStatus}". Skipping redundant update.`
        );
        await webhookClaimManager.completeClaim(webhookEvent._id, claimId, { tenantId: webhookEvent.tenantId });
        return;
      }

      // Rule: General monotonic rank check (e.g. delivered -> sent is blocked)
      if (currentRank >= newRank) {
        logger.info(
          `[WhatsApp Status] Ignoring out-of-order status update for message ${messageId}: current "${currentStatus}" (rank ${currentRank}) >= incoming "${normalizedStatus}" (rank ${newRank}).`
        );
        await webhookClaimManager.completeClaim(webhookEvent._id, claimId, { tenantId: webhookEvent.tenantId });
        return;
      }

      // ----------------------------------------------------------------------
      // 5. APPLY STATUS UPDATE & EMIT SSE REALTIME EVENT
      // ----------------------------------------------------------------------
      const updateFields: Record<string, unknown> = {
        'provider.status': normalizedStatus,
        'provider.statusTimestamp': statusDate,
      };

      if (normalizedStatus === 'failed') {
        updateFields['provider.error'] = safeError;

        logger.warn('[WhatsApp Status] Message delivery failed', {
          messageId,
          status: 'failed',
          tenantId: String(message.tenantId),
          errorCode: safeError?.code,
          errorMessage: safeError?.message,
        });
      } else {
        logger.info('[WhatsApp Status]', {
          messageId,
          status: normalizedStatus,
          tenantId: String(message.tenantId),
        });
      }

      if (this.testHooks?.beforeStatusUpdate) {
        await this.testHooks.beforeStatusUpdate(claimId, messageId);
      }

      // Guard: Check active lease ownership before persisting status update to Message
      if (!(await webhookClaimManager.isClaimActive(webhookEvent._id, claimId))) {
        logger.warn(`⚠️ [WhatsApp Status] Stale worker detected: lease expired or claim lost for message ${messageId} before status write. Aborting.`);
        return;
      }

      const canTransact = await inboundLedgerService.supportsTransactions();
      let session: ClientSession | undefined;
      if (canTransact) {
        try {
          session = await mongoose.startSession();
          session.startTransaction();
        } catch (startErr: any) {
          logger.error(
            `❌ [WhatsApp Status] Transaction initialization failed (${startErr?.message}). Rejecting without fallback.`
          );
          inboundLedgerService.resetTopologyCache();
          if (session) {
            await session.endSession().catch(() => {});
            session = undefined;
          }
          throw new WebhookRetryableError(
            `Status transaction initialization failed: ${startErr?.message}`,
            500
          );
        }
      } else {
        if (process.env.NODE_ENV === 'production' || process.env.ENFORCE_TRANSACTIONS === 'true') {
          throw new Error('Production requires MongoDB replica set with multi-document transaction support.');
        }
        logger.warn(
          '⚠️ [WhatsApp Status] Standalone MongoDB topology: multi-document transactions unavailable. Relying on document-level atomic guards.'
        );
      }

      let updatedMessage: any = null;
      try {
        // Atomic Monotonic Status Progression Guard:
        // Ensure concurrent delayed or out-of-order status webhooks cannot move status backwards
        const statusFilter: Record<string, unknown> = {
          _id: message._id,
          tenantId: message.tenantId,
        };

        if (normalizedStatus === 'sent') {
          statusFilter['$or'] = [
            { 'provider.status': { $in: ['accepted', null, undefined] } },
            { 'provider.status': { $exists: false } },
          ];
        } else if (normalizedStatus === 'delivered') {
          statusFilter['provider.status'] = { $nin: ['delivered', 'read', 'failed'] };
        } else if (normalizedStatus === 'read') {
          statusFilter['provider.status'] = { $nin: ['read', 'failed'] };
        } else if (normalizedStatus === 'failed') {
          statusFilter['provider.status'] = { $nin: ['delivered', 'read'] };
        }

        updatedMessage = await Message.findOneAndUpdate(
          statusFilter,
          { $set: updateFields },
          { returnDocument: 'after', ...(session ? { session } : {}) }
        );

        if (!updatedMessage) {
          logger.info(
            `[WhatsApp Status] Message ${messageId} was already concurrently transitioned to a higher or equal status. Skipping write.`
          );
        }

        // ----------------------------------------------------------------------
        // 6. RECONCILE CAMPAIGN RECIPIENT & AGGREGATE COUNTERS
        // ----------------------------------------------------------------------
        await this.reconcileCampaignRecipientStatus({
          tenantId: message.tenantId,
          providerMessageId: messageId,
          normalizedStatus,
          statusDate,
          error: safeError,
          claimId,
          session,
        });

        // Fencing check: ensure lease was not lost during status processing
        if (!heartbeat.isActive() || !(await webhookClaimManager.isClaimActive(webhookEvent._id, claimId))) {
          logger.warn(`⚠️ [WhatsApp Status] Fencing: Stale worker lost claim before commit. Aborting.`);
          if (session && session.inTransaction()) {
            await session.abortTransaction();
          }
          return;
        }

        if (session && session.inTransaction()) {
          await session.commitTransaction();
        }
      } catch (txErr) {
        if (session && session.inTransaction()) {
          await session.abortTransaction().catch(() => {});
        }
        throw txErr;
      } finally {
        if (session) {
          await session.endSession().catch(() => {});
        }
      }

      // Emit tenant-scoped SSE event to Team Inbox clients (POST-COMMIT) only if status actually advanced
      if (updatedMessage) {
        inboxEventsService.emitToTenant(message.tenantId, 'message.status.updated', {
          messageId: message._id.toString(),
          whatsappMessageId: messageId,
          conversationId: message.conversationId ? message.conversationId.toString() : undefined,
          status: normalizedStatus.toUpperCase(),
          timestamp: statusDate.toISOString(),
          error: safeError,
        });
      }

      if (this.testHooks?.beforeClaimComplete) {
        await this.testHooks.beforeClaimComplete(claimId, messageId);
      }

      // ----------------------------------------------------------------------
      // 7. MARK WEBHOOK EVENT PROCESSED (FENCED WITH claimId)
      // ----------------------------------------------------------------------
      await webhookClaimManager.completeClaim(webhookEvent._id, claimId, { tenantId: message.tenantId });
    } catch (procErr: unknown) {
      const errMsg = procErr instanceof Error ? procErr.message : String(procErr);
      logger.error(`[WhatsApp Status] Error processing status update for ${messageId}:`, errMsg);

      if (webhookEvent?._id && claimId) {
        await webhookClaimManager.failClaim(webhookEvent._id, claimId, errMsg).catch((err) => {
          logger.error('[WhatsApp Status] Failed to update WebhookEvent error status:', err);
        });
      }
    } finally {
      heartbeat?.stop();
    }
  }

  /**
   * Idempotently reconciles CampaignRecipient status and Campaign aggregate counters
   * when a delivery receipt corresponds to a campaign message.
   * Guarantees atomic transition and recoverable counters across crashes.
   */
  private async reconcileCampaignRecipientStatus(params: {
    tenantId: Types.ObjectId;
    providerMessageId: string;
    normalizedStatus: string;
    statusDate: Date;
    error?: Record<string, unknown>;
    claimId?: string;
    session?: ClientSession;
  }): Promise<void> {
    const { tenantId, providerMessageId, normalizedStatus, statusDate, error, claimId, session } = params;

    let recipient = await CampaignRecipient.findOne(
      {
        tenantId,
        providerMessageId,
      },
      null,
      session ? { session } : {}
    );

    if (!recipient) {
      // Check if this message was generated for a campaign
      const msg = await Message.findOne(
        { tenantId, 'provider.messageId': providerMessageId },
        null,
        session ? { session } : {}
      );

      if (msg?.campaignId) {
        // Outbound worker may have dispatched the provider call but not yet persisted providerMessageId on CampaignRecipient
        recipient = await CampaignRecipient.findOne(
          { tenantId, campaignId: msg.campaignId, contactId: msg.contactId },
          null,
          session ? { session } : {}
        );
        if (recipient) {
          // Link providerMessageId onto recipient record within session
          const wasQueued = ['QUEUED', 'PENDING', 'ELIGIBLE'].includes(recipient.status);
          await CampaignRecipient.updateOne(
            { _id: recipient._id },
            {
              $set: {
                providerMessageId,
                status: 'SENT',
                sentAt: recipient.sentAt || statusDate,
                ...(wasQueued ? { 'countersIncremented.sent': true } : {}),
              },
            },
            session ? { session } : {}
          );
          if (wasQueued && !recipient.countersIncremented?.sent) {
            await Campaign.updateOne(
              { _id: recipient.campaignId, tenantId },
              { $inc: { 'counters.sent': 1, 'counters.queued': -1 } },
              session ? { session } : {}
            );
          }
          recipient.providerMessageId = providerMessageId;
          recipient.status = 'SENT';
          if (wasQueued) {
            if (!recipient.countersIncremented) {
              recipient.countersIncremented = { delivered: false, read: false, replied: false, sent: true };
            } else {
              recipient.countersIncremented.sent = true;
            }
          }
          logger.info(
            `🔗 [WhatsApp Status] Correlated early status webhook to CampaignRecipient ${recipient._id} (campaign: ${msg.campaignId})`
          );
        } else {
          // Campaign message whose recipient record is not yet created/updated; defer for retry
          logger.warn(
            `⏳ [WhatsApp Status] Campaign recipient linkage pending for message ${providerMessageId} (campaign: ${msg.campaignId}). Deferring status reconciliation.`
          );
          throw new WebhookRetryableError(
            `Campaign recipient linkage pending for message ${providerMessageId}`,
            429
          );
        }
      } else {
        // Non-campaign message (e.g. human agent inbox or transactional notification)
        return;
      }
    }

    if (normalizedStatus === 'delivered') {
      if (session) {
        // Transactional path (replica-set)
        const updated = await CampaignRecipient.findOneAndUpdate(
          {
            _id: recipient._id,
            $or: [
              { status: 'SENT' },
              { status: 'DELIVERED', 'countersIncremented.delivered': { $ne: true } },
            ],
          },
          {
            $set: {
              status: 'DELIVERED',
              deliveredAt: statusDate,
              'countersIncremented.delivered': true,
            },
          },
          { returnDocument: 'after', session }
        );

        if (updated) {
          if (this.testHooks?.afterRecipientUpdateBeforeCampaignUpdate) {
            await this.testHooks.afterRecipientUpdateBeforeCampaignUpdate(claimId || '', providerMessageId);
          }

          await Campaign.updateOne(
            { _id: recipient.campaignId, tenantId },
            { $inc: { 'counters.delivered': 1, deliveredCount: 1 } },
            { session }
          );

          if (this.testHooks?.afterCampaignUpdateBeforeRecipientRecoveryFlag) {
            await this.testHooks.afterCampaignUpdateBeforeRecipientRecoveryFlag(claimId || '', providerMessageId);
          }

          logger.info(
            `📊 [CampaignAnalytics] Recipient ${recipient._id} marked DELIVERED for campaign ${recipient.campaignId} (tx)`
          );
        } else if (recipient.status === 'REPLIED' && !recipient.countersIncremented?.delivered) {
          await CampaignRecipient.updateOne(
            { _id: recipient._id, status: 'REPLIED', 'countersIncremented.delivered': { $ne: true } },
            { $set: { deliveredAt: statusDate, 'countersIncremented.delivered': true } },
            { session }
          );
        }
      } else {
        // Standalone recoverable path
        if (recipient.status === 'SENT') {
          await CampaignRecipient.updateOne(
            { _id: recipient._id, status: 'SENT' },
            { $set: { status: 'DELIVERED', deliveredAt: statusDate } }
          );
        } else if (recipient.status === 'REPLIED' && !recipient.countersIncremented?.delivered) {
          await CampaignRecipient.updateOne(
            { _id: recipient._id, status: 'REPLIED' },
            { $set: { deliveredAt: statusDate, 'countersIncremented.delivered': true } }
          );
        }

        const needIncrement = !recipient.countersIncremented?.delivered;
        if (needIncrement) {
          if (this.testHooks?.afterRecipientUpdateBeforeCampaignUpdate) {
            await this.testHooks.afterRecipientUpdateBeforeCampaignUpdate(claimId || '', providerMessageId);
          }

          // Authoritative covered index scan for exact counts (reconstructable aggregate)
          const deliveredCount = await CampaignRecipient.countDocuments({
            tenantId,
            campaignId: recipient.campaignId,
            status: { $in: ['DELIVERED', 'READ', 'REPLIED'] },
          });

          await Campaign.updateOne(
            { _id: recipient.campaignId, tenantId },
            [
              {
                $set: {
                  'counters.delivered': {
                    $max: [{ $ifNull: ['$counters.delivered', 0] }, deliveredCount],
                  },
                  deliveredCount: {
                    $max: [{ $ifNull: ['$deliveredCount', 0] }, deliveredCount],
                  },
                },
              },
            ],
            { updatePipeline: true } as any
          );

          if (this.testHooks?.afterCampaignUpdateBeforeRecipientRecoveryFlag) {
            await this.testHooks.afterCampaignUpdateBeforeRecipientRecoveryFlag(claimId || '', providerMessageId);
          }

          await CampaignRecipient.updateOne(
            { _id: recipient._id },
            { $set: { 'countersIncremented.delivered': true } }
          );
          logger.info(
            `📊 [CampaignAnalytics] Recipient ${recipient._id} marked DELIVERED for campaign ${recipient.campaignId} (recovered, total: ${deliveredCount})`
          );
        }
      }
    } else if (normalizedStatus === 'read') {
      if (session) {
        if (recipient.status === 'SENT') {
          // Direct transition from SENT -> READ (delivered skipped)
          const updated = await CampaignRecipient.findOneAndUpdate(
            {
              _id: recipient._id,
              status: 'SENT',
            },
            {
              $set: {
                status: 'READ',
                readAt: statusDate,
                deliveredAt: statusDate,
                'countersIncremented.delivered': true,
                'countersIncremented.read': true,
              },
            },
            { returnDocument: 'after', session }
          );

          if (updated) {
            if (this.testHooks?.afterRecipientUpdateBeforeCampaignUpdate) {
              await this.testHooks.afterRecipientUpdateBeforeCampaignUpdate(claimId || '', providerMessageId);
            }
            await Campaign.updateOne(
              { _id: recipient.campaignId, tenantId },
              {
                $inc: {
                  'counters.delivered': 1,
                  deliveredCount: 1,
                  'counters.read': 1,
                  readCount: 1,
                },
              },
              { session }
            );

            if (this.testHooks?.afterCampaignUpdateBeforeRecipientRecoveryFlag) {
              await this.testHooks.afterCampaignUpdateBeforeRecipientRecoveryFlag(claimId || '', providerMessageId);
            }
          }
        } else if (
          recipient.status === 'DELIVERED' ||
          (recipient.status === 'READ' && !recipient.countersIncremented?.read)
        ) {
          const updated = await CampaignRecipient.findOneAndUpdate(
            {
              _id: recipient._id,
              $or: [
                { status: 'DELIVERED' },
                { status: 'READ', 'countersIncremented.read': { $ne: true } },
              ],
            },
            {
              $set: {
                status: 'READ',
                readAt: statusDate,
                'countersIncremented.read': true,
              },
            },
            { returnDocument: 'after', session }
          );

          if (updated) {
            if (this.testHooks?.afterRecipientUpdateBeforeCampaignUpdate) {
              await this.testHooks.afterRecipientUpdateBeforeCampaignUpdate(claimId || '', providerMessageId);
            }
            await Campaign.updateOne(
              { _id: recipient.campaignId, tenantId },
              { $inc: { 'counters.read': 1, readCount: 1 } },
              { session }
            );

            if (this.testHooks?.afterCampaignUpdateBeforeRecipientRecoveryFlag) {
              await this.testHooks.afterCampaignUpdateBeforeRecipientRecoveryFlag(claimId || '', providerMessageId);
            }
          }
        } else if (recipient.status === 'REPLIED' && !recipient.countersIncremented?.read) {
          const updatedReplied = await CampaignRecipient.findOneAndUpdate(
            {
              _id: recipient._id,
              status: 'REPLIED',
              'countersIncremented.read': { $ne: true },
            },
            {
              $set: {
                readAt: statusDate,
                'countersIncremented.read': true,
                ...(!recipient.countersIncremented?.delivered
                  ? { deliveredAt: statusDate, 'countersIncremented.delivered': true }
                  : {}),
              },
            },
            { returnDocument: 'after', session }
          );

          if (updatedReplied) {
            await Campaign.updateOne(
              { _id: recipient.campaignId, tenantId },
              { $inc: { 'counters.read': 1, readCount: 1 } },
              { session }
            );
          }
        }
      } else {
        // Standalone recoverable path
        if (recipient.status === 'SENT') {
          const needDelivered = !recipient.countersIncremented?.delivered;
          const needRead = !recipient.countersIncremented?.read;

          await CampaignRecipient.updateOne(
            { _id: recipient._id, status: 'SENT' },
            { $set: { status: 'READ', readAt: statusDate, deliveredAt: statusDate } }
          );

          if (needDelivered || needRead) {
            if (this.testHooks?.afterRecipientUpdateBeforeCampaignUpdate) {
              await this.testHooks.afterRecipientUpdateBeforeCampaignUpdate(claimId || '', providerMessageId);
            }

            const [deliveredCount, readCount] = await Promise.all([
              CampaignRecipient.countDocuments({
                tenantId,
                campaignId: recipient.campaignId,
                status: { $in: ['DELIVERED', 'READ', 'REPLIED'] },
              }),
              CampaignRecipient.countDocuments({
                tenantId,
                campaignId: recipient.campaignId,
                $or: [
                  { status: 'READ' },
                  { 'countersIncremented.read': true },
                  { readAt: { $ne: null } },
                ],
              }),
            ]);

            const setStage: Record<string, any> = {};
            if (needDelivered) {
              setStage['counters.delivered'] = {
                $max: [{ $ifNull: ['$counters.delivered', 0] }, deliveredCount],
              };
              setStage['deliveredCount'] = {
                $max: [{ $ifNull: ['$deliveredCount', 0] }, deliveredCount],
              };
            }
            if (needRead) {
              setStage['counters.read'] = {
                $max: [{ $ifNull: ['$counters.read', 0] }, readCount],
              };
              setStage['readCount'] = {
                $max: [{ $ifNull: ['$readCount', 0] }, readCount],
              };
            }

            await Campaign.updateOne(
              { _id: recipient.campaignId, tenantId },
              [{ $set: setStage }],
              { updatePipeline: true } as any
            );

            if (this.testHooks?.afterCampaignUpdateBeforeRecipientRecoveryFlag) {
              await this.testHooks.afterCampaignUpdateBeforeRecipientRecoveryFlag(claimId || '', providerMessageId);
            }

            await CampaignRecipient.updateOne(
              { _id: recipient._id },
              {
                $set: {
                  'countersIncremented.delivered': true,
                  'countersIncremented.read': true,
                },
              }
            );
          }
        } else if (
          recipient.status === 'DELIVERED' ||
          (recipient.status === 'READ' && !recipient.countersIncremented?.read)
        ) {
          const needRead = !recipient.countersIncremented?.read;
          if (recipient.status === 'DELIVERED') {
            await CampaignRecipient.updateOne(
              { _id: recipient._id, status: 'DELIVERED' },
              { $set: { status: 'READ', readAt: statusDate } }
            );
          }
          if (needRead) {
            if (this.testHooks?.afterRecipientUpdateBeforeCampaignUpdate) {
              await this.testHooks.afterRecipientUpdateBeforeCampaignUpdate(claimId || '', providerMessageId);
            }

            const readCount = await CampaignRecipient.countDocuments({
              tenantId,
              campaignId: recipient.campaignId,
              $or: [
                { status: 'READ' },
                { 'countersIncremented.read': true },
                { readAt: { $ne: null } },
              ],
            });

            await Campaign.updateOne(
              { _id: recipient.campaignId, tenantId },
              [
                {
                  $set: {
                    'counters.read': {
                      $max: [{ $ifNull: ['$counters.read', 0] }, readCount],
                    },
                    readCount: {
                      $max: [{ $ifNull: ['$readCount', 0] }, readCount],
                    },
                  },
                },
              ],
              { updatePipeline: true } as any
            );

            if (this.testHooks?.afterCampaignUpdateBeforeRecipientRecoveryFlag) {
              await this.testHooks.afterCampaignUpdateBeforeRecipientRecoveryFlag(claimId || '', providerMessageId);
            }

            await CampaignRecipient.updateOne(
              { _id: recipient._id },
              { $set: { 'countersIncremented.read': true } }
            );
          }
        } else if (recipient.status === 'REPLIED' && !recipient.countersIncremented?.read) {
          await CampaignRecipient.updateOne(
            { _id: recipient._id, status: 'REPLIED' },
            {
              $set: {
                readAt: statusDate,
                'countersIncremented.read': true,
                ...(!recipient.countersIncremented?.delivered
                  ? { deliveredAt: statusDate, 'countersIncremented.delivered': true }
                  : {}),
              },
            }
          );

          const readCount = await CampaignRecipient.countDocuments({
            tenantId,
            campaignId: recipient.campaignId,
            $or: [
              { status: 'READ' },
              { 'countersIncremented.read': true },
              { readAt: { $ne: null } },
            ],
          });

          await Campaign.updateOne(
            { _id: recipient.campaignId, tenantId },
            [
              {
                $set: {
                  'counters.read': {
                    $max: [{ $ifNull: ['$counters.read', 0] }, readCount],
                  },
                  readCount: {
                    $max: [{ $ifNull: ['$readCount', 0] }, readCount],
                  },
                },
              },
            ],
            { updatePipeline: true } as any
          );
        }
      }
    } else if (normalizedStatus === 'failed') {
      const failReason =
        (error?.message as string) ||
        (error?.title as string) ||
        'Delivery failed';
      const failCode = String(error?.code || 'DELIVERY_FAILED');

      if (session) {
        const updated = await CampaignRecipient.findOneAndUpdate(
          {
            _id: recipient._id,
            $or: [
              { status: 'SENT' },
              { status: 'FAILED', 'countersIncremented.failed': { $ne: true } },
            ],
          },
          {
            $set: {
              status: 'FAILED',
              failedAt: statusDate,
              reason: failReason,
              reasonCode: failCode,
              'countersIncremented.failed': true,
            },
          },
          { returnDocument: 'after', session }
        );

        if (updated) {
          if (this.testHooks?.afterRecipientUpdateBeforeCampaignUpdate) {
            await this.testHooks.afterRecipientUpdateBeforeCampaignUpdate(claimId || '', providerMessageId);
          }
          await Campaign.updateOne(
            { _id: recipient.campaignId, tenantId },
            { $inc: { 'counters.failed': 1, failedCount: 1 } },
            { session }
          );

          if (this.testHooks?.afterCampaignUpdateBeforeRecipientRecoveryFlag) {
            await this.testHooks.afterCampaignUpdateBeforeRecipientRecoveryFlag(claimId || '', providerMessageId);
          }
        }
      } else {
        // Standalone recoverable path
        const needFailed = !recipient.countersIncremented?.failed;
        if (recipient.status === 'SENT') {
          await CampaignRecipient.updateOne(
            { _id: recipient._id, status: 'SENT' },
            {
              $set: {
                status: 'FAILED',
                failedAt: statusDate,
                reason: failReason,
                reasonCode: failCode,
              },
            }
          );
        }
        if (needFailed) {
          if (this.testHooks?.afterRecipientUpdateBeforeCampaignUpdate) {
            await this.testHooks.afterRecipientUpdateBeforeCampaignUpdate(claimId || '', providerMessageId);
          }

          const failedCount = await CampaignRecipient.countDocuments({
            tenantId,
            campaignId: recipient.campaignId,
            status: 'FAILED',
          });

          await Campaign.updateOne(
            { _id: recipient.campaignId, tenantId },
            [
              {
                $set: {
                  'counters.failed': {
                    $max: [{ $ifNull: ['$counters.failed', 0] }, failedCount],
                  },
                  failedCount: {
                    $max: [{ $ifNull: ['$failedCount', 0] }, failedCount],
                  },
                },
              },
            ],
            { updatePipeline: true } as any
          );

          if (this.testHooks?.afterCampaignUpdateBeforeRecipientRecoveryFlag) {
            await this.testHooks.afterCampaignUpdateBeforeRecipientRecoveryFlag(claimId || '', providerMessageId);
          }

          await CampaignRecipient.updateOne(
            { _id: recipient._id },
            { $set: { 'countersIncremented.failed': true } }
          );
        }
      }
    }
  }
}

export const whatsappStatusProcessor = new WhatsAppStatusProcessor();
