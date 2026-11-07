import dotenv from 'dotenv';
import { logger } from '../utils/logger';

// Ensure .env is loaded
dotenv.config();

/**
 * ============================================================================
 * PRODUCTION ENVIRONMENT & SECRETS VALIDATION
 * ============================================================================
 * Enforces fail-safe startup checks for all critical cryptographic keys,
 * database connections, and operational parameters before the HTTP server
 * or queue workers begin accepting traffic.
 * ============================================================================
 */

export interface AppConfig {
  NODE_ENV: 'production' | 'development' | 'test';
  PORT: number;
  MONGODB_URI: string;
  JWT_SECRET: string;
  META_APP_SECRET: string;
  WHATSAPP_WEBHOOK_VERIFY_TOKEN: string;
  CREDENTIAL_ENCRYPTION_KEY?: string;
  WHATSAPP_MOCK_OUTBOUND: boolean;
  ENABLE_DEV_TENANT_PROVISIONING: boolean;
  REDIS_URL?: string;
  REDIS_HOST: string;
  REDIS_PORT: number;
  REDIS_PASSWORD?: string;
  META_APP_ID?: string;
  WHATSAPP_CONFIG_ID?: string;
  WHATSAPP_GRAPH_API_VERSION?: string;
  FRONTEND_URL?: string;
  ALLOW_DEV_TEST_CONNECTION?: boolean;
}

export class ConfigurationError extends Error {
  public code: string;
  public missingVars: string[];

  constructor(message: string, missingVars: string[] = []) {
    super(message);
    this.name = 'ConfigurationError';
    this.code = 'CONFIG_VALIDATION_FAILED';
    this.missingVars = missingVars;
  }
}

export function validateEnvironment(): AppConfig {
  const nodeEnv = (process.env.NODE_ENV || 'development').toLowerCase() as
    | 'production'
    | 'development'
    | 'test';

  const isProduction = nodeEnv === 'production';
  const isTest = nodeEnv === 'test';

  const missing: string[] = [];
  const weak: string[] = [];

  // 1. Database Connection
  const mongoUri = process.env.MONGODB_URI || (isTest ? '' : 'mongodb://127.0.0.1:27017/wababa');
  if (isProduction && (!process.env.MONGODB_URI || process.env.MONGODB_URI.trim() === '')) {
    missing.push('MONGODB_URI');
  }

  // 2. JWT Secret
  const jwtSecret =
    process.env.JWT_SECRET || (isProduction ? '' : 'fallback_development_secret_only_for_local_dev');
  if (isProduction) {
    if (!process.env.JWT_SECRET) {
      missing.push('JWT_SECRET');
    } else if (process.env.JWT_SECRET.length < 32 || process.env.JWT_SECRET === 'fallback_development_secret_only') {
      weak.push('JWT_SECRET (must be at least 32 cryptographically secure characters)');
    }
  }

  // 3. Meta App Secret (for Webhook HMAC verification)
  const metaAppSecret =
    process.env.META_APP_SECRET || (isProduction ? '' : 'dev_meta_app_secret_phase2');
  if (isProduction) {
    if (!process.env.META_APP_SECRET) {
      missing.push('META_APP_SECRET');
    } else if (process.env.META_APP_SECRET.length < 16) {
      weak.push('META_APP_SECRET (must be at least 16 characters)');
    }
  }

  // 4. WhatsApp Webhook Verification Token (GET challenge)
  const webhookVerifyToken =
    process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN || (isProduction ? '' : 'dev_webhook_verify_token');
  if (isProduction && !process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN) {
    missing.push('WHATSAPP_WEBHOOK_VERIFY_TOKEN');
  }

  // 5. Credential Encryption Key (AES-256-GCM)
  const credentialKey = process.env.CREDENTIAL_ENCRYPTION_KEY || process.env.CREDENTIAL_KEY_RING;
  if (isProduction && !credentialKey) {
    missing.push('CREDENTIAL_ENCRYPTION_KEY');
  }

  // 6. Production Frontend Origin (CORS Allowlist)
  const frontendUrl = process.env.FRONTEND_URL;
  if (isProduction && (!frontendUrl || frontendUrl.trim() === '')) {
    missing.push('FRONTEND_URL');
  }

  // 7. Security Invariant: Development tenant auto-provisioning must NEVER be enabled in production
  const enableDevProvisioning = process.env.ENABLE_DEV_TENANT_PROVISIONING === 'true';
  if (isProduction && enableDevProvisioning) {
    throw new ConfigurationError(
      'CRITICAL SECURITY VIOLATION: ENABLE_DEV_TENANT_PROVISIONING cannot be enabled in production mode.'
    );
  }

  // 8. Security Invariant: Mock outbound mode must NEVER be enabled outside test mode (NODE_ENV=test)
  const enableMockOutbound = process.env.WHATSAPP_MOCK_OUTBOUND === 'true';
  if (enableMockOutbound && !isTest) {
    throw new ConfigurationError(
      `CRITICAL SECURITY VIOLATION: WHATSAPP_MOCK_OUTBOUND cannot be enabled in "${nodeEnv}" environment. Mock outbound transport is strictly restricted to test mode (NODE_ENV=test) to prevent accidental message suppression in staging or production.`
    );
  }

  if (missing.length > 0 || weak.length > 0) {
    const errorDetails = [
      ...(missing.length > 0 ? [`Missing required production secrets: [${missing.join(', ')}]`] : []),
      ...(weak.length > 0 ? [`Cryptographically weak production secrets: [${weak.join(', ')}]`] : []),
    ].join('. ');

    logger.error(`❌ [Config] Fatal startup configuration failure: ${errorDetails}`);
    throw new ConfigurationError(
      `Fatal production configuration error: ${errorDetails}. Startup aborted to fail secure.`,
      missing
    );
  }

  return {
    NODE_ENV: nodeEnv,
    PORT: process.env.PORT ? parseInt(process.env.PORT, 10) : 5001,
    MONGODB_URI: mongoUri,
    JWT_SECRET: jwtSecret,
    META_APP_SECRET: metaAppSecret,
    WHATSAPP_WEBHOOK_VERIFY_TOKEN: webhookVerifyToken,
    CREDENTIAL_ENCRYPTION_KEY: credentialKey,
    WHATSAPP_MOCK_OUTBOUND: process.env.WHATSAPP_MOCK_OUTBOUND === 'true',
    ENABLE_DEV_TENANT_PROVISIONING: enableDevProvisioning,
    REDIS_URL: process.env.REDIS_URL,
    REDIS_HOST: process.env.REDIS_HOST || '127.0.0.1',
    REDIS_PORT: process.env.REDIS_PORT ? parseInt(process.env.REDIS_PORT, 10) : 6379,
    REDIS_PASSWORD: process.env.REDIS_PASSWORD,
    META_APP_ID: process.env.META_APP_ID,
    WHATSAPP_CONFIG_ID: process.env.WHATSAPP_CONFIG_ID || process.env.META_EMBEDDED_SIGNUP_CONFIG_ID,
    WHATSAPP_GRAPH_API_VERSION: process.env.WHATSAPP_GRAPH_API_VERSION || 'v22.0',
    FRONTEND_URL: frontendUrl,
    ALLOW_DEV_TEST_CONNECTION:
      process.env.ALLOW_DEV_TEST_CONNECTION === 'true' ||
      (!isProduction && process.env.ALLOW_DEV_TEST_CONNECTION !== 'false'),
  };
}

export const env = validateEnvironment();
export default env;
