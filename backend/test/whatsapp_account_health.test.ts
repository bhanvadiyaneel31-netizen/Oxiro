import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose, { Types } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { WhatsAppAccount } from '../src/models/WhatsAppAccount';
import { WhatsAppNumber } from '../src/models/WhatsAppNumber';
import { Tenant } from '../src/models/Tenant';
import { Contact } from '../src/models/Contact';
import { Conversation } from '../src/models/Conversation';
import {
  whatsappAccountHealthService,
  WhatsAppAccountHealthService,
} from '../src/services/security/whatsappAccountHealth.service';
import {
  whatsappCloudApiService,
  WhatsAppCloudApiError,
} from '../src/services/whatsapp/whatsappCloudApi.service';
import { whatsappOnboardingService } from '../src/services/onboarding/whatsappOnboarding.service';
import { whatsappOutboundService } from '../src/services/outbound/whatsappOutbound.service';
import { processOutboundJob } from '../src/workers/outbound.worker';
import { credentialEncryptionService } from '../src/services/security/credentialEncryption.service';

test('▶ Phase 3C: WhatsApp Token Lifecycle and Account Health Management', async (suite) => {
  let mongod: MongoMemoryServer | null = null;

  let tenantAId: Types.ObjectId;
  let tenantBId: Types.ObjectId;
  let accountA: any;
  let numberA: any;
  let accountB: any;
  let numberB: any;

  suite.before(async () => {
    if (mongoose.connection.readyState !== 1) {
      if (mongoose.connection.readyState !== 0) {
        await mongoose.disconnect();
      }
      mongod = await MongoMemoryServer.create();
      await mongoose.connect(mongod.getUri());
    }

    process.env.JWT_SECRET = 'test_jwt_secret_token_lifecycle_32chars!';
    process.env.META_APP_SECRET = 'test_meta_app_secret_16chars!';
    process.env.META_APP_ID = '123456789012345';
    process.env.WHATSAPP_CONFIG_ID = 'conf_1234567890';
    process.env.WHATSAPP_MOCK_OUTBOUND = 'true';

    tenantAId = new Types.ObjectId();
    tenantBId = new Types.ObjectId();

    await Tenant.create([
      { _id: tenantAId, name: 'Tenant A', slug: `tenant-a-${Date.now()}`, status: 'ACTIVE' },
      { _id: tenantBId, name: 'Tenant B', slug: `tenant-b-${Date.now()}`, status: 'ACTIVE' },
    ]);
  });

  suite.after(async () => {
    whatsappCloudApiService.setMockHealthHandler(null);
    whatsappOnboardingService.setMockHandler(null);
    whatsappAccountHealthService.stopPeriodicSweep();

    if (mongod) {
      await mongoose.disconnect();
      await mongod.stop();
    }
  });

  suite.beforeEach(async () => {
    whatsappCloudApiService.setMockHealthHandler(null);
    whatsappOnboardingService.setMockHandler(null);
  });

  // --------------------------------------------------------------------------
  // Scenario 1: Valid credential produces a healthy result
  // --------------------------------------------------------------------------
  await suite.test('1. A valid credential produces a healthy result', async () => {
    const rawToken = 'valid_meta_token_12345';
    const acc = await WhatsAppAccount.create({
      tenantId: tenantAId,
      wabaId: `waba_healthy_${Date.now()}`,
      status: 'CONNECTED',
      accessToken: rawToken,
    });

    whatsappCloudApiService.setMockHealthHandler(async ({ wabaId }) => ({
      valid: true,
      details: {
        id: wabaId,
        name: 'Verified Healthy Business',
        accountReviewStatus: 'APPROVED',
        currency: 'USD',
        timezoneId: '1',
      },
    }));

    const result = await whatsappAccountHealthService.verifyAccountHealth({
      tenantId: tenantAId,
      accountId: acc._id,
    });

    assert.strictEqual(result.success, true);
    assert.strictEqual(result.healthStatus, 'HEALTHY');
    assert.strictEqual(result.reconnectionRequired, false);
    assert.ok(result.lastVerifiedAt instanceof Date);
    assert.ok(result.lastCheckedAt instanceof Date);

    const updated = await WhatsAppAccount.findById(acc._id);
    assert.strictEqual(updated?.status, 'CONNECTED');
    assert.strictEqual(updated?.health?.healthStatus, 'HEALTHY');
    assert.strictEqual(updated?.health?.reconnectionRequired, false);
    assert.strictEqual(updated?.health?.consecutiveFailures, 0);
  });

  // --------------------------------------------------------------------------
  // Scenario 2: Expired or revoked credential transitions to correct safe state
  // --------------------------------------------------------------------------
  await suite.test('2. An expired or revoked credential transitions to the correct safe state', async () => {
    // 2a. Expired token (code 190, subcode 463)
    const accExpired = await WhatsAppAccount.create({
      tenantId: tenantAId,
      wabaId: `waba_expired_${Date.now()}`,
      status: 'CONNECTED',
      accessToken: 'token_to_expire',
    });

    whatsappCloudApiService.setMockHealthHandler(async () => ({
      valid: false,
      error: {
        code: 190,
        subcode: 463,
        message: 'Error validating access token: Session has expired',
        isTransient: false,
        authErrorCode: 'TOKEN_EXPIRED',
      },
    }));

    const resExpired = await whatsappAccountHealthService.verifyAccountHealth({
      tenantId: tenantAId,
      accountId: accExpired._id,
    });

    assert.strictEqual(resExpired.success, false);
    assert.strictEqual(resExpired.healthStatus, 'EXPIRED');
    assert.strictEqual(resExpired.reconnectionRequired, true);
    assert.strictEqual(resExpired.authErrorCode, 'TOKEN_EXPIRED');

    const updatedExpired = await WhatsAppAccount.findById(accExpired._id).select('+accessToken');
    // CRITICAL: Health checks are strictly read-only diagnostics! Account status remains CONNECTED.
    assert.strictEqual(updatedExpired?.status, 'CONNECTED');
    assert.strictEqual(updatedExpired?.health?.healthStatus, 'EXPIRED');
    assert.strictEqual(updatedExpired?.health?.reconnectionRequired, true);
    assert.ok(updatedExpired?.health?.reconnectionReason?.includes('expired') || updatedExpired?.health?.reconnectionReason?.includes('Expired'));
    // Encrypted credential is preserved for diagnostic purposes
    assert.ok(updatedExpired?.accessToken);
    assert.strictEqual(credentialEncryptionService.isEncrypted(updatedExpired.accessToken), true);

    // 2b. Revoked token (code 190, subcode 458)
    const accRevoked = await WhatsAppAccount.create({
      tenantId: tenantAId,
      wabaId: `waba_revoked_${Date.now()}`,
      status: 'CONNECTED',
      accessToken: 'token_to_revoke',
    });

    whatsappCloudApiService.setMockHealthHandler(async () => ({
      valid: false,
      error: {
        code: 190,
        subcode: 458,
        message: 'Error validating access token: App was uninstalled or permissions revoked',
        isTransient: false,
        authErrorCode: 'TOKEN_REVOKED',
      },
    }));

    const resRevoked = await whatsappAccountHealthService.verifyAccountHealth({
      tenantId: tenantAId,
      accountId: accRevoked._id,
    });

    assert.strictEqual(resRevoked.success, false);
    assert.strictEqual(resRevoked.healthStatus, 'REVOKED');
    assert.strictEqual(resRevoked.reconnectionRequired, true);

    const updatedRevoked = await WhatsAppAccount.findById(accRevoked._id);
    // CRITICAL: Health checks are strictly read-only diagnostics! Account status remains CONNECTED.
    assert.strictEqual(updatedRevoked?.status, 'CONNECTED');
    assert.strictEqual(updatedRevoked?.health?.healthStatus, 'REVOKED');
    assert.strictEqual(updatedRevoked?.health?.reconnectionRequired, true);
  });

  // --------------------------------------------------------------------------
  // Scenario 3: Transient provider failure does not disconnect account
  // --------------------------------------------------------------------------
  await suite.test('3. A transient provider failure does not incorrectly disconnect an account', async () => {
    const acc = await WhatsAppAccount.create({
      tenantId: tenantAId,
      wabaId: `waba_transient_${Date.now()}`,
      status: 'CONNECTED',
      accessToken: 'valid_token_facing_temporary_hiccup',
      health: {
        healthStatus: 'HEALTHY',
        consecutiveFailures: 0,
        reconnectionRequired: false,
      },
    });

    // Mock 503 Service Unavailable / Transient error
    whatsappCloudApiService.setMockHealthHandler(async () => ({
      valid: false,
      error: {
        code: 503,
        message: 'Meta WhatsApp Graph API is temporarily overloaded',
        isTransient: true,
        authErrorCode: 'TRANSIENT_PROVIDER_ERROR',
      },
    }));

    const res1 = await whatsappAccountHealthService.verifyAccountHealth({
      tenantId: tenantAId,
      accountId: acc._id,
    });

    assert.strictEqual(res1.success, false);
    assert.strictEqual(res1.reconnectionRequired, false);

    // CRITICAL: Account status MUST remain CONNECTED
    let doc = await WhatsAppAccount.findById(acc._id);
    assert.strictEqual(doc?.status, 'CONNECTED');
    assert.strictEqual(doc?.health?.reconnectionRequired, false);
    assert.strictEqual(doc?.health?.consecutiveFailures, 1);
    assert.strictEqual(doc?.health?.healthStatus, 'HEALTHY');

    // After 3 consecutive transient failures, degrades to DEGRADED, but still CONNECTED
    await whatsappAccountHealthService.verifyAccountHealth({ tenantId: tenantAId, accountId: acc._id });
    await whatsappAccountHealthService.verifyAccountHealth({ tenantId: tenantAId, accountId: acc._id });

    doc = await WhatsAppAccount.findById(acc._id);
    assert.strictEqual(doc?.status, 'CONNECTED');
    assert.strictEqual(doc?.health?.healthStatus, 'DEGRADED');
    assert.strictEqual(doc?.health?.reconnectionRequired, false);
    assert.strictEqual(doc?.health?.consecutiveFailures, 3);
  });

  // --------------------------------------------------------------------------
  // Scenario 4: Unknown expiry remains unknown rather than being fabricated
  // --------------------------------------------------------------------------
  await suite.test('4. Unknown expiry remains unknown rather than being fabricated', async () => {
    // 4a. System user / non-expiring credential without expires_in
    whatsappOnboardingService.setMockHandler(async (endpoint) => {
      if (endpoint.includes('oauth/access_token')) {
        return {
          access_token: 'meta_system_user_permanent_token_xyz',
          token_type: 'system_user',
          // Notice: no expires_in provided by Meta
        };
      }
      return { success: true };
    });

    const user4a = new Types.ObjectId().toString();
    const stateToken = whatsappOnboardingService.generateStateToken(tenantAId.toString(), user4a);
    const regResult = await whatsappOnboardingService.exchangeAndRegister({
      tenantId: tenantAId.toString(),
      userId: user4a,
      code: 'code_permanent_token',
      state: stateToken,
      wabaId: `waba_perm_${Date.now()}`,
      phoneNumberId: `phone_perm_${Date.now()}`,
    });

    const account = await WhatsAppAccount.findById(regResult.account.id);
    assert.strictEqual(account?.credentialMetadata?.expiresAt, undefined);
    assert.strictEqual(account?.credentialMetadata?.isNonExpiring, true);

    // 4b. Credential with explicit expires_in from Meta
    whatsappOnboardingService.setMockHandler(async (endpoint) => {
      if (endpoint.includes('oauth/access_token')) {
        return {
          access_token: 'meta_expiring_user_token_abc',
          token_type: 'bearer',
          expires_in: 5184000, // 60 days
        };
      }
      return { success: true };
    });

    const user4b = new Types.ObjectId().toString();
    const stateToken2 = whatsappOnboardingService.generateStateToken(tenantAId.toString(), user4b);
    const regResult2 = await whatsappOnboardingService.exchangeAndRegister({
      tenantId: tenantAId.toString(),
      userId: user4b,
      code: 'code_expiring_token',
      state: stateToken2,
      wabaId: `waba_expiring_${Date.now()}`,
      phoneNumberId: `phone_expiring_${Date.now()}`,
    });

    const account2 = await WhatsAppAccount.findById(regResult2.account.id);
    assert.ok(account2?.credentialMetadata?.expiresAt instanceof Date);
    const diffDays = Math.round(
      (account2!.credentialMetadata!.expiresAt!.getTime() - Date.now()) / (1000 * 60 * 60 * 24)
    );
    assert.ok(diffDays >= 59 && diffDays <= 61);
  });

  // --------------------------------------------------------------------------
  // Scenario 5: Unsupported token refresh attempts are not made
  // --------------------------------------------------------------------------
  await suite.test('5. Unsupported token refresh attempts are not made', async () => {
    let attemptedRefreshCall = false;

    whatsappCloudApiService.setMockHealthHandler(async () => ({
      valid: false,
      error: {
        code: 190,
        subcode: 463,
        message: 'Session has expired',
        isTransient: false,
        authErrorCode: 'TOKEN_EXPIRED',
      },
    }));

    // Monitor if any call to oauth/refresh or grant_type=refresh_token is attempted
    const originalFetch = global.fetch;
    (global as any).fetch = async (url: any) => {
      if (String(url).includes('refresh_token')) {
        attemptedRefreshCall = true;
      }
      return originalFetch(url);
    };

    try {
      const acc = await WhatsAppAccount.create({
        tenantId: tenantAId,
        wabaId: `waba_no_refresh_${Date.now()}`,
        status: 'CONNECTED',
        accessToken: 'expired_user_access_token',
      });

      const res = await whatsappAccountHealthService.verifyAccountHealth({
        tenantId: tenantAId,
        accountId: acc._id,
      });

      // Must require reconnection via Embedded Signup, NEVER attempt unsupported refresh
      assert.strictEqual(attemptedRefreshCall, false);
      assert.strictEqual(res.reconnectionRequired, true);
      assert.ok(res.reconnectionReason?.includes('reconnect'));
    } finally {
      global.fetch = originalFetch;
    }
  });

  // --------------------------------------------------------------------------
  // Scenario 6: Reconnection preserves tenant ownership & encrypted credential
  // --------------------------------------------------------------------------
  await suite.test('6. Reconnection preserves tenant ownership and encrypted credential storage', async () => {
    const wabaId = `waba_reconnect_${Date.now()}`;
    const phoneId = `phone_reconnect_${Date.now()}`;

    // Account was previously disconnected due to token expiration
    const disconnectedAcc = await WhatsAppAccount.create({
      tenantId: tenantAId,
      wabaId,
      name: 'Existing Tenant Account',
      status: 'DISCONNECTED',
      accessToken: 'old_expired_token',
      health: {
        healthStatus: 'EXPIRED',
        reconnectionRequired: true,
        reconnectionReason: 'Token expired',
        consecutiveFailures: 1,
      },
    });

    whatsappOnboardingService.setMockHandler(async (endpoint) => {
      if (endpoint.includes('oauth/access_token')) {
        return {
          access_token: 'new_fresh_token_after_reconnection_999',
          token_type: 'bearer',
          expires_in: 5184000,
        };
      }
      if (endpoint === wabaId) {
        return { id: wabaId, name: 'Reconnected Store Account' };
      }
      if (endpoint === phoneId) {
        return { id: phoneId, display_phone_number: '+1 555-999-0000', verified_name: 'Store Support' };
      }
      return { success: true };
    });

    // Re-authenticate via Embedded Signup exchange
    const user6 = new Types.ObjectId().toString();
    const stateToken = whatsappOnboardingService.generateStateToken(tenantAId.toString(), user6);
    const result = await whatsappOnboardingService.exchangeAndRegister({
      tenantId: tenantAId.toString(),
      userId: user6,
      code: 'reconnection_auth_code',
      state: stateToken,
      wabaId,
      phoneNumberId: phoneId,
    });

    assert.strictEqual(result.success, true);
    assert.strictEqual(result.account.status, 'CONNECTED');

    // Verify document was updated in-place (not duplicated)
    const count = await WhatsAppAccount.countDocuments({ tenantId: tenantAId, wabaId });
    assert.strictEqual(count, 1);

    const reconnected = await WhatsAppAccount.findById(disconnectedAcc._id).select('+accessToken');
    assert.strictEqual(reconnected?.status, 'CONNECTED');
    assert.strictEqual(reconnected?.health?.healthStatus, 'HEALTHY');
    assert.strictEqual(reconnected?.health?.reconnectionRequired, false);
    assert.strictEqual(reconnected?.getDecryptedAccessToken(), 'new_fresh_token_after_reconnection_999');
    assert.strictEqual(credentialEncryptionService.isEncrypted(reconnected!.accessToken!), true);
  });

  // --------------------------------------------------------------------------
  // Scenario 7: Repeated health-check jobs are idempotent and bounded
  // --------------------------------------------------------------------------
  await suite.test('7. Repeated health-check jobs are idempotent and bounded', async () => {
    let metaCalls = 0;
    whatsappCloudApiService.setMockHealthHandler(async ({ wabaId }) => {
      metaCalls++;
      // Simulate minor network latency
      await new Promise((r) => setTimeout(r, 20));
      return {
        valid: true,
        details: { id: wabaId, name: 'Idempotent Account' },
      };
    });

    const acc = await WhatsAppAccount.create({
      tenantId: tenantAId,
      wabaId: `waba_idem_${Date.now()}`,
      status: 'CONNECTED',
      accessToken: 'token_for_idempotency',
    });

    // Concurrent check calls on the same account
    const results = await Promise.all([
      whatsappAccountHealthService.verifyAccountHealth({ tenantId: tenantAId, accountId: acc._id }),
      whatsappAccountHealthService.verifyAccountHealth({ tenantId: tenantAId, accountId: acc._id }),
      whatsappAccountHealthService.verifyAccountHealth({ tenantId: tenantAId, accountId: acc._id }),
    ]);

    // All return consistent health status
    for (const r of results) {
      assert.strictEqual(r.reconnectionRequired, false);
    }

    // Lock deduplication ensures Meta was not called 3 times concurrently
    assert.ok(metaCalls < 3, `Expected deduplicated calls, but got ${metaCalls}`);
  });

  // --------------------------------------------------------------------------
  // Scenario 8: Tenant isolation during health checks
  // --------------------------------------------------------------------------
  await suite.test('8. One tenant\'s health-check failure does not affect other tenants', async () => {
    const wabaA = `waba_tenant_a_${Date.now()}`;
    const wabaB = `waba_tenant_b_${Date.now()}`;

    const accA = await WhatsAppAccount.create({
      tenantId: tenantAId,
      wabaId: wabaA,
      status: 'CONNECTED',
      accessToken: 'token_tenant_a_failing',
    });

    const accB = await WhatsAppAccount.create({
      tenantId: tenantBId,
      wabaId: wabaB,
      status: 'CONNECTED',
      accessToken: 'token_tenant_b_healthy',
    });

    whatsappCloudApiService.setMockHealthHandler(async ({ wabaId }) => {
      if (wabaId === wabaA) {
        return {
          valid: false,
          error: {
            code: 190,
            subcode: 463,
            message: 'Session has expired',
            isTransient: false,
            authErrorCode: 'TOKEN_EXPIRED',
          },
        };
      }
      return {
        valid: true,
        details: { id: wabaB, name: 'Healthy B' },
      };
    });

    // Run health check on Tenant A
    const resA = await whatsappAccountHealthService.verifyAccountHealth({
      tenantId: tenantAId,
      accountId: accA._id,
    });
    assert.strictEqual(resA.healthStatus, 'EXPIRED');
    assert.strictEqual(resA.reconnectionRequired, true);

    // Run health check on Tenant B
    const resB = await whatsappAccountHealthService.verifyAccountHealth({
      tenantId: tenantBId,
      accountId: accB._id,
    });
    assert.strictEqual(resB.healthStatus, 'HEALTHY');
    assert.strictEqual(resB.reconnectionRequired, false);

    // Verify Tenant B document is untouched by Tenant A's failure
    const docB = await WhatsAppAccount.findById(accB._id);
    assert.strictEqual(docB?.status, 'CONNECTED');
    assert.strictEqual(docB?.health?.healthStatus, 'HEALTHY');
    assert.strictEqual(docB?.health?.reconnectionRequired, false);

    // Attempting cross-tenant verification fails closed
    await assert.rejects(
      async () => {
        await whatsappAccountHealthService.verifyAccountHealth({
          tenantId: tenantAId,
          accountId: accB._id, // Tenant A attempting to verify Tenant B's account
        });
      },
      /WhatsApp account not found for tenant/
    );
  });

  // --------------------------------------------------------------------------
  // Scenario 9: Logs and error messages never contain token values or secrets
  // --------------------------------------------------------------------------
  await suite.test('9. Logs never contain token values or authorization headers', async () => {
    const sensitiveSecretToken = 'EAA_TEST_TOKEN_REDACTED';

    whatsappCloudApiService.setMockHealthHandler(async () => ({
      valid: false,
      error: {
        code: 190,
        subcode: 467,
        message: `Invalid OAuth access_token=${sensitiveSecretToken} Bearer ${sensitiveSecretToken}`,
        isTransient: false,
        authErrorCode: 'TOKEN_INVALID',
      },
    }));

    const acc = await WhatsAppAccount.create({
      tenantId: tenantAId,
      wabaId: `waba_secret_${Date.now()}`,
      status: 'CONNECTED',
      accessToken: sensitiveSecretToken,
    });

    const res = await whatsappAccountHealthService.verifyAccountHealth({
      tenantId: tenantAId,
      accountId: acc._id,
    });

    // Check returned error and reason
    assert.strictEqual(res.reconnectionReason?.includes(sensitiveSecretToken), false);
    assert.ok(res.reconnectionReason?.includes('access_token=***'));

    // Check database document
    const updated = await WhatsAppAccount.findById(acc._id);
    assert.strictEqual(updated?.health?.lastAuthErrorMessage?.includes(sensitiveSecretToken), false);
    assert.ok(updated?.health?.lastAuthErrorMessage?.includes('access_token=***'));
  });

  // --------------------------------------------------------------------------
  // Scenario 10: Invalid credentials fail fast & prevent unbounded retries
  // --------------------------------------------------------------------------
  await suite.test('10. Invalid credentials cannot cause unbounded retry loops or bypass outbound compliance', async () => {
    const wabaDisconnected = `waba_outbound_guard_${Date.now()}`;
    const phoneDisconnected = `phone_outbound_guard_${Date.now()}`;

    const acc = await WhatsAppAccount.create({
      tenantId: tenantAId,
      wabaId: wabaDisconnected,
      status: 'DISCONNECTED',
      accessToken: 'revoked_token',
      health: {
        healthStatus: 'REVOKED',
        reconnectionRequired: true,
        reconnectionReason: 'Token revoked by business admin',
        consecutiveFailures: 1,
      },
    });

    const num = await WhatsAppNumber.create({
      tenantId: tenantAId,
      whatsappAccountId: acc._id,
      phoneNumberId: phoneDisconnected,
      displayPhoneNumber: '+1 555-0100',
      status: 'CONNECTED',
      isRegistered: true,
    });

    const contact = await Contact.create({
      tenantId: tenantAId,
      phone: '15550199',
      marketingConsent: true,
      optedOut: false,
    });

    await Conversation.create({
      tenantId: tenantAId,
      contactId: contact._id,
      whatsappNumberId: num._id,
      status: 'OPEN',
      lastInboundAt: new Date(), // within 24h window
    });

    // 10a. Gateway fails fast when account requires reconnection
    await assert.rejects(
      async () => {
        await whatsappOutboundService.sendTextMessage({
          tenantId: tenantAId,
          whatsappNumberId: num._id,
          to: '15550199',
          message: 'Hello, this should fail fast!',
        });
      },
      /WhatsApp account requires reconnection/
    );

    // 10b. Outbound worker classifies reconnection failure as UnrecoverableError (no infinite retry loop)
    await assert.rejects(
      async () => {
        await processOutboundJob({
          id: 'job_test_reconnect_fail',
          data: {
            tenantId: tenantAId.toString(),
            whatsappNumberId: num._id.toString(),
            to: '15550199',
            type: 'TEXT',
            payload: { text: 'Hello from BullMQ worker!' },
          },
          attemptsMade: 0,
        } as any);
      },
      (err: any) => {
        assert.strictEqual(err.name, 'UnrecoverableError');
        assert.ok(err.message.includes('requires reconnection'));
        return true;
      }
    );
  });

  // --------------------------------------------------------------------------
  // Scenario 11: Account resolution prioritizes CONNECTED over older DISCONNECTED
  // --------------------------------------------------------------------------
  await suite.test('11. Account resolution prioritizes active CONNECTED account over older DISCONNECTED records', async () => {
    // 1. Create older disconnected dummy seed account with no token
    const oldDummyAcc = await WhatsAppAccount.create({
      tenantId: tenantAId,
      wabaId: `waba_old_seed_${Date.now()}`,
      name: 'Old Seed Account',
      status: 'DISCONNECTED',
      health: {
        healthStatus: 'INVALID',
        reconnectionRequired: true,
      },
      updatedAt: new Date(Date.now() - 100000),
    });

    // 2. Create active connected account with valid token
    const activeAcc = await WhatsAppAccount.create({
      tenantId: tenantAId,
      wabaId: `waba_active_target_${Date.now()}`,
      name: 'Active Connected Store',
      status: 'CONNECTED',
      accessToken: 'valid_active_target_token',
      health: {
        healthStatus: 'HEALTHY',
        reconnectionRequired: false,
      },
      updatedAt: new Date(Date.now() - 50000),
    });

    whatsappCloudApiService.setMockHealthHandler(async ({ wabaId }) => {
      assert.strictEqual(wabaId, activeAcc.wabaId);
      return {
        valid: true,
        details: { id: wabaId, name: 'Active Connected Store' },
      };
    });

    // Call verifyAccountHealth with NO accountId or wabaId
    const checkResult = await whatsappAccountHealthService.verifyAccountHealth({
      tenantId: tenantAId,
    });

    assert.strictEqual(checkResult.success, true);
    assert.strictEqual(checkResult.accountId, activeAcc._id.toString());
    assert.strictEqual(checkResult.wabaId, activeAcc.wabaId);
    assert.strictEqual(checkResult.healthStatus, 'HEALTHY');

    // Also verify getConnectionStatus prioritizes the CONNECTED account
    const connectionStatus = await whatsappOnboardingService.getConnectionStatus(tenantAId.toString());
    assert.strictEqual(connectionStatus.connected, true);
    assert.strictEqual(connectionStatus.account?.id, activeAcc._id.toString());
    assert.strictEqual(connectionStatus.account?.wabaId, activeAcc.wabaId);
  });

  // --------------------------------------------------------------------------
  // Scenario 12: Health check is strictly read-only diagnostics and never wipes config
  // --------------------------------------------------------------------------
  await suite.test('12. Health check is strictly read-only and never wipes configuration or phone numbers', async () => {
    const wabaId = `waba_readonly_${Date.now()}`;
    const phoneId = `phone_readonly_${Date.now()}`;

    const acc = await WhatsAppAccount.create({
      tenantId: tenantAId,
      wabaId,
      name: 'Read-Only Test WABA',
      status: 'CONNECTED',
      accessToken: 'token_that_will_expire',
    });

    const phone = await WhatsAppNumber.create({
      tenantId: tenantAId,
      whatsappAccountId: acc._id,
      phoneNumberId: phoneId,
      displayPhoneNumber: '+1 555-0188',
      status: 'CONNECTED',
      isRegistered: true,
    });

    // Mock expired token
    whatsappCloudApiService.setMockHealthHandler(async () => ({
      valid: false,
      error: {
        code: 190,
        subcode: 463,
        message: 'Session has expired',
        isTransient: false,
        authErrorCode: 'TOKEN_EXPIRED',
      },
    }));

    // Run health check
    const healthResult = await whatsappAccountHealthService.verifyAccountHealth({
      tenantId: tenantAId,
      accountId: acc._id,
    });

    assert.strictEqual(healthResult.success, false);
    assert.strictEqual(healthResult.healthStatus, 'EXPIRED');
    assert.strictEqual(healthResult.reconnectionRequired, true);

    // Verify account document: status is STILL CONNECTED, WABA ID preserved
    const accountAfter = await WhatsAppAccount.findById(acc._id);
    assert.strictEqual(accountAfter?.status, 'CONNECTED');
    assert.strictEqual(accountAfter?.wabaId, wabaId);
    assert.strictEqual(accountAfter?.name, 'Read-Only Test WABA');

    // Verify phone number document: phone number is STILL registered and CONNECTED
    const phoneAfter = await WhatsAppNumber.findOne({ tenantId: tenantAId, phoneNumberId: phoneId });
    assert.ok(phoneAfter);
    assert.strictEqual(phoneAfter?.status, 'CONNECTED');
    assert.strictEqual(phoneAfter?.isRegistered, true);

    // Verify getConnectionStatus still returns connected: true with account and numbers
    const connStatus = await whatsappOnboardingService.getConnectionStatus(tenantAId.toString());
    assert.strictEqual(connStatus.connected, true);
    assert.strictEqual(connStatus.account?.wabaId, wabaId);
    assert.strictEqual(connStatus.account?.health?.healthStatus, 'EXPIRED');
    assert.strictEqual(connStatus.account?.health?.reconnectionRequired, true);
    assert.strictEqual(connStatus.phoneNumbers?.length, 1);
    assert.strictEqual(connStatus.phoneNumbers?.[0].phoneNumberId, phoneId);
  });
});
