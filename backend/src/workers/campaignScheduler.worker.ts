import { Worker, Job } from 'bullmq';
import { getBullMQRedisConfig } from '../config/redis';
import {
  CAMPAIGN_SCHEDULER_QUEUE_NAME,
  CampaignSchedulerJobPayload,
} from '../queues/campaignScheduler.queue';
import { campaignSchedulerService } from '../services/campaign/campaignScheduler.service';
import { DispatchSummary } from '../services/campaign/campaignDispatch.service';
import { logger } from '../utils/logger';

let schedulerWorker: Worker<CampaignSchedulerJobPayload, DispatchSummary | null> | null = null;

/**
 * Processes an individual campaign scheduler job received from BullMQ.
 */
export async function processCampaignSchedulerJob(
  job: Job<CampaignSchedulerJobPayload, DispatchSummary | null>
): Promise<DispatchSummary | null> {
  const data = job.data;

  if (!data || !data.tenantId || !data.campaignId) {
    logger.warn(`⚠️ [CampaignSchedulerWorker] Discarding malformed job ${job.id}: missing tenantId or campaignId`);
    return null;
  }

  logger.info(`⚙️ [CampaignSchedulerWorker] Received job ${job.id} for campaign ${data.campaignId}`, {
    tenantId: data.tenantId,
    type: data.type,
    targetExecutionTime: data.targetExecutionTime,
  });

  return campaignSchedulerService.executeDueCampaign(data.tenantId, data.campaignId, data);
}

/**
 * Initializes and returns the BullMQ Campaign Scheduler Worker.
 */
export function getCampaignSchedulerWorker(): Worker<CampaignSchedulerJobPayload, DispatchSummary | null> {
  if (!schedulerWorker) {
    schedulerWorker = new Worker<CampaignSchedulerJobPayload, DispatchSummary | null>(
      CAMPAIGN_SCHEDULER_QUEUE_NAME,
      processCampaignSchedulerJob,
      {
        connection: getBullMQRedisConfig() as any,
        concurrency: parseInt(process.env.CAMPAIGN_SCHEDULER_CONCURRENCY || '2', 10),
      }
    );

    schedulerWorker.on('completed', (job) => {
      logger.info(`✅ [CampaignSchedulerWorker] Job ${job.id} completed successfully`);
    });

    schedulerWorker.on('failed', (job, err) => {
      logger.error(`❌ [CampaignSchedulerWorker] Job ${job?.id} failed:`, err.message);
    });

    schedulerWorker.on('error', (err) => {
      logger.error('❌ [CampaignSchedulerWorker] Worker error:', err.message);
    });

    logger.info(`👷 [CampaignSchedulerWorker] Started worker for queue: "${CAMPAIGN_SCHEDULER_QUEUE_NAME}"`);
  }

  return schedulerWorker;
}

/**
 * Gracefully shuts down the Campaign Scheduler Worker with a bounded timeout.
 */
export async function closeCampaignSchedulerWorker(timeoutMs: number = 1500): Promise<void> {
  if (schedulerWorker) {
    const worker = schedulerWorker;
    schedulerWorker = null;
    try {
      let timer: NodeJS.Timeout | null = null;
      const timeoutPromise = new Promise<void>((resolve) => {
        timer = setTimeout(() => {
          logger.warn(`⚠️ [CampaignSchedulerWorker] Close timed out after ${timeoutMs}ms`);
          resolve();
        }, timeoutMs);
      });
      const closePromise = worker.close().then(() => {
        if (timer) clearTimeout(timer);
        logger.info('🛑 [CampaignSchedulerWorker] Closed successfully');
      });
      await Promise.race([closePromise, timeoutPromise]);
    } catch (err) {
      logger.error('❌ [CampaignSchedulerWorker] Error closing worker:', err);
    }
  }
}
