import { Types } from 'mongoose';
import { WebhookEvent, IWebhookEvent } from '../../models/WebhookEvent';
import { InboundMessageLedger, IInboundMessageLedger } from '../../models/InboundMessageLedger';
import { whatsappWebhookProcessor } from './whatsappWebhookProcessor';
import { logger } from '../../utils/logger';

import { campaignReconciliationService } from '../campaign/campaignReconciliation.service';

export interface WebhookMetrics {
  pendingEvents: number;
  processingEvents: number;
  processedEvents: number;
  failedEvents: number;
  terminalDeadLetters: number;
  expiredLeases: number;
  inboundLedgerCompleted: number;
  inboundLedgerFailed: number;
  oldestPendingWebhookAgeMs: number | null;
  retryExhaustedCount: number;
  campaignReconciliationStats: {
    lastDurationMs: number | null;
    totalReconciled: number;
    totalFailures: number;
    lastReconciliationAt: Date | null;
  };
}

/**
 * ============================================================================
 * WEBHOOK RECONCILIATION & DEAD-LETTER RECOVERY SERVICE
 * ============================================================================
 * Provides authoritative operational tooling to:
 * 1. Inspect and alert on terminal dead-letter webhook events.
 * 2. Safely re-queue and retry failed events without repeating completed effects.
 * 3. Monitor claim leases, retry counts, and idempotency status.
 * ============================================================================
 */
export class WebhookReconciliationService {
  /**
   * Discovers terminal dead-letter webhook events that require operational reconciliation.
   */
  public async getDeadLetterEvents(options?: {
    tenantId?: Types.ObjectId | string;
    limit?: number;
    skip?: number;
  }): Promise<{ events: IWebhookEvent[]; total: number }> {
    const query: Record<string, unknown> = {
      status: 'FAILED',
      isTerminal: true,
    };

    if (options?.tenantId) {
      query.tenantId = new Types.ObjectId(String(options.tenantId));
    }

    const limit = options?.limit ?? 50;
    const skip = options?.skip ?? 0;

    const [events, total] = await Promise.all([
      WebhookEvent.find(query).sort({ updatedAt: -1 }).skip(skip).limit(limit).lean(),
      WebhookEvent.countDocuments(query),
    ]);

    return { events: events as IWebhookEvent[], total };
  }

  /**
   * Discovers failed inbound message ledger entries.
   */
  public async getFailedLedgerEntries(options?: {
    limit?: number;
  }): Promise<IInboundMessageLedger[]> {
    const limit = options?.limit ?? 50;
    return InboundMessageLedger.find({ status: 'FAILED' })
      .sort({ updatedAt: -1 })
      .limit(limit)
      .lean() as unknown as IInboundMessageLedger[];
  }

  /**
   * Safely retries a failed webhook event.
   * Resets status to 'PENDING', clears terminal flag and errors, and resets attempt counter.
   * Because InboundMessageLedger retains already committed stage flags (e.g. conversationUpdated,
   * messageCreated), re-executing this event will resume ONLY the uncommitted downstream effects
   * and will NEVER duplicate unread counts or SSE messages.
   */
  public async retryWebhookEvent(eventId: Types.ObjectId | string): Promise<IWebhookEvent | null> {
    const objectId = new Types.ObjectId(String(eventId));

    const updated = await WebhookEvent.findOneAndUpdate(
      { _id: objectId },
      {
        $set: {
          status: 'PENDING',
          isTerminal: false,
          attempts: 0,
          error: undefined,
          leaseExpiresAt: undefined,
          claimId: undefined,
        },
      },
      { returnDocument: 'after' }
    );

    if (updated) {
      // Also reset InboundMessageLedger status if it was FAILED (preserve discrete stage flags)
      await InboundMessageLedger.updateOne(
        { provider: updated.provider, providerMessageId: updated.providerEventId, status: 'FAILED' },
        {
          $set: {
            status: 'CLAIMED',
            error: undefined,
          },
        }
      );

      logger.info(`🔄 [Reconciliation] Safely re-queued webhook event ${updated.providerEventId} (${updated._id}) for retry.`);
    }

    return updated;
  }

  /**
   * Discovers and re-dispatches stranded PENDING events or events whose PROCESSING lease has expired.
   * Guarantees that even if a worker crashes and no incoming webhook triggers retry, orphaned events
   * are safely recovered and processed without data loss.
   */
  public async recoverStaleWebhookEvents(options?: {
    maxAgeMs?: number;
    limit?: number;
  }): Promise<{ recovered: number; errors: number }> {
    const maxAgeMs = options?.maxAgeMs ?? 30000;
    const limit = options?.limit ?? 50;
    const cutoff = new Date(Date.now() - maxAgeMs);
    const now = new Date();

    const staleEvents = await WebhookEvent.find({
      isTerminal: { $ne: true },
      $or: [
        { status: 'PENDING', createdAt: { $lt: cutoff } },
        { status: 'PROCESSING', leaseExpiresAt: { $lt: now } },
      ],
    })
      .sort({ createdAt: 1 })
      .limit(limit);

    let recovered = 0;
    let errors = 0;

    for (const event of staleEvents) {
      try {
        if (event.provider === 'WHATSAPP' && event.payload) {
          const payload: any = event.payload;
          await whatsappWebhookProcessor.processIncomingMessage({
            messageId: event.providerEventId,
            messagingProduct: 'whatsapp',
            senderWaId: payload.from || '',
            phoneNumberId: payload.metadata?.phone_number_id || '',
            displayPhoneNumber: payload.metadata?.display_phone_number || '',
            wabaId: '',
            timestamp: payload.timestamp || String(Math.floor(Date.now() / 1000)),
            messageType: payload.type || 'text',
            textBody: payload.text?.body,
            rawMessage: payload,
          });
          recovered++;
        }
      } catch (err: any) {
        if (err?.name !== 'WebhookRetryableError') {
          logger.error(`Error recovering stale webhook event ${event.providerEventId}:`, err);
          errors++;
        }
      }
    }

    return { recovered, errors };
  }

  private sweeperTimer: NodeJS.Timeout | null = null;
  private isSweeping = false;

  /**
   * Starts a periodic background sweeper to recover orphaned PENDING events and expired PROCESSING leases.
   */
  public startPeriodicSweeper(intervalMs: number = 30000): void {
    if (this.sweeperTimer) return;
    logger.info(`⏰ [WebhookReconciliation] Starting periodic recovery sweeper (interval: ${intervalMs}ms)`);
    this.sweeperTimer = setInterval(async () => {
      if (this.isSweeping) return;
      this.isSweeping = true;
      try {
        await this.recoverStaleWebhookEvents();
      } catch (err) {
        logger.error('Error during scheduled webhook recovery sweep:', err);
      } finally {
        this.isSweeping = false;
      }
    }, intervalMs);
    this.sweeperTimer.unref();
  }

  /**
   * Gracefully stops the periodic background sweeper.
   */
  public stopPeriodicSweeper(): void {
    if (this.sweeperTimer) {
      clearInterval(this.sweeperTimer);
      this.sweeperTimer = null;
      logger.info('🛑 [WebhookReconciliation] Periodic recovery sweeper stopped');
    }
  }

  private cachedMetrics: { metrics: WebhookMetrics; cachedAt: number } | null = null;
  private readonly metricsCacheTtlMs = 5000;

  /**
   * Aggregates real-time operational metrics across webhook events, idempotency ledgers, and campaign reconciliation.
   * Utilizes a lightweight 5-second TTL cache to prevent routine health checks from generating unnecessary database load.
   */
  public async getWebhookMetrics(options?: { forceRefresh?: boolean }): Promise<WebhookMetrics> {
    const nowMs = Date.now();
    if (!options?.forceRefresh && this.cachedMetrics && nowMs - this.cachedMetrics.cachedAt < this.metricsCacheTtlMs) {
      return this.cachedMetrics.metrics;
    }

    const now = new Date();

    const [
      pendingEvents,
      processingEvents,
      processedEvents,
      failedEvents,
      terminalDeadLetters,
      expiredLeases,
      inboundLedgerCompleted,
      inboundLedgerFailed,
      oldestPendingDoc,
      retryExhaustedCount,
    ] = await Promise.all([
      WebhookEvent.countDocuments({ status: 'PENDING' }),
      WebhookEvent.countDocuments({ status: 'PROCESSING' }),
      WebhookEvent.countDocuments({ status: 'PROCESSED' }),
      WebhookEvent.countDocuments({ status: 'FAILED' }),
      WebhookEvent.countDocuments({ status: 'FAILED', isTerminal: true }),
      WebhookEvent.countDocuments({ status: 'PROCESSING', leaseExpiresAt: { $lt: now } }),
      InboundMessageLedger.countDocuments({ status: 'COMPLETED' }),
      InboundMessageLedger.countDocuments({ status: 'FAILED' }),
      WebhookEvent.findOne({ status: 'PENDING' }).sort({ createdAt: 1 }).select('createdAt').lean(),
      WebhookEvent.countDocuments({ attempts: { $gte: 5 } }),
    ]);

    const oldestPendingWebhookAgeMs = (oldestPendingDoc as any)?.createdAt
      ? now.getTime() - new Date((oldestPendingDoc as any).createdAt).getTime()
      : null;

    const campaignStats = campaignReconciliationService.getReconciliationStats();

    const metrics: WebhookMetrics = {
      pendingEvents,
      processingEvents,
      processedEvents,
      failedEvents,
      terminalDeadLetters,
      expiredLeases,
      inboundLedgerCompleted,
      inboundLedgerFailed,
      oldestPendingWebhookAgeMs,
      retryExhaustedCount,
      campaignReconciliationStats: campaignStats,
    };

    this.cachedMetrics = { metrics, cachedAt: nowMs };
    return metrics;
  }
}

export const webhookReconciliationService = new WebhookReconciliationService();
