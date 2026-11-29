import 'dotenv/config';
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
import publicApiRoutes from './routes/publicApi.routes';
import { authenticate, requireRole } from './middleware/auth.middleware';
import { authenticatePublicApiKey } from './middleware/publicApiAuth.middleware';
import { logger } from './utils/logger';
import mongoose from 'mongoose';
import { connectDatabase, disconnectDatabase, verifyTransactionTopology, getDatabaseStatus } from './config/database';
import { getRedisClient, ensureAllRedisResourcesReady, closeRedis, isRedisConnected, getRedisStatus } from './config/redis';
import { validateEnvironment } from './config/env';
import { ensureTemplateIndexes } from './models/Template';

// Lazy dynamic worker & queue cleanup handler
let cleanupWorkersAndQueues: (() => Promise<void>) | null = null;

const initializeBackgroundWorkers = async (): Promise<void> => {
  const [
    { getOutboundWorker, closeOutboundWorker },
    { getOutboundQueue, closeOutboundQueue },
    { getCampaignSchedulerWorker, closeCampaignSchedulerWorker },
    { getCampaignSchedulerQueue, closeCampaignSchedulerQueue },
    { campaignSchedulerService },
    { whatsappAccountHealthService },
    { webhookReconciliationService },
    { campaignReconciliationService },
  ] = await Promise.all([
    import('./workers/outbound.worker'),
    import('./queues/outbound.queue'),
    import('./workers/campaignScheduler.worker'),
    import('./queues/campaignScheduler.queue'),
    import('./services/campaign/campaignScheduler.service'),
    import('./services/security/whatsappAccountHealth.service'),
    import('./services/webhook/webhookReconciliation.service'),
    import('./services/campaign/campaignReconciliation.service'),
  ]);

  getOutboundWorker();
  getCampaignSchedulerWorker();
  campaignSchedulerService.start();
  whatsappAccountHealthService.startPeriodicSweep();
  webhookReconciliationService.startPeriodicSweeper(30000);
  campaignReconciliationService.startPeriodicSweeper(60000, 10);

  cleanupWorkersAndQueues = async () => {
    try {
      campaignReconciliationService.stopPeriodicSweeper();
      webhookReconciliationService.stopPeriodicSweeper();
      whatsappAccountHealthService.stopPeriodicSweep();
      await campaignSchedulerService.stop();
    } catch (e) {
      logger.error('⚠️ [WORKERS] Error stopping sweepers:', e);
    }
    await Promise.allSettled([
      closeCampaignSchedulerWorker(1500),
      closeCampaignSchedulerQueue(1500),
      closeOutboundWorker(1500),
      closeOutboundQueue(1500),
    ]);
  };
};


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

// Handle JSON parsing errors gracefully with HTTP 400 instead of HTTP 500
app.use((err: any, _req: Request, res: Response, next: NextFunction) => {
  if (err instanceof SyntaxError && 'status' in err && (err as any).status === 400 && 'body' in err) {
    res.status(400).json({ success: false, error: 'Malformed JSON payload in request body' });
    return;
  }
  next(err);
});

// 3. Health check endpoints (Liveness, Readiness, Process Health, and Diagnostics)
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
app.get('/api/health/live', livenessHandler);
app.get('/api/health/liveness', livenessHandler);

// Readiness: Confirms database, Redis, workers, and application readiness
const readinessHandler = async (_req: Request, res: Response) => {
  const dbStatus = getDatabaseStatus();
  const redisStatus = getRedisStatus();
  const isReady = isServerReady && dbStatus.connected && (process.env.NODE_ENV !== 'production' || redisStatus.connected);

  const statusCode = isReady ? 200 : 503;
  res.status(statusCode).json({
    status: isReady ? 'ready' : 'unready',
    service: 'wababa-whatsapp-webhook',
    error: !dbStatus.connected ? 'Database is not connected' : undefined,
    uptime: process.uptime(),
    environment: process.env.NODE_ENV || 'development',
    timestamp: new Date().toISOString(),
    initialized: isServerReady,
    database: {
      connected: dbStatus.connected,
      state: dbStatus.stateDescription,
    },
    redis: {
      connected: redisStatus.connected,
      status: redisStatus.status,
    },
    workers: {
      active: isServerReady && redisStatus.connected,
    },
    externalServices: {
      metaApi: {
        configured: Boolean(
          process.env.META_APP_SECRET &&
          process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN
        ),
      },
    },
  });
};
app.get('/ready', readinessHandler);
app.get('/health/ready', readinessHandler);
app.get('/health/readiness', readinessHandler);
app.get('/api/ready', readinessHandler);
app.get('/api/health/ready', readinessHandler);
app.get('/api/health/readiness', readinessHandler);

// Basic Process Health endpoint (GET /health)
const healthHandler = async (_req: Request, res: Response) => {
  const dbStatus = getDatabaseStatus();
  const statusCode = dbStatus.connected ? 200 : 503;
  try {
    const metrics = dbStatus.connected ? await webhookReconciliationService.getWebhookMetrics() : null;
    res.status(statusCode).json({
      status: dbStatus.connected ? 'ok' : 'degraded',
      service: 'oxiro-backend',
      version: '1.0.0',
      uptime: process.uptime(),
      environment: process.env.NODE_ENV || 'development',
      timestamp: new Date().toISOString(),
      database: {
        connected: dbStatus.connected,
        state: dbStatus.stateDescription,
      },
      metrics,
    });
  } catch (err: any) {
    res.status(statusCode).json({
      status: dbStatus.connected ? 'ok' : 'degraded',
      service: 'oxiro-backend',
      version: '1.0.0',
      uptime: process.uptime(),
      environment: process.env.NODE_ENV || 'development',
      timestamp: new Date().toISOString(),
      database: {
        connected: dbStatus.connected,
        state: dbStatus.stateDescription,
      },
      metricsError: err?.message,
    });
  }
};
app.get('/health', healthHandler);
app.get('/api/health', healthHandler);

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
app.use('/api/public/v1', authenticatePublicApiKey, publicApiRoutes);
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

let server: http.Server | null = null;
let isServerReady = false;
let isShuttingDown = false;

/**
 * Binds the HTTP server with bounded retry for transient port conflicts during rapid hot reload.
 */
export const listenWithRetry = (
  appInstance: express.Application,
  port: number,
  maxRetries: number = 5,
  retryDelayMs: number = 500
): Promise<http.Server> => {
  return new Promise((resolve, reject) => {
    let attempts = 0;
    const tryListen = () => {
      attempts++;
      const s = http.createServer(appInstance);
      let isBound = false;

      s.once('error', (err: NodeJS.ErrnoException) => {
        if (!isBound && err.code === 'EADDRINUSE' && attempts < maxRetries) {
          logger.warn(`⚠️ [HTTP] Port ${port} is currently busy (attempt ${attempts}/${maxRetries}), retrying in ${retryDelayMs}ms...`);
          try {
            s.close();
          } catch {
            // ignore
          }
          setTimeout(tryListen, retryDelayMs);
        } else if (err.code === 'EADDRINUSE') {
          logger.error(`❌ [HTTP] Port ${port} is permanently in use!`);
          logger.error(`💡 Tip for macOS users: Apple AirPlay Receiver listens on port 5000 by default.`);
          logger.error(`   Disable AirPlay Receiver in System Settings > General > AirDrop & AirPlay, or set PORT in .env.`);
          reject(err);
        } else {
          logger.error('❌ [HTTP] Server startup error:', err);
          reject(err);
        }
      });

      s.listen(port, () => {
        isBound = true;
        resolve(s);
      });
    };
    tryListen();
  });
};

// 7. Start the server
const startServer = async () => {
  const bootStartTime = Date.now();
  const getElapsed = () => `+${Date.now() - bootStartTime}ms`;
  console.log(`[BOOT] 🚀 Starting Oxiro backend initialization (PID: ${process.pid})...`);

  try {
    // 1. Enforce strict cryptographic secrets and configuration validation
    logger.info(`[BOOT 1/5] (${getElapsed()}) Loading environment and validating configuration...`);
    validateEnvironment();

    // 2. Early HTTP listener binding so /health/live responds immediately
    const targetPort = parseInt(String(PORT), 10) || 5001;
    logger.info(`[BOOT 2/5] (${getElapsed()}) Binding HTTP listener on port ${targetPort}...`);
    server = await listenWithRetry(app, targetPort);
    logger.info(`✅ [HTTP] (${getElapsed()}) HTTP listener active on port ${targetPort} (PID: ${process.pid})`);

    // 3. Concurrently initialize Database and Redis connections
    logger.info(`[BOOT 3/5] (${getElapsed()}) Initializing database and Redis connections concurrently...`);

    const [dbResult, redisResult] = await Promise.allSettled([
      (async () => {
        const dbStart = Date.now();
        logger.info(`🔌 [DATABASE] (${getElapsed()}) Connecting to MongoDB Atlas...`);
        await connectDatabase({ skipTopologyCheck: true });
        
        // Non-blocking topology and index checks with safe fallback
        const topologyCheck = verifyTransactionTopology().catch((err) => {
          logger.warn(`⚠️ [DATABASE] Topology check warning: ${err.message}`);
          return false;
        });

        // Bounded template index validation: max 4000ms so it cannot stall startup
        const templateIndexCheck = Promise.race([
          ensureTemplateIndexes({ throwOnDisconnected: true, mode: 'validate' }),
          new Promise<void>((_, reject) =>
            setTimeout(() => reject(new Error('Template index validation timed out (4000ms)')), 4000)
          ),
        ]).catch((err) => {
          logger.warn(`⚠️ [DATABASE] Template index check warning: ${err.message}`);
        });

        await Promise.allSettled([topologyCheck, templateIndexCheck]);
        logger.info(`✅ [DATABASE] (${getElapsed()}) MongoDB connected and verified in ${Date.now() - dbStart}ms`);
      })(),

      (async () => {
        const redisStart = Date.now();
        logger.info(`🔴 [REDIS] (${getElapsed()}) Connecting to Redis...`);
        const redisTimeoutMs = Number(process.env.REDIS_TIMEOUT_MS) || 3000;
        await ensureAllRedisResourcesReady([], redisTimeoutMs);
        logger.info(`✅ [REDIS] (${getElapsed()}) Redis client verified ready in ${Date.now() - redisStart}ms`);
      })(),
    ]);

    // Check DB status - database is strictly required
    if (dbResult.status === 'rejected') {
      logger.error(`❌ [BOOT] Fatal MongoDB connection failure: ${dbResult.reason?.message || dbResult.reason}`);
      throw dbResult.reason;
    }

    // Check Redis status - optional in non-production, mandatory in production
    let redisReady = redisResult.status === 'fulfilled';
    if (!redisReady) {
      const redisErr = redisResult.status === 'rejected' ? redisResult.reason : new Error('Redis initialization failed');
      if (process.env.NODE_ENV === 'production') {
        throw redisErr;
      }
      logger.warn(`⚠️ [REDIS] (${getElapsed()}) Redis is unavailable (${redisErr.message}). Operating in degraded mode (queues paused).`);
    }

    // 4. Activate background workers and sweepers (lazy dynamic loading)
    logger.info(`[BOOT 4/5] (${getElapsed()}) Configuring background workers and sweepers...`);
    if (redisReady) {
      await initializeBackgroundWorkers();
      logger.info(`👷 [WORKERS] (${getElapsed()}) Background workers and reconciliation sweepers started`);
    } else {
      logger.warn(`⚠️ [WORKERS] (${getElapsed()}) Queue workers skipped because Redis is offline`);
    }

    isServerReady = true;

    // 5. Final startup confirmation
    const totalBootTime = Date.now() - bootStartTime;
    logger.info(`[BOOT 5/5] (🎉 ${totalBootTime}ms) Startup complete! Server listening on port ${targetPort}`);
    logger.info(`🚀 [HTTP] Oxiro WhatsApp SaaS Backend running on http://localhost:${targetPort}`);
    logger.info(`📡 [HTTP] Webhook URL: http://localhost:${targetPort}/webhooks/whatsapp`);
    logger.info(`🔒 [HTTP] Verify Token configured: ${process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN ? 'YES' : 'NO (WARNING: Missing WHATSAPP_WEBHOOK_VERIFY_TOKEN)'}`);
    logger.info(`✅ [READY] Backend initialization complete in ${totalBootTime}ms and ready to accept traffic`);

  } catch (error) {
    logger.error('❌ [BOOT] Server startup aborted due to initialization error:', error);
    try {
      if (server) {
        if (typeof (server as any).closeAllConnections === 'function') {
          (server as any).closeAllConnections();
        }
        await new Promise<void>((resolve) => server!.close(() => resolve()));
      }
      if (cleanupWorkersAndQueues) {
        await cleanupWorkersAndQueues();
      }
      await closeRedis(1500);
      await disconnectDatabase(1500);
    } catch (cleanupErr) {
      logger.error('⚠️ [BOOT] Error cleaning up resources after failed startup:', cleanupErr);
    }
    process.exit(1);
  }
};

// 8. Graceful shutdown handling
const handleShutdown = async (
  signal: string,
  exitCode: number = 0,
  shouldExit: boolean = true
): Promise<void> => {
  if (isShuttingDown) {
    logger.warn(`⚠️ [SHUTDOWN] Already shutting down. Ignoring duplicate ${signal} signal.`);
    return;
  }
  isShuttingDown = true;
  isServerReady = false;
  logger.info(`🛑 [SHUTDOWN] Received ${signal}. Shutting down gracefully...`);

  // Fail-safe hard exit timer if connections don't settle within 3500ms
  let forceExitTimer: NodeJS.Timeout | null = null;
  if (shouldExit) {
    forceExitTimer = setTimeout(() => {
      logger.warn('⚠️ [SHUTDOWN] Graceful shutdown exceeded 3500ms timeout. Forcing process exit.');
      process.exit(exitCode || 1);
    }, 3500);
    forceExitTimer.unref();
  }

  // 1. Stop HTTP server and close connections
  if (server) {
    try {
      if (typeof (server as any).closeAllConnections === 'function') {
        (server as any).closeAllConnections();
      }
      await new Promise<void>((resolve) => {
        server!.close(() => {
          logger.info('✅ [HTTP] HTTP server stopped accepting connections.');
          resolve();
        });
      });
    } catch (httpErr) {
      logger.error('⚠️ [SHUTDOWN] Error closing HTTP server:', httpErr);
    }
  }

  // 2. Stop sweepers and close BullMQ workers and queues
  if (cleanupWorkersAndQueues) {
    try {
      await cleanupWorkersAndQueues();
      logger.info('✅ [WORKERS] BullMQ workers, queues, and sweepers closed.');
    } catch (workerErr) {
      logger.error('⚠️ [SHUTDOWN] Error closing workers/queues:', workerErr);
    }
  }

  // 4. Close Redis client
  try {
    await closeRedis(1500);
    logger.info('✅ [REDIS] Redis client closed.');
  } catch (redisErr) {
    logger.error('⚠️ [SHUTDOWN] Error closing Redis:', redisErr);
  }

  // 5. Disconnect MongoDB
  try {
    await disconnectDatabase(1500);
    logger.info('✅ [DATABASE] MongoDB disconnected cleanly.');
  } catch (dbErr) {
    logger.error('⚠️ [SHUTDOWN] Error disconnecting MongoDB:', dbErr);
  }

  if (forceExitTimer) {
    clearTimeout(forceExitTimer);
  }
  logger.info('👋 [SHUTDOWN] Graceful shutdown completed.');
  if (shouldExit) {
    process.exit(exitCode);
  }
};

process.on('SIGTERM', () => handleShutdown('SIGTERM', 0));
process.on('SIGINT', () => handleShutdown('SIGINT', 0));
process.on('SIGUSR2', () => handleShutdown('SIGUSR2', 0));

process.on('uncaughtException', (err: Error) => {
  logger.error('💥 [PROCESS] Fatal uncaughtException:', {
    name: err.name,
    message: err.message,
    stack: err.stack,
  });
  handleShutdown('uncaughtException', 1);
});

process.on('unhandledRejection', (reason: unknown) => {
  logger.error('💥 [PROCESS] Unhandled promise rejection:', {
    reason: reason instanceof Error ? { name: reason.name, message: reason.message, stack: reason.stack } : reason,
  });
  if (process.env.NODE_ENV === 'production') {
    handleShutdown('unhandledRejection', 1);
  }
});

// Start server only when run directly and not in test environment
if (process.env.NODE_ENV !== 'test') {
  startServer();
}

export { app, server, startServer, handleShutdown, isServerReady, isShuttingDown };
export default app;

