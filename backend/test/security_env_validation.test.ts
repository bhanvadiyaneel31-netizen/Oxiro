import test from 'node:test';
import assert from 'node:assert/strict';
import { validateEnvironment, ConfigurationError } from '../src/config/env';

test('▶ Environment Configuration & Production Secrets Validation', async (t) => {
  const originalEnv = { ...process.env };

  t.afterEach(() => {
    process.env = { ...originalEnv };
  });

  await t.test('1. Passes cleanly in test/development mode with default mocks', () => {
    process.env.NODE_ENV = 'test';
    const config = validateEnvironment();
    assert.equal(config.NODE_ENV, 'test');
    assert.ok(config.JWT_SECRET.length > 0);
  });

  await t.test('2. Fails safely in production when MONGODB_URI is missing', () => {
    process.env.NODE_ENV = 'production';
    delete process.env.MONGODB_URI;
    process.env.JWT_SECRET = 'a_very_secure_random_jwt_secret_32_chars_long!';
    process.env.META_APP_SECRET = 'a_secure_meta_app_secret_16!';
    process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN = 'secure_verify_token';
    process.env.CREDENTIAL_ENCRYPTION_KEY = 'a'.repeat(64);

    assert.throws(
      () => validateEnvironment(),
      (err: any) => err instanceof ConfigurationError && err.missingVars.includes('MONGODB_URI'),
      'Missing MONGODB_URI must throw ConfigurationError in production'
    );
  });

  await t.test('3. Fails safely in production when JWT_SECRET is weak or default fallback', () => {
    process.env.NODE_ENV = 'production';
    process.env.MONGODB_URI = 'mongodb+srv://user:pass@cluster.mongodb.net/prod';
    process.env.JWT_SECRET = 'short_secret'; // < 32 chars
    process.env.META_APP_SECRET = 'a_secure_meta_app_secret_16!';
    process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN = 'secure_verify_token';
    process.env.CREDENTIAL_ENCRYPTION_KEY = 'a'.repeat(64);

    assert.throws(
      () => validateEnvironment(),
      (err: any) => err instanceof ConfigurationError,
      'Short JWT_SECRET must throw ConfigurationError in production'
    );
  });

  await t.test('4. Fails safely in production when ENABLE_DEV_TENANT_PROVISIONING is enabled', () => {
    process.env.NODE_ENV = 'production';
    process.env.MONGODB_URI = 'mongodb+srv://user:pass@cluster.mongodb.net/prod';
    process.env.JWT_SECRET = 'a_very_secure_random_jwt_secret_32_chars_long!';
    process.env.META_APP_SECRET = 'a_secure_meta_app_secret_16!';
    process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN = 'secure_verify_token';
    process.env.CREDENTIAL_ENCRYPTION_KEY = 'a'.repeat(64);
    process.env.ENABLE_DEV_TENANT_PROVISIONING = 'true';

    assert.throws(
      () => validateEnvironment(),
      (err: any) => err instanceof ConfigurationError && err.message.includes('CRITICAL SECURITY VIOLATION'),
      'Enabling dev auto-provisioning in production must throw critical configuration violation'
    );
  });
});
