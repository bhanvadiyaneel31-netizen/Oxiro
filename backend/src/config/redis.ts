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

export async function closeRedis(): Promise<void> {
  if (redisClient) {
    try {
      await redisClient.quit();
    } catch {
      redisClient.disconnect();
    } finally {
      redisClient = null;
      isConnected = false;
    }
  }
}
