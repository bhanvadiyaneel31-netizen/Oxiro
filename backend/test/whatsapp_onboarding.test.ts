import test from 'node:test';
import assert from 'node:assert';
import { Types } from 'mongoose';
import {
  whatsappOnboardingService,
  OnboardingError,
} from '../src/services/onboarding/whatsappOnboarding.service';
import {
  getOnboardingConfig,
  exchangeOnboardingCode,
  getOnboardingStatus,
} from '../src/controllers/whatsappOnboarding.controller';
import { WhatsAppAccount } from '../src/models/WhatsAppAccount';
import { WhatsAppNumber } from '../src/models/WhatsAppNumber';
import { User } from '../src/models/User';
import { Tenant } from '../src/models/Tenant';
import { createJwt, verifyJwt } from '../src/utils/crypto';
import { credentialEncryptionService } from '../src/services/security/credentialEncryption.service';
import { authenticate, requireRole } from '../src/middleware/auth.middleware';

/**
 * ============================================================================
 * PHASE 3 INCREMENT 1 TEST SUITE: CUSTOMER ONBOARDING (META EMBEDDED SIGNUP)
 * ============================================================================
 */

test('WhatsApp Embedded Signup Onboarding Test Suite', async (suite) => {
  const originalEnv = { ...process.env };
  const testSecret = 'test_jwt_secret_phase3_onboarding_key_32chars!';
  process.env.JWT_SECRET = testSecret;
  process.env.META_APP_SECRET = 'test_meta_app_secret_16chars!';
  process.env.META_APP_ID = '123456789012345';
  process.env.WHATSAPP_CONFIG_ID = 'conf_9876543210';
  process.env.WHATSAPP_GRAPH_API_VERSION = 'v22.0';
  process.env.NODE_ENV = 'test';

  suite.after(() => {
    process.env = originalEnv;
    whatsappOnboardingService.setMockHandler(null);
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
  const origUserFindById = User.findById;
  const origTenantFindById = Tenant.findById;

  const createQueryMock = (doc: any) => {
    const q: any = {
      then(resolve: any, reject: any) {
        return Promise.resolve(doc).then(resolve, reject);
      },
      sort(_criteria: any) {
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
    };
    return q;
  };

  suite.beforeEach(() => {
    mockAccounts = [];
    mockNumbers = [];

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

    (WhatsAppAccount as any).findOne = (query: any) => {
      const found = mockAccounts.find((acc) => {
        if (query._id && acc._id.toString() !== query._id.toString()) return false;
        if (query.tenantId) {
          if (query.tenantId.$ne && acc.tenantId.toString() === query.tenantId.$ne.toString()) return false;
          if (!query.tenantId.$ne && acc.tenantId.toString() !== query.tenantId.toString()) return false;
        }
        if (query.wabaId && acc.wabaId !== query.wabaId) return false;
        return true;
      });
      return createQueryMock(found || null);
    };

    (WhatsAppAccount as any).find = (query: any) => {
      const results = mockAccounts.filter((acc) => {
        if (query.tenantId && acc.tenantId.toString() !== query.tenantId.toString()) return false;
        return true;
      });
      return createFindQueryMock(results);
    };

    (WhatsAppNumber as any).findOne = (query: any) => {
      const found = mockNumbers.find((num) => {
        if (query._id && num._id.toString() !== query._id.toString()) return false;
        if (query.tenantId) {
          if (query.tenantId.$ne && num.tenantId.toString() === query.tenantId.$ne.toString()) return false;
          if (!query.tenantId.$ne && num.tenantId.toString() !== query.tenantId.toString()) return false;
        }
        if (query.phoneNumberId && num.phoneNumberId !== query.phoneNumberId) return false;
        return true;
      });
      return createQueryMock(found || null);
    };

    (WhatsAppNumber as any).find = (query: any) => {
      const results = mockNumbers.filter((num) => {
        if (query.tenantId && num.tenantId.toString() !== query.tenantId.toString()) return false;
        return true;
      });
      return createFindQueryMock(results);
    };

    (User as any).findById = async (id: any) => {
      const idStr = id ? id.toString() : '';
      if (idStr === adminAId.toString()) {
        return { _id: adminAId, tenantId: tenantAId, role: 'ADMIN', email: 'admin@a.com', displayName: 'Admin A', status: 'ACTIVE' };
      }
      if (idStr === agentAId.toString()) {
        return { _id: agentAId, tenantId: tenantAId, role: 'AGENT', email: 'agent@a.com', displayName: 'Agent A', status: 'ACTIVE' };
      }
      if (idStr === adminBId.toString()) {
        return { _id: adminBId, tenantId: tenantBId, role: 'ADMIN', email: 'admin@b.com', displayName: 'Admin B', status: 'ACTIVE' };
      }
      return null;
    };

    (Tenant as any).findById = async (id: any) => {
      const idStr = id ? id.toString() : '';
      if (idStr === tenantAId.toString() || idStr === tenantBId.toString()) {
        return { _id: new Types.ObjectId(idStr), status: 'ACTIVE' };
      }
      return null;
    };
  });

  suite.afterEach(() => {
    WhatsAppAccount.findOne = origAccountFindOne;
    WhatsAppAccount.find = origAccountFind;
    WhatsAppAccount.prototype.save = origAccountSave;
    WhatsAppNumber.findOne = origNumberFindOne;
    WhatsAppNumber.find = origNumberFind;
    WhatsAppNumber.prototype.save = origNumberSave;
    User.findById = origUserFindById;
    Tenant.findById = origTenantFindById;
    whatsappOnboardingService.setMockHandler(null);
  });

  // --------------------------------------------------------------------------
  // 1. Configuration & CSRF State Security
  // --------------------------------------------------------------------------
  await suite.test('1. Configuration & State Security', async (t) => {
    await t.test('returns clear error when Meta Embedded Signup configuration is missing', () => {
      const savedAppId = process.env.META_APP_ID;
      delete process.env.META_APP_ID;

      const config = whatsappOnboardingService.getPublicConfig(tenantAId.toString(), adminAId.toString());
      assert.strictEqual(config.configured, false);
      assert.strictEqual(typeof config.error, 'string');
      assert.strictEqual(config.error?.includes('META_APP_ID'), true);

      process.env.META_APP_ID = savedAppId;
    });

    await t.test('returns valid public configuration and signed CSRF state when configured', () => {
      const config = whatsappOnboardingService.getPublicConfig(tenantAId.toString(), adminAId.toString());
      assert.strictEqual(config.configured, true);
      assert.strictEqual(config.appId, '123456789012345');
      assert.strictEqual(config.configId, 'conf_9876543210');
      assert.strictEqual(config.graphVersion, 'v22.0');
      assert.strictEqual(config.version, 'v4');
      assert.strictEqual(typeof config.state, 'string');

      // Verify that state can be decrypted and contains expected session binding
      const decoded = verifyJwt(config.state!, testSecret);
      assert.strictEqual(decoded.tenantId, tenantAId.toString());
      assert.strictEqual(decoded.userId, adminAId.toString());
      assert.strictEqual(decoded.purpose, 'whatsapp_embedded_signup');
    });

    await t.test('validates matching state token successfully', () => {
      const state = whatsappOnboardingService.generateStateToken(tenantAId.toString(), adminAId.toString());
      assert.doesNotThrow(() => {
        whatsappOnboardingService.validateStateToken(state, tenantAId.toString(), adminAId.toString());
      });
    });

    await t.test('rejects cross-tenant state token (cross-tenant translocation defense)', () => {
      // Token generated for Tenant A used in Tenant B's session
      const stateTenantA = whatsappOnboardingService.generateStateToken(tenantAId.toString(), adminAId.toString());
      assert.throws(() => {
        whatsappOnboardingService.validateStateToken(stateTenantA, tenantBId.toString(), adminAId.toString());
      }, /Authorization state does not match authenticated tenant session/);
    });

    await t.test('rejects cross-user state token', () => {
      const stateUserA = whatsappOnboardingService.generateStateToken(tenantAId.toString(), adminAId.toString());
      assert.throws(() => {
        whatsappOnboardingService.validateStateToken(stateUserA, tenantAId.toString(), adminBId.toString());
      }, /Authorization state does not match authenticated user session/);
    });

    await t.test('rejects expired state token', () => {
      // Create token expired 10 seconds ago
      const expiredState = createJwt(
        { tenantId: tenantAId.toString(), userId: adminAId.toString(), role: 'ADMIN', purpose: 'whatsapp_embedded_signup' },
        testSecret,
        -10
      );
      assert.throws(() => {
        whatsappOnboardingService.validateStateToken(expiredState, tenantAId.toString(), adminAId.toString());
      }, /Token has expired/);
    });

    await t.test('rejects tampered state token', () => {
      const state = whatsappOnboardingService.generateStateToken(tenantAId.toString(), adminAId.toString());
      const tampered = state.slice(0, -5) + 'xxxxx';
      assert.throws(() => {
        whatsappOnboardingService.validateStateToken(tampered, tenantAId.toString(), adminAId.toString());
      }, /Invalid token signature/);
    });
  });

  // --------------------------------------------------------------------------
  // 2. Authentication & Authorization Boundaries
  // --------------------------------------------------------------------------
  await suite.test('2. Authentication & RBAC Boundaries', async (t) => {
    await t.test('unauthenticated request is rejected with 401', async () => {
      let statusCode = 0;
      let jsonBody: any = null;

      const req: any = { headers: {} };
      const res: any = {
        status: (c: number) => { statusCode = c; return res; },
        json: (b: any) => { jsonBody = b; return res; },
      };

      await authenticate(req, res, () => {});
      assert.strictEqual(statusCode, 401);
      assert.strictEqual(jsonBody.success, false);
    });

    await t.test('non-admin user (AGENT) is blocked from onboarding with 403', async () => {
      let statusCode = 0;
      let jsonBody: any = null;

      const req: any = {
        user: { id: agentAId, tenantId: tenantAId, role: 'AGENT' },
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

    await t.test('admin user is allowed access by requireRole', async () => {
      let nextCalled = false;
      const req: any = {
        user: { id: adminAId, tenantId: tenantAId, role: 'ADMIN' },
      };
      const res: any = {};

      const middleware = requireRole('ADMIN');
      middleware(req, res, () => { nextCalled = true; });

      assert.strictEqual(nextCalled, true);
    });

    await t.test('cross-tenant ID forgery attempt in body is rejected with 403', async () => {
      const token = createJwt({ userId: adminAId.toString(), tenantId: tenantAId.toString(), role: 'ADMIN' }, testSecret);
      let statusCode = 0;
      let jsonBody: any = null;

      const req: any = {
        headers: { authorization: `Bearer ${token}` },
        body: { tenantId: tenantBId.toString() }, // Forgery attempt!
      };
      const res: any = {
        status: (c: number) => { statusCode = c; return res; },
        json: (b: any) => { jsonBody = b; return res; },
      };

      await authenticate(req, res, () => {});
      assert.strictEqual(statusCode, 403);
      assert.strictEqual(jsonBody.error.includes('Tenant ID mismatch'), true);
    });
  });

  // --------------------------------------------------------------------------
  // 3. Server-Side Token Exchange & Verification Flow
  // --------------------------------------------------------------------------
  await suite.test('3. Server-Side Token Exchange & Verification Flow', async (t) => {
    await t.test('rejects exchange request missing code or state', async () => {
      let statusCode = 0;
      let jsonBody: any = null;

      const req: any = {
        user: { id: adminAId, tenantId: tenantAId, role: 'ADMIN' },
        tenantId: tenantAId,
        body: { code: '' },
      };
      const res: any = {
        status: (c: number) => { statusCode = c; return res; },
        json: (b: any) => { jsonBody = b; return res; },
      };

      await exchangeOnboardingCode(req, res);
      assert.strictEqual(statusCode, 400);
      assert.strictEqual(jsonBody.error.includes('Missing required field'), true);
    });

    await t.test('failed Meta code exchange does not create connected account records', async () => {
      const state = whatsappOnboardingService.generateStateToken(tenantAId.toString(), adminAId.toString());

      whatsappOnboardingService.setMockHandler(async (endpoint) => {
        if (endpoint.includes('oauth/access_token')) {
          throw new OnboardingError('Meta API error: Invalid verification code format', 400, 'META_API_ERROR');
        }
        return { success: true };
      });

      let statusCode = 0;
      let jsonBody: any = null;

      const req: any = {
        user: { id: adminAId, tenantId: tenantAId, role: 'ADMIN' },
        tenantId: tenantAId,
        body: {
          code: 'invalid_meta_code_999',
          state,
          wabaId: 'waba_101',
          phoneNumberId: 'phone_202',
        },
      };
      const res: any = {
        status: (c: number) => { statusCode = c; return res; },
        json: (b: any) => { jsonBody = b; return res; },
      };

      await exchangeOnboardingCode(req, res);
      assert.strictEqual(statusCode, 400);
      assert.strictEqual(jsonBody.success, false);
      assert.strictEqual(mockAccounts.length, 0, 'No account must be created on failed exchange');
      assert.strictEqual(mockNumbers.length, 0, 'No number must be created on failed exchange');
    });

    await t.test('valid mocked response registers tenant-scoped account and number records', async () => {
      const state = whatsappOnboardingService.generateStateToken(tenantAId.toString(), adminAId.toString());

      whatsappOnboardingService.setMockHandler(async (endpoint) => {
        if (endpoint.includes('oauth/access_token')) {
          return { access_token: 'meta_user_token_valid_123', token_type: 'bearer' };
        }
        if (endpoint.includes('subscribed_apps')) {
          return { success: true };
        }
        if (endpoint === 'waba_success_101') {
          return { id: 'waba_success_101', name: 'Acme Official Store' };
        }
        if (endpoint === 'phone_success_202') {
          return {
            id: 'phone_success_202',
            display_phone_number: '+1 555-0199',
            verified_name: 'Acme Support',
            quality_rating: 'GREEN',
          };
        }
        return { success: true };
      });

      let statusCode = 0;
      let jsonBody: any = null;

      const req: any = {
        user: { id: adminAId, tenantId: tenantAId, role: 'ADMIN' },
        tenantId: tenantAId,
        body: {
          code: 'valid_auth_code_from_meta_sdk',
          state,
          wabaId: 'waba_success_101',
          phoneNumberId: 'phone_success_202',
        },
      };
      const res: any = {
        status: (c: number) => { statusCode = c; return res; },
        json: (b: any) => { jsonBody = b; return res; },
      };

      await exchangeOnboardingCode(req, res);

      assert.strictEqual(statusCode, 200);
      assert.strictEqual(jsonBody.success, true);
      assert.strictEqual(jsonBody.account.wabaId, 'waba_success_101');
      assert.strictEqual(jsonBody.account.name, 'Acme Official Store');
      assert.strictEqual(jsonBody.account.status, 'CONNECTED');
      assert.strictEqual(jsonBody.number.phoneNumberId, 'phone_success_202');
      assert.strictEqual(jsonBody.number.displayPhoneNumber, '+1 555-0199');
      assert.strictEqual(jsonBody.number.verifiedName, 'Acme Support');
      assert.strictEqual(jsonBody.number.qualityRating, 'GREEN');

      // CRITICAL: Verify accessToken is NEVER exposed in the API response
      assert.strictEqual(jsonBody.account.accessToken, undefined);
      assert.strictEqual(jsonBody.accessToken, undefined);
      assert.strictEqual(JSON.stringify(jsonBody).includes('meta_user_token_valid_123'), false);

      // Verify persisted in database under correct tenant
      assert.strictEqual(mockAccounts.length, 1);
      assert.strictEqual(mockAccounts[0].tenantId.toString(), tenantAId.toString());
      assert.strictEqual(mockAccounts[0].wabaId, 'waba_success_101');
      assert.strictEqual(mockAccounts[0].status, 'CONNECTED');

      // Verify token is encrypted at rest in database
      assert.strictEqual(credentialEncryptionService.isEncrypted(mockAccounts[0].accessToken), true);
      const decrypted = credentialEncryptionService.decrypt(mockAccounts[0].accessToken, tenantAId.toString());
      assert.strictEqual(decrypted, 'meta_user_token_valid_123');

      assert.strictEqual(mockNumbers.length, 1);
      assert.strictEqual(mockNumbers[0].tenantId.toString(), tenantAId.toString());
      assert.strictEqual(mockNumbers[0].phoneNumberId, 'phone_success_202');
      assert.strictEqual(mockNumbers[0].status, 'CONNECTED');
    });

    await t.test('repeated callbacks update existing records idempotently without duplicating', async () => {
      // First exchange
      const state1 = whatsappOnboardingService.generateStateToken(tenantAId.toString(), adminAId.toString());
      await whatsappOnboardingService.exchangeAndRegister({
        tenantId: tenantAId.toString(),
        userId: adminAId.toString(),
        code: 'mock_code_1',
        state: state1,
        wabaId: 'waba_idempotent_1',
        phoneNumberId: 'phone_idempotent_1',
      });

      assert.strictEqual(mockAccounts.length, 1);
      assert.strictEqual(mockNumbers.length, 1);

      // Repeated exchange for same WABA & number
      const state2 = whatsappOnboardingService.generateStateToken(tenantAId.toString(), adminAId.toString());
      await whatsappOnboardingService.exchangeAndRegister({
        tenantId: tenantAId.toString(),
        userId: adminAId.toString(),
        code: 'mock_code_2',
        state: state2,
        wabaId: 'waba_idempotent_1',
        phoneNumberId: 'phone_idempotent_1',
      });

      assert.strictEqual(mockAccounts.length, 1, 'Must maintain exactly 1 account record');
      assert.strictEqual(mockNumbers.length, 1, 'Must maintain exactly 1 number record');
    });

    await t.test('rejects replayed state token (anti-replay defense)', async () => {
      const stateReplay = whatsappOnboardingService.generateStateToken(tenantAId.toString(), adminAId.toString());

      // First exchange succeeds
      await whatsappOnboardingService.exchangeAndRegister({
        tenantId: tenantAId.toString(),
        userId: adminAId.toString(),
        code: 'mock_code_replay_1',
        state: stateReplay,
        wabaId: 'waba_replay_1',
        phoneNumberId: 'phone_replay_1',
      });

      // Second exchange with the exact same state token must be rejected as already used
      await assert.rejects(
        async () => {
          await whatsappOnboardingService.exchangeAndRegister({
            tenantId: tenantAId.toString(),
            userId: adminAId.toString(),
            code: 'mock_code_replay_2',
            state: stateReplay,
            wabaId: 'waba_replay_1',
            phoneNumberId: 'phone_replay_1',
          });
        },
        (err: any) => {
          assert.strictEqual(err.statusCode, 400);
          assert.strictEqual(err.code, 'STATE_ALREADY_USED');
          assert.strictEqual(err.message.includes('already been used'), true);
          return true;
        }
      );
    });

    await t.test('concurrent state consumption allows exactly 1 caller and rejects concurrent caller', async () => {
      const concurrentState = whatsappOnboardingService.generateStateToken(tenantAId.toString(), adminAId.toString());

      const results = await Promise.allSettled([
        whatsappOnboardingService.validateAndConsumeStateToken(concurrentState, tenantAId.toString(), adminAId.toString()),
        whatsappOnboardingService.validateAndConsumeStateToken(concurrentState, tenantAId.toString(), adminAId.toString()),
      ]);

      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const rejected = results.filter((r) => r.status === 'rejected');

      assert.strictEqual(fulfilled.length, 1, 'Exactly one concurrent consumer must succeed');
      assert.strictEqual(rejected.length, 1, 'Concurrent consumer must be rejected');

      const rejectedError = (rejected[0] as PromiseRejectedResult).reason;
      assert.strictEqual(rejectedError.code, 'STATE_ALREADY_USED');
      assert.strictEqual(rejectedError.statusCode, 400);
    });

    await t.test('fails safely (503) when Redis is unavailable in production (no silent memory fallback)', async () => {
      const stateProd = whatsappOnboardingService.generateStateToken(tenantAId.toString(), adminAId.toString());
      const store = whatsappOnboardingService.getStateStore();
      store.setForceProductionMode(true);

      try {
        await assert.rejects(
          async () => {
            await whatsappOnboardingService.validateAndConsumeStateToken(stateProd, tenantAId.toString(), adminAId.toString());
          },
          (err: any) => {
            assert.strictEqual(err.statusCode, 503);
            assert.strictEqual(err.code, 'STATE_STORE_UNAVAILABLE');
            assert.strictEqual(err.message.includes('Redis is required in production'), true);
            return true;
          }
        );
      } finally {
        store.setForceProductionMode(false);
      }
    });

    await t.test('fails safely (503) on Redis error during state consumption', async () => {
      const stateError = whatsappOnboardingService.generateStateToken(tenantAId.toString(), adminAId.toString());
      const store = whatsappOnboardingService.getStateStore();

      // Inject mock Redis that throws an error
      store.setMockRedis({
        set: async () => {
          throw new Error('ECONNRESET: Redis connection lost');
        },
      });

      try {
        await assert.rejects(
          async () => {
            await whatsappOnboardingService.validateAndConsumeStateToken(stateError, tenantAId.toString(), adminAId.toString());
          },
          (err: any) => {
            assert.strictEqual(err.statusCode, 503);
            assert.strictEqual(err.code, 'STATE_STORE_UNAVAILABLE');
            return true;
          }
        );
      } finally {
        store.clear();
      }
    });

    await t.test('Redis atomic consumption correctly rejects duplicate state', async () => {
      const stateRedis = whatsappOnboardingService.generateStateToken(tenantAId.toString(), adminAId.toString());
      const store = whatsappOnboardingService.getStateStore();

      let calls = 0;
      store.setMockRedis({
        set: async (_key, _val, _mode, _ttl, _flag) => {
          calls++;
          return calls === 1 ? 'OK' : null; // First call OK, second call returns null (NX failed)
        },
      });

      try {
        // First consumption succeeds
        await whatsappOnboardingService.validateAndConsumeStateToken(stateRedis, tenantAId.toString(), adminAId.toString());

        // Second consumption is rejected
        await assert.rejects(
          async () => {
            await whatsappOnboardingService.validateAndConsumeStateToken(stateRedis, tenantAId.toString(), adminAId.toString());
          },
          (err: any) => {
            assert.strictEqual(err.statusCode, 400);
            assert.strictEqual(err.code, 'STATE_ALREADY_USED');
            return true;
          }
        );
      } finally {
        store.clear();
      }
    });
  });

  // --------------------------------------------------------------------------
  // 4. Cross-Tenant Reassignment Prevention
  // --------------------------------------------------------------------------
  await suite.test('4. Cross-Tenant Reassignment Defense', async (t) => {
    await t.test('prevents WABA owned by Tenant A from being registered by Tenant B (409 Conflict)', async () => {
      // Tenant A registers WABA_TENANT_A
      const stateA = whatsappOnboardingService.generateStateToken(tenantAId.toString(), adminAId.toString());
      await whatsappOnboardingService.exchangeAndRegister({
        tenantId: tenantAId.toString(),
        userId: adminAId.toString(),
        code: 'mock_code_tenant_a',
        state: stateA,
        wabaId: 'waba_shared_attack_100',
        phoneNumberId: 'phone_shared_attack_100',
      });

      // Tenant B attempts to hijack/claim WABA_TENANT_A
      const stateB = whatsappOnboardingService.generateStateToken(tenantBId.toString(), adminBId.toString());

      await assert.rejects(
        async () => {
          await whatsappOnboardingService.exchangeAndRegister({
            tenantId: tenantBId.toString(),
            userId: adminBId.toString(),
            code: 'mock_code_tenant_b',
            state: stateB,
            wabaId: 'waba_shared_attack_100',
            phoneNumberId: 'phone_different_200',
          });
        },
        (err: any) => {
          assert.strictEqual(err.statusCode, 409);
          assert.strictEqual(err.code, 'ACCOUNT_ALREADY_EXISTS_ANOTHER_TENANT');
          assert.strictEqual(err.message.includes('already registered to another tenant'), true);
          return true;
        }
      );
    });

    await t.test('prevents Phone Number owned by Tenant A from being registered by Tenant B (409 Conflict)', async () => {
      // Tenant A registers PHONE_TENANT_A
      const stateA = whatsappOnboardingService.generateStateToken(tenantAId.toString(), adminAId.toString());
      await whatsappOnboardingService.exchangeAndRegister({
        tenantId: tenantAId.toString(),
        userId: adminAId.toString(),
        code: 'mock_code_tenant_a',
        state: stateA,
        wabaId: 'waba_first_300',
        phoneNumberId: 'phone_shared_attack_400',
      });

      // Tenant B attempts to claim the same phone number with a different WABA
      const stateB = whatsappOnboardingService.generateStateToken(tenantBId.toString(), adminBId.toString());

      await assert.rejects(
        async () => {
          await whatsappOnboardingService.exchangeAndRegister({
            tenantId: tenantBId.toString(),
            userId: adminBId.toString(),
            code: 'mock_code_tenant_b',
            state: stateB,
            wabaId: 'waba_different_500',
            phoneNumberId: 'phone_shared_attack_400',
          });
        },
        (err: any) => {
          assert.strictEqual(err.statusCode, 409);
          assert.strictEqual(err.code, 'PHONE_ALREADY_EXISTS_ANOTHER_TENANT');
          assert.strictEqual(err.message.includes('already registered to another tenant'), true);
          return true;
        }
      );
    });
  });

  // --------------------------------------------------------------------------
  // 5. Connection Status Endpoint
  // --------------------------------------------------------------------------
  await suite.test('5. Connection Status Endpoint', async (t) => {
    await t.test('returns connected: false when tenant has no connected account', async () => {
      let statusCode = 0;
      let jsonBody: any = null;

      const req: any = {
        user: { id: adminAId, tenantId: tenantAId, role: 'ADMIN' },
        tenantId: tenantAId,
      };
      const res: any = {
        status: (c: number) => { statusCode = c; return res; },
        json: (b: any) => { jsonBody = b; return res; },
      };

      await getOnboardingStatus(req, res);
      assert.strictEqual(statusCode, 200);
      assert.strictEqual(jsonBody.connected, false);
      assert.strictEqual(jsonBody.account, null);
      assert.strictEqual(jsonBody.numbers.length, 0);
    });

    await t.test('returns connected: true with sanitized metadata when tenant is connected', async () => {
      // Connect an account
      const state = whatsappOnboardingService.generateStateToken(tenantAId.toString(), adminAId.toString());
      await whatsappOnboardingService.exchangeAndRegister({
        tenantId: tenantAId.toString(),
        userId: adminAId.toString(),
        code: 'mock_code_status',
        state,
        wabaId: 'waba_status_check',
        phoneNumberId: 'phone_status_check',
      });

      let statusCode = 0;
      let jsonBody: any = null;

      const req: any = {
        user: { id: adminAId, tenantId: tenantAId, role: 'ADMIN' },
        tenantId: tenantAId,
      };
      const res: any = {
        status: (c: number) => { statusCode = c; return res; },
        json: (b: any) => { jsonBody = b; return res; },
      };

      await getOnboardingStatus(req, res);
      assert.strictEqual(statusCode, 200);
      assert.strictEqual(jsonBody.connected, true);
      assert.strictEqual(jsonBody.account.wabaId, 'waba_status_check');
      assert.strictEqual(jsonBody.numbers.length, 1);
      assert.strictEqual(jsonBody.numbers[0].phoneNumberId, 'phone_status_check');

      // Verify sanitized: no tokens present in status response
      assert.strictEqual(jsonBody.account.accessToken, undefined);
      assert.strictEqual(JSON.stringify(jsonBody).includes('enc:v1:'), false);
    });
  });
});
