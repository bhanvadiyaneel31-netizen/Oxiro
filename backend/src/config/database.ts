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
  logger.error(`❌ MongoDB connection error: ${sanitizeErrorMessage(err)}`);
});

mongoose.connection.on('disconnected', () => {
  logger.warn('⚠️ MongoDB disconnected');
});

mongoose.connection.on('reconnected', () => {
  logger.info('🔄 MongoDB reconnected successfully');
});

import { inboundLedgerService } from '../services/webhook/inboundLedger.service';

/**
 * Verifies that the connected MongoDB topology supports multi-document transactions.
 * In production (NODE_ENV === 'production') or when ENFORCE_TRANSACTIONS is set,
 * multi-document transactions are strictly mandatory.
 */
export const verifyTransactionTopology = async (): Promise<boolean> => {
  const supportsTransactions = await inboundLedgerService.supportsTransactions();
  if (!supportsTransactions) {
    const errorMsg =
      '❌ FATAL: Production requires MongoDB replica set with multi-document transaction support. Standalone MongoDB topology is not permitted.';
    if (process.env.NODE_ENV === 'production' || process.env.ENFORCE_TRANSACTIONS === 'true') {
      logger.error(errorMsg);
      throw new Error(
        'Production requires MongoDB replica set with multi-document transaction support. Standalone MongoDB topology is not permitted.'
      );
    }
    logger.warn(
      '⚠️ [Topology] Connected to Standalone MongoDB without replica set transaction support. (Allowed only in non-production test/development)'
    );
    return false;
  }
  logger.info('✅ [Topology] Verified MongoDB replica set with multi-document transaction support.');
  return true;
};

export interface ConnectDatabaseOptions {
  skipTopologyCheck?: boolean;
}

/**
 * Connects to MongoDB Atlas using Mongoose.
 * Fails safely if MONGODB_URI is missing or if connection fails.
 */
export const connectDatabase = async (options?: ConnectDatabaseOptions): Promise<void> => {
  const mongoUri = process.env.MONGODB_URI;

  if (!mongoUri || mongoUri.trim() === '') {
    logger.error('❌ Configuration error: MONGODB_URI environment variable is missing.');
    throw new Error('MONGODB_URI is not defined in environment variables');
  }

  try {
    logger.info('🔌 Connecting to MongoDB...');
    await mongoose.connect(mongoUri, {
      serverSelectionTimeoutMS: 5000,
      autoIndex: process.env.NODE_ENV !== 'production',
      autoCreate: process.env.NODE_ENV !== 'production',
    });
    logger.info('✅ MongoDB connected successfully');
    if (!options?.skipTopologyCheck) {
      await verifyTransactionTopology();
    }
  } catch (error) {
    logger.error('❌ MongoDB connection failed');
    if (process.env.NODE_ENV !== 'production') {
      logger.debug(`Database connection error details: ${sanitizeErrorMessage(error)}`);
    }
    throw error;
  }
};

/**
 * Cleanly disconnects from MongoDB (used during graceful shutdown).
 */
export const disconnectDatabase = async (): Promise<void> => {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
};
