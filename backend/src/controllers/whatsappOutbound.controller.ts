import { Request, Response } from 'express';
import { whatsappOutboundService } from '../services/outbound/whatsappOutbound.service';
import { WhatsAppCloudApiError } from '../services/whatsapp/whatsappCloudApi.service';
import { OutboundEligibilityError } from '../services/outbound/outboundEligibility.service';
import { outboundQueueService } from '../services/queue/outboundQueue.service';
import { logger } from '../utils/logger';

/**
 * Helper to translate OutboundEligibilityError into clean, machine-readable HTTP responses.
 * Rejections due to rate limits or frequency caps map to HTTP 429.
 * Fail-closed service unavailability maps to HTTP 503.
 * Eligibility blocks (opt-out, window expired, unapproved template) map to HTTP 400.
 */
function handleEligibilityError(res: Response, error: OutboundEligibilityError, messageType: string): void {
  logger.warn(`[OutboundController] ${messageType} message blocked by eligibility engine:`, {
    rule: error.rule,
    reason: error.message,
  });

  const isRateLimit = [
    'NUMBER_RATE_LIMIT_EXCEEDED',
    'TENANT_RATE_LIMIT_EXCEEDED',
    'FREQUENCY_CAP_EXCEEDED',
  ].includes(error.rule);
  const isUnavailable = error.rule === 'RATE_LIMIT_SERVICE_UNAVAILABLE';
  const statusCode = isRateLimit ? 429 : isUnavailable ? 503 : 400;

  res.status(statusCode).json({
    success: false,
    error: error.message,
    rule: error.rule,
    requiredType: error.requiredType,
    isWindowOpen: error.isWindowOpen,
  });
}

function extractOutboundTenantId(req: Request): string {
  const authTenantId = (req as any).tenantId;
  if (authTenantId) return authTenantId.toString();
  return '';
}

/**
 * Handles API requests to send outbound WhatsApp text messages.
 * Endpoint: POST /api/whatsapp/send-text
 */
export const sendTextMessage = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractOutboundTenantId(req);
    if (!tenantId) {
      res.status(401).json({
        success: false,
        error: 'Authentication required: verified tenantId required on request context',
      });
      return;
    }

    const {
      whatsappNumberId,
      to,
      message,
      idempotencyKey,
      category,
      rateLimitOptions,
    } = req.body;

    if (!whatsappNumberId || !to || !message) {
      res.status(400).json({
        success: false,
        error: 'Missing required fields. Required: whatsappNumberId, to, message',
      });
      return;
    }

    const shouldQueue = req.body.queue === true || req.query.queued === 'true';
    if (shouldQueue) {
      const queueResult = await outboundQueueService.enqueueText({
        tenantId,
        whatsappNumberId,
        to,
        message,
        idempotencyKey,
        category,
        rateLimitOptions,
        attemptContext: { source: 'API' },
      });
      res.status(202).json({
        success: true,
        queued: true,
        jobId: queueResult.jobId,
        idempotencyKey: queueResult.idempotencyKey,
      });
      return;
    }

    const result = await whatsappOutboundService.sendTextMessage({
      tenantId,
      whatsappNumberId,
      to,
      message,
      idempotencyKey,
      category,
      rateLimitOptions,
    });

    res.status(200).json({
      success: true,
      messageId: result.messageId,
      status: result.status,
    });
  } catch (error: unknown) {
    if (error instanceof OutboundEligibilityError) {
      handleEligibilityError(res, error, 'Text');
      return;
    }

    if (error instanceof WhatsAppCloudApiError) {
      logger.error('[OutboundController] Provider error from WhatsApp Cloud API:', error.message);
      res.status(error.statusCode || 502).json({
        success: false,
        error: error.message,
        code: error.providerCode,
      });
      return;
    }

    const errorMessage = error instanceof Error ? error.message : 'Internal Server Error';
    logger.error('[OutboundController] Error sending outbound WhatsApp message:', errorMessage);

    res.status(400).json({
      success: false,
      error: errorMessage,
    });
  }
};

/**
 * Handles API requests to send outbound WhatsApp images.
 * Endpoint: POST /api/whatsapp/send-image
 */
export const sendImage = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractOutboundTenantId(req);
    if (!tenantId) {
      res.status(401).json({
        success: false,
        error: 'Authentication required: verified tenantId required on request context',
      });
      return;
    }
    const {
      whatsappNumberId,
      to,
      mediaUrl,
      link,
      url,
      mediaId,
      id,
      caption,
      idempotencyKey,
      category,
      rateLimitOptions,
    } = req.body;
    const resolvedMediaUrl = mediaUrl || link || url;
    const resolvedMediaId = mediaId || id;

    if (!whatsappNumberId || !to || (!resolvedMediaUrl && !resolvedMediaId)) {
      res.status(400).json({
        success: false,
        error: 'Missing required fields. Required: whatsappNumberId, to, and either mediaUrl or mediaId',
      });
      return;
    }

    const shouldQueue = req.body.queue === true || req.query.queued === 'true';
    if (shouldQueue) {
      const queueResult = await outboundQueueService.enqueueMedia('IMAGE', {
        tenantId,
        whatsappNumberId,
        to,
        mediaUrl: resolvedMediaUrl,
        mediaId: resolvedMediaId,
        caption,
        idempotencyKey,
        category,
        rateLimitOptions,
        attemptContext: { source: 'API' },
      });
      res.status(202).json({
        success: true,
        queued: true,
        jobId: queueResult.jobId,
        idempotencyKey: queueResult.idempotencyKey,
      });
      return;
    }

    const result = await whatsappOutboundService.sendImage({
      tenantId,
      whatsappNumberId,
      to,
      mediaUrl: resolvedMediaUrl,
      mediaId: resolvedMediaId,
      caption,
      idempotencyKey,
      category,
      rateLimitOptions,
    });

    res.status(200).json({
      success: true,
      messageId: result.messageId,
      status: result.status,
    });
  } catch (error: unknown) {
    if (error instanceof OutboundEligibilityError) {
      handleEligibilityError(res, error, 'Image');
      return;
    }

    if (error instanceof WhatsAppCloudApiError) {
      logger.error('[OutboundController] Provider error sending image:', error.message);
      res.status(error.statusCode || 502).json({
        success: false,
        error: error.message,
        code: error.providerCode,
      });
      return;
    }

    const errorMessage = error instanceof Error ? error.message : 'Internal Server Error';
    logger.error('[OutboundController] Error sending outbound image:', errorMessage);

    res.status(400).json({
      success: false,
      error: errorMessage,
    });
  }
};

/**
 * Handles API requests to send outbound WhatsApp videos.
 * Endpoint: POST /api/whatsapp/send-video
 */
export const sendVideo = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractOutboundTenantId(req);
    if (!tenantId) {
      res.status(401).json({
        success: false,
        error: 'Authentication required: verified tenantId required on request context',
      });
      return;
    }
    const {
      whatsappNumberId,
      to,
      mediaUrl,
      link,
      url,
      mediaId,
      id,
      caption,
      idempotencyKey,
      category,
      rateLimitOptions,
    } = req.body;
    const resolvedMediaUrl = mediaUrl || link || url;
    const resolvedMediaId = mediaId || id;

    if (!whatsappNumberId || !to || (!resolvedMediaUrl && !resolvedMediaId)) {
      res.status(400).json({
        success: false,
        error: 'Missing required fields. Required: whatsappNumberId, to, and either mediaUrl or mediaId',
      });
      return;
    }

    const shouldQueue = req.body.queue === true || req.query.queued === 'true';
    if (shouldQueue) {
      const queueResult = await outboundQueueService.enqueueMedia('VIDEO', {
        tenantId,
        whatsappNumberId,
        to,
        mediaUrl: resolvedMediaUrl,
        mediaId: resolvedMediaId,
        caption,
        idempotencyKey,
        category,
        rateLimitOptions,
        attemptContext: { source: 'API' },
      });
      res.status(202).json({
        success: true,
        queued: true,
        jobId: queueResult.jobId,
        idempotencyKey: queueResult.idempotencyKey,
      });
      return;
    }

    const result = await whatsappOutboundService.sendVideo({
      tenantId,
      whatsappNumberId,
      to,
      mediaUrl: resolvedMediaUrl,
      mediaId: resolvedMediaId,
      caption,
      idempotencyKey,
      category,
      rateLimitOptions,
    });

    res.status(200).json({
      success: true,
      messageId: result.messageId,
      status: result.status,
    });
  } catch (error: unknown) {
    if (error instanceof OutboundEligibilityError) {
      handleEligibilityError(res, error, 'Video');
      return;
    }

    if (error instanceof WhatsAppCloudApiError) {
      logger.error('[OutboundController] Provider error sending video:', error.message);
      res.status(error.statusCode || 502).json({
        success: false,
        error: error.message,
        code: error.providerCode,
      });
      return;
    }

    const errorMessage = error instanceof Error ? error.message : 'Internal Server Error';
    logger.error('[OutboundController] Error sending outbound video:', errorMessage);

    res.status(400).json({
      success: false,
      error: errorMessage,
    });
  }
};

/**
 * Handles API requests to send outbound WhatsApp audio.
 * Endpoint: POST /api/whatsapp/send-audio
 */
export const sendAudio = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractOutboundTenantId(req);
    if (!tenantId) {
      res.status(401).json({
        success: false,
        error: 'Authentication required: verified tenantId required on request context',
      });
      return;
    }
    const {
      whatsappNumberId,
      to,
      mediaUrl,
      link,
      url,
      mediaId,
      id,
      idempotencyKey,
      category,
      rateLimitOptions,
    } = req.body;
    const resolvedMediaUrl = mediaUrl || link || url;
    const resolvedMediaId = mediaId || id;

    if (!whatsappNumberId || !to || (!resolvedMediaUrl && !resolvedMediaId)) {
      res.status(400).json({
        success: false,
        error: 'Missing required fields. Required: whatsappNumberId, to, and either mediaUrl or mediaId',
      });
      return;
    }

    const shouldQueue = req.body.queue === true || req.query.queued === 'true';
    if (shouldQueue) {
      const queueResult = await outboundQueueService.enqueueMedia('AUDIO', {
        tenantId,
        whatsappNumberId,
        to,
        mediaUrl: resolvedMediaUrl,
        mediaId: resolvedMediaId,
        idempotencyKey,
        category,
        rateLimitOptions,
        attemptContext: { source: 'API' },
      });
      res.status(202).json({
        success: true,
        queued: true,
        jobId: queueResult.jobId,
        idempotencyKey: queueResult.idempotencyKey,
      });
      return;
    }

    const result = await whatsappOutboundService.sendAudio({
      tenantId,
      whatsappNumberId,
      to,
      mediaUrl: resolvedMediaUrl,
      mediaId: resolvedMediaId,
      idempotencyKey,
      category,
      rateLimitOptions,
    });

    res.status(200).json({
      success: true,
      messageId: result.messageId,
      status: result.status,
    });
  } catch (error: unknown) {
    if (error instanceof OutboundEligibilityError) {
      handleEligibilityError(res, error, 'Audio');
      return;
    }

    if (error instanceof WhatsAppCloudApiError) {
      logger.error('[OutboundController] Provider error sending audio:', error.message);
      res.status(error.statusCode || 502).json({
        success: false,
        error: error.message,
        code: error.providerCode,
      });
      return;
    }

    const errorMessage = error instanceof Error ? error.message : 'Internal Server Error';
    logger.error('[OutboundController] Error sending outbound audio:', errorMessage);

    res.status(400).json({
      success: false,
      error: errorMessage,
    });
  }
};

/**
 * Handles API requests to send outbound WhatsApp documents.
 * Endpoint: POST /api/whatsapp/send-document
 */
export const sendDocument = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractOutboundTenantId(req);
    if (!tenantId) {
      res.status(401).json({
        success: false,
        error: 'Authentication required: verified tenantId required on request context',
      });
      return;
    }
    const {
      whatsappNumberId,
      to,
      mediaUrl,
      link,
      url,
      mediaId,
      id,
      caption,
      filename,
      idempotencyKey,
      category,
      rateLimitOptions,
    } = req.body;
    const resolvedMediaUrl = mediaUrl || link || url;
    const resolvedMediaId = mediaId || id;

    if (!whatsappNumberId || !to || (!resolvedMediaUrl && !resolvedMediaId)) {
      res.status(400).json({
        success: false,
        error: 'Missing required fields. Required: whatsappNumberId, to, and either mediaUrl or mediaId',
      });
      return;
    }

    const shouldQueue = req.body.queue === true || req.query.queued === 'true';
    if (shouldQueue) {
      const queueResult = await outboundQueueService.enqueueMedia('DOCUMENT', {
        tenantId,
        whatsappNumberId,
        to,
        mediaUrl: resolvedMediaUrl,
        mediaId: resolvedMediaId,
        caption,
        filename,
        idempotencyKey,
        category,
        rateLimitOptions,
        attemptContext: { source: 'API' },
      });
      res.status(202).json({
        success: true,
        queued: true,
        jobId: queueResult.jobId,
        idempotencyKey: queueResult.idempotencyKey,
      });
      return;
    }

    const result = await whatsappOutboundService.sendDocument({
      tenantId,
      whatsappNumberId,
      to,
      mediaUrl: resolvedMediaUrl,
      mediaId: resolvedMediaId,
      caption,
      filename,
      idempotencyKey,
      category,
      rateLimitOptions,
    });

    res.status(200).json({
      success: true,
      messageId: result.messageId,
      status: result.status,
    });
  } catch (error: unknown) {
    if (error instanceof OutboundEligibilityError) {
      handleEligibilityError(res, error, 'Document');
      return;
    }

    if (error instanceof WhatsAppCloudApiError) {
      logger.error('[OutboundController] Provider error sending document:', error.message);
      res.status(error.statusCode || 502).json({
        success: false,
        error: error.message,
        code: error.providerCode,
      });
      return;
    }

    const errorMessage = error instanceof Error ? error.message : 'Internal Server Error';
    logger.error('[OutboundController] Error sending outbound document:', errorMessage);

    res.status(400).json({
      success: false,
      error: errorMessage,
    });
  }
};

/**
 * Handles API requests to send outbound WhatsApp template messages.
 * Endpoint: POST /api/whatsapp/send-template
 */
export const sendTemplateMessage = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractOutboundTenantId(req);
    if (!tenantId) {
      res.status(401).json({
        success: false,
        error: 'Authentication required: verified tenantId required on request context',
      });
      return;
    }
    const {
      whatsappNumberId,
      to,
      templateId,
      templateName,
      language,
      parameters,
      idempotencyKey,
      category,
      rateLimitOptions,
    } = req.body;

    if (!whatsappNumberId || !to || (!templateId && !templateName)) {
      res.status(400).json({
        success: false,
        error: 'Missing required fields. Required: whatsappNumberId, to, and either templateId or templateName',
      });
      return;
    }

    const shouldQueue = req.body.queue === true || req.query.queued === 'true';
    if (shouldQueue) {
      const queueResult = await outboundQueueService.enqueueTemplate({
        tenantId,
        whatsappNumberId,
        to,
        templateId,
        templateName,
        language,
        parameters,
        idempotencyKey,
        category,
        rateLimitOptions,
        attemptContext: { source: 'API' },
      });
      res.status(202).json({
        success: true,
        queued: true,
        jobId: queueResult.jobId,
        idempotencyKey: queueResult.idempotencyKey,
      });
      return;
    }

    const result = await whatsappOutboundService.sendTemplateMessage({
      tenantId,
      whatsappNumberId,
      to,
      templateId,
      templateName,
      language,
      parameters,
      idempotencyKey,
      category,
      rateLimitOptions,
    });

    res.status(200).json({
      success: true,
      messageId: result.messageId,
      status: result.status,
    });
  } catch (error: unknown) {
    if (error instanceof OutboundEligibilityError) {
      handleEligibilityError(res, error, 'Template');
      return;
    }

    if (error instanceof WhatsAppCloudApiError) {
      logger.error('[OutboundController] Provider error sending template:', error.message);
      res.status(error.statusCode || 502).json({
        success: false,
        error: error.message,
        code: error.providerCode,
      });
      return;
    }

    const errorMessage = error instanceof Error ? error.message : 'Internal Server Error';
    logger.error('[OutboundController] Error sending outbound template message:', errorMessage);

    res.status(400).json({
      success: false,
      error: errorMessage,
    });
  }
};
