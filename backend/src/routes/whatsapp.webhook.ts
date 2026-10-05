import { Router } from 'express';
import { verifyWebhook, handleWebhook } from '../controllers/whatsappWebhook.controller';

const router = Router();

/**
 * Route: GET /webhooks/whatsapp
 * Used by Meta for endpoint verification when registering the webhook in Meta App Dashboard.
 */
router.get('/', verifyWebhook);

/**
 * Route: POST /webhooks/whatsapp
 * Used by Meta to push incoming customer messages, delivery receipts, read statuses, and errors.
 */
router.post('/', handleWebhook);

export default router;
