import test from 'node:test';
import assert from 'node:assert';
import { Types } from 'mongoose';
import {
  whatsappOnboardingService,
  OnboardingError,
} from '../src/services/onboarding/whatsappOnboarding.service';
import { registerPhoneNumber } from '../src/controllers/whatsappPhoneNumber.controller';
import { WhatsAppAccount } from '../src/models/WhatsAppAccount';
import { WhatsAppNumber } from '../src/models/WhatsAppNumber';
import { createJwt } from '../src/utils/crypto';
import { credentialEncryptionService } from '../src/services/security/credentialEncryption.service';
import { authenticate, requireRole } from '../src/middleware/auth.middleware';

/**
 * ============================================================================
 * PHASE 3 INCREMENT 2 TEST SUITE: WHATSAPP PHONE NUMBER REGISTRATION
 * ============================================================================
 * Tests tenant-scoped WhatsApp Cloud API phone-number registration (POST /{phoneNumberId}/register),
 * two-step verification PIN validation, cross-tenant isolation, Meta error handling,
 * concurrency locking, and credential redaction.
 * ============================================================================
 */

test('WhatsApp Phone Number Registration Test Suite', async (suite) => {
  const originalEnv = { ...process.env };
  const testSecret = 'test_jwt_secret_phase3_phone_registration_32chars!';
  process.env.JWT_SECRET = testSecret;
  process.env.META_APP_SECRET = 'test_meta_app_secret_16chars!';
  process.env.META_APP_ID = '123456789012345';
  process.env.WHATSAPP_CONFIG_ID = 'conf_9876543210';
  process.env.WHATSAPP_GRAPH_API_VERSION = 'v22.0';
  process.env.NODE_ENV = 'test';

  suite.after(() => {
    process.env = originalEnv;
    whatsappOnboardingService.setMockHandler(null);
    whatsappOnboardingService.resetStateStore();
  });

  const tenantAId = new Types.ObjectId();
  const tenantBId = new Types.ObjectId();
  const adminAId = new Types.ObjectId();
  const agentAId = new Types.ObjectId();
  const adminBId = new Types.ObjectId();

  // In-memory mock storage for database models during unit tests
  let mockAccounts: any[] = [];
  let mockNumbers: any[] = [];

  const origAccountFindOne = WhatsAppAccount.findOne;
  const origAccountFind = WhatsAppAccount.find;
  const origAccountSave = WhatsAppAccount.prototype.save;
  const origNumberFindOne = WhatsAppNumber.findOne;
  const origNumberFind = WhatsAppNumber.find;
  const origNumberSave = WhatsAppNumber.prototype.save;

  const createQueryMock = (doc: any) => {
    const q: any = {
      then(resolve: any, reject: any) {
        return Promise.resolve(doc).then(resolve, reject);
      },
      sort(_criteria: any) {
        return q;
      },
      select(_fields: any) {
        return q;
      },
    };
    return q;
  };

  const createFindQueryMock = (docs: any[]) => {
    const q: any = {
      then(resolve: any, reject: any) {
        return Promise.resolve(docs).then(resolve, reject);
      },
      sort(_criteria: any) {
        return q;
      },
      select(_fields: any) {
        return q;
      },
    };
    return q;
  };

  suite.beforeEach(() => {
    mockAccounts = [];
    mockNumbers = [];
    whatsappOnboardingService.resetStateStore();
    whatsappOnboardingService.setMockHandler(null);

    WhatsAppAccount.prototype.save = async function () {
      if (!this._id) this._id = new Types.ObjectId();
      if (!this.createdAt) this.createdAt = new Date();
      this.updatedAt = new Date();
      if (this.accessToken && !credentialEncryptionService.isEncrypted(this.accessToken)) {
        this.accessToken = credentialEncryptionService.encrypt(this.accessToken, this.tenantId.toString());
      }
      const existingIdx = mockAccounts.findIndex(
        (a) => a.tenantId.toString() === this.tenantId.toString() && a.wabaId === this.wabaId
      );
      if (existingIdx !== -1) mockAccounts[existingIdx] = this;
      else mockAccounts.push(this);
      return this;
    };

    WhatsAppNumber.prototype.save = async function () {
      if (!this._id) this._id = new Types.ObjectId();
      if (!this.createdAt) this.createdAt = new Date();
      this.updatedAt = new Date();
      const existingIdx = mockNumbers.findIndex(
        (n) => n.tenantId.toString() === this.tenantId.toString() && n.phoneNumberId === this.phoneNumberId
      );
      if (existingIdx !== -1) mockNumbers[existingIdx] = this;
      else mockNumbers.push(this);
      return this;
    };

    WhatsAppAccount.findOne = ((query: any) => {
      const match = mockAccounts.find((a) => {
        if (query._id && a._id.toString() !== query._id.toString()) return false;
        if (query.tenantId && a.tenantId.toString() !== query.tenantId.toString()) return false;
        if (query.wabaId && a.wabaId !== query.wabaId) return false;
        return true;
      });
      return createQueryMock(match || null);
    }) as any;

    WhatsAppAccount.find = ((query: any) => {
      const matches = mockAccounts.filter((a) => {
        if (query.tenantId && a.tenantId.toString() !== query.tenantId.toString()) return false;
        return true;
      });
      return createFindQueryMock(matches);
    }) as any;

    WhatsAppNumber.findOne = ((query: any) => {
      const match = mockNumbers.find((n) => {
        if (query.phoneNumberId && n.phoneNumberId !== query.phoneNumberId) return false;
        if (query.tenantId) {
          if (query.tenantId.$ne && n.tenantId.toString() === query.tenantId.$ne.toString()) return false;
          if (!query.tenantId.$ne && n.tenantId.toString() !== query.tenantId.toString()) return false;
        }
        return true;
      });
      return createQueryMock(match || null);
    }) as any;

    WhatsAppNumber.find = ((query: any) => {
      const matches = mockNumbers.filter((n) => {
        if (query.tenantId && n.tenantId.toString() !== query.tenantId.toString()) return false;
        return true;
      });
      return createFindQueryMock(matches);
    }) as any;
  });

  suite.after(() => {
    WhatsAppAccount.findOne = origAccountFindOne;
    WhatsAppAccount.find = origAccountFind;
    WhatsAppAccount.prototype.save = origAccountSave;
    WhatsAppNumber.findOne = origNumberFindOne;
    WhatsAppNumber.find = origNumberFind;
    WhatsAppNumber.prototype.save = origNumberSave;
  });

  // Helper to seed a connected WhatsAppAccount and WhatsAppNumber for testing
  const seedConnectedAccountAndNumber = (
    tenantId: Types.ObjectId,
    wabaId: string,
    phoneNumberId: string,
    displayPhone: string = '+15551234567'
  ) => {
    const rawToken = 'test_meta_access_token_secret_value_12345';
    const encryptedToken = credentialEncryptionService.encrypt(rawToken, tenantId.toString());

    const account: any = new WhatsAppAccount({
      tenantId,
      wabaId,
      name: 'Test Business Account',
      status: 'CONNECTED',
      accessToken: encryptedToken,
    });
    account._id = new Types.ObjectId();
    account.getDecryptedAccessToken = () => rawToken;
    mockAccounts.push(account);

    const number: any = new WhatsAppNumber({
      tenantId,
      whatsappAccountId: account._id,
      phoneNumberId,
      displayPhoneNumber: displayPhone,
      verifiedName: 'Test Business Store',
      status: 'CONNECTED',
      qualityRating: 'GREEN',
      isRegistered: false,
    });
    number._id = new Types.ObjectId();
    mockNumbers.push(number);

    return { account, number, rawToken };
  };

  // --------------------------------------------------------------------------
  // 1. Authentication & RBAC Boundaries
  // --------------------------------------------------------------------------
  await suite.test('1. Authentication & RBAC Boundaries', async (t) => {
    await t.test('unauthenticated request is rejected with 401', async () => {
      let statusCode = 0;
      let jsonBody: any = null;

      const req: any = {
        params: { phoneNumberId: 'phone_test_101' },
        body: { pin: '123456' },
      };
      const res: any = {
        status: (c: number) => { statusCode = c; return res; },
        json: (b: any) => { jsonBody = b; return res; },
      };

      await registerPhoneNumber(req, res);
      assert.strictEqual(statusCode, 401);
      assert.strictEqual(jsonBody.success, false);
      assert.strictEqual(jsonBody.error.includes('Authentication required'), true);
    });

    await t.test('non-admin user (AGENT) is blocked from registration with 403', async () => {
      let statusCode = 0;
      let jsonBody: any = null;

      const req: any = {
        user: { id: agentAId, tenantId: tenantAId, role: 'AGENT' },
        tenantId: tenantAId,
        params: { phoneNumberId: 'phone_test_101' },
        body: { pin: '123456' },
      };
      const res: any = {
        status: (c: number) => { statusCode = c; return res; },
        json: (b: any) => { jsonBody = b; return res; },
      };

      const middleware = requireRole('ADMIN');
      middleware(req, res, () => {});

      assert.strictEqual(statusCode, 403);
      assert.strictEqual(jsonBody.success, false);
      assert.strictEqual(jsonBody.error.includes('ADMIN'), true);
    });

    await t.test('admin user passes requireRole authorization', async () => {
      let nextCalled = false;
      const req: any = {
        user: { id: adminAId, tenantId: tenantAId, role: 'ADMIN' },
        tenantId: tenantAId,
      };
      const res: any = {};

      const middleware = requireRole('ADMIN');
      middleware(req, res, () => { nextCalled = true; });

      assert.strictEqual(nextCalled, true);
    });
  });

  // --------------------------------------------------------------------------
  // 2. Tenant Isolation & Ownership Enforcement
  // --------------------------------------------------------------------------
  await suite.test('2. Tenant Isolation & Ownership Enforcement', async (t) => {
    await t.test('rejects registration for non-existent phone number with 404', async () => {
      let statusCode = 0;
      let jsonBody: any = null;

      const req: any = {
        user: { id: adminAId, tenantId: tenantAId, role: 'ADMIN' },
        tenantId: tenantAId,
        params: { phoneNumberId: 'non_existent_phone_999' },
        body: { pin: '123456' },
      };
      const res: any = {
        status: (c: number) => { statusCode = c; return res; },
        json: (b: any) => { jsonBody = b; return res; },
      };

      await registerPhoneNumber(req, res);
      assert.strictEqual(statusCode, 404);
      assert.strictEqual(jsonBody.success, false);
      assert.strictEqual(jsonBody.code, 'PHONE_NUMBER_NOT_FOUND');
    });

    await t.test('prevents Tenant B from registering Tenant A phone number (cross-tenant isolation)', async () => {
      // Seed phone number belonging to Tenant A
      seedConnectedAccountAndNumber(tenantAId, 'waba_tenant_a', 'phone_tenant_a_100');

      let statusCode = 0;
      let jsonBody: any = null;

      // Tenant B admin attempts to register Tenant A's phone number
      const req: any = {
        user: { id: adminBId, tenantId: tenantBId, role: 'ADMIN' },
        tenantId: tenantBId, // Authenticated as Tenant B
        params: { phoneNumberId: 'phone_tenant_a_100' },
        body: { pin: '123456' },
      };
      const res: any = {
        status: (c: number) => { statusCode = c; return res; },
        json: (b: any) => { jsonBody = b; return res; },
      };

      await registerPhoneNumber(req, res);
      assert.strictEqual(statusCode, 404);
      assert.strictEqual(jsonBody.success, false);
      assert.strictEqual(jsonBody.code, 'PHONE_NUMBER_NOT_FOUND');

      // Verify Tenant A's number remains unregistered
      const tenantANumber = mockNumbers.find((n) => n.phoneNumberId === 'phone_tenant_a_100');
      assert.strictEqual(tenantANumber.isRegistered, false);
    });

    await t.test('ignores tenantId in request body and strictly uses authenticated req.tenantId', async () => {
      seedConnectedAccountAndNumber(tenantAId, 'waba_tenant_a', 'phone_tenant_a_200');

      let statusCode = 0;
      let jsonBody: any = null;

      // Caller claims tenantBId in body, but authenticated as tenantAId
      const req: any = {
        user: { id: adminAId, tenantId: tenantAId, role: 'ADMIN' },
        tenantId: tenantAId,
        params: { phoneNumberId: 'phone_tenant_a_200' },
        body: {
          pin: '123456',
          tenantId: tenantBId.toString(), // Forged body field!
        },
      };
      const res: any = {
        status: (c: number) => { statusCode = c; return res; },
        json: (b: any) => { jsonBody = b; return res; },
      };

      await registerPhoneNumber(req, res);
      assert.strictEqual(statusCode, 200);
      assert.strictEqual(jsonBody.success, true);

      // Verify record is updated under Tenant A, NOT Tenant B
      const num = mockNumbers.find((n) => n.phoneNumberId === 'phone_tenant_a_200');
      assert.strictEqual(num.tenantId.toString(), tenantAId.toString());
      assert.strictEqual(num.isRegistered, true);
    });

    await t.test('rejects registration if associated WhatsApp account is DISCONNECTED (400)', async () => {
      const { account } = seedConnectedAccountAndNumber(tenantAId, 'waba_disconnected', 'phone_disc_101');
      account.status = 'DISCONNECTED';

      let statusCode = 0;
      let jsonBody: any = null;

      const req: any = {
        user: { id: adminAId, tenantId: tenantAId, role: 'ADMIN' },
        tenantId: tenantAId,
        params: { phoneNumberId: 'phone_disc_101' },
        body: { pin: '123456' },
      };
      const res: any = {
        status: (c: number) => { statusCode = c; return res; },
        json: (b: any) => { jsonBody = b; return res; },
      };

      await registerPhoneNumber(req, res);
      assert.strictEqual(statusCode, 400);
      assert.strictEqual(jsonBody.code, 'ACCOUNT_NOT_CONNECTED');
    });
  });

  // --------------------------------------------------------------------------
  // 3. Input Validation & Credential Redaction
  // --------------------------------------------------------------------------
  await suite.test('3. Input Validation & Credential Redaction', async (t) => {
    seedConnectedAccountAndNumber(tenantAId, 'waba_val_1', 'phone_val_101');

    await t.test('rejects missing or empty PIN (400 MISSING_PIN)', async () => {
      let statusCode = 0;
      let jsonBody: any = null;

      const req: any = {
        user: { id: adminAId, tenantId: tenantAId, role: 'ADMIN' },
        tenantId: tenantAId,
        params: { phoneNumberId: 'phone_val_101' },
        body: { pin: '' },
      };
      const res: any = {
        status: (c: number) => { statusCode = c; return res; },
        json: (b: any) => { jsonBody = b; return res; },
      };

      await registerPhoneNumber(req, res);
      assert.strictEqual(statusCode, 400);
      assert.strictEqual(jsonBody.code, 'MISSING_PIN');
    });

    await t.test('rejects PIN with non-numeric characters (400 INVALID_PIN_FORMAT)', async () => {
      let statusCode = 0;
      let jsonBody: any = null;

      const req: any = {
        user: { id: adminAId, tenantId: tenantAId, role: 'ADMIN' },
        tenantId: tenantAId,
        params: { phoneNumberId: 'phone_val_101' },
        body: { pin: '12a456' },
      };
      const res: any = {
        status: (c: number) => { statusCode = c; return res; },
        json: (b: any) => { jsonBody = b; return res; },
      };

      await registerPhoneNumber(req, res);
      assert.strictEqual(statusCode, 400);
      assert.strictEqual(jsonBody.code, 'INVALID_PIN_FORMAT');
    });

    await t.test('rejects PIN with invalid length (e.g. 5 digits or 7 digits) (400)', async () => {
      for (const invalidPin of ['12345', '1234567', '123']) {
        let statusCode = 0;
        let jsonBody: any = null;

        const req: any = {
          user: { id: adminAId, tenantId: tenantAId, role: 'ADMIN' },
          tenantId: tenantAId,
          params: { phoneNumberId: 'phone_val_101' },
          body: { pin: invalidPin },
        };
        const res: any = {
          status: (c: number) => { statusCode = c; return res; },
          json: (b: any) => { jsonBody = b; return res; },
        };

        await registerPhoneNumber(req, res);
        assert.strictEqual(statusCode, 400);
        assert.strictEqual(jsonBody.code, 'INVALID_PIN_FORMAT');
      }
    });

    await t.test('rejects invalid data_localization_region format (400)', async () => {
      let statusCode = 0;
      let jsonBody: any = null;

      const req: any = {
        user: { id: adminAId, tenantId: tenantAId, role: 'ADMIN' },
        tenantId: tenantAId,
        params: { phoneNumberId: 'phone_val_101' },
        body: { pin: '123456', data_localization_region: 'INVALID_LONG_CODE' },
      };
      const res: any = {
        status: (c: number) => { statusCode = c; return res; },
        json: (b: any) => { jsonBody = b; return res; },
      };

      await registerPhoneNumber(req, res);
      assert.strictEqual(statusCode, 400);
      assert.strictEqual(jsonBody.code, 'INVALID_DATA_LOCALIZATION_REGION');
    });

    await t.test('never returns PIN or access tokens in successful API response', async () => {
      seedConnectedAccountAndNumber(tenantAId, 'waba_val_1', 'phone_val_101');
      let statusCode = 0;
      let jsonBody: any = null;

      const req: any = {
        user: { id: adminAId, tenantId: tenantAId, role: 'ADMIN' },
        tenantId: tenantAId,
        params: { phoneNumberId: 'phone_val_101' },
        body: { pin: '891234' },
      };
      const res: any = {
        status: (c: number) => { statusCode = c; return res; },
        json: (b: any) => { jsonBody = b; return res; },
      };

      await registerPhoneNumber(req, res);
      assert.strictEqual(statusCode, 200);
      assert.strictEqual(jsonBody.success, true);

      const responseString = JSON.stringify(jsonBody);
      assert.strictEqual(responseString.includes('891234'), false, 'PIN must never be present in response');
      assert.strictEqual(responseString.includes('test_meta_access_token'), false, 'Access token must never be present in response');
      assert.strictEqual(jsonBody.pin, undefined);
      assert.strictEqual(jsonBody.accessToken, undefined);
    });
  });

  // --------------------------------------------------------------------------
  // 4. Meta Cloud API Interaction & State Persistence
  // --------------------------------------------------------------------------
  await suite.test('4. Meta Cloud API Interaction & State Persistence', async (t) => {
    await t.test('successful Meta registration marks isRegistered: true and records registeredAt', async () => {
      seedConnectedAccountAndNumber(tenantAId, 'waba_reg_succ', 'phone_reg_succ_101');

      let metaCalled = false;
      let capturedBody: any = null;
      let capturedAuth: string | undefined = undefined;

      whatsappOnboardingService.setMockHandler(async (endpoint, options) => {
        if (endpoint === 'phone_reg_succ_101/register') {
          metaCalled = true;
          capturedBody = options.body;
          capturedAuth = options.headers?.Authorization;
          return { success: true };
        }
        return { success: true };
      });

      let statusCode = 0;
      let jsonBody: any = null;

      const req: any = {
        user: { id: adminAId, tenantId: tenantAId, role: 'ADMIN' },
        tenantId: tenantAId,
        params: { phoneNumberId: 'phone_reg_succ_101' },
        body: { pin: '654321', data_localization_region: 'CH' },
      };
      const res: any = {
        status: (c: number) => { statusCode = c; return res; },
        json: (b: any) => { jsonBody = b; return res; },
      };

      await registerPhoneNumber(req, res);

      assert.strictEqual(statusCode, 200);
      assert.strictEqual(jsonBody.success, true);
      assert.strictEqual(jsonBody.phoneNumber.isRegistered, true);
      assert.strictEqual(metaCalled, true);
      assert.strictEqual(capturedBody.messaging_product, 'whatsapp');
      assert.strictEqual(capturedBody.pin, '654321');
      assert.strictEqual(capturedBody.data_localization_region, 'CH');
      assert.strictEqual(capturedAuth?.includes('test_meta_access_token_secret_value_12345'), true);

      // Verify persistent record in database
      const savedNumber = mockNumbers.find((n) => n.phoneNumberId === 'phone_reg_succ_101');
      assert.strictEqual(savedNumber.isRegistered, true);
      assert.strictEqual(savedNumber.status, 'CONNECTED');
      assert.strictEqual(savedNumber.registeredAt instanceof Date, true);
    });

    await t.test('handles Meta API rejection without marking number as registered', async () => {
      seedConnectedAccountAndNumber(tenantAId, 'waba_reg_fail', 'phone_reg_fail_202');

      whatsappOnboardingService.setMockHandler(async (endpoint) => {
        if (endpoint === 'phone_reg_fail_202/register') {
          throw new OnboardingError('Meta API error: Two-step verification PIN is incorrect or number is locked', 400, 'META_API_ERROR');
        }
        return { success: true };
      });

      let statusCode = 0;
      let jsonBody: any = null;

      const req: any = {
        user: { id: adminAId, tenantId: tenantAId, role: 'ADMIN' },
        tenantId: tenantAId,
        params: { phoneNumberId: 'phone_reg_fail_202' },
        body: { pin: '111111' },
      };
      const res: any = {
        status: (c: number) => { statusCode = c; return res; },
        json: (b: any) => { jsonBody = b; return res; },
      };

      await registerPhoneNumber(req, res);

      assert.strictEqual(statusCode, 400);
      assert.strictEqual(jsonBody.success, false);
      assert.strictEqual(jsonBody.code, 'META_API_ERROR');

      // Verify persistent record is NOT marked as registered
      const savedNumber = mockNumbers.find((n) => n.phoneNumberId === 'phone_reg_fail_202');
      assert.strictEqual(savedNumber.isRegistered, false);
      assert.strictEqual(savedNumber.registeredAt, undefined);
    });

    await t.test('handles Meta network timeout / 502 safely', async () => {
      seedConnectedAccountAndNumber(tenantAId, 'waba_reg_timeout', 'phone_reg_timeout_303');

      whatsappOnboardingService.setMockHandler(async () => {
        throw new OnboardingError('Failed to connect to Meta Graph API: Request timed out', 502, 'META_NETWORK_ERROR');
      });

      let statusCode = 0;
      let jsonBody: any = null;

      const req: any = {
        user: { id: adminAId, tenantId: tenantAId, role: 'ADMIN' },
        tenantId: tenantAId,
        params: { phoneNumberId: 'phone_reg_timeout_303' },
        body: { pin: '123456' },
      };
      const res: any = {
        status: (c: number) => { statusCode = c; return res; },
        json: (b: any) => { jsonBody = b; return res; },
      };

      await registerPhoneNumber(req, res);
      assert.strictEqual(statusCode, 502);
      assert.strictEqual(jsonBody.code, 'META_NETWORK_ERROR');

      const savedNumber = mockNumbers.find((n) => n.phoneNumberId === 'phone_reg_timeout_303');
      assert.strictEqual(savedNumber.isRegistered, false);
    });
  });

  // --------------------------------------------------------------------------
  // 5. Concurrency & Duplicate Registration Defense
  // --------------------------------------------------------------------------
  await suite.test('5. Concurrency & Duplicate Registration Defense', async (t) => {
    await t.test('rejects concurrent registration requests on the same phone number (409 Conflict)', async () => {
      seedConnectedAccountAndNumber(tenantAId, 'waba_concurrent', 'phone_concurrent_404');

      // Simulate artificial latency in Meta API handler to create concurrency window
      whatsappOnboardingService.setMockHandler(async (endpoint) => {
        if (endpoint === 'phone_concurrent_404/register') {
          await new Promise((resolve) => setTimeout(resolve, 50));
          return { success: true };
        }
        return { success: true };
      });

      const call1 = whatsappOnboardingService.registerPhoneNumber({
        tenantId: tenantAId.toString(),
        userId: adminAId.toString(),
        phoneNumberId: 'phone_concurrent_404',
        pin: '123456',
      });

      const call2 = whatsappOnboardingService.registerPhoneNumber({
        tenantId: tenantAId.toString(),
        userId: adminAId.toString(),
        phoneNumberId: 'phone_concurrent_404',
        pin: '123456',
      });

      const results = await Promise.allSettled([call1, call2]);
      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const rejected = results.filter((r) => r.status === 'rejected');

      assert.strictEqual(fulfilled.length, 1, 'Exactly one concurrent registration should succeed');
      assert.strictEqual(rejected.length, 1, 'Concurrent registration must be rejected with 409');

      const rejectedError = (rejected[0] as PromiseRejectedResult).reason;
      assert.strictEqual(rejectedError.statusCode, 409);
      assert.strictEqual(rejectedError.code, 'REGISTRATION_IN_PROGRESS');
    });

    await t.test('allows subsequent registration after lock release (e.g. PIN update)', async () => {
      seedConnectedAccountAndNumber(tenantAId, 'waba_subsequent', 'phone_subsequent_505');

      // First registration
      const res1 = await whatsappOnboardingService.registerPhoneNumber({
        tenantId: tenantAId.toString(),
        userId: adminAId.toString(),
        phoneNumberId: 'phone_subsequent_505',
        pin: '123456',
      });
      assert.strictEqual(res1.success, true);
      assert.strictEqual(res1.phoneNumber.isRegistered, true);

      // Second registration (e.g. updating 2FA PIN) after first completes
      const res2 = await whatsappOnboardingService.registerPhoneNumber({
        tenantId: tenantAId.toString(),
        userId: adminAId.toString(),
        phoneNumberId: 'phone_subsequent_505',
        pin: '654321',
      });
      assert.strictEqual(res2.success, true);
      assert.strictEqual(res2.phoneNumber.isRegistered, true);
    });
  });

  // --------------------------------------------------------------------------
  // 6. Status Endpoint Integration
  // --------------------------------------------------------------------------
  await suite.test('6. Status Endpoint Reports Registration State', async (t) => {
    seedConnectedAccountAndNumber(tenantAId, 'waba_status_tenant', 'phone_status_606');

    // Before registration
    const statusBefore = await whatsappOnboardingService.getConnectionStatus(tenantAId.toString());
    const phoneBefore = statusBefore.numbers.find((n) => n.phoneNumberId === 'phone_status_606');
    assert.strictEqual(phoneBefore?.isRegistered, false);

    // Perform registration
    await whatsappOnboardingService.registerPhoneNumber({
      tenantId: tenantAId.toString(),
      userId: adminAId.toString(),
      phoneNumberId: 'phone_status_606',
      pin: '123456',
    });

    // After registration
    const statusAfter = await whatsappOnboardingService.getConnectionStatus(tenantAId.toString());
    const phoneAfter = statusAfter.numbers.find((n) => n.phoneNumberId === 'phone_status_606');
    assert.strictEqual(phoneAfter?.isRegistered, true);
    assert.strictEqual(phoneAfter?.registeredAt instanceof Date, true);
  });
});
