import { Request, Response } from 'express';
import { whatsappWebhookService } from '../services/whatsappWebhook.service';
import { logger } from '../utils/logger';

/**
 * ============================================================================
 * WHATSAPP WEBHOOK CONTROLLER
 * ============================================================================
 * Handles HTTP requests from Meta's WhatsApp Cloud API.
 * 
 * 1. GET  /webhooks/whatsapp -> Webhook subscription verification
 * 2. POST /webhooks/whatsapp -> Event notification reception
 */

/**
 * Handles Meta's webhook verification challenge (GET /webhooks/whatsapp)
 * Meta documentation:
 * https://developers.facebook.com/docs/graph-api/webhooks/getting-started#verification-requests
 */
export const verifyWebhook = (req: Request, res: Response): void => {
  try {
    const mode = req.query['hub.mode'] as string | undefined;
    const token = req.query['hub.verify_token'] as string | undefined;
    const challenge = req.query['hub.challenge'] as string | undefined;

    logger.info('Received Meta Webhook verification request', {
      mode,
      hasToken: Boolean(token),
      hasChallenge: Boolean(challenge),
    });

    const verifiedChallenge = whatsappWebhookService.verifyWebhookChallenge(mode, token, challenge);

    if (verifiedChallenge !== null) {
      // Must respond with the plain text challenge and HTTP 200
      res.status(200).send(verifiedChallenge);
      return;
    }

    // If verification token does not match, return 403 Forbidden
    res.status(403).json({
      error: 'Forbidden',
      message: 'Webhook verification failed: Invalid verify token or hub.mode',
    });
  } catch (error) {
    logger.error('Error during webhook challenge verification:', error);
    res.status(500).json({ error: 'Internal Server Error' });
  }
};

/**
 * Handles incoming WhatsApp webhook events (POST /webhooks/whatsapp)
 * Awaits durable acceptance and MongoDB persistence before acknowledging to Meta.
 */
export const handleWebhook = async (req: Request, res: Response): Promise<void> => {
  try {
    // 1. Await durable acceptance and persistence in MongoDB before acknowledging to Meta.
    // Meta has a 20-second timeout; local persistence takes <50ms.
    // If the process crashes or database write fails, returning 500 ensures Meta will retry.
    await whatsappWebhookService.processWebhookPayload(req.body);

    // 2. Respond with HTTP 200 OK after events have been durably accepted
    res.status(200).send('EVENT_RECEIVED');
  } catch (error: any) {
    logger.error('Error in handleWebhook controller:', error);
    if (!res.headersSent) {
      const statusCode = typeof error?.statusCode === 'number' ? error.statusCode : 500;
      res.status(statusCode).json({
        error: error?.message || 'Internal Server Error during webhook processing',
        retryable: Boolean(error?.retryable),
      });
    }
  }
};
