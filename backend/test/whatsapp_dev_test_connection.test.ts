import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose, { Types } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { WhatsAppAccount } from '../src/models/WhatsAppAccount';
import { WhatsAppNumber } from '../src/models/WhatsAppNumber';
import { Tenant } from '../src/models/Tenant';
import {
  whatsappOnboardingService,
  OnboardingError,
} from '../src/services/onboarding/whatsappOnboarding.service';
import { whatsappCloudApiService } from '../src/services/whatsapp/whatsappCloudApi.service';
import { credentialEncryptionService } from '../src/services/security/credentialEncryption.service';

test('▶ Meta WhatsApp Developer Test Number Connection & Messaging Flow', async (suite) => {
  let mongod: MongoMemoryServer | null = null;

  let tenantAId: Types.ObjectId;
  let tenantBId: Types.ObjectId;
  const userAId = new Types.ObjectId().toString();
  const userBId = new Types.ObjectId().toString();

  suite.before(async () => {
    if (mongoose.connection.readyState !== 1) {
      if (mongoose.connection.readyState !== 0) {
        await mongoose.disconnect();
      }
      mongod = await MongoMemoryServer.create();
      await mongoose.connect(mongod.getUri());
    }

    process.env.JWT_SECRET = 'test_jwt_secret_dev_connection_32chars!';
    process.env.META_APP_SECRET = 'test_meta_app_secret_16chars!';
    process.env.META_APP_ID = '123456789012345';
    process.env.WHATSAPP_CONFIG_ID = 'conf_1234567890';
    process.env.WHATSAPP_MOCK_OUTBOUND = 'true';
    process.env.NODE_ENV = 'test';

    tenantAId = new Types.ObjectId();
    tenantBId = new Types.ObjectId();

    await Tenant.create([
      { _id: tenantAId, name: 'Tenant Alpha', slug: `tenant-a-${Date.now()}`, status: 'ACTIVE' },
      { _id: tenantBId, name: 'Tenant Beta', slug: `tenant-b-${Date.now()}`, status: 'ACTIVE' },
    ]);
  });

  suite.after(async () => {
    whatsappOnboardingService.setMockHandler(null);
    if (mongod) {
      await mongoose.disconnect();
      await mongod.stop();
    }
  });

  suite.beforeEach(async () => {
    await WhatsAppAccount.deleteMany({});
    await WhatsAppNumber.deleteMany({});
    whatsappOnboardingService.setMockHandler(null);
  });

  await suite.test('1. Valid test connection can be saved, verified, and reloaded', async () => {
    const validToken = 'mock_test_token_valid_eaab_1234567890';
    const validPhoneId = '1303957239475438';
    const validWabaId = '2051657052221590';

    const result = await whatsappOnboardingService.connectDeveloperTestAccount({
      tenantId: tenantAId.toString(),
      userId: userAId,
      accessToken: validToken,
      phoneNumberId: validPhoneId,
      wabaId: validWabaId,
      label: 'My Local Dev Test Number',
    });

    assert.equal(result.success, true);
    assert.equal(result.account.wabaId, validWabaId);
    assert.equal(result.account.status, 'CONNECTED');
    assert.equal(result.account.credentialMetadata?.credentialSource, 'MANUAL');
    assert.equal(result.number.phoneNumberId, validPhoneId);
    assert.equal(result.number.status, 'CONNECTED');

    // Reload status via getConnectionStatus
    const status = await whatsappOnboardingService.getConnectionStatus(tenantAId.toString());
    assert.equal(status.connected, true);
    assert.equal(status.allowDevTestConnection, true);
    assert.equal(status.account?.wabaId, validWabaId);
    assert.equal(status.account?.credentialMetadata?.credentialSource, 'MANUAL');
    assert.ok(status.account?.credentialMetadata?.expiresAt);

    // Verify phone numbers list is populated
    assert.equal(status.phoneNumbers?.length, 1);
    assert.equal(status.phoneNumbers?.[0].phoneNumberId, validPhoneId);
    assert.equal(status.phoneNumbers?.[0].isRegistered, true);
  });

  await suite.test('2. Token encryption at rest and zero raw token leakage in responses', async () => {
    const secretToken = 'mock_test_token_super_secret_raw_token_xyz_9988';
    const validPhoneId = '1303957239475438';
    const validWabaId = '2051657052221590';

    const connectRes = await whatsappOnboardingService.connectDeveloperTestAccount({
      tenantId: tenantAId.toString(),
      userId: userAId,
      accessToken: secretToken,
      phoneNumberId: validPhoneId,
      wabaId: validWabaId,
    });

    // Verify raw token is NOT in connect response
    const connectJson = JSON.stringify(connectRes);
    assert.equal(connectJson.includes(secretToken), false, 'Connect response must not contain raw token');

    // Verify read API (getConnectionStatus) does NOT leak token
    const status = await whatsappOnboardingService.getConnectionStatus(tenantAId.toString());
    const statusJson = JSON.stringify(status);
    assert.equal(statusJson.includes(secretToken), false, 'Status response must not contain raw token');

    // Check database model: default query omits accessToken
    const accountDefault = await WhatsAppAccount.findOne({ tenantId: tenantAId });
    assert.equal(accountDefault?.accessToken, undefined, 'Default select must omit accessToken');

    // Query with +accessToken: must be AES-256-GCM ciphertext
    const accountWithToken = await WhatsAppAccount.findOne({ tenantId: tenantAId }).select('+accessToken');
    assert.ok(accountWithToken?.accessToken, 'Token must exist in database');
    assert.ok(accountWithToken!.accessToken!.startsWith('enc:v1:'), 'Token must be encrypted with enc:v1: prefix');
    assert.notEqual(accountWithToken!.accessToken, secretToken, 'Token must not be stored in plaintext');

    // Verify decryption using tenantId AAD
    const decrypted = accountWithToken!.getDecryptedAccessToken();
    assert.equal(decrypted, secretToken, 'Decrypted token must match original plaintext');
  });

  await suite.test('3. Invalid or expired token is rejected with safe error', async () => {
    const invalidToken = 'mock_test_token_invalid_or_expired';

    await assert.rejects(
      async () => {
        await whatsappOnboardingService.connectDeveloperTestAccount({
          tenantId: tenantAId.toString(),
          userId: userAId,
          accessToken: invalidToken,
          phoneNumberId: '1303957239475438',
          wabaId: '2051657052221590',
        });
      },
      (err: any) => {
        assert.ok(err instanceof OnboardingError);
        assert.equal(err.code, 'META_API_ERROR');
        return true;
      }
    );

    // Verify no connected account was created
    const status = await whatsappOnboardingService.getConnectionStatus(tenantAId.toString());
    assert.equal(status.connected, false);
  });

  await suite.test('4. Mismatched Phone Number ID and WABA ID is rejected', async () => {
    // Phone ID not in WABA's phone_numbers list
    const unassociatedPhoneId = '9999999999999999';

    await assert.rejects(
      async () => {
        await whatsappOnboardingService.connectDeveloperTestAccount({
          tenantId: tenantAId.toString(),
          userId: userAId,
          accessToken: 'mock_test_token_valid',
          phoneNumberId: unassociatedPhoneId,
          wabaId: '2051657052221590',
        });
      },
      (err: any) => {
        assert.ok(err instanceof OnboardingError);
        assert.equal(err.code, 'PHONE_NUMBER_NOT_IN_WABA');
        return true;
      }
    );

    const status = await whatsappOnboardingService.getConnectionStatus(tenantAId.toString());
    assert.equal(status.connected, false);
  });

  await suite.test('5. Cross-tenant isolation & conflict protection', async () => {
    const sharedWabaId = '2051657052221590';
    const sharedPhoneId = '1303957239475438';

    // Tenant A connects
    await whatsappOnboardingService.connectDeveloperTestAccount({
      tenantId: tenantAId.toString(),
      userId: userAId,
      accessToken: 'mock_test_token_a',
      phoneNumberId: sharedPhoneId,
      wabaId: sharedWabaId,
    });

    // Tenant B attempts to connect the SAME WABA
    await assert.rejects(
      async () => {
        await whatsappOnboardingService.connectDeveloperTestAccount({
          tenantId: tenantBId.toString(),
          userId: userBId,
          accessToken: 'mock_test_token_b',
          phoneNumberId: 'mock_phone_1',
          wabaId: sharedWabaId,
        });
      },
      (err: any) => {
        assert.ok(err instanceof OnboardingError);
        assert.equal(err.statusCode, 409);
        assert.equal(err.code, 'ACCOUNT_ALREADY_EXISTS_ANOTHER_TENANT');
        return true;
      }
    );

    // Tenant B attempts to connect the SAME Phone Number ID
    await assert.rejects(
      async () => {
        await whatsappOnboardingService.connectDeveloperTestAccount({
          tenantId: tenantBId.toString(),
          userId: userBId,
          accessToken: 'mock_test_token_b',
          phoneNumberId: sharedPhoneId,
          wabaId: '987654321098765',
        });
      },
      (err: any) => {
        assert.ok(err instanceof OnboardingError);
        assert.equal(err.statusCode, 409);
        assert.equal(err.code, 'PHONE_ALREADY_EXISTS_ANOTHER_TENANT');
        return true;
      }
    );

    // Tenant B cannot see Tenant A's connection status
    const tenantBStatus = await whatsappOnboardingService.getConnectionStatus(tenantBId.toString());
    assert.equal(tenantBStatus.connected, false);
    assert.equal(tenantBStatus.account, null);
    assert.equal(tenantBStatus.phoneNumbers?.length, 0);
  });

  await suite.test('6. Production environment flag guard rejects manual dev connection unless explicit', async () => {
    const origNodeEnv = process.env.NODE_ENV;
    const origFlag = process.env.ALLOW_DEV_TEST_CONNECTION;

    try {
      process.env.NODE_ENV = 'production';
      delete process.env.ALLOW_DEV_TEST_CONNECTION;

      assert.equal(whatsappOnboardingService.isDevTestConnectionAllowed(), false);

      await assert.rejects(
        async () => {
          await whatsappOnboardingService.connectDeveloperTestAccount({
            tenantId: tenantAId.toString(),
            userId: userAId,
            accessToken: 'mock_test_token_prod',
            phoneNumberId: '1303957239475438',
            wabaId: '2051657052221590',
          });
        },
        (err: any) => {
          assert.ok(err instanceof OnboardingError);
          assert.equal(err.statusCode, 403);
          assert.equal(err.code, 'DEV_TEST_CONNECTION_DISABLED');
          return true;
        }
      );

      // When explicitly enabled via flag in production
      process.env.ALLOW_DEV_TEST_CONNECTION = 'true';
      assert.equal(whatsappOnboardingService.isDevTestConnectionAllowed(), true);
    } finally {
      process.env.NODE_ENV = origNodeEnv;
      if (origFlag !== undefined) {
        process.env.ALLOW_DEV_TEST_CONNECTION = origFlag;
      } else {
        delete process.env.ALLOW_DEV_TEST_CONNECTION;
      }
    }
  });

  await suite.test('7. Disconnect account sets status to DISCONNECTED', async () => {
    await whatsappOnboardingService.connectDeveloperTestAccount({
      tenantId: tenantAId.toString(),
      userId: userAId,
      accessToken: 'mock_test_token_disconnect',
      phoneNumberId: '1303957239475438',
      wabaId: '2051657052221590',
    });

    const preStatus = await whatsappOnboardingService.getConnectionStatus(tenantAId.toString());
    assert.equal(preStatus.connected, true);

    const disconnectRes = await whatsappOnboardingService.disconnectAccount(tenantAId.toString());
    assert.equal(disconnectRes.success, true);

    const postStatus = await whatsappOnboardingService.getConnectionStatus(tenantAId.toString());
    assert.equal(postStatus.connected, false);
    assert.equal(postStatus.account?.status, 'DISCONNECTED');
  });

  await suite.test('8. Explicit Test Send delivers message to verified recipient', async () => {
    await whatsappOnboardingService.connectDeveloperTestAccount({
      tenantId: tenantAId.toString(),
      userId: userAId,
      accessToken: 'mock_test_token_send',
      phoneNumberId: '1303957239475438',
      wabaId: '2051657052221590',
    });

    // Test send to valid recipient
    const sendRes = await whatsappOnboardingService.sendTestMessage({
      tenantId: tenantAId.toString(),
      recipientPhone: '+1 555 123 4567',
      messageText: 'Test WhatsApp message from Oxiro Dev Connection',
    });

    assert.equal(sendRes.success, true);
    assert.ok(sendRes.messageId.startsWith('wamid.outbound_mock_'));
    assert.equal(sendRes.recipientId, '15551234567');

    // Test rejection of invalid recipient phone (too short)
    await assert.rejects(
      async () => {
        await whatsappOnboardingService.sendTestMessage({
          tenantId: tenantAId.toString(),
          recipientPhone: '123',
        });
      },
      (err: any) => {
        assert.ok(err instanceof OnboardingError);
        assert.equal(err.code, 'INVALID_RECIPIENT_PHONE');
        return true;
      }
    );
  });
});
