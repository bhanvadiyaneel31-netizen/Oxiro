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
 * Meta requires a 200 OK response quickly to prevent duplicate delivery retries.
 */
export const handleWebhook = async (req: Request, res: Response): Promise<void> => {
  try {
    // 1. Immediately acknowledge receipt to Meta to prevent timeout/retries
    res.status(200).send('EVENT_RECEIVED');

    // 2. Process payload asynchronously in the service layer
    // This ensures Meta gets a sub-second response while processing continues
    whatsappWebhookService.processWebhookPayload(req.body).catch((err) => {
      logger.error('Asynchronous error during webhook payload processing:', err);
    });
  } catch (error) {
    // Even in case of controller errors, log safely
    logger.error('Error in handleWebhook controller:', error);
    if (!res.headersSent) {
      res.status(200).send('EVENT_RECEIVED');
    }
  }
};
