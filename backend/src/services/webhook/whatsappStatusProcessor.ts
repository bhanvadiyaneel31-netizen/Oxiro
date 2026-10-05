import { Message, WebhookEvent } from '../../models';
import { logger } from '../../utils/logger';
import { tenantResolverService } from './tenantResolver';
import { ParsedStatusEvent } from '../whatsappWebhook.service';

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
 * ============================================================================
 */
export class WhatsAppStatusProcessor {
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
    // 1. WEBHOOK EVENT & IDEMPOTENCY
    // ------------------------------------------------------------------------
    let webhookEvent = await WebhookEvent.findOne({
      provider: 'WHATSAPP',
      providerEventId: statusKey,
    });

    if (webhookEvent) {
      logger.info(`[Idempotency] Status event already exists in MongoDB: "${statusKey}". Skipping duplicate.`);
      return;
    }

    try {
      webhookEvent = await WebhookEvent.create({
        provider: 'WHATSAPP',
        eventType: `status:${normalizedStatus}`,
        providerEventId: statusKey,
        payload: rawPayload,
        processed: false,
      });
    } catch (createErr: unknown) {
      if (
        typeof createErr === 'object' &&
        createErr !== null &&
        'code' in createErr &&
        (createErr as { code: number }).code === 11000
      ) {
        logger.info(`[Idempotency] Duplicate status WebhookEvent detected during insert: ${statusKey}. Skipping.`);
        return;
      }
      logger.error(`[WhatsApp Status] Failed to record WebhookEvent for status ${statusKey}:`, createErr);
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

      const tenantId = tenantContext?.tenantId;
      if (tenantId) {
        webhookEvent.tenantId = tenantId;
        await webhookEvent.save();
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
          webhookEvent.tenantId = message.tenantId;
          await webhookEvent.save();
        }
      }

      // TEST 7: Unknown provider.messageId -> do not create a fake Message
      if (!message) {
        logger.warn(`[WhatsApp Status] Message with provider.messageId "${messageId}" not found. No Message updated.`);
        await WebhookEvent.findByIdAndUpdate(webhookEvent._id, {
          $set: {
            processed: true,
            processedAt: new Date(),
          },
        });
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

      // Rule: Once a message is 'read', older status events (like 'delivered' or 'sent') must NOT move it backwards
      if (currentStatus === 'read' && normalizedStatus !== 'read') {
        logger.info(
          `[WhatsApp Status] Ignoring status regression for message ${messageId}: current is "read", received "${normalizedStatus}". Status remains "read".`
        );
        await WebhookEvent.findByIdAndUpdate(webhookEvent._id, {
          $set: { processed: true, processedAt: new Date() },
        });
        return;
      }

      // Rule: Terminal failure state cannot be overridden by non-failed statuses
      if (currentStatus === 'failed' && normalizedStatus !== 'failed') {
        logger.info(
          `[WhatsApp Status] Ignoring status update for terminal failed message ${messageId}: received "${normalizedStatus}".`
        );
        await WebhookEvent.findByIdAndUpdate(webhookEvent._id, {
          $set: { processed: true, processedAt: new Date() },
        });
        return;
      }

      // Rule: General rank check (e.g. delivered -> sent is blocked)
      if (currentRank >= newRank && currentStatus !== normalizedStatus) {
        logger.info(
          `[WhatsApp Status] Ignoring out-of-order status update for message ${messageId}: current "${currentStatus}" (rank ${currentRank}) >= incoming "${normalizedStatus}" (rank ${newRank}).`
        );
        await WebhookEvent.findByIdAndUpdate(webhookEvent._id, {
          $set: { processed: true, processedAt: new Date() },
        });
        return;
      }

      // ----------------------------------------------------------------------
      // 5. APPLY STATUS UPDATE
      // ----------------------------------------------------------------------
      const updateFields: Record<string, unknown> = {
        'provider.status': normalizedStatus,
        'provider.statusTimestamp': statusDate,
      };

      if (normalizedStatus === 'failed') {
        const errorItem = Array.isArray(errors) && errors.length > 0 ? errors[0] : undefined;
        updateFields['provider.error'] = {
          code: errorItem?.code,
          title: errorItem?.title,
          message: errorItem?.message,
          details:
            errorItem?.error_data?.details ||
            (typeof (errorItem as any)?.details === 'string' ? (errorItem as any).details : undefined),
        };

        logger.warn('[WhatsApp Status] Message delivery failed', {
          messageId,
          status: 'failed',
          tenantId: String(message.tenantId),
          errorCode: errorItem?.code,
          errorMessage: errorItem?.message,
        });
      } else {
        logger.info('[WhatsApp Status]', {
          messageId,
          status: normalizedStatus,
          tenantId: String(message.tenantId),
        });
      }

      await Message.findByIdAndUpdate(
        message._id,
        { $set: updateFields },
        { returnDocument: 'after' }
      );

      // ----------------------------------------------------------------------
      // 6. MARK WEBHOOK EVENT PROCESSED
      // ----------------------------------------------------------------------
      await WebhookEvent.findByIdAndUpdate(webhookEvent._id, {
        $set: {
          processed: true,
          processedAt: new Date(),
        },
      });
    } catch (procErr: unknown) {
      const errMsg = procErr instanceof Error ? procErr.message : String(procErr);
      logger.error(`[WhatsApp Status] Error processing status update for ${messageId}:`, errMsg);

      if (webhookEvent?._id) {
        await WebhookEvent.findByIdAndUpdate(webhookEvent._id, {
          $set: {
            processed: false,
            error: errMsg,
          },
        }).catch((err) => {
          logger.error('[WhatsApp Status] Failed to update WebhookEvent error status:', err);
        });
      }
    }
  }
}

export const whatsappStatusProcessor = new WhatsAppStatusProcessor();
