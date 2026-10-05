import { Queue } from 'bullmq';
import { getBullMQRedisConfig } from '../config/redis';
import { OutboundRateLimitOptions } from '../services/limiter/outboundRateLimiter.service';
import { logger } from '../utils/logger';

export type OutboundJobType =
  | 'TEXT'
  | 'IMAGE'
  | 'VIDEO'
  | 'AUDIO'
  | 'DOCUMENT'
  | 'TEMPLATE';

export interface OutboundJobPayload {
  tenantId: string;
  whatsappNumberId: string;
  to: string;
  contactId?: string;
  type: OutboundJobType;
  category?: 'MARKETING' | 'UTILITY' | 'AUTHENTICATION' | string;
  idempotencyKey?: string;
  rateLimitOptions?: OutboundRateLimitOptions;
  attemptContext?: {
    source?: string;
    campaignId?: string;
    agentId?: string;
    automationId?: string;
    queuedAt?: string;
  };

  payload: {
    text?: string;
    mediaUrl?: string;
    mediaId?: string;
    caption?: string;
    filename?: string;
    templateId?: string;
    templateName?: string;
    language?: string;
    parameters?: string[];
  };
}

export const OUTBOUND_QUEUE_NAME =
  process.env.OXIRO_OUTBOUND_QUEUE_NAME || 'oxiro-outbound';

let outboundQueue: Queue<OutboundJobPayload> | null = null;

/**
 * Returns or initializes the centralized BullMQ Outbound Queue.
 * Configured with:
 * - maxRetriesPerRequest: null (as required by BullMQ/ioredis)
 * - Bounded retry attempts (default 3)
 * - Custom rateLimitAware backoff strategy
 * - Bounded retention for completed and failed jobs
 */
export function getOutboundQueue(): Queue<OutboundJobPayload> {
  if (!outboundQueue) {
    const queue = new Queue<OutboundJobPayload>(OUTBOUND_QUEUE_NAME, {
      connection: getBullMQRedisConfig() as any,
      defaultJobOptions: {
        attempts: 3,
        backoff: {
          type: 'rateLimitAware',
        },
        removeOnComplete: {
          age: 3600,
          count: 1000,
        },
        removeOnFail: {
          age: 86400,
          count: 5000,
        },
      },
    });

    queue.on('error', (err) => {
      logger.error('❌ [OutboundQueue] Queue error:', err.message);
    });

    outboundQueue = queue;
    logger.info(`📦 [OutboundQueue] Initialized BullMQ queue: "${OUTBOUND_QUEUE_NAME}"`);
  }
  return outboundQueue;
}

/**
 * Gracefully shuts down the Outbound Queue connection.
 */
export async function closeOutboundQueue(): Promise<void> {
  if (outboundQueue) {
    try {
      await outboundQueue.close();
      logger.info('🛑 [OutboundQueue] Closed successfully');
    } catch (err) {
      logger.error('❌ [OutboundQueue] Error closing queue:', err);
    } finally {
      outboundQueue = null;
    }
  }
}
