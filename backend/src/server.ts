import express, { Request, Response, NextFunction } from 'express';
import dotenv from 'dotenv';
import cors from 'cors';
import helmet from 'helmet';
import http from 'http';
import whatsappWebhookRoutes from './routes/whatsapp.webhook';
import whatsappOutboundRoutes from './routes/whatsapp.outbound';
import whatsappOnboardingRoutes from './routes/whatsapp.onboarding';
import whatsappPhoneNumberRoutes from './routes/whatsappPhoneNumber.routes';
import templateRoutes from './routes/template.routes';
import campaignRoutes from './routes/campaign.routes';
import segmentRoutes from './routes/segment.routes';
import contactRoutes from './routes/contact.routes';
import inboxRoutes from './routes/inbox.routes';
import orderRoutes from './routes/order.routes';
import authRoutes from './routes/auth.routes';
import complianceRoutes from './routes/compliance.routes';
import responseRoutes from './routes/response.routes';
import followUpRoutes from './routes/followUp.routes';
import autoReplyRoutes from './routes/autoReply.routes';
import analyticsRoutes from './routes/analytics.routes';
import billingRoutes from './routes/billing.routes';
import interactiveExperienceRoutes from './routes/interactiveExperience.routes';
import { authenticate, requireRole } from './middleware/auth.middleware';
import { logger } from './utils/logger';
import mongoose from 'mongoose';
import { connectDatabase, disconnectDatabase, verifyTransactionTopology } from './config/database';
import { getRedisClient, closeRedis } from './config/redis';
import { getOutboundQueue, closeOutboundQueue } from './queues/outbound.queue';
import { getOutboundWorker, closeOutboundWorker } from './workers/outbound.worker';
import { getCampaignSchedulerQueue, closeCampaignSchedulerQueue } from './queues/campaignScheduler.queue';
import { getCampaignSchedulerWorker, closeCampaignSchedulerWorker } from './workers/campaignScheduler.worker';
import { campaignSchedulerService } from './services/campaign/campaignScheduler.service';
import { whatsappAccountHealthService } from './services/security/whatsappAccountHealth.service';
import { webhookReconciliationService } from './services/webhook/webhookReconciliation.service';
import { campaignReconciliationService } from './services/campaign/campaignReconciliation.service';
import { validateEnvironment } from './config/env';
import { ensureTemplateIndexes } from './models/Template';

// 1. Initialize environment variables from .env
dotenv.config();

const app = express();
const PORT = process.env.PORT || 5001;

// 2. Security Middleware
// Helmet sets HTTP security headers to protect against common web vulnerabilities
app.use(helmet());

import { getCorsOptions } from './config/cors';
export { getCorsOptions };

const corsOptions = getCorsOptions(process.env.NODE_ENV, process.env.FRONTEND_URL);
app.use(cors(corsOptions));
app.options('*', cors(corsOptions));

// Body parser: Meta webhooks send application/json payloads
// Preserve exact rawBody Buffer for cryptographic HMAC-SHA256 signature verification
app.use(
  express.json({
    limit: '10mb',
    verify: (req: any, _res, buf) => {
      req.rawBody = buf;
    },
  })
);
app.use(express.urlencoded({ extended: true }));

// 3. Health check endpoints (Liveness, Readiness, and Operational Metrics)
// Liveness: Confirms Node.js process is alive (does NOT fail on transient DB drops)
const livenessHandler = (_req: Request, res: Response) => {
  res.status(200).json({
    status: 'ok',
    service: 'wababa-whatsapp-webhook',
    uptime: process.uptime(),
    timestamp: new Date().toISOString(),
  });
};
app.get('/health/live', livenessHandler);
app.get('/health/liveness', livenessHandler);

// Readiness: Confirms database dependency is connected and ready
const readinessHandler = (_req: Request, res: Response) => {
  const isDbConnected = mongoose.connection.readyState === 1;
  if (!isDbConnected) {
    res.status(503).json({
      status: 'unready',
      service: 'wababa-whatsapp-webhook',
      uptime: process.uptime(),
      timestamp: new Date().toISOString(),
      database: { connected: false },
      error: 'Database is not connected',
    });
    return;
  }
  res.status(200).json({
    status: 'ready',
    service: 'wababa-whatsapp-webhook',
    uptime: process.uptime(),
    timestamp: new Date().toISOString(),
    database: { connected: true },
  });
};
app.get('/health/ready', readinessHandler);
app.get('/health/readiness', readinessHandler);

// Combined Health endpoint (preserves full backward compatibility with monitoring consumers)
app.get('/health', async (_req: Request, res: Response) => {
  const isDbConnected = mongoose.connection.readyState === 1;
  const statusCode = isDbConnected ? 200 : 503;
  try {
    const metrics = isDbConnected ? await webhookReconciliationService.getWebhookMetrics() : null;
    res.status(statusCode).json({
      status: isDbConnected ? 'ok' : 'degraded',
      service: 'wababa-whatsapp-webhook',
      uptime: process.uptime(),
      timestamp: new Date().toISOString(),
      database: {
        connected: isDbConnected,
      },
      metrics,
    });
  } catch (err: any) {
    res.status(statusCode).json({
      status: isDbConnected ? 'ok' : 'degraded',
      service: 'wababa-whatsapp-webhook',
      uptime: process.uptime(),
      timestamp: new Date().toISOString(),
      database: {
        connected: isDbConnected,
      },
      metricsError: err?.message,
    });
  }
});

// 4. Route Mounting
// Authentication & Identity routes (public signup & login, protected me & api-keys)
app.use('/api/auth', authRoutes);

// Meta WhatsApp Tech Provider Compliance & Legal routes
// Public endpoints required for Meta App Review, Privacy Policy, Terms, and Data Deletion Callback
app.use('/api/compliance', complianceRoutes);

// Meta WhatsApp Webhooks
// GET  /webhooks/whatsapp -> Meta challenge verification
// POST /webhooks/whatsapp -> Meta message/status events (verified by X-Hub-Signature-256 HMAC-SHA256)
app.use('/webhooks/whatsapp', whatsappWebhookRoutes);

// Protected Multi-tenant API routes
// All routes below require cryptographically verified identity (JWT or API Key)
// and strictly enforce tenant isolation and role permissions.
app.use('/api/whatsapp/onboarding', authenticate, requireRole('ADMIN'), whatsappOnboardingRoutes);
app.use('/api/whatsapp/phone-numbers', authenticate, requireRole('ADMIN'), whatsappPhoneNumberRoutes);
app.use('/api/whatsapp/templates', authenticate, templateRoutes);
app.use('/api/whatsapp', authenticate, whatsappOutboundRoutes);
app.use('/api/templates', authenticate, templateRoutes);
app.use('/api/campaigns', authenticate, campaignRoutes);
app.use('/api/segments', authenticate, segmentRoutes);
app.use('/api/contacts', authenticate, contactRoutes);
app.use('/api/inbox', authenticate, inboxRoutes);
app.use('/api/orders', authenticate, orderRoutes);
app.use('/api/responses', authenticate, responseRoutes);
app.use('/api/follow-ups', authenticate, followUpRoutes);
app.use('/api/auto-replies', authenticate, autoReplyRoutes);
app.use('/api/interactive-experiences', authenticate, interactiveExperienceRoutes);
app.use('/api/analytics', authenticate, analyticsRoutes);
app.use('/api/billing', authenticate, requireRole('ADMIN'), billingRoutes);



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
    // 1. Enforce strict cryptographic secrets and configuration validation
    validateEnvironment();

    await connectDatabase({ skipTopologyCheck: true });
    await Promise.all([
      verifyTransactionTopology(),
      ensureTemplateIndexes({ throwOnDisconnected: true, mode: 'validate' }),
    ]);
    getRedisClient();
    getOutboundQueue();
    getOutboundWorker();
    getCampaignSchedulerQueue();
    getCampaignSchedulerWorker();
    campaignSchedulerService.start();
    whatsappAccountHealthService.startPeriodicSweep();
    webhookReconciliationService.startPeriodicSweeper(30000);
    campaignReconciliationService.startPeriodicSweeper(60000, 10);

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
    logger.error('Server startup aborted due to initialization error:', error);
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
        campaignReconciliationService.stopPeriodicSweeper();
        webhookReconciliationService.stopPeriodicSweeper();
        whatsappAccountHealthService.stopPeriodicSweep();
        await campaignSchedulerService.stop();
        await closeCampaignSchedulerWorker();
        await closeCampaignSchedulerQueue();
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
      campaignReconciliationService.stopPeriodicSweeper();
      webhookReconciliationService.stopPeriodicSweeper();
      whatsappAccountHealthService.stopPeriodicSweep();
      await campaignSchedulerService.stop();
      await closeCampaignSchedulerWorker();
      await closeCampaignSchedulerQueue();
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

// Start server only when run directly and not in test environment
if (process.env.NODE_ENV !== 'test') {
  startServer();
}

export { app, startServer, handleShutdown };
export default app;

