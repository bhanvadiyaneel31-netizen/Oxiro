import test from 'node:test';
import assert from 'node:assert';
import { Types } from 'mongoose';
import { TenantResolverService } from '../src/services/webhook/tenantResolver';
import { WhatsAppNumber } from '../src/models/WhatsAppNumber';
import { Tenant } from '../src/models/Tenant';
import { WhatsAppAccount } from '../src/models/WhatsAppAccount';

/**
 * ============================================================================
 * SECURITY TEST SUITE: TENANT RESOLVER & AUTO-PROVISIONING RESTRICTIONS
 * ============================================================================
 */

test('Tenant Resolver Security and Provisioning Restrictions', async (t) => {
  const service = new TenantResolverService();

  const originalNodeEnv = process.env.NODE_ENV;
  const originalDevFlag = process.env.ENABLE_DEV_TENANT_PROVISIONING;

  // Stubs for models
  const originalFind = WhatsAppNumber.find;
  const originalFindOne = WhatsAppNumber.findOne;
  const originalTenantFindOne = Tenant.findOne;
  const originalTenantCreate = Tenant.create;
  const originalAccountFindOne = WhatsAppAccount.findOne;
  const originalAccountCreate = WhatsAppAccount.create;
  const originalNumberCreate = WhatsAppNumber.create;

  t.afterEach(() => {
    process.env.NODE_ENV = originalNodeEnv;
    process.env.ENABLE_DEV_TENANT_PROVISIONING = originalDevFlag;
    WhatsAppNumber.find = originalFind;
    WhatsAppNumber.findOne = originalFindOne;
    Tenant.findOne = originalTenantFindOne;
    Tenant.create = originalTenantCreate;
    WhatsAppAccount.findOne = originalAccountFindOne;
    WhatsAppAccount.create = originalAccountCreate;
    WhatsAppNumber.create = originalNumberCreate;
  });

  await t.test('resolves registered number directly in any environment', async () => {
    const mockTenantId = new Types.ObjectId();
    const mockNumberId = new Types.ObjectId();
    const mockAccountId = new Types.ObjectId();

    (WhatsAppNumber as any).find = async (query: any) => {
      if (query.phoneNumberId === '100123456789') {
        return [{
          _id: mockNumberId,
          tenantId: mockTenantId,
          whatsappAccountId: mockAccountId,
          status: 'ACTIVE',
        }];
      }
      return [];
    };

    const result = await service.resolveByPhoneNumberId({
      phoneNumberId: '100123456789',
    });

    assert.notStrictEqual(result, null);
    assert.strictEqual(result?.tenantId.toString(), mockTenantId.toString());
    assert.strictEqual(result?.whatsappNumberId.toString(), mockNumberId.toString());
    assert.strictEqual(result?.whatsappAccountId?.toString(), mockAccountId.toString());
  });

  await t.test('CRITICAL SECURITY: rejects unknown phone_number_id in production mode (NODE_ENV=production)', async () => {
    process.env.NODE_ENV = 'production';
    delete process.env.ENABLE_DEV_TENANT_PROVISIONING;

    // WhatsAppNumber not found
    (WhatsAppNumber as any).find = async () => [];
    (WhatsAppNumber as any).findOne = async () => null;

    let tenantCreated = false;
    (Tenant as any).create = async () => {
      tenantCreated = true;
      throw new Error('SECURITY VIOLATION: Tenant.create called in production for unknown number');
    };

    const result = await service.resolveByPhoneNumberId({
      phoneNumberId: 'unknown_attacker_phone_id_999',
    });

    assert.strictEqual(result, null, 'Must return null for unknown phone number in production');
    assert.strictEqual(tenantCreated, false, 'Must NOT auto-create tenant in production');
  });

  await t.test('CRITICAL SECURITY: rejects unknown phone_number_id in production even when dev provisioning flag is set', async () => {
    process.env.NODE_ENV = 'production';
    process.env.ENABLE_DEV_TENANT_PROVISIONING = 'true';

    (WhatsAppNumber as any).find = async () => [];

    let tenantCreated = false;
    (Tenant as any).create = async () => {
      tenantCreated = true;
      throw new Error('SECURITY VIOLATION: Tenant.create called in production with dev flag enabled');
    };

    const result = await service.resolveByPhoneNumberId({
      phoneNumberId: 'unknown_number_with_unsafe_dev_flag',
    });

    assert.strictEqual(result, null);
    assert.strictEqual(tenantCreated, false);
  });

  await t.test('CRITICAL SECURITY: rejects unknown phone_number_id when NODE_ENV is unset / default', async () => {
    delete process.env.NODE_ENV;
    delete process.env.ENABLE_DEV_TENANT_PROVISIONING;

    (WhatsAppNumber as any).find = async () => [];
    (WhatsAppNumber as any).findOne = async () => null;

    let tenantCreated = false;
    (Tenant as any).create = async () => {
      tenantCreated = true;
      throw new Error('SECURITY VIOLATION: Tenant.create called without explicit dev flag');
    };

    const result = await service.resolveByPhoneNumberId({
      phoneNumberId: 'unknown_number_without_dev_flag',
    });

    assert.strictEqual(result, null);
    assert.strictEqual(tenantCreated, false);
  });

  await t.test('permits auto-provisioning ONLY when NODE_ENV === development', async () => {
    process.env.NODE_ENV = 'development';
    delete process.env.ENABLE_DEV_TENANT_PROVISIONING;

    const devTenantId = new Types.ObjectId();
    const devAccountId = new Types.ObjectId();
    const devNumberId = new Types.ObjectId();

    (WhatsAppNumber as any).find = async () => [];
    (WhatsAppNumber as any).findOne = async () => null;
    (Tenant as any).findOne = async () => null;
    (Tenant as any).create = async () => ({ _id: devTenantId, slug: 'dev-tenant' });
    (WhatsAppAccount as any).findOne = async () => null;
    (WhatsAppAccount as any).create = async () => ({ _id: devAccountId });
    (WhatsAppNumber as any).create = async () => ({ _id: devNumberId });

    const result = await service.resolveByPhoneNumberId({
      phoneNumberId: 'dev_sandbox_number_123',
    });

    assert.notStrictEqual(result, null);
    assert.strictEqual(result?.tenantId.toString(), devTenantId.toString());
  });

  await t.test('rejects empty or "unknown" phone_number_id immediately', async () => {
    assert.strictEqual(await service.resolveByPhoneNumberId({ phoneNumberId: '' }), null);
    assert.strictEqual(await service.resolveByPhoneNumberId({ phoneNumberId: 'unknown' }), null);
  });
});
