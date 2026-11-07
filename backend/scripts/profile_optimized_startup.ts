/**
 * Startup Performance Measurement Tool for Oxiro Backend (Optimized)
 * Measures each individual stage with high-precision hrtime.
 */
import { performance } from 'perf_hooks';
import http from 'http';

async function runTrial(trialIndex: number) {
  console.log(`\n======================================================`);
  console.log(`⏱️  RUNNING OPTIMIZED STARTUP TRIAL ${trialIndex + 1}...`);
  console.log(`======================================================`);

  const t0 = performance.now();

  // 1. Env loading
  const tEnvStart = performance.now();
  const dotenv = await import('dotenv');
  dotenv.config();
  const tEnvEnd = performance.now();

  // 2. Validate env
  const tValEnvStart = performance.now();
  const { validateEnvironment } = await import('../src/config/env');
  validateEnvironment();
  const tValEnvEnd = performance.now();

  // 3. Import Express & Routes / Middlewares
  const tImportStart = performance.now();
  const express = (await import('express')).default;
  const helmet = (await import('helmet')).default;
  const cors = (await import('cors')).default;
  const { getCorsOptions } = await import('../src/config/cors');

  const app = express();
  app.use(helmet());
  const corsOptions = getCorsOptions(process.env.NODE_ENV, process.env.FRONTEND_URL);
  app.use(cors(corsOptions));
  app.use(express.json({ limit: '10mb' }));
  app.use(express.urlencoded({ extended: true }));

  // Import routes
  const [
    authRoutes,
    complianceRoutes,
    whatsappWebhookRoutes,
    whatsappOnboardingRoutes,
    whatsappPhoneNumberRoutes,
    templateRoutes,
    whatsappOutboundRoutes,
    campaignRoutes,
    segmentRoutes,
    contactRoutes,
    inboxRoutes,
    orderRoutes,
    responseRoutes,
    followUpRoutes,
    autoReplyRoutes,
    interactiveExperienceRoutes,
    analyticsRoutes,
    billingRoutes,
  ] = await Promise.all([
    import('../src/routes/auth.routes').then((m) => m.default),
    import('../src/routes/compliance.routes').then((m) => m.default),
    import('../src/routes/whatsapp.webhook').then((m) => m.default),
    import('../src/routes/whatsapp.onboarding').then((m) => m.default),
    import('../src/routes/whatsappPhoneNumber.routes').then((m) => m.default),
    import('../src/routes/template.routes').then((m) => m.default),
    import('../src/routes/whatsapp.outbound').then((m) => m.default),
    import('../src/routes/campaign.routes').then((m) => m.default),
    import('../src/routes/segment.routes').then((m) => m.default),
    import('../src/routes/contact.routes').then((m) => m.default),
    import('../src/routes/inbox.routes').then((m) => m.default),
    import('../src/routes/order.routes').then((m) => m.default),
    import('../src/routes/response.routes').then((m) => m.default),
    import('../src/routes/followUp.routes').then((m) => m.default),
    import('../src/routes/autoReply.routes').then((m) => m.default),
    import('../src/routes/interactiveExperience.routes').then((m) => m.default),
    import('../src/routes/analytics.routes').then((m) => m.default),
    import('../src/routes/billing.routes').then((m) => m.default),
  ]);

  const { authenticate, requireRole } = await import('../src/middleware/auth.middleware');

  app.use('/api/auth', authRoutes);
  app.use('/api/compliance', complianceRoutes);
  app.use('/webhooks/whatsapp', whatsappWebhookRoutes);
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

  const mongoose = (await import('mongoose')).default;
  app.get('/health/ready', (_req, res) => {
    const isDbConnected = mongoose.connection.readyState === 1;
    res.status(isDbConnected ? 200 : 503).json({ status: isDbConnected ? 'ready' : 'unready' });
  });

  const tImportEnd = performance.now();

  // Modules for services
  const { connectDatabase, disconnectDatabase, verifyTransactionTopology } = await import('../src/config/database');
  const { ensureTemplateIndexes } = await import('../src/models/Template');
  const { getRedisClient, ensureAllRedisResourcesReady, closeRedis } = await import('../src/config/redis');
  const { getOutboundQueue, closeOutboundQueue } = await import('../src/queues/outbound.queue');
  const { getOutboundWorker, closeOutboundWorker } = await import('../src/workers/outbound.worker');
  const { getCampaignSchedulerQueue, closeCampaignSchedulerQueue } = await import('../src/queues/campaignScheduler.queue');
  const { getCampaignSchedulerWorker, closeCampaignSchedulerWorker } = await import('../src/workers/campaignScheduler.worker');
  const { campaignSchedulerService } = await import('../src/services/campaign/campaignScheduler.service');
  const { whatsappAccountHealthService } = await import('../src/services/security/whatsappAccountHealth.service');
  const { webhookReconciliationService } = await import('../src/services/webhook/webhookReconciliation.service');
  const { campaignReconciliationService } = await import('../src/services/campaign/campaignReconciliation.service');

  // 4. Concurrent Database & Redis/BullMQ Initialization
  const tParallelStart = performance.now();

  let tMongoConnMs = 0;
  let tDbValidationMs = 0;
  let tRedisInitMs = 0;

  const initResults = await Promise.allSettled([
    // Database branch: connect then parallel topology + index verification
    (async () => {
      const tM0 = performance.now();
      await connectDatabase({ skipTopologyCheck: true });
      tMongoConnMs = performance.now() - tM0;

      const tV0 = performance.now();
      const dbValidationResults = await Promise.allSettled([
        verifyTransactionTopology(),
        ensureTemplateIndexes({ throwOnDisconnected: true, mode: 'validate' }),
      ]);
      const dbValidationFailure = dbValidationResults.find((r) => r.status === 'rejected');
      if (dbValidationFailure && dbValidationFailure.status === 'rejected') {
        throw dbValidationFailure.reason;
      }
      tDbValidationMs = performance.now() - tV0;
    })(),

    // Redis & BullMQ branch: connect client, queues, workers
    (async () => {
      const tR0 = performance.now();
      await ensureAllRedisResourcesReady([
        getOutboundQueue(),
        getCampaignSchedulerQueue(),
      ]);
      tRedisInitMs = performance.now() - tR0;
    })(),
  ]);

  const initFailure = initResults.find((r) => r.status === 'rejected');
  if (initFailure && initFailure.status === 'rejected') {
    throw initFailure.reason;
  }

  const tParallelEnd = performance.now();

  // 5. Worker Activation & Sweepers
  // BullMQ workers start strictly after MongoDB connection, topology, and index checks resolve
  getOutboundWorker();
  getCampaignSchedulerWorker();

  const tSweepStart = performance.now();
  campaignSchedulerService.start();
  whatsappAccountHealthService.startPeriodicSweep();
  webhookReconciliationService.startPeriodicSweeper(30000);
  campaignReconciliationService.startPeriodicSweeper(60000, 10);
  const tSweepEnd = performance.now();

  // 6. Server Bind
  const tBindStart = performance.now();
  const PORT = 5001;
  const server = app.listen(PORT);
  await new Promise<void>((resolve) => {
    server.once('listening', () => resolve());
  });
  const tBindEnd = performance.now();

  // 7. Health Check round trip
  const tHealthStart = performance.now();
  const healthRes = await new Promise<{ statusCode?: number }>((resolve, reject) => {
    http.get(`http://localhost:${PORT}/health/ready`, (res) => {
      res.resume();
      resolve({ statusCode: res.statusCode });
    }).on('error', reject);
  });
  const tHealthEnd = performance.now();

  const totalTime = performance.now() - t0;

  // Cleanup trial
  await new Promise<void>((resolve) => server.close(() => resolve()));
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

  const result = {
    envLoadMs: tEnvEnd - tEnvStart,
    envValidateMs: tValEnvEnd - tValEnvStart,
    routesAndMiddlewareMs: tImportEnd - tImportStart,
    mongoConnectMs: tMongoConnMs,
    dbValidationMs: tDbValidationMs,
    redisInitMs: tRedisInitMs,
    parallelInitDurationMs: tParallelEnd - tParallelStart,
    sweepersStartMs: tSweepEnd - tSweepStart,
    serverBindMs: tBindEnd - tBindStart,
    healthProbeMs: tHealthEnd - tHealthStart,
    totalStartupMs: totalTime,
    healthStatusCode: healthRes.statusCode,
  };

  console.log(`1. Environment Loading:                   ${result.envLoadMs.toFixed(2)} ms`);
  console.log(`2. Environment Validation:                ${result.envValidateMs.toFixed(2)} ms`);
  console.log(`3. Routes & Middleware Setup:             ${result.routesAndMiddlewareMs.toFixed(2)} ms`);
  console.log(`4. Parallel DB & Redis Initialization:    ${result.parallelInitDurationMs.toFixed(2)} ms`);
  console.log(`   - MongoDB TLS Connection:              ${result.mongoConnectMs.toFixed(2)} ms`);
  console.log(`   - Concurrent Topology + Index Check:   ${result.dbValidationMs.toFixed(2)} ms`);
  console.log(`   - Concurrent Redis & Queues:           ${result.redisInitMs.toFixed(2)} ms`);
  console.log(`5. Background Sweepers Start:             ${result.sweepersStartMs.toFixed(2)} ms`);
  console.log(`6. Server Bind / Listen:                 ${result.serverBindMs.toFixed(2)} ms`);
  console.log(`7. Health Check Probe (/ready):          ${result.healthProbeMs.toFixed(2)} ms (HTTP ${result.healthStatusCode})`);
  console.log(`------------------------------------------------------`);
  console.log(`🏁 Total Measured Startup Time:           ${result.totalStartupMs.toFixed(2)} ms`);
  console.log(`======================================================`);

  return result;
}

async function main() {
  const results = [];
  for (let i = 0; i < 3; i++) {
    const res = await runTrial(i);
    results.push(res);
    await new Promise((r) => setTimeout(r, 1000));
  }

  console.log('\n======================================================');
  console.log('📊 OPTIMIZED STARTUP SUMMARY (3 TRIALS)');
  console.log('======================================================');
  const totals = results.map((r) => r.totalStartupMs);
  const avg = totals.reduce((a, b) => a + b, 0) / totals.length;
  totals.sort((a, b) => a - b);
  const median = totals[1];

  console.log(`Trial 1: ${results[0].totalStartupMs.toFixed(2)} ms`);
  console.log(`Trial 2: ${results[1].totalStartupMs.toFixed(2)} ms`);
  console.log(`Trial 3: ${results[2].totalStartupMs.toFixed(2)} ms`);
  console.log(`Median:  ${median.toFixed(2)} ms`);
  console.log(`Average: ${avg.toFixed(2)} ms`);
  console.log('======================================================\n');
}

main().catch((err) => {
  console.error('Measurement failed:', err);
  process.exit(1);
});
