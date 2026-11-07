import { Router } from 'express';
import { sendPublicMessage } from '../controllers/publicApi.controller';

const router = Router();

/**
 * Route: POST /api/public/v1/messages
 * Route: POST /api/public/v1/messages/template
 *
 * Public REST endpoint for external websites, eCommerce stores (WooCommerce, Shopify),
 * and custom backends to trigger approved WhatsApp templates via Oxiro.
 */
router.post('/messages', sendPublicMessage);
router.post('/messages/template', sendPublicMessage);

export default router;
