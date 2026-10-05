import { Router } from 'express';
import {
  sendTextMessage,
  sendImage,
  sendVideo,
  sendAudio,
  sendDocument,
  sendTemplateMessage,
} from '../controllers/whatsappOutbound.controller';

const router = Router();

/**
 * Route: POST /api/whatsapp/send-text
 * Sends a single text message through the Outbound Messaging Gateway.
 */
router.post('/send-text', sendTextMessage);

/**
 * Route: POST /api/whatsapp/send-image
 * Sends an image message through the Outbound Messaging Gateway.
 */
router.post('/send-image', sendImage);

/**
 * Route: POST /api/whatsapp/send-video
 * Sends a video message through the Outbound Messaging Gateway.
 */
router.post('/send-video', sendVideo);

/**
 * Route: POST /api/whatsapp/send-audio
 * Sends an audio message through the Outbound Messaging Gateway.
 */
router.post('/send-audio', sendAudio);

/**
 * Route: POST /api/whatsapp/send-document
 * Sends a document message through the Outbound Messaging Gateway.
 */
router.post('/send-document', sendDocument);

/**
 * Route: POST /api/whatsapp/send-template
 * Sends a template message through the Outbound Messaging Gateway.
 */
router.post('/send-template', sendTemplateMessage);

// Helper middleware to force async queuing on /queue-* endpoints
const forceQueue = (req: any, _res: any, next: any) => {
  req.body = req.body || {};
  req.body.queue = true;
  next();
};

/**
 * Asynchronous Queued Routes (HTTP 202 Accepted -> BullMQ Outbound Queue)
 */
router.post('/queue-text', forceQueue, sendTextMessage);
router.post('/queue-image', forceQueue, sendImage);
router.post('/queue-video', forceQueue, sendVideo);
router.post('/queue-audio', forceQueue, sendAudio);
router.post('/queue-document', forceQueue, sendDocument);
router.post('/queue-template', forceQueue, sendTemplateMessage);

export default router;


