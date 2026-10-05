import express, { Request, Response, NextFunction } from 'express';
import dotenv from 'dotenv';
import cors from 'cors';
import helmet from 'helmet';
import http from 'http';
import whatsappWebhookRoutes from './routes/whatsapp.webhook';
import whatsappOutboundRoutes from './routes/whatsapp.outbound';
import templateRoutes from './routes/template.routes';
import campaignRoutes from './routes/campaign.routes';
import segmentRoutes from './routes/segment.routes';
import contactRoutes from './routes/contact.routes';
import inboxRoutes from './routes/inbox.routes';
import orderRoutes from './routes/order.routes';
import { logger } from './utils/logger';
import { connectDatabase, disconnectDatabase } from './config/database';
import { getRedisClient, closeRedis } from './config/redis';
import { getOutboundQueue, closeOutboundQueue } from './queues/outbound.queue';
import { getOutboundWorker, closeOutboundWorker } from './workers/outbound.worker';

// 1. Initialize environment variables from .env
dotenv.config();

const app = express();
const PORT = process.env.PORT || 5001;

// 2. Security Middleware
// Helmet sets HTTP security headers to protect against common web vulnerabilities
app.use(helmet());

// CORS configuration (Permissive in dev, configurable for SaaS frontend in production)
app.use(
  cors({
    origin: '*', // Can be restricted to SaaS frontend URL in production
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'],
  })
);

// Body parser: Meta webhooks send application/json payloads
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

// 3. Health check endpoint (for deployment, Docker, or monitoring tools)
app.get('/health', (_req: Request, res: Response) => {
  res.status(200).json({
    status: 'ok',
    service: 'wababa-whatsapp-webhook',
    uptime: process.uptime(),
    timestamp: new Date().toISOString(),
  });
});

// 4. Route Mounting
// GET  /webhooks/whatsapp -> Meta challenge verification
// POST /webhooks/whatsapp -> Meta message/status events
app.use('/webhooks/whatsapp', whatsappWebhookRoutes);

// Outbound API routes
// POST /api/whatsapp/send-text, send-image, send-video, send-audio, send-document, send-template
app.use('/api/whatsapp', whatsappOutboundRoutes);

// Template Management routes
// GET /api/templates, GET /api/templates/:id, POST /api/templates, POST /api/templates/sync
app.use('/api/templates', templateRoutes);

// Campaign & Bulk Messaging routes
// POST /api/campaigns, GET /api/campaigns, GET /api/campaigns/:id, validate, test, send, pause, resume, cancel, recipients
app.use('/api/campaigns', campaignRoutes);

// CRM Segmentation routes
// POST /api/segments, GET /api/segments, GET /api/segments/:id, PUT /api/segments/:id, DELETE /api/segments/:id
// POST /api/segments/:id/preview, GET /api/segments/:id/contacts
app.use('/api/segments', segmentRoutes);

// Contact CRM routes
// GET /api/contacts/duplicates
app.use('/api/contacts', contactRoutes);

// Team Inbox & Agent Collaboration routes
// GET /api/inbox/conversations, POST /api/inbox/conversations/:id/send, notes, canned-responses, agents, events
app.use('/api/inbox', inboxRoutes);

// Orders & Revenue routes
// POST /api/orders, GET /api/orders, GET /api/orders/:id, etc.
app.use('/api/orders', orderRoutes);



// 5. Catch-all for undefined routes
app.use((req: Request, res: Response) => {
  res.status(404).json({
    error: 'Not Found',
    path: req.originalUrl,
  });
});

// 6. Global error handling middleware (prevents unhandled crashes)
app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  logger.error('Unhandled server error:', err);
  res.status(500).json({
    error: 'Internal Server Error',
    message: process.env.NODE_ENV === 'production' ? 'An unexpected error occurred' : err.message,
  });
});

let server: http.Server;

// 7. Start the server
// MongoDB connects BEFORE the HTTP server starts accepting requests
const startServer = async () => {
  try {
    await connectDatabase();
    getRedisClient();
    getOutboundQueue();
    getOutboundWorker();

    server = app.listen(PORT, () => {
      logger.info(`🚀 Wababa WhatsApp SaaS Backend running on http://localhost:${PORT}`);
      logger.info(`📡 Webhook URL: http://localhost:${PORT}/webhooks/whatsapp`);
      logger.info(`🔒 Verify Token configured: ${process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN ? 'YES' : 'NO (WARNING: Missing WHATSAPP_WEBHOOK_VERIFY_TOKEN)'}`);
    });

    // Server error handler (e.g. port already in use)
    server.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'EADDRINUSE') {
        logger.error(`❌ Port ${PORT} is already in use!`);
        logger.error(`💡 Tip for macOS users: Apple AirPlay Receiver listens on port 5000 by default.`);
        logger.error(`   You can either disable AirPlay Receiver in: System Settings > General > AirDrop & AirPlay,`);
        logger.error(`   or change PORT in your .env file to another port such as 5001 or 8000.`);
        process.exit(1);
      } else {
        logger.error('Server error:', err);
      }
    });
  } catch (error) {
    logger.error('Server startup aborted because MongoDB is unavailable.');
    process.exit(1);
  }
};

// 8. Graceful shutdown handling
const handleShutdown = async (signal: string) => {
  logger.info(`Received ${signal}. Shutting down gracefully...`);
  if (server) {
    if (typeof (server as any).closeAllConnections === 'function') {
      (server as any).closeAllConnections();
    }
    server.close(async () => {
      logger.info('HTTP server closed.');
      try {
        await closeOutboundWorker();
        await closeOutboundQueue();
        await closeRedis();
        await disconnectDatabase();
      } catch (dbErr) {
        logger.error('Error disconnecting during shutdown:', dbErr);
      }
      logger.info('Exiting process.');
      process.exit(0);
    });
  } else {
    try {
      await closeOutboundWorker();
      await closeOutboundQueue();
      await closeRedis();
      await disconnectDatabase();
    } catch (dbErr) {
      // ignore
    }
    process.exit(0);
  }
};

process.on('SIGTERM', () => handleShutdown('SIGTERM'));
process.on('SIGINT', () => handleShutdown('SIGINT'));

startServer();

export default app;

