import test from 'node:test';
import assert from 'node:assert';
import { Types } from 'mongoose';
import { generateApiKey, hashSha256, createJwt } from '../src/utils/crypto';
import { authenticate, requireRole } from '../src/middleware/auth.middleware';
import { authenticatePublicApiKey } from '../src/middleware/publicApiAuth.middleware';
import { User } from '../src/models/User';
import { Tenant } from '../src/models/Tenant';
import { Template } from '../src/models/Template';
import { WhatsAppNumber } from '../src/models/WhatsAppNumber';
import { Message } from '../src/models/Message';
import { sendPublicMessage } from '../src/controllers/publicApi.controller';
import { getTemplateLogs } from '../src/controllers/template.controller';
import { rotateApiKeyEndpoint, listApiKeysEndpoint, createApiKeyEndpoint } from '../src/controllers/auth.controller';
import { whatsappOutboundService } from '../src/services/outbound/whatsappOutbound.service';
import { OutboundEligibilityError } from '../src/services/outbound/outboundEligibility.service';

test('Public API and Authorization Boundary Hardening', async (t) => {
  const tenantAId = new Types.ObjectId();
  const tenantBId = new Types.ObjectId();

  // 1. Shared session middleware strictly rejects public API keys
  await t.test('authenticate middleware strictly rejects public API keys and x-api-key headers', async () => {
    const { rawKey } = generateApiKey('ox_live_');

    // Test A: Authorization: Bearer ox_live_...
    {
      const req: any = {
        headers: {
          authorization: `Bearer ${rawKey}`,
        },
      };
      let status = 0;
      let body: any = null;
      const res: any = {
        status: (code: number) => {
          status = code;
          return { json: (d: any) => { body = d; } };
        },
      };
      let nextCalled = false;
      await authenticate(req, res, () => { nextCalled = true; });
      assert.strictEqual(nextCalled, false, 'authenticate must not call next() for public API keys');
      assert.strictEqual(status, 401);
      assert.strictEqual(body.success, false);
      assert.match(body.error, /Public API keys cannot be used for interactive dashboard sessions/);
    }

    // Test B: X-API-Key header
    {
      const req: any = {
        headers: {
          'x-api-key': rawKey,
        },
      };
      let status = 0;
      let body: any = null;
      const res: any = {
        status: (code: number) => {
          status = code;
          return { json: (d: any) => { body = d; } };
        },
      };
      let nextCalled = false;
      await authenticate(req, res, () => { nextCalled = true; });
      assert.strictEqual(nextCalled, false);
      assert.strictEqual(status, 401);
      assert.strictEqual(body.success, false);
      assert.match(body.error, /Public API keys cannot be used for interactive dashboard sessions/);
    }

    // Test C: Raw token in Authorization header without Bearer prefix
    {
      const req: any = {
        headers: {
          authorization: rawKey,
        },
      };
      let status = 0;
      let body: any = null;
      const res: any = {
        status: (code: number) => {
          status = code;
          return { json: (d: any) => { body = d; } };
        },
      };
      let nextCalled = false;
      await authenticate(req, res, () => { nextCalled = true; });
      assert.strictEqual(nextCalled, false);
      assert.strictEqual(status, 401);
      assert.strictEqual(body.success, false);
    }
  });

  // 2. Dedicated Public API Key Authentication Middleware
  await t.test('authenticatePublicApiKey accepts valid API keys and populates tenant context without interactive user privileges', async () => {
    const { rawKey, keyHash, preview } = generateApiKey('ox_live_');
    const mockUser = {
      _id: new Types.ObjectId(),
      tenantId: tenantAId,
      status: 'ACTIVE',
      role: 'ADMIN',
      email: 'owner@tenant-a.com',
      displayName: 'Tenant A Admin',
      apiKeys: [{ name: 'Production Key', keyHash, preview, createdAt: new Date() }],
    };

    const origFindOne = User.findOne;
    const origTenantFindById = Tenant.findById;
    const origUpdateOne = User.updateOne;

    try {
      (User as any).findOne = async (query: any) => {
        if (query['apiKeys.keyHash'] === keyHash) return mockUser;
        return null;
      };
      (User as any).updateOne = async () => ({ acknowledged: true });
      (Tenant as any).findById = async () => ({ _id: tenantAId, status: 'ACTIVE' });

      // Test A: via X-API-Key header
      {
        const req: any = {
          headers: {
            'x-api-key': rawKey,
          },
        };
        const res: any = {
          status: (code: number) => ({
            json: (data: any) => {
              assert.fail(`Should not fail with ${code}: ${JSON.stringify(data)}`);
            },
          }),
        };

        let nextCalled = false;
        await authenticatePublicApiKey(req, res, () => { nextCalled = true; });

        assert.strictEqual(nextCalled, true);
        assert.strictEqual(req.tenantId?.toString(), tenantAId.toString());
        assert.strictEqual(req.isApiKeyAuth, true);
        assert.strictEqual(req.apiKey?.preview, preview);
        assert.strictEqual(req.apiKey?.tenantId.toString(), tenantAId.toString());
        // CRITICAL INVARIANT: req.user MUST be undefined for public API keys
        assert.strictEqual(req.user, undefined, 'req.user must NEVER be set for public API key authentication');
      }

      // Test B: via Authorization: Bearer ox_live_...
      {
        const req: any = {
          headers: {
            authorization: `Bearer ${rawKey}`,
          },
        };
        const res: any = {
          status: (code: number) => ({
            json: (data: any) => {
              assert.fail(`Should not fail with ${code}: ${JSON.stringify(data)}`);
            },
          }),
        };

        let nextCalled = false;
        await authenticatePublicApiKey(req, res, () => { nextCalled = true; });

        assert.strictEqual(nextCalled, true);
        assert.strictEqual(req.tenantId?.toString(), tenantAId.toString());
        assert.strictEqual(req.isApiKeyAuth, true);
        assert.strictEqual(req.user, undefined);
      }
    } finally {
      User.findOne = origFindOne;
      Tenant.findById = origTenantFindById;
      User.updateOne = origUpdateOne;
    }
  });

  // 3. authenticatePublicApiKey error conditions: format, revoked keys, inactive user, suspended tenant
  await t.test('authenticatePublicApiKey rejects malformed, revoked, inactive, or suspended credentials', async () => {
    const origFindOne = User.findOne;
    const origTenantFindById = Tenant.findById;

    try {
      // Test A: Malformed key format (not starting with ox_live_ or ox_test_)
      {
        const req: any = { headers: { 'x-api-key': 'sk_invalid_prefix_12345' } };
        let status = 0;
        let body: any = null;
        const res: any = {
          status: (code: number) => { status = code; return { json: (d: any) => { body = d; } }; },
        };
        let nextCalled = false;
        await authenticatePublicApiKey(req, res, () => { nextCalled = true; });
        assert.strictEqual(nextCalled, false);
        assert.strictEqual(status, 401);
        assert.match(body.error, /Invalid API key format/);
      }

      // Test B: Revoked or non-existent key hash
      {
        (User as any).findOne = async () => null;
        const req: any = { headers: { 'x-api-key': 'ox_live_nonexistentkey00000000000000000000' } };
        let status = 0;
        let body: any = null;
        const res: any = {
          status: (code: number) => { status = code; return { json: (d: any) => { body = d; } }; },
        };
        let nextCalled = false;
        await authenticatePublicApiKey(req, res, () => { nextCalled = true; });
        assert.strictEqual(nextCalled, false);
        assert.strictEqual(status, 401);
        assert.match(body.error, /Invalid or revoked API key/);
      }

      // Test C: User status is INACTIVE/SUSPENDED
      {
        const { rawKey, keyHash, preview } = generateApiKey('ox_live_');
        (User as any).findOne = async () => ({
          _id: new Types.ObjectId(),
          tenantId: tenantAId,
          status: 'SUSPENDED',
          apiKeys: [{ keyHash, preview }],
        });
        const req: any = { headers: { 'x-api-key': rawKey } };
        let status = 0;
        let body: any = null;
        const res: any = {
          status: (code: number) => { status = code; return { json: (d: any) => { body = d; } }; },
        };
        let nextCalled = false;
        await authenticatePublicApiKey(req, res, () => { nextCalled = true; });
        assert.strictEqual(nextCalled, false);
        assert.strictEqual(status, 403);
        assert.match(body.error, /suspended/i);
      }

      // Test D: Tenant workspace status is SUSPENDED
      {
        const { rawKey, keyHash, preview } = generateApiKey('ox_live_');
        (User as any).findOne = async () => ({
          _id: new Types.ObjectId(),
          tenantId: tenantAId,
          status: 'ACTIVE',
          apiKeys: [{ keyHash, preview }],
        });
        (Tenant as any).findById = async () => ({
          _id: tenantAId,
          status: 'SUSPENDED',
        });

        const req: any = { headers: { 'x-api-key': rawKey } };
        let status = 0;
        let body: any = null;
        const res: any = {
          status: (code: number) => { status = code; return { json: (d: any) => { body = d; } }; },
        };
        let nextCalled = false;
        await authenticatePublicApiKey(req, res, () => { nextCalled = true; });
        assert.strictEqual(nextCalled, false);
        assert.strictEqual(status, 403);
        assert.match(body.error, /suspended/i);
      }
    } finally {
      User.findOne = origFindOne;
      Tenant.findById = origTenantFindById;
    }
  });

  // 4. Cross-tenant ID Forgery Protection & Ownership Sanitization
  await t.test('authenticatePublicApiKey enforces cross-tenant forgery protection and strips client ownership fields', async () => {
    const { rawKey, keyHash, preview } = generateApiKey('ox_live_');
    const mockUser = {
      _id: new Types.ObjectId(),
      tenantId: tenantAId,
      status: 'ACTIVE',
      role: 'ADMIN',
      email: 'owner@tenant-a.com',
      displayName: 'Admin A',
      apiKeys: [{ name: 'Key A', keyHash, preview, createdAt: new Date() }],
    };

    const origFindOne = User.findOne;
    const origTenantFindById = Tenant.findById;
    const origUpdateOne = User.updateOne;

    try {
      (User as any).findOne = async () => mockUser;
      (Tenant as any).findById = async () => ({ _id: tenantAId, status: 'ACTIVE' });
      (User as any).updateOne = async () => ({ acknowledged: true });

      // Attempt A: Client injects forged x-tenant-id header for Tenant B
      {
        const req: any = {
          headers: {
            'x-api-key': rawKey,
            'x-tenant-id': tenantBId.toString(),
          },
          body: { message: 'hello' },
        };
        let status = 0;
        let body: any = null;
        const res: any = {
          status: (code: number) => { status = code; return { json: (d: any) => { body = d; } }; },
        };
        let nextCalled = false;
        await authenticatePublicApiKey(req, res, () => { nextCalled = true; });
        assert.strictEqual(nextCalled, false);
        assert.strictEqual(status, 403);
        assert.match(body.error, /Tenant ID mismatch/);
      }

      // Attempt B: Client injects mismatched body tenantId
      {
        const req: any = {
          headers: { 'x-api-key': rawKey },
          body: {
            tenantId: tenantBId.toString(),
            ownerId: 'injected_owner',
            wabaId: 'injected_waba',
          },
        };
        let status = 0;
        let body: any = null;
        const res: any = {
          status: (code: number) => { status = code; return { json: (d: any) => { body = d; } }; },
        };
        let nextCalled = false;
        await authenticatePublicApiKey(req, res, () => { nextCalled = true; });
        assert.strictEqual(nextCalled, false);
        assert.strictEqual(status, 403);
        assert.match(body.error, /Tenant ID mismatch/);
      }

      // Legitimate request with injected ownerId/wabaId: ownership fields must be deleted and tenantId locked
      {
        const req: any = {
          headers: { 'x-api-key': rawKey },
          body: {
            tenantId: tenantAId.toString(),
            ownerId: 'injected_owner',
            wabaId: 'injected_waba',
            to: '+14155552671',
          },
          query: {
            ownerId: 'injected_query_owner',
            wabaId: 'injected_query_waba',
          },
        };
        const res: any = {
          status: (code: number) => ({
            json: (data: any) => {
              assert.fail(`Should not fail with ${code}: ${JSON.stringify(data)}`);
            },
          }),
        };

        let nextCalled = false;
        await authenticatePublicApiKey(req, res, () => { nextCalled = true; });
        assert.strictEqual(nextCalled, true);
        assert.strictEqual(req.tenantId?.toString(), tenantAId.toString());
        assert.strictEqual(req.body.tenantId, tenantAId.toString());
        assert.strictEqual(req.body.ownerId, undefined, 'ownerId must be stripped from body');
        assert.strictEqual(req.body.wabaId, undefined, 'wabaId must be stripped from body');
        assert.strictEqual(req.query.ownerId, undefined, 'ownerId must be stripped from query');
        assert.strictEqual(req.query.wabaId, undefined, 'wabaId must be stripped from query');
      }
    } finally {
      User.findOne = origFindOne;
      Tenant.findById = origTenantFindById;
      User.updateOne = origUpdateOne;
    }
  });

  // 5. authenticatePublicApiKey accepts valid dashboard JWT session for Connect modal test dispatches
  await t.test('authenticatePublicApiKey accepts valid dashboard JWT session and populates user session', async () => {
    const jwtSecret = 'test_jwt_secret_public_api_audit_32_chars!';
    process.env.JWT_SECRET = jwtSecret;

    const userId = new Types.ObjectId();
    const token = createJwt(
      {
        userId: userId.toString(),
        tenantId: tenantAId.toString(),
        role: 'ADMIN',
        email: 'admin@tenant-a.com',
      },
      jwtSecret,
      3600
    );

    const origUserFindById = User.findById;
    const origTenantFindById = Tenant.findById;

    try {
      (User as any).findById = async () => ({
        _id: userId,
        tenantId: tenantAId,
        status: 'ACTIVE',
        role: 'ADMIN',
        email: 'admin@tenant-a.com',
        displayName: 'Interactive Admin',
      });
      (Tenant as any).findById = async () => ({
        _id: tenantAId,
        status: 'ACTIVE',
      });

      const req: any = {
        headers: {
          authorization: `Bearer ${token}`,
        },
      };
      const res: any = {
        status: (code: number) => ({
          json: (data: any) => {
            assert.fail(`Should not fail with ${code}: ${JSON.stringify(data)}`);
          },
        }),
      };

      let nextCalled = false;
      await authenticatePublicApiKey(req, res, () => { nextCalled = true; });

      assert.strictEqual(nextCalled, true);
      assert.strictEqual(req.isApiKeyAuth, false);
      assert.strictEqual(req.tenantId?.toString(), tenantAId.toString());
      assert.strictEqual(req.user?.id.toString(), userId.toString());
      assert.strictEqual(req.user?.role, 'ADMIN');
    } finally {
      User.findById = origUserFindById;
      Tenant.findById = origTenantFindById;
    }
  });

  // 6. Public API keys cannot access administrative routes or manage/rotate credentials
  await t.test('Public API keys cannot access administrative endpoints or credential rotation', async () => {
    // Scenario A: Caller authenticated via public API key attempts to call requireRole('ADMIN')
    {
      const req: any = {
        tenantId: tenantAId,
        isApiKeyAuth: true,
        apiKey: { preview: 'ox_live_...', tenantId: tenantAId },
        // Notice: req.user is undefined!
      };
      let status = 0;
      let body: any = null;
      const res: any = {
        status: (code: number) => { status = code; return { json: (d: any) => { body = d; } }; },
      };
      let nextCalled = false;
      const adminGuard = requireRole('ADMIN');
      adminGuard(req, res, () => { nextCalled = true; });

      assert.strictEqual(nextCalled, false, 'requireRole must block API key requests lacking req.user');
      assert.strictEqual(status, 401);
      assert.strictEqual(body.success, false);
      assert.match(body.error, /Authentication required/);
    }

    // Scenario B: Caller attempts to invoke rotateApiKeyEndpoint without interactive user session
    {
      const req: any = {
        tenantId: tenantAId,
        isApiKeyAuth: true,
        // No req.user
      };
      let status = 0;
      let body: any = null;
      const res: any = {
        status: (code: number) => { status = code; return { json: (d: any) => { body = d; } }; },
      };
      await rotateApiKeyEndpoint(req, res);
      assert.strictEqual(status, 401);
      assert.strictEqual(body.success, false);
      assert.match(body.error, /Unauthorized/);
    }

    // Scenario C: Caller attempts to invoke listApiKeysEndpoint without interactive user session
    {
      const req: any = {
        tenantId: tenantAId,
        isApiKeyAuth: true,
      };
      let status = 0;
      let body: any = null;
      const res: any = {
        status: (code: number) => { status = code; return { json: (d: any) => { body = d; } }; },
      };
      await listApiKeysEndpoint(req, res);
      assert.strictEqual(status, 401);
      assert.strictEqual(body.success, false);
      assert.match(body.error, /Unauthorized/);
    }

    // Scenario D: Caller attempts to invoke createApiKeyEndpoint without interactive user session
    {
      const req: any = {
        tenantId: tenantAId,
        isApiKeyAuth: true,
      };
      let status = 0;
      let body: any = null;
      const res: any = {
        status: (code: number) => { status = code; return { json: (d: any) => { body = d; } }; },
      };
      await createApiKeyEndpoint(req, res);
      assert.strictEqual(status, 401);
      assert.strictEqual(body.success, false);
      assert.match(body.error, /Unauthorized/);
    }
  });

  // 7. API key rotation invalidates previous keys atomically and does not store plaintext secrets
  await t.test('rotateApiKeyEndpoint invalidates existing keys and returns new raw key once', async () => {
    const userId = new Types.ObjectId();
    let updatedSetPayload: any = null;

    const origFindByIdAndUpdate = User.findByIdAndUpdate;
    try {
      (User as any).findByIdAndUpdate = async (_id: any, update: any) => {
        updatedSetPayload = update.$set;
        return { _id: userId };
      };

      const req: any = {
        user: { id: userId, tenantId: tenantAId, role: 'ADMIN' },
        body: { name: 'Rotated Key' },
      };

      let responseStatus = 0;
      let responseBody: any = null;
      const res: any = {
        status: (code: number) => {
          responseStatus = code;
          return {
            json: (data: any) => {
              responseBody = data;
            },
          };
        },
      };

      await rotateApiKeyEndpoint(req, res);

      assert.strictEqual(responseStatus, 200);
      assert.strictEqual(responseBody.success, true);
      assert.strictEqual(typeof responseBody.apiKey, 'string');
      assert.strictEqual(responseBody.apiKey.startsWith('ox_live_'), true);
      assert.strictEqual(updatedSetPayload.apiKeys.length, 1);
      assert.strictEqual(updatedSetPayload.apiKeys[0].name, 'Rotated Key');
      // Plaintext key is NOT stored in the database!
      assert.strictEqual(updatedSetPayload.apiKeys[0].apiKey, undefined);
      assert.strictEqual(typeof updatedSetPayload.apiKeys[0].keyHash, 'string');
    } finally {
      User.findByIdAndUpdate = origFindByIdAndUpdate;
    }
  });

  // 8. listApiKeysEndpoint redacts secrets and hashes
  await t.test('listApiKeysEndpoint redacts raw secrets and key hashes', async () => {
    const userId = new Types.ObjectId();
    const origFindById = User.findById;

    try {
      (User as any).findById = () => ({
        select: () => ({
          _id: userId,
          apiKeys: [
            {
              _id: new Types.ObjectId(),
              name: 'Store Integration',
              keyHash: 'secret_hash_value',
              preview: 'ox_live_abcd...',
              createdAt: new Date('2026-10-28T00:00:00Z'),
              lastUsedAt: new Date('2026-10-29T00:00:00Z'),
            },
          ],
        }),
      });

      const req: any = {
        user: { id: userId, tenantId: tenantAId, role: 'ADMIN' },
      };
      let status = 0;
      let body: any = null;
      const res: any = {
        status: (code: number) => { status = code; return { json: (d: any) => { body = d; } }; },
      };

      await listApiKeysEndpoint(req, res);

      assert.strictEqual(status, 200);
      assert.strictEqual(body.success, true);
      assert.strictEqual(body.apiKeys.length, 1);
      assert.strictEqual(body.apiKeys[0].preview, 'ox_live_abcd...');
      assert.strictEqual(body.apiKeys[0].keyHash, undefined, 'keyHash must never be exposed');
      assert.strictEqual(body.apiKeys[0].apiKey, undefined, 'raw key must never be exposed');
    } finally {
      User.findById = origFindById;
    }
  });

  // 9. Legitimate public template message dispatch via sendPublicMessage
  await t.test('sendPublicMessage dispatches approved template with strictly tenant-scoped context and masks recipient', async () => {
    const origNumberFindOne = WhatsAppNumber.findOne;
    const origTemplateFindOne = Template.findOne;
    const origSendTemplateMessage = whatsappOutboundService.sendTemplateMessage;

    let outboundOptionsPassed: any = null;

    try {
      const templateDoc = {
        _id: new Types.ObjectId(),
        tenantId: tenantAId,
        name: 'order_shipped',
        status: 'APPROVED',
        language: 'en_US',
        category: 'UTILITY',
        components: [
          {
            type: 'BODY',
            text: 'Hello {{1}}, order {{2}} is on its way!',
          },
        ],
      };

      const numberDoc = {
        _id: new Types.ObjectId(),
        tenantId: tenantAId,
        status: 'CONNECTED',
      };

      (WhatsAppNumber as any).findOne = () => ({
        sort: () => Promise.resolve(numberDoc),
      });
      (Template as any).findOne = async () => templateDoc;

      (whatsappOutboundService as any).sendTemplateMessage = async (options: any) => {
        outboundOptionsPassed = options;
        return {
          success: true,
          messageId: 'msg_test_dispatch_123',
          status: 'ACCEPTED',
        };
      };

      const req: any = {
        tenantId: tenantAId,
        body: {
          to: '+14155552671',
          templateName: 'order_shipped',
          language: 'en_US',
          variables: ['John', 'ORD-98765'],
          idempotencyKey: 'idemp_unique_order_98765',
        },
      };

      let status = 0;
      let body: any = null;
      const res: any = {
        status: (code: number) => { status = code; return { json: (d: any) => { body = d; } }; },
      };

      await sendPublicMessage(req, res);

      assert.strictEqual(status, 200);
      assert.strictEqual(body.success, true);
      assert.strictEqual(body.messageId, 'msg_test_dispatch_123');
      assert.strictEqual(body.status, 'ACCEPTED');
      assert.strictEqual(body.recipient, '+141 •••• 2671', 'Recipient phone must be masked');

      // Verify outbound service invocation was strictly tenant-scoped
      assert.strictEqual(outboundOptionsPassed.tenantId.toString(), tenantAId.toString());
      assert.strictEqual(outboundOptionsPassed.whatsappNumberId.toString(), numberDoc._id.toString());
      assert.strictEqual(outboundOptionsPassed.templateName, 'order_shipped');
      assert.strictEqual(outboundOptionsPassed.idempotencyKey, 'idemp_unique_order_98765');
      assert.strictEqual(outboundOptionsPassed.source, 'PUBLIC_API');
      assert.deepStrictEqual(outboundOptionsPassed.parameters, ['John', 'ORD-98765']);
    } finally {
      WhatsAppNumber.findOne = origNumberFindOne;
      Template.findOne = origTemplateFindOne;
      whatsappOutboundService.sendTemplateMessage = origSendTemplateMessage;
    }
  });

  // 10. sendPublicMessage rejects unapproved template
  await t.test('sendPublicMessage rejects unapproved template', async () => {
    const origNumberFindOne = WhatsAppNumber.findOne;
    const origTemplateFindOne = Template.findOne;

    try {
      (WhatsAppNumber as any).findOne = () => ({
        sort: () => Promise.resolve({ _id: new Types.ObjectId(), tenantId: tenantAId, status: 'CONNECTED' }),
      });
      (Template as any).findOne = async () => ({
        _id: new Types.ObjectId(),
        tenantId: tenantAId,
        name: 'pending_template',
        status: 'PENDING',
        language: 'en_US',
        category: 'MARKETING',
      });

      const req: any = {
        tenantId: tenantAId,
        body: {
          to: '+14155552671',
          templateName: 'pending_template',
        },
      };

      let responseStatus = 0;
      let responseBody: any = null;
      const res: any = {
        status: (code: number) => {
          responseStatus = code;
          return {
            json: (data: any) => {
              responseBody = data;
            },
          };
        },
      };

      await sendPublicMessage(req, res);

      assert.strictEqual(responseStatus, 400);
      assert.strictEqual(responseBody.success, false);
      assert.match(responseBody.error, /Only APPROVED templates can be sent/);
    } finally {
      WhatsAppNumber.findOne = origNumberFindOne;
      Template.findOne = origTemplateFindOne;
    }
  });

  // 11. sendPublicMessage enforces recipient eligibility / opt-out STOP protection
  await t.test('sendPublicMessage enforces recipient eligibility and STOP/opt-out protection', async () => {
    const origNumberFindOne = WhatsAppNumber.findOne;
    const origTemplateFindOne = Template.findOne;
    const origSendTemplateMessage = whatsappOutboundService.sendTemplateMessage;

    try {
      (WhatsAppNumber as any).findOne = () => ({
        sort: () => Promise.resolve({ _id: new Types.ObjectId(), tenantId: tenantAId, status: 'CONNECTED' }),
      });
      (Template as any).findOne = async () => ({
        _id: new Types.ObjectId(),
        tenantId: tenantAId,
        name: 'marketing_promo',
        status: 'APPROVED',
        language: 'en_US',
        category: 'MARKETING',
      });

      (whatsappOutboundService as any).sendTemplateMessage = async () => {
        throw new OutboundEligibilityError({
          allowed: false,
          rule: 'OPTED_OUT',
          reason: 'Recipient has opted out of marketing messages (STOP keyword received)',
        });
      };

      const req: any = {
        tenantId: tenantAId,
        body: {
          to: '+14155552671',
          templateName: 'marketing_promo',
        },
      };

      let responseStatus = 0;
      let responseBody: any = null;
      const res: any = {
        status: (code: number) => {
          responseStatus = code;
          return {
            json: (data: any) => {
              responseBody = data;
            },
          };
        },
      };

      await sendPublicMessage(req, res);

      assert.strictEqual(responseStatus, 403);
      assert.strictEqual(responseBody.success, false);
      assert.match(responseBody.error, /opted out/i);
    } finally {
      WhatsAppNumber.findOne = origNumberFindOne;
      Template.findOne = origTemplateFindOne;
      whatsappOutboundService.sendTemplateMessage = origSendTemplateMessage;
    }
  });

  // 12. sendPublicMessage enforces required positional body variables
  await t.test('sendPublicMessage enforces required positional body variables', async () => {
    const origNumberFindOne = WhatsAppNumber.findOne;
    const origTemplateFindOne = Template.findOne;

    try {
      (WhatsAppNumber as any).findOne = () => ({
        sort: () => Promise.resolve({ _id: new Types.ObjectId(), tenantId: tenantAId, status: 'CONNECTED' }),
      });
      (Template as any).findOne = async () => ({
        _id: new Types.ObjectId(),
        tenantId: tenantAId,
        name: 'order_update',
        status: 'APPROVED',
        language: 'en_US',
        category: 'UTILITY',
        components: [
          {
            type: 'BODY',
            text: 'Hello {{1}}, your order {{2}} has been shipped via {{3}}!',
          },
        ],
      });

      // Provide only 1 variable when 3 are required
      const req: any = {
        tenantId: tenantAId,
        body: {
          to: '+14155552671',
          templateName: 'order_update',
          variables: ['Alice'],
        },
      };

      let responseStatus = 0;
      let responseBody: any = null;
      const res: any = {
        status: (code: number) => {
          responseStatus = code;
          return {
            json: (data: any) => {
              responseBody = data;
            },
          };
        },
      };

      await sendPublicMessage(req, res);

      assert.strictEqual(responseStatus, 400);
      assert.strictEqual(responseBody.success, false);
      assert.strictEqual(responseBody.requiredCount, 3);
      assert.strictEqual(responseBody.providedCount, 1);
      assert.match(responseBody.error, /requires 3 positional variable\(s\)/);
    } finally {
      WhatsAppNumber.findOne = origNumberFindOne;
      Template.findOne = origTemplateFindOne;
    }
  });

  // 13. sendPublicMessage enforces mediaUrl or mediaId for media headers
  await t.test('sendPublicMessage enforces mediaUrl or mediaId for media headers', async () => {
    const origNumberFindOne = WhatsAppNumber.findOne;
    const origTemplateFindOne = Template.findOne;

    try {
      (WhatsAppNumber as any).findOne = () => ({
        sort: () => Promise.resolve({ _id: new Types.ObjectId(), tenantId: tenantAId, status: 'CONNECTED' }),
      });
      (Template as any).findOne = async () => ({
        _id: new Types.ObjectId(),
        tenantId: tenantAId,
        name: 'promo_flyer',
        status: 'APPROVED',
        language: 'en_US',
        category: 'MARKETING',
        components: [
          {
            type: 'HEADER',
            format: 'IMAGE',
          },
          {
            type: 'BODY',
            text: 'Special discount today!',
          },
        ],
      });

      // Missing mediaUrl and mediaId
      const req: any = {
        tenantId: tenantAId,
        body: {
          to: '+14155552671',
          templateName: 'promo_flyer',
        },
      };

      let responseStatus = 0;
      let responseBody: any = null;
      const res: any = {
        status: (code: number) => {
          responseStatus = code;
          return {
            json: (data: any) => {
              responseBody = data;
            },
          };
        },
      };

      await sendPublicMessage(req, res);

      assert.strictEqual(responseStatus, 400);
      assert.strictEqual(responseBody.success, false);
      assert.match(responseBody.error, /requires a IMAGE header media attachment/);
    } finally {
      WhatsAppNumber.findOne = origNumberFindOne;
      Template.findOne = origTemplateFindOne;
    }
  });

  // 14. sendPublicMessage rejects SSRF loopback mediaUrl
  await t.test('sendPublicMessage rejects SSRF loopback mediaUrl', async () => {
    const origNumberFindOne = WhatsAppNumber.findOne;
    const origTemplateFindOne = Template.findOne;

    try {
      (WhatsAppNumber as any).findOne = () => ({
        sort: () => Promise.resolve({ _id: new Types.ObjectId(), tenantId: tenantAId, status: 'CONNECTED' }),
      });
      (Template as any).findOne = async () => ({
        _id: new Types.ObjectId(),
        tenantId: tenantAId,
        name: 'invoice_doc',
        status: 'APPROVED',
        language: 'en_US',
        category: 'UTILITY',
        components: [
          {
            type: 'HEADER',
            format: 'DOCUMENT',
          },
          {
            type: 'BODY',
            text: 'Here is your monthly invoice.',
          },
        ],
      });

      // Dangerous internal IP URL
      const req: any = {
        tenantId: tenantAId,
        body: {
          to: '+14155552671',
          templateName: 'invoice_doc',
          mediaUrl: 'http://127.0.0.1:8080/secret.pdf',
        },
      };

      let responseStatus = 0;
      let responseBody: any = null;
      const res: any = {
        status: (code: number) => {
          responseStatus = code;
          return {
            json: (data: any) => {
              responseBody = data;
            },
          };
        },
      };

      await sendPublicMessage(req, res);

      assert.strictEqual(responseStatus, 400);
      assert.strictEqual(responseBody.success, false);
      assert.match(responseBody.error, /cannot point to internal or private IP/);
    } finally {
      WhatsAppNumber.findOne = origNumberFindOne;
      Template.findOne = origTemplateFindOne;
    }
  });

  // 15. getTemplateLogs masks recipient phone numbers for zero PII exposure
  await t.test('getTemplateLogs masks recipient phone numbers for zero PII exposure', async () => {
    const origMessageFind = Message.find;

    try {
      const mockMessages = [
        {
          _id: new Types.ObjectId(),
          tenantId: tenantAId,
          type: 'TEMPLATE',
          content: {
            template: {
              name: 'welcome_discount',
              language: 'en_US',
            },
          },
          provider: {
            messageId: 'wamid.HBgLMTIzNDU2Nzg5MA==',
            status: 'DELIVERED',
          },
          contactId: {
            phone: '+14155552671',
            name: 'Jane Doe',
          },
          createdAt: new Date('2026-10-28T12:00:00Z'),
        },
      ];

      (Message as any).find = () => ({
        populate: () => ({
          sort: () => ({
            limit: () => ({
              lean: async () => mockMessages,
            }),
          }),
        }),
      });

      const req: any = {
        tenantId: tenantAId,
        query: { templateName: 'welcome_discount' },
      };

      let responseStatus = 0;
      let responseBody: any = null;
      const res: any = {
        status: (code: number) => {
          responseStatus = code;
          return {
            json: (data: any) => {
              responseBody = data;
            },
          };
        },
      };

      await getTemplateLogs(req, res);

      assert.strictEqual(responseStatus, 200);
      assert.strictEqual(responseBody.success, true);
      assert.strictEqual(responseBody.logs.length, 1);
      // Raw phone '+14155552671' must be masked!
      assert.notStrictEqual(responseBody.logs[0].recipient, '+14155552671');
      assert.strictEqual(responseBody.logs[0].recipient, '+141 •••• 2671');
      assert.strictEqual(responseBody.logs[0].status, 'DELIVERED');
    } finally {
      Message.find = origMessageFind;
    }
  });
});
