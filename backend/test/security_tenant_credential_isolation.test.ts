import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose, { Types } from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';

import {
  Tenant,
  User,
  Contact,
  Conversation,
  Message,
  WhatsAppNumber,
  WhatsAppAccount,
  Template,
  OutboundIdempotencyLedger,
} from '../src/models';

import { whatsappOutboundService } from '../src/services/outbound/whatsappOutbound.service';
import { inboxService } from '../src/services/inbox/inbox.service';
import { credentialEncryptionService } from '../src/services/security/credentialEncryption.service';
import { templateSubmissionService } from '../src/services/templates/templateSubmission.service';
import { templateSyncService } from '../src/services/templates/templateSync.service';
import { whatsappAccountHealthService } from '../src/services/security/whatsappAccountHealth.service';

test('▶ Security: Strict Tenant WhatsApp Credential Isolation & Global Fallback Prevention', async (suite) => {
  let replSet: MongoMemoryReplSet | null = null;
  let tenantAId: Types.ObjectId;
  let tenantBId: Types.ObjectId;
  let userA: any;
  let contactA: any;
  let convA: any;
  let waNumberA: any;
  let waAccountA: any;

  const originalGlobalToken = process.env.WHATSAPP_ACCESS_TOKEN;
  const originalMockOutbound = process.env.WHATSAPP_MOCK_OUTBOUND;

  suite.before(async () => {
    process.env.NODE_ENV = 'test';
    process.env.WHATSAPP_MOCK_OUTBOUND = 'true';
    // Explicitly set a global developer token in process.env to prove it is NEVER used as fallback
    process.env.WHATSAPP_ACCESS_TOKEN = 'GLOBAL_DEVELOPER_LEAK_TOKEN_DO_NOT_USE';

    replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
    await mongoose.connect(replSet.getUri());

    await OutboundIdempotencyLedger.createIndexes();
    await Message.createIndexes();
    await WhatsAppAccount.createIndexes();

    tenantAId = new Types.ObjectId();
    tenantBId = new Types.ObjectId();

    await Tenant.create({ _id: tenantAId, name: 'Tenant A', slug: 'tenant-a' });
    await Tenant.create({ _id: tenantBId, name: 'Tenant B', slug: 'tenant-b' });

    userA = await User.create({
      tenantId: tenantAId,
      email: 'agent_a@tenant-a.com',
      password: 'hashed_password_123',
      displayName: 'Agent Tenant A',
      role: 'AGENT',
    });

    waAccountA = await WhatsAppAccount.create({
      tenantId: tenantAId,
      wabaId: 'waba_valid_a_123',
      name: 'Valid WABA A',
      status: 'ACTIVE',
      accessToken: 'valid_mock_token_tenant_a',
    });

    waNumberA = await WhatsAppNumber.create({
      tenantId: tenantAId,
      whatsappAccountId: waAccountA._id,
      phoneNumberId: 'pn_valid_a_123',
      displayPhoneNumber: '+15551110001',
      verifiedName: 'Tenant A Store',
      status: 'ACTIVE',
    });

    contactA = await Contact.create({
      tenantId: tenantAId,
      phone: '15551110001',
      stage: 'LEAD',
      optedOut: false,
    });

    convA = await Conversation.create({
      tenantId: tenantAId,
      contactId: contactA._id,
      whatsappNumberId: waNumberA._id,
      status: 'OPEN',
      conversationWindowUntil: new Date(Date.now() + 86400000),
      lastInboundAt: new Date(),
    });
  });

  suite.after(async () => {
    if (originalGlobalToken !== undefined) {
      process.env.WHATSAPP_ACCESS_TOKEN = originalGlobalToken;
    } else {
      delete process.env.WHATSAPP_ACCESS_TOKEN;
    }
    if (originalMockOutbound !== undefined) {
      process.env.WHATSAPP_MOCK_OUTBOUND = originalMockOutbound;
    } else {
      delete process.env.WHATSAPP_MOCK_OUTBOUND;
    }
    await mongoose.disconnect();
    if (replSet) {
      await replSet.stop();
    }
  });

  // 1. OUTBOUND TEXT DISPATCH
  await suite.test('1. Outbound text dispatch fails closed when tenant credentials are missing, despite global WHATSAPP_ACCESS_TOKEN', async () => {
    const noTokenAccount = await WhatsAppAccount.create({
      tenantId: tenantAId,
      wabaId: `waba_notoken_text_${Date.now()}`,
      status: 'ACTIVE',
      // accessToken intentionally omitted
    });

    const noTokenNumber = await WhatsAppNumber.create({
      tenantId: tenantAId,
      whatsappAccountId: noTokenAccount._id,
      phoneNumberId: `pn_notoken_text_${Date.now()}`,
      displayPhoneNumber: '+15550001111',
      status: 'ACTIVE',
    });

    await assert.rejects(
      () =>
        whatsappOutboundService.sendTextMessage({
          tenantId: tenantAId,
          whatsappNumberId: noTokenNumber._id,
          to: '15559990001',
          message: 'This should fail closed without using global token',
        }),
      (err: any) => {
        assert.match(err.message, /WhatsApp access token is not configured for this account/);
        // Ensure no global token leakage in error
        assert.ok(!err.message.includes('GLOBAL_DEVELOPER_LEAK_TOKEN'));
        return true;
      }
    );
  });

  await suite.test('2. Outbound text dispatch fails closed when tenant credentials fail decryption (tampered/corrupted ciphertext)', async () => {
    // Manually create an account with a corrupted encrypted ciphertext
    const corruptedAccount = await WhatsAppAccount.create({
      tenantId: tenantAId,
      wabaId: `waba_corrupt_text_${Date.now()}`,
      status: 'ACTIVE',
      accessToken: 'enc:v1:local:default-v1:AAAAAAAAAAAAAAAA:BBBBBBBBBBBBBBBBBBBBBBBB:CCCCCCCC',
    });

    const corruptedNumber = await WhatsAppNumber.create({
      tenantId: tenantAId,
      whatsappAccountId: corruptedAccount._id,
      phoneNumberId: `pn_corrupt_text_${Date.now()}`,
      displayPhoneNumber: '+15550002222',
      status: 'ACTIVE',
    });

    await assert.rejects(
      () =>
        whatsappOutboundService.sendTextMessage({
          tenantId: tenantAId,
          whatsappNumberId: corruptedNumber._id,
          to: '15559990002',
          message: 'This should fail closed due to decryption failure',
        }),
      (err: any) => {
        assert.match(err.message, /WhatsApp access token could not be decrypted for this account/);
        assert.ok(!err.message.includes('GLOBAL_DEVELOPER_LEAK_TOKEN'));
        return true;
      }
    );
  });

  // 2. OUTBOUND TEMPLATE DISPATCH
  await suite.test('3. Outbound template dispatch fails closed on missing tenant credentials', async () => {
    const noTokenAccount = await WhatsAppAccount.create({
      tenantId: tenantAId,
      wabaId: `waba_notoken_tpl_${Date.now()}`,
      status: 'ACTIVE',
    });

    const noTokenNumber = await WhatsAppNumber.create({
      tenantId: tenantAId,
      whatsappAccountId: noTokenAccount._id,
      phoneNumberId: `pn_notoken_tpl_${Date.now()}`,
      displayPhoneNumber: '+15550003333',
      status: 'ACTIVE',
    });

    await Template.create({
      tenantId: tenantAId,
      wabaId: noTokenAccount.wabaId,
      name: 'security_test_template',
      language: 'en_US',
      category: 'UTILITY',
      status: 'APPROVED',
      components: [{ type: 'BODY', text: 'Hello {{1}}' }],
    });

    await assert.rejects(
      () =>
        whatsappOutboundService.sendTemplateMessage({
          tenantId: tenantAId,
          whatsappNumberId: noTokenNumber._id,
          to: '15559990003',
          templateName: 'security_test_template',
          language: 'en_US',
        }),
      (err: any) => {
        assert.match(err.message, /WhatsApp access token is not configured for this account/);
        assert.ok(!err.message.includes('GLOBAL_DEVELOPER_LEAK_TOKEN'));
        return true;
      }
    );
  });

  // 3. OUTBOUND MEDIA DISPATCH
  await suite.test('4. Outbound media dispatch fails closed on missing tenant credentials', async () => {
    const noTokenAccount = await WhatsAppAccount.create({
      tenantId: tenantAId,
      wabaId: `waba_notoken_media_${Date.now()}`,
      status: 'ACTIVE',
    });

    const noTokenNumber = await WhatsAppNumber.create({
      tenantId: tenantAId,
      whatsappAccountId: noTokenAccount._id,
      phoneNumberId: `pn_notoken_media_${Date.now()}`,
      displayPhoneNumber: '+15550004444',
      status: 'ACTIVE',
    });

    await assert.rejects(
      () =>
        whatsappOutboundService.sendMediaMessage('IMAGE', {
          tenantId: tenantAId,
          whatsappNumberId: noTokenNumber._id,
          to: '15559990004',
          mediaUrl: 'https://example.com/image.jpg',
        }),
      (err: any) => {
        assert.match(err.message, /WhatsApp access token is not configured for this account/);
        assert.ok(!err.message.includes('GLOBAL_DEVELOPER_LEAK_TOKEN'));
        return true;
      }
    );
  });

  // 4. INBOX HUMAN MEDIA UPLOAD
  await suite.test('5. Inbox human media upload fails closed when tenant credentials are missing or undecryptable', async () => {
    const validJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);

    const noTokenAccount = await WhatsAppAccount.create({
      tenantId: tenantAId,
      wabaId: `waba_notoken_inbox_up_${Date.now()}`,
      status: 'ACTIVE',
    });

    const noTokenNumber = await WhatsAppNumber.create({
      tenantId: tenantAId,
      whatsappAccountId: noTokenAccount._id,
      phoneNumberId: `pn_notoken_inbox_up_${Date.now()}`,
      displayPhoneNumber: '+15550005555',
      status: 'ACTIVE',
    });

    const testConv = await Conversation.create({
      tenantId: tenantAId,
      contactId: contactA._id,
      whatsappNumberId: noTokenNumber._id,
      status: 'OPEN',
      conversationWindowUntil: new Date(Date.now() + 86400000),
      lastInboundAt: new Date(),
    });

    // 5a. Missing credentials fails closed
    await assert.rejects(
      () =>
        inboxService.sendMediaMessage(tenantAId, testConv._id, userA._id, {
          fileBuffer: validJpeg,
          fileSize: validJpeg.length,
          mimeType: 'image/jpeg',
          filename: 'test.jpg',
        }),
      (err: any) => {
        assert.match(err.message, /WhatsApp access token is not configured for this account/);
        assert.ok(!err.message.includes('GLOBAL_DEVELOPER_LEAK_TOKEN'));
        return true;
      }
    );

    // 5b. Undecryptable credentials fails closed
    const corruptAccount = await WhatsAppAccount.create({
      tenantId: tenantAId,
      wabaId: `waba_corrupt_inbox_up_${Date.now()}`,
      status: 'ACTIVE',
      accessToken: 'enc:v1:local:default-v1:AAAAAAAAAAAAAAAA:BBBBBBBBBBBBBBBBBBBBBBBB:CCCCCCCC',
    });

    const corruptNumber = await WhatsAppNumber.create({
      tenantId: tenantAId,
      whatsappAccountId: corruptAccount._id,
      phoneNumberId: `pn_corrupt_inbox_up_${Date.now()}`,
      displayPhoneNumber: '+15550005556',
      status: 'ACTIVE',
    });

    const corruptConv = await Conversation.create({
      tenantId: tenantAId,
      contactId: contactA._id,
      whatsappNumberId: corruptNumber._id,
      status: 'OPEN',
      conversationWindowUntil: new Date(Date.now() + 86400000),
      lastInboundAt: new Date(),
    });

    await assert.rejects(
      () =>
        inboxService.sendMediaMessage(tenantAId, corruptConv._id, userA._id, {
          fileBuffer: validJpeg,
          fileSize: validJpeg.length,
          mimeType: 'image/jpeg',
          filename: 'test2.jpg',
        }),
      (err: any) => {
        assert.match(err.message, /WhatsApp access token could not be decrypted for this account/);
        assert.ok(!err.message.includes('GLOBAL_DEVELOPER_LEAK_TOKEN'));
        return true;
      }
    );
  });

  // 5. INBOX MEDIA DOWNLOAD STREAM
  await suite.test('6. Inbox media download stream fails closed when tenant credentials are missing or undecryptable', async () => {
    // 6a. Missing credentials fails closed
    const noTokenAccount = await WhatsAppAccount.create({
      tenantId: tenantAId,
      wabaId: `waba_notoken_inbox_dl_${Date.now()}`,
      status: 'ACTIVE',
    });

    const noTokenNumber = await WhatsAppNumber.create({
      tenantId: tenantAId,
      whatsappAccountId: noTokenAccount._id,
      phoneNumberId: `pn_notoken_inbox_dl_${Date.now()}`,
      displayPhoneNumber: '+15550006666',
      status: 'ACTIVE',
    });

    const dlConv = await Conversation.create({
      tenantId: tenantAId,
      contactId: contactA._id,
      whatsappNumberId: noTokenNumber._id,
      status: 'OPEN',
    });

    const dlMsg = await Message.create({
      tenantId: tenantAId,
      conversationId: dlConv._id,
      contactId: contactA._id,
      whatsappNumberId: noTokenNumber._id,
      direction: 'INBOUND',
      type: 'IMAGE',
      content: {
        media: {
          mediaId: 'meta_media_dl_123',
          mimeType: 'image/jpeg',
          filename: 'download_test.jpg',
        },
      },
      provider: {
        messageId: `wamid.dl_test_${Date.now()}`,
        status: 'received',
        timestamp: new Date(),
      },
    });

    await assert.rejects(
      () => inboxService.getMediaStream(tenantAId, dlConv._id, dlMsg._id),
      (err: any) => {
        assert.match(err.message, /WhatsApp access token not available for media retrieval/);
        assert.ok(!err.message.includes('GLOBAL_DEVELOPER_LEAK_TOKEN'));
        return true;
      }
    );

    // 6b. Undecryptable credentials fails closed
    const corruptAccount = await WhatsAppAccount.create({
      tenantId: tenantAId,
      wabaId: `waba_corrupt_inbox_dl_${Date.now()}`,
      status: 'ACTIVE',
      accessToken: 'enc:v1:local:default-v1:AAAAAAAAAAAAAAAA:BBBBBBBBBBBBBBBBBBBBBBBB:CCCCCCCC',
    });

    const corruptNumber = await WhatsAppNumber.create({
      tenantId: tenantAId,
      whatsappAccountId: corruptAccount._id,
      phoneNumberId: `pn_corrupt_inbox_dl_${Date.now()}`,
      displayPhoneNumber: '+15550006667',
      status: 'ACTIVE',
    });

    const corruptConv = await Conversation.create({
      tenantId: tenantAId,
      contactId: contactA._id,
      whatsappNumberId: corruptNumber._id,
      status: 'OPEN',
    });

    const corruptMsg = await Message.create({
      tenantId: tenantAId,
      conversationId: corruptConv._id,
      contactId: contactA._id,
      whatsappNumberId: corruptNumber._id,
      direction: 'INBOUND',
      type: 'IMAGE',
      content: {
        media: {
          mediaId: 'meta_media_dl_corrupt_123',
          mimeType: 'image/jpeg',
          filename: 'download_corrupt.jpg',
        },
      },
      provider: {
        messageId: `wamid.dl_test_corrupt_${Date.now()}`,
        status: 'received',
        timestamp: new Date(),
      },
    });

    await assert.rejects(
      () => inboxService.getMediaStream(tenantAId, corruptConv._id, corruptMsg._id),
      (err: any) => {
        assert.match(err.message, /WhatsApp access token could not be decrypted for media retrieval/);
        assert.ok(!err.message.includes('GLOBAL_DEVELOPER_LEAK_TOKEN'));
        return true;
      }
    );
  });

  // 6. CROSS-TENANT AAD TAMPERING RESISTANCE
  await suite.test('7. Cross-tenant credential isolation: Tenant A cannot decrypt Tenant B ciphertext due to AAD mismatch', async () => {
    // Encrypt token specifically with Tenant B's ID as Additional Authenticated Data (AAD)
    const tenantBTokenCiphertext = credentialEncryptionService.encrypt(
      'super_secret_token_tenant_b_exclusive',
      tenantBId.toString()
    );

    // Maliciously inject Tenant B's ciphertext into Tenant A's account record
    const stolenTokenAccount = await WhatsAppAccount.create({
      tenantId: tenantAId,
      wabaId: `waba_stolen_${Date.now()}`,
      status: 'ACTIVE',
      accessToken: tenantBTokenCiphertext,
    });

    const stolenNumber = await WhatsAppNumber.create({
      tenantId: tenantAId,
      whatsappAccountId: stolenTokenAccount._id,
      phoneNumberId: `pn_stolen_${Date.now()}`,
      displayPhoneNumber: '+15550007777',
      status: 'ACTIVE',
    });

    // Tenant A attempts to send outbound using Tenant B's encrypted token
    await assert.rejects(
      () =>
        whatsappOutboundService.sendTextMessage({
          tenantId: tenantAId,
          whatsappNumberId: stolenNumber._id,
          to: '15559990007',
          message: 'Attempting to use stolen ciphertext from Tenant B',
        }),
      (err: any) => {
        // Must fail closed because GCM auth tag check fails with Tenant A's AAD context
        assert.match(err.message, /WhatsApp access token could not be decrypted for this account/);
        assert.ok(!err.message.includes('super_secret_token_tenant_b_exclusive'));
        assert.ok(!err.message.includes('GLOBAL_DEVELOPER_LEAK_TOKEN'));
        return true;
      }
    );
  });

  // 7. SUCCESS PATH WITH VALID TENANT CREDENTIALS
  await suite.test('8. Success path: Valid tenant credentials dispatch successfully without using global token', async () => {
    const result = await whatsappOutboundService.sendTextMessage({
      tenantId: tenantAId,
      whatsappNumberId: waNumberA._id,
      to: contactA.phone,
      message: 'Valid tenant message dispatch',
    });

    assert.equal(result.success, true);
    assert.ok(result.messageId.startsWith('wamid.outbound_mock_'));
    assert.equal(result.status, 'accepted');
  });

  // 8. TEMPLATE SUBMISSION CREDENTIAL ISOLATION
  await suite.test('9. Template submission fails safely without tenant credentials, even with global WHATSAPP_ACCESS_TOKEN set', async () => {
    const noTokenWabaId = `waba_tpl_submit_notoken_${Date.now()}`;
    await WhatsAppAccount.create({
      tenantId: tenantAId,
      wabaId: noTokenWabaId,
      status: 'CONNECTED',
    });

    const draft = await Template.create({
      tenantId: tenantAId,
      wabaId: noTokenWabaId,
      name: 'security_submit_draft',
      language: 'en_US',
      category: 'UTILITY',
      components: [
        {
          type: 'BODY',
          text: 'Hello {{1}}',
          example: { body_text: [['John']] },
        },
      ],
      status: 'DRAFT',
    });

    await assert.rejects(
      () =>
        templateSubmissionService.submitTemplate({
          tenantId: tenantAId.toString(),
          templateId: draft._id.toString(),
          wabaId: noTokenWabaId,
        }),
      (err: any) => {
        assert.equal(err.code, 'MISSING_ACCESS_TOKEN');
        assert.match(err.message, /could not be decrypted or is not configured/);
        assert.ok(!err.message.includes('GLOBAL_DEVELOPER_LEAK_TOKEN'));
        return true;
      }
    );

    // Corrupted token account
    const corruptWabaId = `waba_tpl_submit_corrupt_${Date.now()}`;
    await WhatsAppAccount.create({
      tenantId: tenantAId,
      wabaId: corruptWabaId,
      status: 'CONNECTED',
      accessToken: 'enc:v1:local:default-v1:AAAAAAAAAAAAAAAA:BBBBBBBBBBBBBBBBBBBBBBBB:CCCCCCCC',
    });

    const draftCorrupt = await Template.create({
      tenantId: tenantAId,
      wabaId: corruptWabaId,
      name: 'security_submit_corrupt_draft',
      language: 'en_US',
      category: 'UTILITY',
      components: [
        {
          type: 'BODY',
          text: 'Hello {{1}}',
          example: { body_text: [['Alice']] },
        },
      ],
      status: 'DRAFT',
    });

    await assert.rejects(
      () =>
        templateSubmissionService.submitTemplate({
          tenantId: tenantAId.toString(),
          templateId: draftCorrupt._id.toString(),
          wabaId: corruptWabaId,
        }),
      (err: any) => {
        assert.equal(err.code, 'MISSING_ACCESS_TOKEN');
        assert.match(err.message, /could not be decrypted for this account/);
        assert.ok(!err.message.includes('GLOBAL_DEVELOPER_LEAK_TOKEN'));
        return true;
      }
    );
  });

  // 9. TEMPLATE SYNC CREDENTIAL ISOLATION
  await suite.test('10. Template sync fails safely without tenant credentials, even with global WHATSAPP_ACCESS_TOKEN set', async () => {
    const noTokenWabaId = `waba_tpl_sync_notoken_${Date.now()}`;
    await WhatsAppAccount.create({
      tenantId: tenantAId,
      wabaId: noTokenWabaId,
      status: 'CONNECTED',
    });

    await assert.rejects(
      () =>
        templateSyncService.syncTemplates({
          tenantId: tenantAId.toString(),
          wabaId: noTokenWabaId,
        }),
      (err: any) => {
        assert.equal(err.code, 'MISSING_ACCESS_TOKEN');
        assert.match(err.message, /is not configured or could not be decrypted/);
        assert.ok(!err.message.includes('GLOBAL_DEVELOPER_LEAK_TOKEN'));
        return true;
      }
    );

    const corruptWabaId = `waba_tpl_sync_corrupt_${Date.now()}`;
    await WhatsAppAccount.create({
      tenantId: tenantAId,
      wabaId: corruptWabaId,
      status: 'CONNECTED',
      accessToken: 'enc:v1:local:default-v1:AAAAAAAAAAAAAAAA:BBBBBBBBBBBBBBBBBBBBBBBB:CCCCCCCC',
    });

    await assert.rejects(
      () =>
        templateSyncService.syncTemplates({
          tenantId: tenantAId.toString(),
          wabaId: corruptWabaId,
        }),
      (err: any) => {
        assert.equal(err.code, 'MISSING_ACCESS_TOKEN');
        assert.match(err.message, /could not be decrypted for this account/);
        assert.ok(!err.message.includes('GLOBAL_DEVELOPER_LEAK_TOKEN'));
        return true;
      }
    );
  });

  // 10. WHATSAPP ACCOUNT HEALTH CREDENTIAL ISOLATION
  await suite.test('11. Account health check reports INVALID/DISCONNECTED when credentials are missing or undecryptable', async () => {
    const noTokenWabaId = `waba_health_notoken_${Date.now()}`;
    const noTokenAccount = await WhatsAppAccount.create({
      tenantId: tenantAId,
      wabaId: noTokenWabaId,
      status: 'CONNECTED',
    });

    const resultMissing = await whatsappAccountHealthService.verifyAccountHealth({
      tenantId: tenantAId.toString(),
      accountId: noTokenAccount._id.toString(),
    });
    assert.equal(resultMissing.success, false);
    assert.equal(resultMissing.healthStatus, 'INVALID');
    assert.equal(resultMissing.authErrorCode, 'MISSING_ACCESS_TOKEN');
    assert.equal(resultMissing.reconnectionRequired, true);

    const corruptWabaId = `waba_health_corrupt_${Date.now()}`;
    const corruptAccount = await WhatsAppAccount.create({
      tenantId: tenantAId,
      wabaId: corruptWabaId,
      status: 'CONNECTED',
      accessToken: 'enc:v1:local:default-v1:AAAAAAAAAAAAAAAA:BBBBBBBBBBBBBBBBBBBBBBBB:CCCCCCCC',
    });

    const resultCorrupt = await whatsappAccountHealthService.verifyAccountHealth({
      tenantId: tenantAId.toString(),
      accountId: corruptAccount._id.toString(),
    });
    assert.equal(resultCorrupt.success, false);
    assert.equal(resultCorrupt.healthStatus, 'INVALID');
    assert.equal(resultCorrupt.authErrorCode, 'MISSING_ACCESS_TOKEN');
    assert.equal(resultCorrupt.reconnectionRequired, true);
  });
});
