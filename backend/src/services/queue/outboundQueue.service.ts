import { JobsOptions } from 'bullmq';
import { Types } from 'mongoose';
import {
  getOutboundQueue,
  OutboundJobPayload,
  OutboundJobType,
} from '../../queues/outbound.queue';
import { logger } from '../../utils/logger';

export interface EnqueueOutboundResult {
  success: boolean;
  queued: boolean;
  jobId: string;
  idempotencyKey: string;
}

/**
 * ============================================================================
 * OUTBOUND QUEUE SERVICE
 * ============================================================================
 * Centralized, tenant-safe service to enqueue outbound WhatsApp messages
 * for asynchronous processing by BullMQ workers.
 *
 * Security & Reliability Guarantees:
 * - Tenant-scoped: validates tenantId on every enqueue
 * - Deterministic jobId preventing duplicate in-flight queue jobs
 * - Zero secret leakage: never accepts or persists access tokens in job data
 * - Fully compatible with Outbound Messaging Gateway
 * ============================================================================
 */
export class OutboundQueueService {
  /**
   * Generates a deterministic BullMQ jobId scoped by tenantId and idempotencyKey.
   */
  public getBullMQJobId(tenantId: string, idempotencyKey: string): string {
    return `tenant_${tenantId}_send_${idempotencyKey}`;
  }

  /**
   * Validates core outbound job payload before pushing to Redis.
   */
  private validatePayload(payload: OutboundJobPayload): void {
    if (!payload.tenantId || !Types.ObjectId.isValid(String(payload.tenantId))) {
      throw new Error('Valid tenantId is required to enqueue outbound message');
    }

    if (!payload.whatsappNumberId || !Types.ObjectId.isValid(String(payload.whatsappNumberId))) {
      throw new Error('Valid whatsappNumberId is required to enqueue outbound message');
    }

    if (!payload.to || typeof payload.to !== 'string' || payload.to.trim() === '') {
      throw new Error('Valid recipient phone number ("to") is required');
    }

    const validTypes: OutboundJobType[] = [
      'TEXT',
      'IMAGE',
      'VIDEO',
      'AUDIO',
      'DOCUMENT',
      'TEMPLATE',
    ];

    if (!payload.type || !validTypes.includes(payload.type)) {
      throw new Error(`Invalid message type "${payload.type}". Must be one of: ${validTypes.join(', ')}`);
    }

    if (!payload.payload) {
      throw new Error('Job payload content cannot be empty');
    }

    if (payload.type === 'TEXT' && (!payload.payload.text || payload.payload.text.trim() === '')) {
      throw new Error('Text message payload cannot be empty');
    }

    if (
      ['IMAGE', 'VIDEO', 'AUDIO', 'DOCUMENT'].includes(payload.type) &&
      !payload.payload.mediaUrl &&
      !payload.payload.mediaId
    ) {
      throw new Error('Media message requires either mediaUrl or mediaId');
    }

    if (
      payload.type === 'TEMPLATE' &&
      !payload.payload.templateId &&
      !payload.payload.templateName
    ) {
      throw new Error('Template message requires either templateId or templateName');
    }
  }

  /**
   * Enqueues an outbound send job into the centralized BullMQ queue.
   */
  public async enqueueSend(
    jobData: OutboundJobPayload,
    customOptions?: JobsOptions
  ): Promise<EnqueueOutboundResult> {
    this.validatePayload(jobData);

    const tenantIdStr = String(jobData.tenantId);
    const idempotencyKey =
      jobData.idempotencyKey ||
      `job_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;

    const normalizedData: OutboundJobPayload = {
      ...jobData,
      tenantId: tenantIdStr,
      whatsappNumberId: String(jobData.whatsappNumberId),
      contactId: jobData.contactId ? String(jobData.contactId) : undefined,
      idempotencyKey,
      attemptContext: {
        ...jobData.attemptContext,
        queuedAt: new Date().toISOString(),
      },
    };

    const jobId = this.getBullMQJobId(tenantIdStr, idempotencyKey);
    const queue = getOutboundQueue();

    // BullMQ deduplication: if job with same jobId is already queued/active, it will not duplicate
    const job = await queue.add(jobData.type.toLowerCase(), normalizedData, {
      jobId,
      ...customOptions,
    });

    logger.info('📥 [OutboundQueue] Job enqueued successfully', {
      tenantId: tenantIdStr,
      whatsappNumberId: normalizedData.whatsappNumberId,
      jobId: job.id,
      type: normalizedData.type,
      idempotencyKey,
    });

    return {
      success: true,
      queued: true,
      jobId: job.id || jobId,
      idempotencyKey,
    };
  }

  /**
   * Helper: Enqueue Text Message
   */
  public async enqueueText(params: {
    tenantId: string | Types.ObjectId;
    whatsappNumberId: string | Types.ObjectId;
    to: string;
    message: string;
    contactId?: string | Types.ObjectId;
    category?: 'MARKETING' | 'UTILITY' | 'AUTHENTICATION' | string;
    idempotencyKey?: string;
    rateLimitOptions?: OutboundJobPayload['rateLimitOptions'];
    attemptContext?: OutboundJobPayload['attemptContext'];
  }): Promise<EnqueueOutboundResult> {
    return this.enqueueSend({
      tenantId: String(params.tenantId),
      whatsappNumberId: String(params.whatsappNumberId),
      contactId: params.contactId ? String(params.contactId) : undefined,
      to: params.to,
      type: 'TEXT',
      category: params.category || 'UTILITY',
      idempotencyKey: params.idempotencyKey,
      rateLimitOptions: params.rateLimitOptions,
      attemptContext: params.attemptContext,
      payload: {
        text: params.message,
      },
    });
  }

  /**
   * Helper: Enqueue Media Message
   */
  public async enqueueMedia(
    type: 'IMAGE' | 'VIDEO' | 'AUDIO' | 'DOCUMENT',
    params: {
      tenantId: string | Types.ObjectId;
      whatsappNumberId: string | Types.ObjectId;
      to: string;
      mediaUrl?: string;
      mediaId?: string;
      caption?: string;
      filename?: string;
      contactId?: string | Types.ObjectId;
      category?: 'MARKETING' | 'UTILITY' | 'AUTHENTICATION' | string;
      idempotencyKey?: string;
      rateLimitOptions?: OutboundJobPayload['rateLimitOptions'];
      attemptContext?: OutboundJobPayload['attemptContext'];
    }
  ): Promise<EnqueueOutboundResult> {
    return this.enqueueSend({
      tenantId: String(params.tenantId),
      whatsappNumberId: String(params.whatsappNumberId),
      contactId: params.contactId ? String(params.contactId) : undefined,
      to: params.to,
      type,
      category: params.category || 'UTILITY',
      idempotencyKey: params.idempotencyKey,
      rateLimitOptions: params.rateLimitOptions,
      attemptContext: params.attemptContext,
      payload: {
        mediaUrl: params.mediaUrl,
        mediaId: params.mediaId,
        caption: params.caption,
        filename: params.filename,
      },
    });
  }

  /**
   * Helper: Enqueue Template Message
   */
  public async enqueueTemplate(params: {
    tenantId: string | Types.ObjectId;
    whatsappNumberId: string | Types.ObjectId;
    to: string;
    templateId?: string | Types.ObjectId;
    templateName?: string;
    language?: string;
    parameters?: string[];
    headerImage?: { mediaUrl?: string; mediaId?: string; link?: string; id?: string };
    headerVideo?: { mediaUrl?: string; mediaId?: string; link?: string; id?: string };
    headerDocument?: { mediaUrl?: string; mediaId?: string; link?: string; id?: string; filename?: string };
    carouselCards?: any[];
    contactId?: string | Types.ObjectId;
    category?: 'MARKETING' | 'UTILITY' | 'AUTHENTICATION' | string;
    idempotencyKey?: string;
    rateLimitOptions?: OutboundJobPayload['rateLimitOptions'];
    attemptContext?: OutboundJobPayload['attemptContext'];
  }): Promise<EnqueueOutboundResult> {
    return this.enqueueSend({
      tenantId: String(params.tenantId),
      whatsappNumberId: String(params.whatsappNumberId),
      contactId: params.contactId ? String(params.contactId) : undefined,
      to: params.to,
      type: 'TEMPLATE',
      category: params.category,
      idempotencyKey: params.idempotencyKey,
      rateLimitOptions: params.rateLimitOptions,
      attemptContext: params.attemptContext,
      payload: {
        templateId: params.templateId ? String(params.templateId) : undefined,
        templateName: params.templateName,
        language: params.language,
        parameters: params.parameters,
        headerImage: params.headerImage,
        headerVideo: params.headerVideo,
        headerDocument: params.headerDocument,
        carouselCards: params.carouselCards,
      },
    });
  }
}

export const outboundQueueService = new OutboundQueueService();
