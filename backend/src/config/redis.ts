import Redis, { RedisOptions } from 'ioredis';
import { logger } from '../utils/logger';

/**
 * ============================================================================
 * REDIS CONFIGURATION & CONNECTION MANAGER
 * ============================================================================
 * Centralized, fail-safe Redis connection for Oxiro rate limiting, caching,
 * and BullMQ coordination.
 *
 * Design Guarantees:
 * - Single persistent instance per Node process
 * - Non-blocking command timeouts (fails fast if Redis is unresponsive)
 * - Safe credential handling (never logs password or URI with auth)
 * - Graceful shutdown and disconnection hooks
 * ============================================================================
 */

let redisClient: Redis | null = null;
let isConnected = false;

export function getRedisConfig(): RedisOptions {
  const redisUrl = process.env.REDIS_URL;
  if (redisUrl) {
    return {
      connectTimeout: 2000,
      commandTimeout: 2000,
      maxRetriesPerRequest: 1,
      enableReadyCheck: true,
      retryStrategy(times) {
        // Bounded reconnect backoff
        return Math.min(times * 100, 2000);
      },
    };
  }

  return {
    host: process.env.REDIS_HOST || '127.0.0.1',
    port: process.env.REDIS_PORT ? parseInt(process.env.REDIS_PORT, 10) : 6379,
    password: process.env.REDIS_PASSWORD || undefined,
    connectTimeout: 2000,
    commandTimeout: 2000,
    maxRetriesPerRequest: 1,
    enableReadyCheck: true,
    retryStrategy(times) {
      return Math.min(times * 100, 2000);
    },
  };
}

export function getBullMQRedisConfig(): RedisOptions {
  const config = getRedisConfig();
  // BullMQ connections use blocking commands (BLMOVE/BRPOPLPUSH) waiting for jobs.
  // commandTimeout must not be set on BullMQ connections to prevent spurious timeouts when idle.
  const { commandTimeout: _ignored, ...bullConfig } = config;
  return {
    ...bullConfig,
    maxRetriesPerRequest: null,
  };
}

export function getRedisClient(): Redis {
  if (!redisClient) {
    const config = getRedisConfig();
    const redisUrl = process.env.REDIS_URL;

    if (redisUrl) {
      redisClient = new Redis(redisUrl, config);
    } else {
      redisClient = new Redis(config);
    }

    redisClient.on('connect', () => {
      isConnected = true;
      logger.info('🔴 [Redis] Connected successfully');
    });

    redisClient.on('ready', () => {
      isConnected = true;
      logger.info('🔴 [Redis] Client ready for commands');
    });

    redisClient.on('error', (err) => {
      isConnected = false;
      logger.error('❌ [Redis] Connection error:', err.message);
    });

    redisClient.on('close', () => {
      isConnected = false;
      logger.warn('⚠️ [Redis] Connection closed');
    });
  }

  return redisClient;
}

export function isRedisConnected(): boolean {
  return isConnected && redisClient?.status === 'ready';
}

export function getRedisStatus(): {
  connected: boolean;
  status: string;
  host: string;
  port: number;
} {
  const host = process.env.REDIS_HOST || '127.0.0.1';
  const port = process.env.REDIS_PORT ? parseInt(process.env.REDIS_PORT, 10) : 6379;
  return {
    connected: isRedisConnected(),
    status: redisClient ? redisClient.status : 'disconnected',
    host,
    port,
  };
}

/**
 * Ensures that the centralized Redis client is connected and ready to accept commands.
 * Resolves when the 'ready' event is received or if the client is already ready.
 * Rejects if a connection error occurs before ready, or if the connection times out.
 */
export async function ensureRedisReady(timeoutMs: number = 3000): Promise<Redis> {
  const client = getRedisClient();
  if (client.status === 'ready') {
    return client;
  }
  if (client.status === 'end') {
    throw new Error('Redis connection is ended/unreachable');
  }

  return new Promise<Redis>((resolve, reject) => {
    let timer: NodeJS.Timeout | null = null;

    const onReady = () => {
      cleanup();
      resolve(client);
    };

    const onError = (err: Error) => {
      cleanup();
      reject(err);
    };

    const onClose = () => {
      cleanup();
      reject(new Error('Redis connection closed before becoming ready'));
    };

    const onTimeout = () => {
      cleanup();
      reject(new Error(`Redis readiness timed out after ${timeoutMs}ms (current status: ${client.status})`));
    };

    function cleanup() {
      if (timer) clearTimeout(timer);
      client.removeListener('ready', onReady);
      client.removeListener('error', onError);
      client.removeListener('close', onClose);
    }

    timer = setTimeout(onTimeout, timeoutMs);
    client.once('ready', onReady);
    client.once('error', onError);
    client.once('close', onClose);
  });
}

/**
 * Awaits queue readiness with a strict bounded timeout.
 * Attaches a noop catch handler to prevent unhandled promise rejections
 * if the timeout triggers before the underlying connection settles.
 */
export async function waitForQueueReady(
  queue: { name: string; waitUntilReady: () => Promise<any> },
  timeoutMs: number = 3000
): Promise<void> {
  let timer: NodeJS.Timeout | null = null;
  const readyPromise = queue.waitUntilReady();
  // Prevent unhandled rejection if timeout rejects first
  readyPromise.catch(() => {});

  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`BullMQ Queue "${queue.name}" readiness timed out after ${timeoutMs}ms`));
    }, timeoutMs);
  });

  try {
    await Promise.race([readyPromise, timeoutPromise]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Concurrently verifies readiness for the core Redis client and all BullMQ queues
 * with a bounded timeout, guaranteeing all promises settle or reject cleanly
 * without leaving pending background connection attempts or hanging startup.
 */
export async function ensureAllRedisResourcesReady(
  queues: { name: string; waitUntilReady: () => Promise<any> }[],
  timeoutMs: number = 3000
): Promise<void> {
  await Promise.all([
    ensureRedisReady(timeoutMs),
    ...queues.map((q) => waitForQueueReady(q, timeoutMs)),
  ]);
}

export async function closeRedis(timeoutMs: number = 1500): Promise<void> {
  if (redisClient) {
    const client = redisClient;
    redisClient = null;
    isConnected = false;
    try {
      let timer: NodeJS.Timeout | null = null;
      const timeoutPromise = new Promise<void>((resolve) => {
        timer = setTimeout(() => {
          logger.warn(`⚠️ [REDIS] Redis quit timed out after ${timeoutMs}ms, forcing disconnect`);
          try {
            client.disconnect();
          } catch {
            // ignore
          }
          resolve();
        }, timeoutMs);
      });

      const quitPromise = client.quit().then(() => {
        if (timer) clearTimeout(timer);
      }).catch(() => {
        client.disconnect();
      });

      await Promise.race([quitPromise, timeoutPromise]);
    } catch {
      try {
        client.disconnect();
      } catch {
        // ignore
      }
    }
  }
}
