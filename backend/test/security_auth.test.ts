import test from 'node:test';
import assert from 'node:assert';
import { Types } from 'mongoose';
import {
  hashPassword,
  verifyPassword,
  createJwt,
  verifyJwt,
  generateApiKey,
  hashSha256,
} from '../src/utils/crypto';
import {
  authenticate,
  requireRole,
  getAuthenticatedTenantId,
} from '../src/middleware/auth.middleware';
import { User } from '../src/models/User';
import { Tenant } from '../src/models/Tenant';

/**
 * ============================================================================
 * SECURITY TEST SUITE: AUTHENTICATION, AUTHORIZATION & TENANT FORGERY DEFENSE
 * ============================================================================
 */

test('Password Hashing and Timing-Safe Verification', async (t) => {
  await t.test('hashes password using scrypt with random salt', async () => {
    const rawPass = 'SuperSecureP@ssword123';
    const hash1 = await hashPassword(rawPass);
    const hash2 = await hashPassword(rawPass);

    assert.notStrictEqual(hash1, hash2, 'Salts must make repeated hashes unique');
    assert.strictEqual(hash1.includes(':'), true, 'Format must be salt:keyHex');
  });

  await t.test('verifies correct password against stored scrypt hash', async () => {
    const rawPass = 'SuperSecureP@ssword123';
    const hash = await hashPassword(rawPass);

    const isValid = await verifyPassword(rawPass, hash);
    assert.strictEqual(isValid, true);
  });

  await t.test('rejects incorrect password against stored hash', async () => {
    const rawPass = 'SuperSecureP@ssword123';
    const hash = await hashPassword(rawPass);

    const isValid = await verifyPassword('WrongPassword!', hash);
    assert.strictEqual(isValid, false);
  });

  await t.test('rejects malformed hash strings gracefully without crashing', async () => {
    assert.strictEqual(await verifyPassword('any', ''), false);
    assert.strictEqual(await verifyPassword('any', 'invalid_no_colon'), false);
    assert.strictEqual(await verifyPassword('any', 'salt:invalidhex'), false);
  });
});

test('Cryptographic JWT Generation, Expiry, and Tamper Resistance', async (t) => {
  const secret = 'test_jwt_secret_32_bytes_long_key!!';
  const tenantId = new Types.ObjectId().toString();
  const userId = new Types.ObjectId().toString();

  await t.test('generates and verifies valid token returning payload', () => {
    const token = createJwt({ userId, tenantId, role: 'ADMIN' }, secret, 3600);
    const decoded = verifyJwt(token, secret);

    assert.strictEqual(decoded.userId, userId);
    assert.strictEqual(decoded.tenantId, tenantId);
    assert.strictEqual(decoded.role, 'ADMIN');
  });

  await t.test('rejects token signed with a different secret', () => {
    const token = createJwt({ userId, tenantId, role: 'ADMIN' }, secret, 3600);
    const wrongSecret = 'different_secret_key_1234567890!';

    assert.throws(() => {
      verifyJwt(token, wrongSecret);
    }, /Invalid token signature/);
  });

  await t.test('rejects token when payload has been tampered with (privilege escalation attempt)', () => {
    const token = createJwt({ userId, tenantId, role: 'AGENT' }, secret, 3600);
    const [header, payload, sig] = token.split('.');

    // Attacker modifies payload from AGENT to ADMIN
    const decodedPayload = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    decodedPayload.role = 'ADMIN';
    const tamperedPayload = Buffer.from(JSON.stringify(decodedPayload)).toString('base64url');

    const tamperedToken = `${header}.${tamperedPayload}.${sig}`;

    assert.throws(() => {
      verifyJwt(tamperedToken, secret);
    }, /Invalid token signature/);
  });

  await t.test('rejects expired tokens', () => {
    // Generate token that expired 10 seconds ago
    const expiredToken = createJwt({ userId, tenantId, role: 'ADMIN' }, secret, -10);

    assert.throws(() => {
      verifyJwt(expiredToken, secret);
    }, /Token has expired/);
  });
});

test('API Key Generation and Cryptographic Hash Lookup', async (t) => {
  await t.test('generates API key with correct prefix and SHA-256 hash', () => {
    const { rawKey, keyHash, preview } = generateApiKey();

    assert.strictEqual(rawKey.startsWith('ox_live_'), true);
    assert.strictEqual(keyHash, hashSha256(rawKey));
    assert.strictEqual(preview.startsWith('ox_live_'), true);
    assert.notStrictEqual(rawKey, keyHash, 'Raw key must not equal stored hash');
  });
});

test('Authentication Middleware Security and Tenant Boundary Defense', async (t) => {
  const secret = 'test_jwt_secret_for_middleware_test!!';
  process.env.JWT_SECRET = secret;

  const tenantAId = new Types.ObjectId();
  const tenantBId = new Types.ObjectId();
  const userAId = new Types.ObjectId();

  // Mock User and Tenant lookups for unit testing
  const origUserFindById = User.findById;
  const origTenantFindById = Tenant.findById;

  t.after(() => {
    User.findById = origUserFindById;
    Tenant.findById = origTenantFindById;
  });

  // Setup mock models
  (User as any).findById = async (id: any) => {
    if (id.toString() === userAId.toString()) {
      return {
        _id: userAId,
        tenantId: tenantAId,
        role: 'AGENT',
        email: 'agent@tenanta.com',
        displayName: 'Agent A',
        status: 'ACTIVE',
      };
    }
    return null;
  };

  (Tenant as any).findById = async (id: any) => {
    if (id.toString() === tenantAId.toString()) {
      return {
        _id: tenantAId,
        name: 'Tenant A',
        status: 'ACTIVE',
      };
    }
    return null;
  };

  await t.test('rejects unauthenticated request missing credentials (401)', async () => {
    let statusCode = 0;
    let jsonBody: any = null;
    const req: any = { headers: {} };
    const res: any = {
      status(code: number) { statusCode = code; return this; },
      json(body: any) { jsonBody = body; return this; },
    };
    let nextCalled = false;

    await authenticate(req, res, () => { nextCalled = true; });

    assert.strictEqual(nextCalled, false);
    assert.strictEqual(statusCode, 401);
    assert.strictEqual(jsonBody.success, false);
    assert.strictEqual(jsonBody.error.includes('Authentication required'), true);
  });

  await t.test('rejects request with invalid bearer token (401)', async () => {
    let statusCode = 0;
    let jsonBody: any = null;
    const req: any = { headers: { authorization: 'Bearer invalid.bogus.token' } };
    const res: any = {
      status(code: number) { statusCode = code; return this; },
      json(body: any) { jsonBody = body; return this; },
    };
    let nextCalled = false;

    await authenticate(req, res, () => { nextCalled = true; });

    assert.strictEqual(nextCalled, false);
    assert.strictEqual(statusCode, 401);
  });

  await t.test('authenticates valid token, sets req.user and req.tenantId', async () => {
    const validToken = createJwt(
      { userId: userAId.toString(), tenantId: tenantAId.toString(), role: 'AGENT' },
      secret,
      3600
    );

    let statusCode = 0;
    const req: any = { headers: { authorization: `Bearer ${validToken}` } };
    const res: any = {
      status(code: number) { statusCode = code; return this; },
      json() { return this; },
    };
    let nextCalled = false;

    await authenticate(req, res, () => { nextCalled = true; });

    assert.strictEqual(nextCalled, true);
    assert.strictEqual(statusCode, 0); // No error status set
    assert.strictEqual(req.user.id.toString(), userAId.toString());
    assert.strictEqual(req.tenantId.toString(), tenantAId.toString());
  });

  await t.test('CRITICAL SECURITY: rejects cross-tenant forgery when client passes mismatched x-tenant-id header (403)', async () => {
    const validToken = createJwt(
      { userId: userAId.toString(), tenantId: tenantAId.toString(), role: 'AGENT' },
      secret,
      3600
    );

    let statusCode = 0;
    let jsonBody: any = null;
    // Attacker has token for Tenant A, but sends x-tenant-id for Tenant B
    const req: any = {
      headers: {
        authorization: `Bearer ${validToken}`,
        'x-tenant-id': tenantBId.toString(),
      },
    };
    const res: any = {
      status(code: number) { statusCode = code; return this; },
      json(body: any) { jsonBody = body; return this; },
    };
    let nextCalled = false;

    await authenticate(req, res, () => { nextCalled = true; });

    assert.strictEqual(nextCalled, false, 'Middleware must NOT call next() when tenant mismatch occurs');
    assert.strictEqual(statusCode, 403, 'Must return 403 Forbidden');
    assert.strictEqual(jsonBody.success, false);
    assert.strictEqual(jsonBody.error.includes('Tenant ID mismatch'), true);
  });

  await t.test('CRITICAL SECURITY: rejects cross-tenant forgery when client passes mismatched body tenantId (403)', async () => {
    const validToken = createJwt(
      { userId: userAId.toString(), tenantId: tenantAId.toString(), role: 'AGENT' },
      secret,
      3600
    );

    let statusCode = 0;
    let jsonBody: any = null;
    // Attacker has token for Tenant A, but sends body { tenantId: TenantB }
    const req: any = {
      headers: {
        authorization: `Bearer ${validToken}`,
      },
      body: {
        tenantId: tenantBId.toString(),
        message: 'Malicious cross-tenant message',
      },
    };
    const res: any = {
      status(code: number) { statusCode = code; return this; },
      json(body: any) { jsonBody = body; return this; },
    };
    let nextCalled = false;

    await authenticate(req, res, () => { nextCalled = true; });

    assert.strictEqual(nextCalled, false);
    assert.strictEqual(statusCode, 403);
    assert.strictEqual(jsonBody.error.includes('Tenant ID mismatch'), true);
  });

  await t.test('CRITICAL SECURITY: rejects cross-tenant forgery when client passes mismatched query tenantId (403)', async () => {
    const validToken = createJwt(
      { userId: userAId.toString(), tenantId: tenantAId.toString(), role: 'AGENT' },
      secret,
      3600
    );

    let statusCode = 0;
    let jsonBody: any = null;
    const req: any = {
      headers: { authorization: `Bearer ${validToken}` },
      query: { tenantId: tenantBId.toString() },
    };
    const res: any = {
      status(code: number) { statusCode = code; return this; },
      json(body: any) { jsonBody = body; return this; },
    };
    let nextCalled = false;

    await authenticate(req, res, () => { nextCalled = true; });

    assert.strictEqual(nextCalled, false);
    assert.strictEqual(statusCode, 403);
  });
});

test('Role-Based Access Control (RBAC) Enforcement', async (t) => {
  const adminUser = {
    id: new Types.ObjectId(),
    tenantId: new Types.ObjectId(),
    role: 'ADMIN' as const,
    email: 'admin@oxiro.com',
    displayName: 'Admin User',
  };

  const agentUser = {
    id: new Types.ObjectId(),
    tenantId: new Types.ObjectId(),
    role: 'AGENT' as const,
    email: 'agent@oxiro.com',
    displayName: 'Agent User',
  };

  await t.test('allows ADMIN user to access ADMIN-only endpoint', () => {
    const req: any = { user: adminUser };
    let statusCode = 0;
    const res: any = {
      status(code: number) { statusCode = code; return this; },
      json() { return this; },
    };
    let nextCalled = false;

    requireRole('ADMIN')(req, res, () => { nextCalled = true; });

    assert.strictEqual(nextCalled, true);
    assert.strictEqual(statusCode, 0);
  });

  await t.test('blocks AGENT user from accessing ADMIN-only endpoint (403)', () => {
    const req: any = { user: agentUser };
    let statusCode = 0;
    let jsonBody: any = null;
    const res: any = {
      status(code: number) { statusCode = code; return this; },
      json(body: any) { jsonBody = body; return this; },
    };
    let nextCalled = false;

    requireRole('ADMIN')(req, res, () => { nextCalled = true; });

    assert.strictEqual(nextCalled, false);
    assert.strictEqual(statusCode, 403);
    assert.strictEqual(jsonBody.error.includes('Insufficient permissions'), false); // Message is 'Forbidden: Action requires one of the following roles: ADMIN'
    assert.strictEqual(jsonBody.error.includes('ADMIN'), true);
  });

  await t.test('allows both AGENT and ADMIN users to access shared endpoint', () => {
    const rbacMiddleware = requireRole('ADMIN', 'AGENT');

    let nextCount = 0;
    const res: any = { status() { return this; }, json() { return this; } };

    rbacMiddleware({ user: adminUser } as any, res, () => { nextCount++; });
    rbacMiddleware({ user: agentUser } as any, res, () => { nextCount++; });

    assert.strictEqual(nextCount, 2);
  });

  await t.test('getAuthenticatedTenantId helper returns verified tenantId', () => {
    const expectedId = new Types.ObjectId();
    const req: any = { tenantId: expectedId };

    const resolved = getAuthenticatedTenantId(req);
    assert.strictEqual(resolved.toString(), expectedId.toString());
  });

  await t.test('getAuthenticatedTenantId helper throws if request is unauthenticated', () => {
    const req: any = {};
    assert.throws(() => {
      getAuthenticatedTenantId(req);
    }, /Unauthenticated request/);
  });
});
