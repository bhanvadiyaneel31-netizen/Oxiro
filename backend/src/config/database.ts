import mongoose from 'mongoose';
import { logger } from '../utils/logger';

/**
 * Sanitizes error messages to prevent accidental leaking of credentials in connection strings.
 */
const sanitizeErrorMessage = (error: unknown): string => {
  if (error instanceof Error) {
    return error.message.replace(/(mongodb(?:\+srv)?:\/\/[^:]+:)([^@]+)(@)/gi, '$1***$3');
  }
  return typeof error === 'string'
    ? error.replace(/(mongodb(?:\+srv)?:\/\/[^:]+:)([^@]+)(@)/gi, '$1***$3')
    : 'Unknown database error';
};

// Setup connection lifecycle event handlers
mongoose.connection.on('error', (err) => {
  logger.error(`❌ [DATABASE] MongoDB connection error: ${sanitizeErrorMessage(err)}`);
});

mongoose.connection.on('disconnected', () => {
  logger.warn('⚠️ [DATABASE] MongoDB disconnected');
});

mongoose.connection.on('reconnected', () => {
  logger.info('🔄 [DATABASE] MongoDB reconnected successfully');
});

import { inboundLedgerService } from '../services/webhook/inboundLedger.service';

/**
 * Returns clean database status information for diagnostics and readiness endpoints.
 */
export const getDatabaseStatus = (): {
  connected: boolean;
  readyState: number;
  stateDescription: string;
} => {
  const readyState = mongoose.connection.readyState;
  const states: Record<number, string> = {
    0: 'disconnected',
    1: 'connected',
    2: 'connecting',
    3: 'disconnecting',
  };
  return {
    connected: readyState === 1,
    readyState,
    stateDescription: states[readyState] || 'unknown',
  };
};

/**
 * Verifies that the connected MongoDB topology supports multi-document transactions.
 * In production (NODE_ENV === 'production') or when ENFORCE_TRANSACTIONS is set,
 * multi-document transactions are strictly mandatory.
 */
export const verifyTransactionTopology = async (): Promise<boolean> => {
  const supportsTransactions = await inboundLedgerService.supportsTransactions();
  if (!supportsTransactions) {
    const errorMsg =
      '❌ [DATABASE] FATAL: Production requires MongoDB replica set with multi-document transaction support. Standalone MongoDB topology is not permitted.';
    if (process.env.NODE_ENV === 'production' || process.env.ENFORCE_TRANSACTIONS === 'true') {
      logger.error(errorMsg);
      throw new Error(
        'Production requires MongoDB replica set with multi-document transaction support. Standalone MongoDB topology is not permitted.'
      );
    }
    logger.warn(
      '⚠️ [DATABASE] Connected to Standalone MongoDB without replica set transaction support. (Allowed only in non-production test/development)'
    );
    return false;
  }
  logger.info('✅ [DATABASE] Verified MongoDB replica set with multi-document transaction support.');
  return true;
};

export interface ConnectDatabaseOptions {
  skipTopologyCheck?: boolean;
}

let connectionPromise: Promise<void> | null = null;

/**
 * Connects to MongoDB Atlas using Mongoose.
 * Guarantees idempotency: prevents duplicate simultaneous connection calls.
 * Fails safely if MONGODB_URI is missing or if connection fails.
 */
export const connectDatabase = async (options?: ConnectDatabaseOptions): Promise<void> => {
  // If already connected, no-op immediately
  if (mongoose.connection.readyState === 1) {
    logger.info('✅ [DATABASE] Already connected to MongoDB');
    if (!options?.skipTopologyCheck) {
      await verifyTransactionTopology();
    }
    return;
  }

  // If a connection attempt is actively pending, await that exact promise
  if (connectionPromise && mongoose.connection.readyState === 2) {
    logger.info('⏳ [DATABASE] Awaiting existing in-flight MongoDB connection attempt...');
    await connectionPromise;
    if (!options?.skipTopologyCheck) {
      await verifyTransactionTopology();
    }
    return;
  }

  const mongoUri = process.env.MONGODB_URI;

  if (!mongoUri || mongoUri.trim() === '') {
    logger.error('❌ [DATABASE] Configuration error: MONGODB_URI environment variable is missing.');
    throw new Error('MONGODB_URI is not defined in environment variables');
  }

  connectionPromise = (async () => {
    try {
      const serverSelectionTimeoutMS = Number(process.env.MONGO_TIMEOUT_MS) || 5000;
      const shouldAutoIndex = process.env.MONGO_AUTO_INDEX === 'true';

      logger.info(`🔌 [DATABASE] Connecting to MongoDB (timeout: ${serverSelectionTimeoutMS}ms, autoIndex: ${shouldAutoIndex})...`);
      await mongoose.connect(mongoUri, {
        serverSelectionTimeoutMS,
        connectTimeoutMS: serverSelectionTimeoutMS,
        autoIndex: shouldAutoIndex,
        autoCreate: shouldAutoIndex,
      });
      logger.info('✅ [DATABASE] MongoDB connected successfully');
    } catch (error) {
      logger.error('❌ [DATABASE] MongoDB connection failed');
      if (process.env.NODE_ENV !== 'production') {
        logger.debug(`[DATABASE] Connection error details: ${sanitizeErrorMessage(error)}`);
      }
      throw error;
    } finally {
      connectionPromise = null;
    }
  })();

  await connectionPromise;

  if (!options?.skipTopologyCheck) {
    await verifyTransactionTopology();
  }
};

/**
 * Cleanly disconnects from MongoDB (used during graceful shutdown).
 * Implements bounded timeout to prevent hanging the shutdown process.
 */
export const disconnectDatabase = async (timeoutMs: number = 2000): Promise<void> => {
  if (mongoose.connection.readyState !== 0) {
    try {
      logger.info('🔌 [DATABASE] Disconnecting from MongoDB...');
      let timer: NodeJS.Timeout | null = null;
      const timeoutPromise = new Promise<void>((resolve) => {
        timer = setTimeout(() => {
          logger.warn(`⚠️ [DATABASE] Disconnect timed out after ${timeoutMs}ms, forcing close`);
          resolve();
        }, timeoutMs);
      });
      const disconnectPromise = mongoose.disconnect().then(() => {
        if (timer) clearTimeout(timer);
      });
      await Promise.race([disconnectPromise, timeoutPromise]);
      logger.info('✅ [DATABASE] Disconnected from MongoDB');
    } catch (err: any) {
      logger.error('❌ [DATABASE] Error during MongoDB disconnection:', sanitizeErrorMessage(err));
    }
  }
};
