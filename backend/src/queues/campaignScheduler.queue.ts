import { Queue } from 'bullmq';
import { getBullMQRedisConfig } from '../config/redis';
import { logger } from '../utils/logger';

export type CampaignScheduleJobType =
  | 'SCHEDULED_DISPATCH'
  | 'GRACE_PERIOD_DISPATCH'
  | 'SWEEPER_DISPATCH';

export interface CampaignSchedulerJobPayload {
  tenantId: string;
  campaignId: string;
  type: CampaignScheduleJobType;
  targetExecutionTime: string; // ISO string
  jobKey?: string;
}

export const CAMPAIGN_SCHEDULER_QUEUE_NAME =
  process.env.OXIRO_CAMPAIGN_SCHEDULER_QUEUE_NAME || 'oxiro-campaign-scheduler';

let schedulerQueue: Queue<CampaignSchedulerJobPayload> | null = null;

/**
 * Returns or initializes the centralized BullMQ Campaign Scheduler Queue.
 * Configured with:
 * - maxRetriesPerRequest: null (as required by BullMQ/ioredis)
 * - Bounded retry attempts (2)
 * - Automatic job cleanup on completion/failure
 */
export function getCampaignSchedulerQueue(): Queue<CampaignSchedulerJobPayload> {
  if (!schedulerQueue) {
    const queue = new Queue<CampaignSchedulerJobPayload>(CAMPAIGN_SCHEDULER_QUEUE_NAME, {
      connection: getBullMQRedisConfig() as any,
      defaultJobOptions: {
        attempts: 2,
        backoff: {
          type: 'exponential',
          delay: 2000,
        },
        removeOnComplete: {
          age: 3600,
          count: 500,
        },
        removeOnFail: {
          age: 86400,
          count: 1000,
        },
      },
    });

    queue.on('error', (err) => {
      logger.error('❌ [CampaignSchedulerQueue] Queue error:', err.message);
    });

    schedulerQueue = queue;
    logger.info(`📦 [CampaignSchedulerQueue] Initialized BullMQ queue: "${CAMPAIGN_SCHEDULER_QUEUE_NAME}"`);
  }
  return schedulerQueue;
}

/**
 * Enqueues a delayed scheduling job for a campaign with a deterministic job ID.
 */
export async function enqueueCampaignScheduleJob(
  payload: CampaignSchedulerJobPayload,
  delayMs: number,
  jobId: string
): Promise<string> {
  const queue = getCampaignSchedulerQueue();
  const boundedDelay = Math.max(0, delayMs);

  const job = await queue.add('dispatch-due-campaign', payload, {
    jobId,
    delay: boundedDelay,
  });

  logger.info(`⏰ [CampaignSchedulerQueue] Enqueued job ${job.id} for campaign ${payload.campaignId}`, {
    tenantId: payload.tenantId,
    type: payload.type,
    delayMs: boundedDelay,
    targetTime: payload.targetExecutionTime,
  });

  return String(job.id);
}

/**
 * Removes or cancels a scheduled job from the queue if still waiting or delayed.
 */
export async function removeCampaignScheduleJob(jobId: string): Promise<boolean> {
  try {
    const queue = getCampaignSchedulerQueue();
    const job = await queue.getJob(jobId);
    if (job) {
      await job.remove();
      logger.info(`🗑️ [CampaignSchedulerQueue] Removed job ${jobId}`);
      return true;
    }
    return false;
  } catch (err: any) {
    logger.warn(`⚠️ [CampaignSchedulerQueue] Could not remove job ${jobId}: ${err.message}`);
    return false;
  }
}

/**
 * Gracefully shuts down the Campaign Scheduler Queue connection with a bounded timeout.
 */
export async function closeCampaignSchedulerQueue(timeoutMs: number = 1500): Promise<void> {
  if (schedulerQueue) {
    const queue = schedulerQueue;
    schedulerQueue = null;
    try {
      let timer: NodeJS.Timeout | null = null;
      const timeoutPromise = new Promise<void>((resolve) => {
        timer = setTimeout(() => {
          logger.warn(`⚠️ [CampaignSchedulerQueue] Close timed out after ${timeoutMs}ms`);
          resolve();
        }, timeoutMs);
      });
      const closePromise = queue.close().then(() => {
        if (timer) clearTimeout(timer);
        logger.info('🛑 [CampaignSchedulerQueue] Closed successfully');
      });
      await Promise.race([closePromise, timeoutPromise]);
    } catch (err) {
      logger.error('❌ [CampaignSchedulerQueue] Error closing queue:', err);
    }
  }
}
