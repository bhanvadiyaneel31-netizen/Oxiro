import crypto from 'crypto';
import { Types } from 'mongoose';
import {
  OutboundIdempotencyLedger,
  IOutboundIdempotencyLedger,
} from '../../models/OutboundIdempotencyLedger';
import { Message } from '../../models/Message';
import { serializeMessage } from '../inbox/messageSerializer';
import { logger } from '../../utils/logger';

export interface AcquireOutboundClaimOptions {
  tenantId: Types.ObjectId;
  idempotencyKey: string;
  conversationId: Types.ObjectId;
  requestFingerprint: string;
  agentId?: Types.ObjectId;
  whatsappNumberId?: Types.ObjectId;
  leaseDurationMs?: number;
}

export type OutboundClaimResult =
  | {
      status: 'CLAIMED';
      claimId: string;
      ledger: IOutboundIdempotencyLedger;
      existingProviderMediaId?: string;
    }
  | {
      status: 'ALREADY_COMPLETED';
      response: Record<string, unknown>;
    }
  | {
      status: 'IN_PROGRESS';
      leaseExpiresAt: Date;
    }
  | {
      status: 'UNCERTAIN';
      error: string;
      dispatchAttemptedAt?: Date;
    }
  | {
      status: 'PAYLOAD_MISMATCH';
      existingFingerprint: string;
      providedFingerprint: string;
    };

export class OutboundIdempotencyService {
  /**
   * Computes a canonical SHA-256 fingerprint of the semantic outbound request.
   * Bound to tenant, conversation, message type, content digest, filename, and caption.
   * Prevents re-using idempotency keys across different payloads or conversations.
   */
  public computeRequestFingerprint(params: {
    tenantId: string | Types.ObjectId;
    conversationId: string | Types.ObjectId;
    type: string;
    contentDigest?: string; // SHA-256 digest of media content
    text?: string;
    filename?: string;
    caption?: string;
    templateName?: string;
    language?: string;
    parameters?: string[];
    headerImage?: string | Record<string, any>;
    headerVideo?: string | Record<string, any>;
    headerDocument?: string | Record<string, any>;
    carouselCards?: any[] | string;
    limitedTimeOffer?: any;
    couponCode?: string;
    buttons?: any[] | string;
    replyToMessageId?: string | Types.ObjectId;
  }): string {
    const canonical = {
      tenantId: String(params.tenantId),
      conversationId: String(params.conversationId),
      type: (params.type || 'TEXT').toUpperCase().trim(),
      text: (params.text || '').trim(),
      contentDigest: (params.contentDigest || '').toLowerCase().trim(),
      filename: (params.filename || '').toLowerCase().trim(),
      caption: (params.caption || '').trim(),
      templateName: (params.templateName || '').trim(),
      language: (params.language || '').trim(),
      parameters: Array.isArray(params.parameters) ? params.parameters : [],
      headerImage: params.headerImage
        ? typeof params.headerImage === 'string'
          ? params.headerImage
          : JSON.stringify(params.headerImage)
        : '',
      headerVideo: params.headerVideo
        ? typeof params.headerVideo === 'string'
          ? params.headerVideo
          : JSON.stringify(params.headerVideo)
        : '',
      headerDocument: params.headerDocument
        ? typeof params.headerDocument === 'string'
          ? params.headerDocument
          : JSON.stringify(params.headerDocument)
        : '',
      carouselCards: params.carouselCards
        ? typeof params.carouselCards === 'string'
          ? params.carouselCards
          : JSON.stringify(params.carouselCards)
        : '',
      limitedTimeOffer: params.limitedTimeOffer
        ? typeof params.limitedTimeOffer === 'string'
          ? params.limitedTimeOffer
          : JSON.stringify(params.limitedTimeOffer)
        : '',
      couponCode: (params.couponCode || '').trim(),
      buttons: params.buttons
        ? typeof params.buttons === 'string'
          ? params.buttons
          : JSON.stringify(params.buttons)
        : '',
      replyToMessageId: params.replyToMessageId ? String(params.replyToMessageId) : '',
    };

    return crypto.createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
  }

  /**
   * Atomically acquires an exclusive claim for an outbound media dispatch.
   * Guarantees that:
   * 1. Replays with the identical payload/key return the cached result.
   * 2. Replays with a different payload/key are rejected as a conflict.
   * 3. Concurrent requests are fenced without double-dispatch.
   * 4. Ambiguous post-dispatch outcomes (UNCERTAIN) are safely reconciled or blocked from automatic resend.
   */
  public async acquireClaim(
    options: AcquireOutboundClaimOptions
  ): Promise<OutboundClaimResult> {
    const {
      tenantId,
      idempotencyKey,
      conversationId,
      requestFingerprint,
      agentId,
      leaseDurationMs = 60000, // 60-second lease
    } = options;

    const now = new Date();
    const leaseExpiresAt = new Date(now.getTime() + leaseDurationMs);
    const claimId = crypto.randomUUID();

    // Step 1: Check existing ledger entry first to detect payload mismatches or reconciliation
    const existing = await OutboundIdempotencyLedger.findOne({
      tenantId,
      idempotencyKey,
    });

    if (existing) {
      // Intent Binding Check: Reject reuse of key with different payload or conversation
      if (existing.requestFingerprint && existing.requestFingerprint !== requestFingerprint) {
        logger.warn(
          `[OutboundIdempotency] Rejecting idempotency key ${idempotencyKey} with payload mismatch.`,
          {
            tenantId: String(tenantId),
            existingFingerprint: existing.requestFingerprint,
            providedFingerprint: requestFingerprint,
          }
        );
        return {
          status: 'PAYLOAD_MISMATCH',
          existingFingerprint: existing.requestFingerprint,
          providedFingerprint: requestFingerprint,
        };
      }

      // Check COMPLETED
      if (existing.status === 'COMPLETED' && existing.responsePayload) {
        logger.info(
          `🔁 [OutboundIdempotency] Request for key ${idempotencyKey} already COMPLETED. Returning cached result.`
        );
        return {
          status: 'ALREADY_COMPLETED',
          response: existing.responsePayload,
        };
      }

      // Check UNCERTAIN: Try authoritative reconciliation before blocking
      if (existing.status === 'UNCERTAIN') {
        const reconciled = await this.tryReconciliation(tenantId, idempotencyKey, existing);
        if (reconciled) {
          return {
            status: 'ALREADY_COMPLETED',
            response: reconciled,
          };
        }

        return {
          status: 'UNCERTAIN',
          error:
            existing.error ||
            'Outbound dispatch outcome is uncertain. Automatic resend is blocked to prevent duplicate sends.',
          dispatchAttemptedAt: existing.dispatchAttemptedAt,
        };
      }

      // Check DISPATCHING: Meta dispatch was initiated
      if (existing.status === 'DISPATCHING') {
        if (existing.leaseExpiresAt > now) {
          // Still actively in progress with a valid lease
          return {
            status: 'IN_PROGRESS',
            leaseExpiresAt: existing.leaseExpiresAt,
          };
        }

        // Lease expired during DISPATCHING: Process may have died after dispatching to Meta!
        // DO NOT automatically resend! Transition to UNCERTAIN and attempt reconciliation.
        logger.warn(
          `⚠️ [OutboundIdempotency] Lease expired while DISPATCHING for key ${idempotencyKey}. Transitioning to UNCERTAIN.`
        );

        await OutboundIdempotencyLedger.updateOne(
          { tenantId, idempotencyKey, status: 'DISPATCHING', leaseExpiresAt: { $lte: now } },
          {
            $set: {
              status: 'UNCERTAIN',
              error: 'Process lease expired during outbound provider dispatch',
            },
          }
        );

        const reconciled = await this.tryReconciliation(tenantId, idempotencyKey, existing);
        if (reconciled) {
          return {
            status: 'ALREADY_COMPLETED',
            response: reconciled,
          };
        }

        return {
          status: 'UNCERTAIN',
          error:
            'A previous dispatch attempt timed out with an ambiguous outcome. Automatic resend is blocked to prevent duplicate WhatsApp messages.',
          dispatchAttemptedAt: existing.dispatchAttemptedAt,
        };
      }

      // Check PROCESSING: Pre-dispatch phase
      if (existing.status === 'PROCESSING') {
        if (existing.leaseExpiresAt > now) {
          return {
            status: 'IN_PROGRESS',
            leaseExpiresAt: existing.leaseExpiresAt,
          };
        }
        // If lease expired during pre-dispatch PROCESSING, dispatch was never attempted.
        // It is safe to claim and retry below.
      }
    }

    // Step 2: Ensure record exists with atomic upsert
    try {
      await OutboundIdempotencyLedger.updateOne(
        { tenantId, idempotencyKey },
        {
          $setOnInsert: {
            tenantId,
            idempotencyKey,
            requestFingerprint,
            conversationId,
            agentId,
            whatsappNumberId: options.whatsappNumberId,
            status: 'PROCESSING',
            claimId,
            leaseExpiresAt,
          },
        },
        { upsert: true }
      );
    } catch (insertErr: any) {
      if (insertErr.code !== 11000) {
        logger.error(
          `[OutboundIdempotency] Unexpected error inserting ledger for ${idempotencyKey}:`,
          insertErr
        );
        throw insertErr;
      }
    }

    // Step 3: Atomically acquire exclusive claim with fencing token
    const claimed = await OutboundIdempotencyLedger.findOneAndUpdate(
      {
        tenantId,
        idempotencyKey,
        requestFingerprint,
        $or: [
          // Newly inserted with our claimId
          { status: 'PROCESSING', claimId },
          // Prior confirmed pre-dispatch failure (safe to retry)
          { status: 'FAILED' },
          // Prior pre-dispatch processing attempt whose lease has expired
          { status: 'PROCESSING', leaseExpiresAt: { $lt: now } },
        ],
      },
      {
        $set: {
          status: 'PROCESSING',
          claimId,
          leaseExpiresAt,
          conversationId,
          agentId,
          error: undefined,
        },
      },
      { returnDocument: 'after' }
    );

    if (claimed && claimed.claimId === claimId) {
      logger.info(
        `🔒 [OutboundIdempotency] Acquired exclusive claim for key: ${idempotencyKey} (claimId: ${claimId})`
      );
      return {
        status: 'CLAIMED',
        claimId,
        ledger: claimed,
        existingProviderMediaId: claimed.providerMediaId,
      };
    }

    // Step 4: Could not acquire claim — check if another process just completed or is in progress
    const freshRecord = await OutboundIdempotencyLedger.findOne({
      tenantId,
      idempotencyKey,
    });

    if (freshRecord?.status === 'COMPLETED' && freshRecord.responsePayload) {
      return {
        status: 'ALREADY_COMPLETED',
        response: freshRecord.responsePayload,
      };
    }

    if (freshRecord?.status === 'UNCERTAIN') {
      return {
        status: 'UNCERTAIN',
        error: freshRecord.error || 'Ambiguous dispatch outcome in progress',
        dispatchAttemptedAt: freshRecord.dispatchAttemptedAt,
      };
    }

    return {
      status: 'IN_PROGRESS',
      leaseExpiresAt: freshRecord?.leaseExpiresAt || leaseExpiresAt,
    };
  }

  /**
   * Attempts authoritative reconciliation of an uncertain ledger claim by inspecting
   * the primary database for an existing Message document created with this idempotency key.
   */
  private async tryReconciliation(
    tenantId: Types.ObjectId,
    idempotencyKey: string,
    ledger: IOutboundIdempotencyLedger
  ): Promise<Record<string, unknown> | null> {
    try {
      const persistedMessage = await Message.findOne({
        tenantId,
        idempotencyKey,
      });

      if (persistedMessage) {
        logger.info(
          `✅ [OutboundIdempotency] Reconciled uncertain dispatch: Message ${persistedMessage._id} found in primary store.`
        );

        const serialized = serializeMessage(persistedMessage);
        const responsePayload = {
          success: true,
          messageId: persistedMessage.provider?.messageId || '',
          status: persistedMessage.provider?.status || 'accepted',
          internalMessageId: persistedMessage._id,
          conversationId: persistedMessage.conversationId,
          contactId: persistedMessage.contactId,
          message: serialized,
        };

        // Atomically complete ledger with reconciled result
        await OutboundIdempotencyLedger.updateOne(
          { tenantId, idempotencyKey },
          {
            $set: {
              status: 'COMPLETED',
              messageId: persistedMessage.provider?.messageId,
              internalMessageId: persistedMessage._id,
              responsePayload,
              reconciledAt: new Date(),
              reconciliationSource: 'INTERNAL_MESSAGE_FOUND',
              leaseExpiresAt: new Date(Date.now() + 86400000 * 7),
            },
          }
        );

        return responsePayload;
      }
    } catch (reconcileErr) {
      logger.warn(
        `[OutboundIdempotency] Error during reconciliation check for ${idempotencyKey}:`,
        reconcileErr
      );
    }

    return null;
  }

  /**
   * Records provider media ID after successful Meta upload.
   * Fenced by claimId so an expired owner cannot overwrite a newer claim.
   */
  public async recordMediaUploaded(options: {
    tenantId: Types.ObjectId;
    idempotencyKey: string;
    claimId: string;
    providerMediaId: string;
    whatsappNumberId?: Types.ObjectId;
    mediaUploadedAt?: Date;
    uploadProvenance?: string;
  }): Promise<void> {
    const updateSet: Record<string, unknown> = {
      providerMediaId: options.providerMediaId,
      mediaUploadedAt: options.mediaUploadedAt || new Date(),
      uploadProvenance: options.uploadProvenance || 'OXIRIO_OUTBOUND_UPLOAD',
    };
    if (options.whatsappNumberId) {
      updateSet.whatsappNumberId = options.whatsappNumberId;
    }

    await OutboundIdempotencyLedger.updateOne(
      {
        tenantId: options.tenantId,
        idempotencyKey: options.idempotencyKey,
        claimId: options.claimId,
      },
      {
        $set: updateSet,
      }
    );
  }

  /**
   * Transitions the claim from PROCESSING to DISPATCHING immediately before
   * invoking Meta's outbound message dispatch endpoint.
   * Fenced by claimId.
   */
  public async markDispatching(options: {
    tenantId: Types.ObjectId;
    idempotencyKey: string;
    claimId: string;
  }): Promise<boolean> {
    const res = await OutboundIdempotencyLedger.updateOne(
      {
        tenantId: options.tenantId,
        idempotencyKey: options.idempotencyKey,
        claimId: options.claimId,
        status: 'PROCESSING',
      },
      {
        $set: {
          status: 'DISPATCHING',
          dispatchAttemptedAt: new Date(),
        },
      }
    );

    return res.modifiedCount > 0;
  }

  /**
   * Transitions the claim to UNCERTAIN when a network timeout, process crash,
   * or ambiguous 5xx provider error occurs after dispatching to Meta was initiated.
   * Prevents automatic resending until authoritative reconciliation confirms or clears the outcome.
   */
  public async markUncertain(options: {
    tenantId: Types.ObjectId;
    idempotencyKey: string;
    claimId: string;
    error: string;
  }): Promise<void> {
    await OutboundIdempotencyLedger.updateOne(
      {
        tenantId: options.tenantId,
        idempotencyKey: options.idempotencyKey,
        claimId: options.claimId,
        status: { $in: ['PROCESSING', 'DISPATCHING'] },
      },
      {
        $set: {
          status: 'UNCERTAIN',
          error: options.error,
        },
      }
    );
  }

  /**
   * Marks the idempotency claim as COMPLETED with the persisted response payload.
   * Fenced by claimId so an expired owner cannot overwrite a newer claim.
   */
  public async completeClaim(options: {
    tenantId: Types.ObjectId;
    idempotencyKey: string;
    claimId: string;
    messageId?: string;
    internalMessageId?: Types.ObjectId;
    responsePayload: Record<string, unknown>;
  }): Promise<void> {
    await OutboundIdempotencyLedger.updateOne(
      {
        tenantId: options.tenantId,
        idempotencyKey: options.idempotencyKey,
        claimId: options.claimId,
      },
      {
        $set: {
          status: 'COMPLETED',
          messageId: options.messageId,
          internalMessageId: options.internalMessageId,
          responsePayload: options.responsePayload,
          leaseExpiresAt: new Date(Date.now() + 86400000 * 7), // 7-day retention
        },
      }
    );
  }

  /**
   * Marks the claim as FAILED for confirmed pre-dispatch errors so subsequent retries are allowed.
   * If the claim was already marked DISPATCHING, it is safely transitioned to UNCERTAIN instead.
   */
  public async failClaim(options: {
    tenantId: Types.ObjectId;
    idempotencyKey: string;
    claimId: string;
    error: string;
  }): Promise<void> {
    const res = await OutboundIdempotencyLedger.updateOne(
      {
        tenantId: options.tenantId,
        idempotencyKey: options.idempotencyKey,
        claimId: options.claimId,
        status: 'PROCESSING',
      },
      {
        $set: {
          status: 'FAILED',
          error: options.error,
          leaseExpiresAt: new Date(),
        },
      }
    );

    if (res.matchedCount === 0) {
      // If status was already DISPATCHING, fail safely into UNCERTAIN
      await OutboundIdempotencyLedger.updateOne(
        {
          tenantId: options.tenantId,
          idempotencyKey: options.idempotencyKey,
          claimId: options.claimId,
          status: 'DISPATCHING',
        },
        {
          $set: {
            status: 'UNCERTAIN',
            error: options.error,
          },
        }
      );
    }
  }

  /**
   * Releases an unneeded claim (e.g. if early validation rejected the request before provider contact).
   */
  public async releaseClaim(options: {
    tenantId: Types.ObjectId;
    idempotencyKey: string;
    claimId: string;
  }): Promise<void> {
    await OutboundIdempotencyLedger.deleteOne({
      tenantId: options.tenantId,
      idempotencyKey: options.idempotencyKey,
      claimId: options.claimId,
    });
  }
}

export const outboundIdempotencyService = new OutboundIdempotencyService();
export default outboundIdempotencyService;
