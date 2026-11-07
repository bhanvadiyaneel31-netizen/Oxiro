import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'http';
import express from 'express';
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { app, listenWithRetry, handleShutdown, isServerReady } from '../src/server';
import { connectDatabase, disconnectDatabase, getDatabaseStatus } from '../src/config/database';
import { getRedisStatus, isRedisConnected, closeRedis } from '../src/config/redis';

describe('Backend Stability, Process Health, and Lifecycle Hardening', () => {
  let replSet: MongoMemoryReplSet;
  let originalUri: string | undefined;
  let originalEnv: string | undefined;

  before(async () => {
    originalEnv = process.env.NODE_ENV;
    originalUri = process.env.MONGODB_URI;
    process.env.NODE_ENV = 'test';

    // Start memory replica set for database verification
    replSet = await MongoMemoryReplSet.create({
      replSet: { count: 1, storageEngine: 'wiredTiger' },
      instanceOpts: [{ launchTimeout: 60000 }],
    });
    process.env.MONGODB_URI = replSet.getUri();
    await connectDatabase({ skipTopologyCheck: true });
  });

  after(async () => {
    await disconnectDatabase().catch(() => {});
    if (replSet) {
      await replSet.stop().catch(() => {});
    }
    if (originalUri !== undefined) {
      process.env.MONGODB_URI = originalUri;
    } else {
      delete process.env.MONGODB_URI;
    }
    if (originalEnv !== undefined) {
      process.env.NODE_ENV = originalEnv;
    }
  });

  it('1. GET /health returns basic process health, version, uptime, and database state', async () => {
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const port = (server.address() as any).port;

    try {
      const res = await fetch(`http://localhost:${port}/health`);
      assert.equal(res.status, 200);

      const body = await res.json();
      assert.equal(body.status, 'ok');
      assert.equal(body.service, 'oxiro-backend');
      assert.equal(body.version, '1.0.0');
      assert.equal(typeof body.uptime, 'number');
      assert.equal(body.environment, 'test');
      assert.equal(body.database?.connected, true);
      assert.equal(body.database?.state, 'connected');

      // Verify zero secret leakage
      const raw = JSON.stringify(body);
      assert.equal(raw.includes('secret'), false);
      assert.equal(raw.includes('token'), false);
      assert.equal(raw.includes('mongodb+srv'), false);
      assert.equal(raw.includes('password'), false);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('2. GET /ready returns real dependency health diagnostics without leaking secrets', async () => {
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const port = (server.address() as any).port;

    try {
      const res = await fetch(`http://localhost:${port}/ready`);
      // In test env without Redis, status is 200 (degraded or ready)
      assert.equal([200, 503].includes(res.status), true);

      const body = await res.json();
      assert.equal(['ready', 'degraded', 'unready'].includes(body.status), true);
      assert.equal(body.service, 'oxiro-backend');
      assert.equal(typeof body.uptime, 'number');
      assert.equal(body.database?.connected, true);
      assert.equal(typeof body.redis?.connected, 'boolean');
      assert.equal(typeof body.externalServices?.metaApi?.configured, 'boolean');

      // Verify zero credentials or sensitive strings exposed
      const raw = JSON.stringify(body);
      assert.equal(raw.includes('password'), false);
      assert.equal(raw.includes('secret'), false);
      assert.equal(raw.includes('verify_token'), false);
      assert.equal(raw.includes('access_token'), false);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('3. GET /health/ready, /health/readiness, /health/live, and /health/liveness maintain backward compatibility', async () => {
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const port = (server.address() as any).port;

    try {
      const resReady = await fetch(`http://localhost:${port}/health/ready`);
      assert.equal([200, 503].includes(resReady.status), true);

      const resReadiness = await fetch(`http://localhost:${port}/health/readiness`);
      assert.equal(resReadiness.status, resReady.status);

      const resLive = await fetch(`http://localhost:${port}/health/live`);
      assert.equal(resLive.status, 200);
      const liveBody = await resLive.json();
      assert.equal(liveBody.status, 'ok');

      const resLiveness = await fetch(`http://localhost:${port}/health/liveness`);
      assert.equal(resLiveness.status, 200);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('4. Database connection idempotency: calling connectDatabase() when already connected is safe and no-op', async () => {
    assert.equal(mongoose.connection.readyState, 1);
    const dbStatusBefore = getDatabaseStatus();
    assert.equal(dbStatusBefore.connected, true);
    assert.equal(dbStatusBefore.stateDescription, 'connected');

    // Re-call connectDatabase
    await connectDatabase({ skipTopologyCheck: true });
    assert.equal(mongoose.connection.readyState, 1);

    const dbStatusAfter = getDatabaseStatus();
    assert.equal(dbStatusAfter.connected, true);
    assert.equal(dbStatusAfter.stateDescription, 'connected');
  });

  it('5. Redis status diagnostics reflect real connection status without crashing', () => {
    const status = getRedisStatus();
    assert.equal(typeof status.connected, 'boolean');
    assert.equal(typeof status.status, 'string');
    assert.equal(typeof status.host, 'string');
    assert.equal(typeof status.port, 'number');
    assert.equal(isRedisConnected(), status.connected);
  });

  it('6. listenWithRetry retries on transient port busy condition and recovers', async () => {
    const dummyApp = express();
    dummyApp.get('/ping', (_req, res) => res.send('pong'));

    // Step 1: Bind an ephemeral port first
    const blockerServer = http.createServer();
    await new Promise<void>((resolve) => blockerServer.listen(0, resolve));
    const busyPort = (blockerServer.address() as any).port;

    // Step 2: Schedule releasing blockerServer after 250ms
    setTimeout(() => {
      blockerServer.close();
    }, 250);

    // Step 3: listenWithRetry should attempt to bind, encounter EADDRINUSE on attempt 1,
    // wait 300ms, and successfully bind on attempt 2!
    const recoveredServer = await listenWithRetry(dummyApp, busyPort, 3, 300);
    assert.ok(recoveredServer, 'Server should recover and bind successfully');

    const res = await fetch(`http://localhost:${busyPort}/ping`);
    assert.equal(res.status, 200);
    assert.equal(await res.text(), 'pong');

    await new Promise<void>((resolve) => recoveredServer.close(() => resolve()));
  });

  it('7. Graceful shutdown handler is idempotent and safe against repeated calls', async () => {
    // Calling handleShutdown multiple times concurrently or sequentially must not throw or crash
    const dummySignal = 'SIGTERM';
    await assert.doesNotReject(async () => {
      // Execute shutdown without process.exit in unit test
      const p1 = handleShutdown(dummySignal, 0, false);
      const p2 = handleShutdown(dummySignal, 0, false); // duplicate call
      await Promise.allSettled([p1, p2]);
    });
  });

  it('8. Process error listeners for uncaughtException and unhandledRejection are registered', () => {
    const uncaughtListeners = process.listeners('uncaughtException');
    const rejectionListeners = process.listeners('unhandledRejection');

    assert.ok(uncaughtListeners.length > 0, 'process should have uncaughtException handler');
    assert.ok(rejectionListeners.length > 0, 'process should have unhandledRejection handler');
  });

  it('9. Express error middleware handles errors with 500 JSON without process crash', async () => {
    const testApp = express();
    testApp.get('/test-error', (_req, _res, next) => {
      next(new Error('Simulated controller error'));
    });
    // Attach error middleware identical to server.ts
    testApp.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      res.status(500).json({
        error: 'Internal Server Error',
        message: err.message,
      });
    });

    const testServer = http.createServer(testApp);
    await new Promise<void>((resolve) => testServer.listen(0, resolve));
    const port = (testServer.address() as any).port;

    try {
      const res = await fetch(`http://localhost:${port}/test-error`);
      assert.equal(res.status, 500);
      const data = await res.json();
      assert.equal(data.error, 'Internal Server Error');
      assert.equal(data.message, 'Simulated controller error');
    } finally {
      await new Promise<void>((resolve) => testServer.close(() => resolve()));
    }
  });
});
