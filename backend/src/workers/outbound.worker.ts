import { Worker, Job, UnrecoverableError } from 'bullmq';
import { getBullMQRedisConfig } from '../config/redis';
import {
  OUTBOUND_QUEUE_NAME,
  OutboundJobPayload,
} from '../queues/outbound.queue';
import {
  whatsappOutboundService,
  SendTextMessageResponse,
} from '../services/outbound/whatsappOutbound.service';
import { OutboundEligibilityError } from '../services/outbound/outboundEligibility.service';
import { WhatsAppCloudApiError } from '../services/whatsapp/whatsappCloudApi.service';
import { Campaign, CampaignRecipient, Contact, WhatsAppNumber } from '../models';
import { whatsappAccountHealthService } from '../services/security/whatsappAccountHealth.service';
import { logger } from '../utils/logger';

let outboundWorker: Worker<OutboundJobPayload, SendTextMessageResponse> | null = null;

/**
 * Custom RateLimitAwareError for retryable rate limiting with explicit delay.
 */
export class RateLimitThrottledError extends Error {
  public retryAfterSec: number;

  constructor(message: string, retryAfterSec: number = 2) {
    super(message);
    this.name = 'RateLimitThrottledError';
    this.retryAfterSec = retryAfterSec;
  }
}

/**
 * Processes a single outbound job received from BullMQ.
 * Strictly invokes the centralized WhatsAppOutboundService.
 */
export async function processOutboundJob(
  job: Job<OutboundJobPayload, SendTextMessageResponse>
): Promise<SendTextMessageResponse> {
  const data = job.data;

  // 1. Structural validation
  if (!data || !data.tenantId || !data.whatsappNumberId || !data.to || !data.type) {
    throw new UnrecoverableError('Malformed outbound job: missing required fields (tenantId, whatsappNumberId, to, type)');
  }

  logger.info(`⚙️ [OutboundWorker] Processing job ${job.id}`, {
    tenantId: data.tenantId,
    whatsappNumberId: data.whatsappNumberId,
    type: data.type,
    attempt: job.attemptsMade + 1,
  });

  try {
    // 1b. Campaign-State Recheck (Step 11 & Step 13 requirement)
    // If the outbound job originated from a Campaign, re-verify its status in MongoDB.
    // Jobs in BullMQ must NOT be dispatched if the Campaign was PAUSED or CANCELLED!
    if (data.attemptContext?.campaignId) {
      const campaign = await Campaign.findOne({
        _id: data.attemptContext.campaignId,
        tenantId: data.tenantId,
      });

      if (!campaign) {
        logger.warn(`🚫 [OutboundWorker] Campaign ${data.attemptContext.campaignId} not found. Aborting job.`);
        throw new UnrecoverableError(`Campaign ${data.attemptContext.campaignId} not found`);
      }

      if (campaign.status === 'CANCELLED') {
        logger.warn(`🚫 [OutboundWorker] Campaign ${campaign._id} is CANCELLED. Discarding job for contact ${data.contactId}.`);
        if (data.contactId) {
          await CampaignRecipient.updateOne(
            { tenantId: data.tenantId, campaignId: campaign._id, contactId: data.contactId },
            {
              $set: {
                status: 'CANCELLED',
                cancelledAt: new Date(),
                reason: 'Campaign was cancelled before message was sent',
                reasonCode: 'CAMPAIGN_CANCELLED',
              },
            }
          );
          await Campaign.updateOne(
            { _id: campaign._id, tenantId: data.tenantId },
            { $inc: { 'counters.cancelled': 1, 'counters.queued': -1 } }
          );
        }
        throw new UnrecoverableError('Campaign is CANCELLED. Outbound job discarded.');
      }

      if (campaign.status === 'PAUSED') {
        logger.warn(`⏸️ [OutboundWorker] Campaign ${campaign._id} is PAUSED. Holding job for contact ${data.contactId}.`);
        throw new RateLimitThrottledError('Campaign is currently PAUSED. Holding message until resumed.', 5);
      }
    }

    // Re-verify contact marketing consent & opt-out at send time for all jobs
    if (data.contactId) {
      const contact = await Contact.findOne({
        _id: data.contactId,
        tenantId: data.tenantId,
      });

      if (contact) {
        if (contact.optedOut) {
          logger.warn(`🚫 [OutboundWorker] Contact ${contact._id} opted out before dispatch. Marking unrecoverable.`);
          if (data.attemptContext?.campaignId) {
            await CampaignRecipient.updateOne(
              { tenantId: data.tenantId, campaignId: data.attemptContext.campaignId, contactId: data.contactId },
              {
                $set: {
                  status: 'EXCLUDED',
                  failedAt: new Date(),
                  reason: 'Contact opted out prior to send',
                  reasonCode: 'OPTED_OUT',
                },
              }
            );
          }
          throw new UnrecoverableError('Compliance policy violation: Contact is opted out');
        }

        if ((data.category || '').toUpperCase() === 'MARKETING' && !contact.marketingConsent) {
          logger.warn(`🚫 [OutboundWorker] Contact ${contact._id} lacks marketing consent at send-time. Marking unrecoverable.`);
          if (data.attemptContext?.campaignId) {
            await CampaignRecipient.updateOne(
              { tenantId: data.tenantId, campaignId: data.attemptContext.campaignId, contactId: data.contactId },
              {
                $set: {
                  status: 'EXCLUDED',
                  failedAt: new Date(),
                  reason: 'Contact lacks required marketing consent',
                  reasonCode: 'MISSING_CONSENT',
                },
              }
            );
          }
          throw new UnrecoverableError('Compliance policy violation: Contact lacks required marketing consent');
        }
      }
    }

    let result: SendTextMessageResponse;

    switch (data.type) {
      case 'TEXT': {
        result = await whatsappOutboundService.sendTextMessage({
          tenantId: data.tenantId,
          whatsappNumberId: data.whatsappNumberId,
          to: data.to,
          message: data.payload.text || '',
          idempotencyKey: data.idempotencyKey,
          category: data.category,
          rateLimitOptions: data.rateLimitOptions,
          source: data.attemptContext?.source,
          agentId: data.attemptContext?.agentId,
        });
        break;
      }

      case 'IMAGE':
      case 'VIDEO':
      case 'AUDIO':
      case 'DOCUMENT': {
        result = await whatsappOutboundService.sendMediaMessage(data.type, {
          tenantId: data.tenantId,
          whatsappNumberId: data.whatsappNumberId,
          to: data.to,
          mediaUrl: data.payload.mediaUrl,
          mediaId: data.payload.mediaId,
          caption: data.payload.caption,
          filename: data.payload.filename,
          idempotencyKey: data.idempotencyKey,
          category: data.category,
          rateLimitOptions: data.rateLimitOptions,
          source: data.attemptContext?.source,
          agentId: data.attemptContext?.agentId,
        });
        break;
      }

      case 'TEMPLATE': {
        result = await whatsappOutboundService.sendTemplateMessage({
          tenantId: data.tenantId,
          whatsappNumberId: data.whatsappNumberId,
          to: data.to,
          templateId: data.payload.templateId,
          templateName: data.payload.templateName,
          language: data.payload.language,
          parameters: data.payload.parameters,
          idempotencyKey: data.idempotencyKey,
          category: data.category,
          rateLimitOptions: data.rateLimitOptions,
          source: data.attemptContext?.source,
          agentId: data.attemptContext?.agentId,
          campaignId: data.attemptContext?.campaignId,
        });
        break;
      }

      default:
        throw new UnrecoverableError(`Unsupported message type: ${(data as any).type}`);
    }

    // Update Campaign Recipient and Counters on success
    if (data.attemptContext?.campaignId && data.contactId) {
      await CampaignRecipient.updateOne(
        { tenantId: data.tenantId, campaignId: data.attemptContext.campaignId, contactId: data.contactId },
        {
          $set: {
            status: 'SENT',
            sentAt: new Date(),
            providerMessageId: (result as any).providerMessageId || result.messageId,
          },
        }
      );
      await Campaign.updateOne(
        { _id: data.attemptContext.campaignId, tenantId: data.tenantId },
        { $inc: { 'counters.sent': 1, 'counters.queued': -1 } }
      );
    }

    return result;
  } catch (error: any) {
    // Helper to update CampaignRecipient and Campaign counters on unrecoverable failure
    const updateCampaignFailure = async (err: any) => {
      if (data.attemptContext?.campaignId && data.contactId) {
        const isCancelled = err.message?.includes('CANCELLED');
        const isPaused = err instanceof RateLimitThrottledError || err.message?.includes('PAUSED');
        if (!isPaused) {
          try {
            await CampaignRecipient.updateOne(
              { tenantId: data.tenantId, campaignId: data.attemptContext.campaignId, contactId: data.contactId },
              {
                $set: {
                  status: isCancelled ? 'CANCELLED' : 'FAILED',
                  failedAt: new Date(),
                  reason: err.message,
                  reasonCode: err.rule || (isCancelled ? 'CAMPAIGN_CANCELLED' : 'DISPATCH_FAILED'),
                },
              }
            );
            await Campaign.updateOne(
              { _id: data.attemptContext.campaignId, tenantId: data.tenantId },
              { $inc: { [isCancelled ? 'counters.cancelled' : 'counters.failed']: 1, 'counters.queued': -1 } }
            );
          } catch (e: any) {
            logger.error(`❌ [OutboundWorker] Failed to update campaign recipient status: ${e.message}`);
          }
        }
      }
    };

    // 2. Classify error: RETRYABLE vs NON-RETRYABLE

    if (error instanceof OutboundEligibilityError) {
      // Compliance rejections are PERMANENT (non-retryable)
      const nonRetryableRules = [
        'CONTACT_OPTED_OUT',
        'CONVERSATION_WINDOW_EXPIRED',
        'CONVERSATION_WINDOW_NOT_AVAILABLE',
        'TEMPLATE_REQUIRED',
        'TEMPLATE_NOT_APPROVED',
        'FREQUENCY_CAP_EXCEEDED', // Marketing frequency cap is periodic policy, retrying immediately is invalid
      ];

      if (nonRetryableRules.includes(error.rule)) {
        logger.warn(`🚫 [OutboundWorker] Job ${job.id} blocked by compliance rule (${error.rule}). Marking unrecoverable.`, {
          tenantId: data.tenantId,
          rule: error.rule,
        });
        await updateCampaignFailure(error);
        throw new UnrecoverableError(`Compliance policy violation: ${error.message} (${error.rule})`);
      }

      // Rate limit rejections are RETRYABLE with rate-limit-aware delay
      if (
        error.rule === 'NUMBER_RATE_LIMIT_EXCEEDED' ||
        error.rule === 'TENANT_RATE_LIMIT_EXCEEDED'
      ) {
        const retryAfter = error.retryAfterSec || 2;
        logger.warn(`⏳ [OutboundWorker] Job ${job.id} rate limited (${error.rule}). Scheduling retry in ${retryAfter}s.`, {
          tenantId: data.tenantId,
          rule: error.rule,
          retryAfterSec: retryAfter,
        });
        throw new RateLimitThrottledError(error.message, retryAfter);
      }

      // Redis unavailable (fail-closed) is RETRYABLE
      if (error.rule === 'RATE_LIMIT_SERVICE_UNAVAILABLE') {
        logger.warn(`⏳ [OutboundWorker] Job ${job.id} rate limit service unavailable. Retrying with backoff.`, {
          tenantId: data.tenantId,
        });
        const err = new Error(error.message);
        (err as any).retryAfterSec = 2;
        throw err;
      }
    }

    if (error instanceof WhatsAppCloudApiError) {
      // 5xx or network errors are RETRYABLE
      if (error.statusCode && error.statusCode >= 500) {
        logger.warn(`⏳ [OutboundWorker] Job ${job.id} provider 5xx error (${error.statusCode}). Retrying with backoff.`, {
          tenantId: data.tenantId,
          statusCode: error.statusCode,
        });
        throw error;
      }

      // 4xx client errors (bad auth, invalid recipient, bad payload) are NON-RETRYABLE
      if (error.statusCode && error.statusCode >= 400 && error.statusCode < 500) {
        logger.warn(`🚫 [OutboundWorker] Job ${job.id} provider 4xx rejection (${error.statusCode}). Marking unrecoverable.`, {
          tenantId: data.tenantId,
          statusCode: error.statusCode,
          message: error.message,
        });

        // If provider returned 401 or OAuth 190, flag the account as requiring reconnection
        if (error.statusCode === 401 || error.providerCode === 190) {
          try {
            const number = await WhatsAppNumber.findOne({
              _id: data.whatsappNumberId,
              tenantId: data.tenantId,
            });
            if (number && number.whatsappAccountId) {
              await whatsappAccountHealthService.handleProviderAuthFailure(
                data.tenantId,
                number.whatsappAccountId,
                error
              );
            }
          } catch (flagErr: any) {
            logger.warn(`[OutboundWorker] Could not flag account following auth failure: ${flagErr.message}`);
          }
        }

        await updateCampaignFailure(error);
        throw new UnrecoverableError(`Provider rejected request: ${error.message}`);
      }
    }

    // Invalid parameters / not found / reconnection required errors are NON-RETRYABLE
    const msg = error?.message || String(error);
    if (
      msg.includes('not found') ||
      msg.includes('is required') ||
      msg.includes('Invalid') ||
      msg.includes('does not match') ||
      msg.includes('requires reconnection')
    ) {
      await updateCampaignFailure(error);
      throw new UnrecoverableError(`Validation failed: ${msg}`);
    }

    // Default to retryable with exponential backoff
    throw error;
  }
}

/**
 * Initializes and starts the centralized Outbound BullMQ Worker.
 */
export function getOutboundWorker(): Worker<OutboundJobPayload, SendTextMessageResponse> {
  if (!outboundWorker) {
    const concurrency = parseInt(process.env.OUTBOUND_WORKER_CONCURRENCY || '5', 10);

    outboundWorker = new Worker<OutboundJobPayload, SendTextMessageResponse>(
      OUTBOUND_QUEUE_NAME,
      processOutboundJob,
      {
        connection: getBullMQRedisConfig() as any,
        concurrency,
        autorun: true,
        settings: {
          backoffStrategy: (attemptsMade: number, _type?: string, err?: Error) => {
            // If the error specifies retryAfterSec (e.g. RateLimitThrottledError), respect exact delay
            if (err && 'retryAfterSec' in err && typeof (err as any).retryAfterSec === 'number') {
              return Math.max((err as any).retryAfterSec * 1000, 1000);
            }
            // Bounded exponential backoff: 1s, 2s, 4s... capped at 10s
            return Math.min(1000 * Math.pow(2, Math.max(0, attemptsMade - 1)), 10000);
          },
        },
      }
    );

    outboundWorker.on('completed', (job: Job<OutboundJobPayload, SendTextMessageResponse>) => {
      logger.info(`✅ [OutboundWorker] Job ${job.id} completed successfully`, {
        tenantId: job.data.tenantId,
        type: job.data.type,
        messageId: job.returnvalue?.messageId,
      });
    });

    outboundWorker.on('failed', (job: Job<OutboundJobPayload, SendTextMessageResponse> | undefined, err: Error) => {
      if (job) {
        logger.error(`❌ [OutboundWorker] Job ${job.id} permanently failed`, {
          tenantId: job.data.tenantId,
          type: job.data.type,
          attemptsMade: job.attemptsMade,
          reason: err.message,
        });
      } else {
        logger.error('❌ [OutboundWorker] Worker encountered unhandled failure:', err.message);
      }
    });

    outboundWorker.on('error', (err: Error) => {
      logger.error('❌ [OutboundWorker] Internal worker error:', err.message);
    });

    logger.info(`⚡ [OutboundWorker] Started worker for queue "${OUTBOUND_QUEUE_NAME}" (concurrency: ${concurrency})`);
  }

  return outboundWorker;
}

/**
 * Gracefully closes the Outbound Worker, allowing active jobs to finish.
 */
export async function closeOutboundWorker(): Promise<void> {
  if (outboundWorker) {
    try {
      await outboundWorker.close();
      logger.info('🛑 [OutboundWorker] Worker closed successfully');
    } catch (err) {
      logger.error('❌ [OutboundWorker] Error closing worker:', err);
    } finally {
      outboundWorker = null;
    }
  }
}
