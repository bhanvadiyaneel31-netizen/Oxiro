import { Router } from 'express';
import { verifyWebhook, handleWebhook } from '../controllers/whatsappWebhook.controller';
import { verifyWebhookSignature } from '../middleware/webhookSignature.middleware';

const router = Router();

/**
 * Route: GET /webhooks/whatsapp
 * Used by Meta for endpoint verification when registering the webhook in Meta App Dashboard.
 */
router.get('/', verifyWebhook);

/**
 * Route: POST /webhooks/whatsapp
 * Cryptographically verifies Meta X-Hub-Signature-256 HMAC-SHA256 signature
 * before processing incoming messages, delivery receipts, or statuses.
 */
router.post('/', verifyWebhookSignature, handleWebhook);

export default router;
