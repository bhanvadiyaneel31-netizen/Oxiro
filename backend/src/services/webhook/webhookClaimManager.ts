import crypto from 'crypto';
import { Types } from 'mongoose';
import { WebhookEvent, IWebhookEvent, WebhookProvider } from '../../models/WebhookEvent';
import { inboundLedgerService } from './inboundLedger.service';
import { logger } from '../../utils/logger';

export type ClaimResult =
  | { status: 'CLAIMED'; claimId: string; event: IWebhookEvent }
  | { status: 'ALREADY_PROCESSED'; event: IWebhookEvent }
  | { status: 'IN_FLIGHT'; event: IWebhookEvent }
  | { status: 'RETRY_EXHAUSTED'; event: IWebhookEvent };

export interface AcquireClaimOptions {
  provider: WebhookProvider;
  providerEventId: string;
  eventType: string;
  payload: unknown;
  leaseDurationMs?: number;
  maxAttempts?: number;
}

/**
 * ============================================================================
 * WEBHOOK CLAIM MANAGER (DURABLE MULTI-INSTANCE IDEMPOTENCY STATE MACHINE)
 * ============================================================================
 * Enforces atomic, database-backed mutual exclusion and fencing for webhook
 * events across multiple concurrent processes or cluster replicas:
 *
 * State Transitions:
 * [PENDING] ──(acquireClaim)──> [PROCESSING (with lease & claimId)]
 * [PROCESSING] ──(completeClaim)──> [PROCESSED] (terminal)
 * [PROCESSING] ──(failClaim)──> [FAILED] (eligible for immediate retry)
 * [PROCESSING (lease expired)] ──(acquireClaim)──> [PROCESSING (new lease & new claimId)]
 *
 * Concurrency Guarantees:
 * 1. Single Ownership: Only one instance owns the lease at any given time.
 * 2. Fencing Token: Stale workers whose lease expired cannot overwrite state.
 * 3. Atomic Idempotency: Duplicate in-flight deliveries exit with zero side effects.
 * 4. Crash Recovery: Expired leases are safely reclaimed by incoming retries.
 * ============================================================================
 */
export class WebhookClaimManager {
  /**
   * Atomically acquires an exclusive processing claim for a webhook event.
   */
  public async acquireClaim(options: AcquireClaimOptions): Promise<ClaimResult> {
    const {
      provider,
      providerEventId,
      eventType,
      payload,
      leaseDurationMs = 30000,
      maxAttempts = 5,
    } = options;

    const now = new Date();
    const leaseExpiresAt = new Date(now.getTime() + leaseDurationMs);
    const claimId = crypto.randomUUID();

    // Step 1: Ensure event record exists in MongoDB.
    // Handles concurrent initial insertions safely via the unique index on { provider: 1, providerEventId: 1 }.
    try {
      await WebhookEvent.updateOne(
        { provider, providerEventId },
        {
          $setOnInsert: {
            provider,
            providerEventId,
            eventType,
            payload,
            status: 'PENDING',
            processed: false,
            attempts: 0,
            isTerminal: false,
          },
        },
        { upsert: true }
      );
    } catch (insertErr: any) {
      if (insertErr.code !== 11000) {
        logger.error(`[WebhookClaim] Unexpected error inserting WebhookEvent for ${providerEventId}:`, insertErr);
        throw insertErr;
      }
    }

    // Step 2: Atomically claim the event if PENDING, FAILED, or PROCESSING with an expired lease,
    // provided it has not reached terminal state or maximum retry attempts.
    const claimed = await WebhookEvent.findOneAndUpdate(
      {
        provider,
        providerEventId,
        isTerminal: { $ne: true },
        attempts: { $lt: maxAttempts },
        $or: [
          { status: 'PENDING' },
          { status: 'FAILED' },
          { status: 'PROCESSING', leaseExpiresAt: { $lt: now } },
          // Backward compatibility: documents without status or leaseExpiresAt where processed is false
          { status: { $exists: false }, processed: false },
          { status: 'PROCESSING', leaseExpiresAt: { $exists: false } },
        ],
      },
      {
        $set: {
          status: 'PROCESSING',
          claimId,
          leaseExpiresAt,
          error: undefined,
        },
        $inc: { attempts: 1 },
      },
      { returnDocument: 'after' }
    );

    if (claimed) {
      logger.info(`🔒 [WebhookClaim] Acquired exclusive lease for event ${providerEventId} (claimId: ${claimId}, attempt: ${claimed.attempts})`);
      return { status: 'CLAIMED', claimId, event: claimed };
    }

    // Step 3: Could not claim — inspect current state to determine if already completed, exhausted, or in-flight
    const existing = await WebhookEvent.findOne({ provider, providerEventId });
    if (!existing) {
      return { status: 'IN_FLIGHT', event: null as any };
    }

    if (existing.status === 'PROCESSED' || existing.processed) {
      logger.info(`🔁 [WebhookClaim] Event ${providerEventId} is already PROCESSED. Skipping duplicate.`);
      return { status: 'ALREADY_PROCESSED', event: existing };
    }

    if (existing.isTerminal || (existing.attempts && existing.attempts >= maxAttempts)) {
      logger.warn(`⛔ [WebhookClaim] Event ${providerEventId} reached terminal retry limit (${existing.attempts}/${maxAttempts}, isTerminal: ${existing.isTerminal}). Skipping.`);
      return { status: 'RETRY_EXHAUSTED', event: existing };
    }

    // Currently PROCESSING with an active lease held by another worker
    logger.info(`⏳ [WebhookClaim] Event ${providerEventId} is currently being processed by another worker (lease active until ${existing.leaseExpiresAt?.toISOString()}). Skipping duplicate.`);
    return { status: 'IN_FLIGHT', event: existing };
  }

  /**
   * Checks whether a worker's claim is currently active and valid.
   * A claim is active if the document status is 'PROCESSING', claimId matches,
   * and the lease has not expired.
   */
  public async isClaimActive(eventId: Types.ObjectId, claimId: string): Promise<boolean> {
    const now = new Date();
    const active = await WebhookEvent.findOne({
      _id: eventId,
      claimId,
      status: 'PROCESSING',
      leaseExpiresAt: { $gt: now },
    });
    return Boolean(active);
  }

  /**
   * Atomically marks the claimed event as PROCESSED.
   * FENCING GUARANTEE: Only the worker holding the exact claimId matching the active lease can complete it.
   */
  public async completeClaim(
    eventId: Types.ObjectId,
    claimId: string,
    updates?: { tenantId?: Types.ObjectId }
  ): Promise<boolean> {
    const res = await WebhookEvent.findOneAndUpdate(
      {
        _id: eventId,
        claimId,
        status: 'PROCESSING',
      },
      {
        $set: {
          status: 'PROCESSED',
          processed: true,
          processedAt: new Date(),
          leaseExpiresAt: undefined,
          error: undefined,
          isTerminal: true,
          ...(updates?.tenantId ? { tenantId: updates.tenantId } : {}),
        },
      },
      { returnDocument: 'after' }
    );

    if (!res) {
      logger.warn(`⚠️ [WebhookClaim] Fencing rejected: Worker ${claimId} lost lease for event ${eventId}. State not updated to PROCESSED.`);
      return false;
    }

    logger.info(`✅ [WebhookClaim] Successfully completed processing for event ${res.providerEventId} (claimId: ${claimId})`);
    return true;
  }

  /**
   * Records a processing failure and marks the event FAILED.
   * FENCING GUARANTEE: Only the current claim owner can update the status.
   */
  public async failClaim(
    eventId: Types.ObjectId,
    claimId: string,
    errorMessage: string,
    options?: { isTerminal?: boolean }
  ): Promise<boolean> {
    const isTerminal = options?.isTerminal ?? false;
    const res = await WebhookEvent.findOneAndUpdate(
      {
        _id: eventId,
        claimId,
        status: 'PROCESSING',
      },
      {
        $set: {
          status: 'FAILED',
          processed: false,
          error: errorMessage,
          leaseExpiresAt: undefined,
          isTerminal,
        },
      },
      { returnDocument: 'after' }
    );

    if (!res) {
      logger.warn(`⚠️ [WebhookClaim] Fencing rejected: Worker ${claimId} attempted to fail event ${eventId} but lease was lost.`);
      return false;
    }

    logger.warn(`❌ [WebhookClaim] Event ${res.providerEventId} marked FAILED (attempt: ${res.attempts}, terminal: ${isTerminal}): ${errorMessage}`);
    return true;
  }

  /**
   * Extends the lease of an actively processing claim (Heartbeat Renewal).
   * FENCING GUARANTEE: Can only renew if claimId matches, status is 'PROCESSING',
   * and the current lease has not expired.
   */
  public async renewLease(
    eventId: Types.ObjectId | string,
    claimId: string,
    extensionMs: number = 30000
  ): Promise<boolean> {
    const now = new Date();
    const newExpiresAt = new Date(now.getTime() + extensionMs);
    const updated = await WebhookEvent.findOneAndUpdate(
      {
        _id: eventId,
        claimId,
        status: 'PROCESSING',
        leaseExpiresAt: { $gt: now },
      },
      {
        $set: {
          leaseExpiresAt: newExpiresAt,
        },
      },
      { returnDocument: 'after' }
    );

    if (!updated) {
      logger.warn(
        `⚠️ [WebhookClaim] Failed to renew lease for event ${eventId}: claim lost or lease already expired.`
      );
      return false;
    }

    logger.debug(`🔄 [WebhookClaim] Renewed lease for event ${eventId} until ${newExpiresAt.toISOString()}`);
    return true;
  }

  /**
   * Voluntarily releases an in-progress claim back to PENDING (e.g. graceful shutdown).
   */
  public async releaseClaim(eventId: Types.ObjectId, claimId: string): Promise<boolean> {
    const res = await WebhookEvent.findOneAndUpdate(
      {
        _id: eventId,
        claimId,
        status: 'PROCESSING',
      },
      {
        $set: {
          status: 'PENDING',
          leaseExpiresAt: undefined,
          claimId: undefined,
        },
      },
      { returnDocument: 'after' }
    );

    return Boolean(res);
  }

  /**
   * Creates an active InFlightHeartbeat controller that periodically extends
   * the event lease (and optionally inbound ledger lease) during long-running processing.
   *
   * Guarantees:
   * 1. Safe in-flight extension: Atomically validates claimId and unexpired lease.
   * 2. Transaction conflict avoidance: pauseLedger / resumeLedger prevents write conflicts
   *    on InboundMessageLedger while an active MongoDB transaction is executing.
   * 3. Stale worker detection: Notifies onClaimLost and marks isActive() false if lease is lost.
   * 4. Reliable cleanup: stop() halts all timers on completion, error, or shutdown.
   */
  public createHeartbeat(
    eventId: Types.ObjectId | string,
    claimId: string,
    options?: InFlightHeartbeatOptions
  ): InFlightHeartbeat {
    const intervalMs = options?.intervalMs ?? 10000;
    const extensionMs = options?.extensionMs ?? 30000;
    const messageId = options?.messageId;
    let timer: NodeJS.Timeout | null = null;
    let isClaimActive = true;
    let ledgerRenewalPaused = false;

    const renew = async () => {
      if (!isClaimActive) return;
      try {
        const renewed = await this.renewLease(eventId, claimId, extensionMs);
        if (!renewed) {
          isClaimActive = false;
          if (options?.onClaimLost) {
            try {
              options.onClaimLost();
            } catch (cbErr) {
              logger.error('Error in onClaimLost callback:', cbErr);
            }
          }
          if (timer) {
            clearInterval(timer);
            timer = null;
          }
          return;
        }

        // Renew ledger claim outside of transaction write blocks if messageId is supplied
        if (messageId && !ledgerRenewalPaused) {
          await inboundLedgerService.renewLedgerClaim(messageId, claimId, extensionMs).catch((ledgerErr) => {
            logger.warn(`⚠️ [WebhookClaim] InboundLedger heartbeat renew error for ${messageId}: ${ledgerErr.message}`);
          });
        }
      } catch (err: any) {
        logger.warn(`⚠️ [WebhookClaim] Error during heartbeat lease renewal: ${err.message}`);
      }
    };

    return {
      start() {
        if (timer) return;
        timer = setInterval(renew, intervalMs);
        timer.unref();
      },
      stop() {
        if (timer) {
          clearInterval(timer);
          timer = null;
        }
      },
      isActive() {
        return isClaimActive;
      },
      pauseLedger() {
        ledgerRenewalPaused = true;
      },
      resumeLedger() {
        ledgerRenewalPaused = false;
      },
    };
  }
}

export interface InFlightHeartbeatOptions {
  intervalMs?: number;
  extensionMs?: number;
  messageId?: string;
  onClaimLost?: () => void;
}

export interface InFlightHeartbeat {
  start(): void;
  stop(): void;
  isActive(): boolean;
  pauseLedger(): void;
  resumeLedger(): void;
}

export const webhookClaimManager = new WebhookClaimManager();

