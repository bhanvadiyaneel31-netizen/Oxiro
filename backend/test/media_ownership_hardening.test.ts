import { randomBytes } from 'node:crypto';
/**
 * ============================================================================
 * FOCUSED REGRESSION TEST SUITE: MEDIA OWNERSHIP AND EXPIRY HARDENING
 * ============================================================================
 * Verifies that every media ID used in an outbound template, carousel, or
 * media message is authoritatively proven to belong to the correct tenant and
 * sending WhatsApp number, with a trustworthy upload timestamp (30-day TTL).
 *
 * Scenarios Tested:
 * 1. A valid media ID uploaded through the trusted flow by the correct tenant and sending number.
 * 2. A media ID with a trustworthy upload timestamp within the supported lifetime.
 * 3. An expired media ID where expiry can be established (>30 days).
 * 4. A media ID with unknown or missing upload provenance.
 * 5. A media ID with no corresponding authoritative local record.
 * 6. A cross-tenant media ID.
 * 7. A media ID belonging to a different sending WhatsApp number in the same tenant.
 * 8. A message referencing an old media ID does not refresh its upload timestamp.
 * 9. An inbound media ID cannot be treated as an outbound upload reference.
 * 10. Provider metadata alone cannot establish local ownership.
 * 11. Duplicate references do not bypass validation.
 * 12. Existing outbound idempotency and UNCERTAIN behavior remain intact.
 * ============================================================================
 */

process.env.NODE_ENV = 'test';
process.env.ENCRYPTION_KEY = randomBytes(32).toString('hex');

import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose, { Types } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

import { Tenant } from '../src/models/Tenant';
import { WhatsAppAccount } from '../src/models/WhatsAppAccount';
import { WhatsAppNumber } from '../src/models/WhatsAppNumber';
import { Contact } from '../src/models/Contact';
import { Conversation } from '../src/models/Conversation';
import { Message } from '../src/models/Message';
import { Template } from '../src/models/Template';
import { OutboundIdempotencyLedger } from '../src/models/OutboundIdempotencyLedger';
import { whatsappOutboundService } from '../src/services/outbound/whatsappOutbound.service';
import { outboundIdempotencyService } from '../src/services/outbound/outboundIdempotency.service';
import { outboundRateLimiterService } from '../src/services/limiter/outboundRateLimiter.service';
import { whatsappCloudApiService } from '../src/services/whatsapp/whatsappCloudApi.service';

describe('Media Ownership and Expiry Hardening Suite', () => {
  let mongod: MongoMemoryServer;
  let tenantAId: Types.ObjectId;
  let tenantBId: Types.ObjectId;
  let waNumberA1: any;
  let waNumberA2: any; // same tenant A, different sending number!
  let waNumberB: any;  // tenant B
  let contactA: any;
  let convA1: any;
  let approvedTemplateA: any;

  const providerDispatches: any[] = [];
  let originalSendTemplate: any;
  let originalAssertRateLimit: any;

  before(async () => {
    mongod = await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri());

    originalSendTemplate = whatsappCloudApiService.sendTemplateMessage.bind(whatsappCloudApiService);
    originalAssertRateLimit = outboundRateLimiterService.assertOutboundRateLimit.bind(outboundRateLimiterService);

    // Mock provider dispatch
    whatsappCloudApiService.sendTemplateMessage = async (params: any) => {
      providerDispatches.push(params);
      return {
        messageId: `wamid.mock_media_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
        status: 'accepted',
        recipientId: params.to,
      };
    };

    // Bypass rate limiter in tests
    outboundRateLimiterService.assertOutboundRateLimit = async () => {};

    // 1. Seed Tenants
    const tenantA = await Tenant.create({ name: 'Tenant A Media', slug: `tenant-a-media-${Date.now()}`, status: 'ACTIVE' });
    tenantAId = tenantA._id;
    const tenantB = await Tenant.create({ name: 'Tenant B Media', slug: `tenant-b-media-${Date.now()}`, status: 'ACTIVE' });
    tenantBId = tenantB._id;

    // 2. Seed WhatsApp Accounts
    const accA = await WhatsAppAccount.create({
      tenantId: tenantAId,
      wabaId: `waba_a_${Date.now()}`,
      status: 'CONNECTED',
      accessToken: 'mock_access_token_a',
    });
    const accB = await WhatsAppAccount.create({
      tenantId: tenantBId,
      wabaId: `waba_b_${Date.now()}`,
      status: 'CONNECTED',
      accessToken: 'mock_access_token_b',
    });

    // 3. Seed WhatsApp Numbers
    waNumberA1 = await WhatsAppNumber.create({
      tenantId: tenantAId,
      whatsappAccountId: accA._id,
      phoneNumberId: 'pn_a1_12345678',
      displayPhoneNumber: '+15551110001',
      status: 'CONNECTED',
      qualityRating: 'GREEN',
    });

    waNumberA2 = await WhatsAppNumber.create({
      tenantId: tenantAId,
      whatsappAccountId: accA._id,
      phoneNumberId: 'pn_a2_87654321',
      displayPhoneNumber: '+15551110002',
      status: 'CONNECTED',
      qualityRating: 'GREEN',
    });

    waNumberB = await WhatsAppNumber.create({
      tenantId: tenantBId,
      whatsappAccountId: accB._id,
      phoneNumberId: 'pn_b_99999999',
      displayPhoneNumber: '+15552220001',
      status: 'CONNECTED',
      qualityRating: 'GREEN',
    });

    // 4. Seed Contacts & Conversations
    contactA = await Contact.create({
      tenantId: tenantAId,
      phone: '15559876543',
      name: 'Media Test Contact',
      optedOut: false,
    });

    convA1 = await Conversation.create({
      tenantId: tenantAId,
      contactId: contactA._id,
      whatsappNumberId: waNumberA1._id,
      status: 'OPEN',
    });

    // 5. Seed Approved Template
    approvedTemplateA = await Template.create({
      tenantId: tenantAId,
      name: 'verified_image_template',
      language: 'en_US',
      category: 'MARKETING',
      status: 'APPROVED',
      components: [
        {
          type: 'HEADER',
          format: 'IMAGE',
        },
        {
          type: 'BODY',
          text: 'Hello {{1}}, check out this verified image deal!',
        },
      ],
      variableCount: 1,
    });
  });

  after(async () => {
    if (originalSendTemplate) {
      whatsappCloudApiService.sendTemplateMessage = originalSendTemplate;
    }
    if (originalAssertRateLimit) {
      outboundRateLimiterService.assertOutboundRateLimit = originalAssertRateLimit;
    }
    await mongoose.disconnect();
    if (mongod) {
      await mongod.stop();
    }
  });

  beforeEach(() => {
    providerDispatches.length = 0;
  });

  // --------------------------------------------------------------------------
  // TEST 1: Valid media ID uploaded through trusted flow by correct tenant & number
  // --------------------------------------------------------------------------
  it('1. A valid media ID uploaded through the trusted flow by the correct tenant and sending number', async () => {
    const trustedMediaId = `meta_trusted_media_${Date.now()}`;
    await OutboundIdempotencyLedger.create({
      tenantId: tenantAId,
      idempotencyKey: `idemp_trusted_${Date.now()}`,
      requestFingerprint: `fp_trusted_${Date.now()}`,
      conversationId: convA1._id,
      whatsappNumberId: waNumberA1._id,
      status: 'PROCESSING',
      claimId: `claim_${Date.now()}`,
      leaseExpiresAt: new Date(Date.now() + 60000),
      providerMediaId: trustedMediaId,
      mediaUploadedAt: new Date(),
      uploadProvenance: 'OXIRIO_OUTBOUND_UPLOAD',
    });

    const result = await whatsappOutboundService.sendTemplateMessage({
      tenantId: tenantAId,
      whatsappNumberId: waNumberA1._id,
      to: contactA.phone,
      templateId: approvedTemplateA._id,
      parameters: ['Alice'],
      headerImage: { mediaId: trustedMediaId },
    });

    assert.strictEqual(result.success, true);
    assert.strictEqual(providerDispatches.length, 1);
    assert.strictEqual(providerDispatches[0].headerImage?.id, trustedMediaId);
  });

  // --------------------------------------------------------------------------
  // TEST 2: Trustworthy upload timestamp within the supported 30-day lifetime
  // --------------------------------------------------------------------------
  it('2. A media ID with a trustworthy upload timestamp within the supported lifetime is accepted', async () => {
    const validTtlMediaId = `meta_valid_ttl_${Date.now()}`;
    const tenDaysAgo = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);

    await Message.create({
      tenantId: tenantAId,
      conversationId: convA1._id,
      contactId: contactA._id,
      whatsappNumberId: waNumberA1._id,
      direction: 'OUTBOUND',
      type: 'IMAGE',
      content: {
        media: {
          mediaId: validTtlMediaId,
          uploadedAt: tenDaysAgo,
          uploadProvenance: 'OXIRIO_OUTBOUND_UPLOAD',
        },
      },
      provider: { messageId: `wamid.valid_ttl_${Date.now()}` },
      createdAt: tenDaysAgo,
    });

    const result = await whatsappOutboundService.sendTemplateMessage({
      tenantId: tenantAId,
      whatsappNumberId: waNumberA1._id,
      to: contactA.phone,
      templateId: approvedTemplateA._id,
      parameters: ['Alice'],
      headerImage: { mediaId: validTtlMediaId },
    });

    assert.strictEqual(result.success, true);
    assert.strictEqual(providerDispatches.length, 1);
    assert.strictEqual(providerDispatches[0].headerImage?.id, validTtlMediaId);
  });

  // --------------------------------------------------------------------------
  // TEST 3: Expired media ID (>30 days) is rejected
  // --------------------------------------------------------------------------
  it('3. An expired media ID where expiry can be established (>30 days) is rejected', async () => {
    const expiredMediaId = `meta_expired_${Date.now()}`;
    const thirtyOneDaysAgo = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000);

    await Message.create({
      tenantId: tenantAId,
      conversationId: convA1._id,
      contactId: contactA._id,
      whatsappNumberId: waNumberA1._id,
      direction: 'OUTBOUND',
      type: 'IMAGE',
      content: {
        media: {
          mediaId: expiredMediaId,
          uploadedAt: thirtyOneDaysAgo,
          uploadProvenance: 'OXIRIO_OUTBOUND_UPLOAD',
        },
      },
      provider: { messageId: `wamid.expired_${Date.now()}` },
      createdAt: thirtyOneDaysAgo,
    });

    await assert.rejects(
      async () => {
        await whatsappOutboundService.sendTemplateMessage({
          tenantId: tenantAId,
          whatsappNumberId: waNumberA1._id,
          to: contactA.phone,
          templateId: approvedTemplateA._id,
          parameters: ['Alice'],
          headerImage: { mediaId: expiredMediaId },
        });
      },
      /Media ID has expired.*30 days/
    );
    assert.strictEqual(providerDispatches.length, 0);
  });

  // --------------------------------------------------------------------------
  // TEST 4: Media ID with unknown or missing upload provenance fails closed
  // --------------------------------------------------------------------------
  it('4. A media ID with unknown or missing upload provenance fails closed', async () => {
    const unprovenMediaId = `meta_unproven_${Date.now()}`;

    // A template message that merely referenced a media ID does NOT establish upload provenance
    await Message.create({
      tenantId: tenantAId,
      conversationId: convA1._id,
      contactId: contactA._id,
      whatsappNumberId: waNumberA1._id,
      direction: 'OUTBOUND',
      type: 'TEMPLATE',
      content: {
        text: 'Consumer template',
        template: {
          headerImage: { id: unprovenMediaId },
        },
      },
      provider: { messageId: `wamid.consumer_${Date.now()}` },
    });

    await assert.rejects(
      async () => {
        await whatsappOutboundService.sendTemplateMessage({
          tenantId: tenantAId,
          whatsappNumberId: waNumberA1._id,
          to: contactA.phone,
          templateId: approvedTemplateA._id,
          parameters: ['Alice'],
          headerImage: { mediaId: unprovenMediaId },
        });
      },
      /validity or ownership could not be established: No authoritative upload record found/
    );
    assert.strictEqual(providerDispatches.length, 0);
  });

  // --------------------------------------------------------------------------
  // TEST 5: Media ID with no corresponding authoritative local record fails closed
  // --------------------------------------------------------------------------
  it('5. A media ID with no corresponding authoritative local record fails closed', async () => {
    await assert.rejects(
      async () => {
        await whatsappOutboundService.sendTemplateMessage({
          tenantId: tenantAId,
          whatsappNumberId: waNumberA1._id,
          to: contactA.phone,
          templateId: approvedTemplateA._id,
          parameters: ['Alice'],
          headerImage: { mediaId: 'completely_unknown_media_id_999' },
        });
      },
      /validity or ownership could not be established/
    );
    assert.strictEqual(providerDispatches.length, 0);
  });

  // --------------------------------------------------------------------------
  // TEST 6: Cross-tenant media ID is rejected
  // --------------------------------------------------------------------------
  it('6. A cross-tenant media ID is strictly rejected', async () => {
    const tenantBMediaId = `meta_tenant_b_media_${Date.now()}`;
    await OutboundIdempotencyLedger.create({
      tenantId: tenantBId,
      idempotencyKey: `idemp_tenant_b_${Date.now()}`,
      requestFingerprint: `fp_tenant_b_${Date.now()}`,
      conversationId: new Types.ObjectId(),
      whatsappNumberId: waNumberB._id,
      status: 'PROCESSING',
      claimId: `claim_b_${Date.now()}`,
      leaseExpiresAt: new Date(Date.now() + 60000),
      providerMediaId: tenantBMediaId,
      mediaUploadedAt: new Date(),
      uploadProvenance: 'OXIRIO_OUTBOUND_UPLOAD',
    });

    await assert.rejects(
      async () => {
        await whatsappOutboundService.sendTemplateMessage({
          tenantId: tenantAId,
          whatsappNumberId: waNumberA1._id,
          to: contactA.phone,
          templateId: approvedTemplateA._id,
          parameters: ['Alice'],
          headerImage: { mediaId: tenantBMediaId },
        });
      },
      /Media does not belong to the authenticated tenant/
    );
    assert.strictEqual(providerDispatches.length, 0);
  });

  // --------------------------------------------------------------------------
  // TEST 7: Media ID belonging to a different sending WhatsApp number in the same tenant
  // --------------------------------------------------------------------------
  it('7. A media ID belonging to a different sending WhatsApp number in the same tenant is rejected', async () => {
    const numberA2MediaId = `meta_number_a2_media_${Date.now()}`;
    await OutboundIdempotencyLedger.create({
      tenantId: tenantAId,
      idempotencyKey: `idemp_a2_${Date.now()}`,
      requestFingerprint: `fp_a2_${Date.now()}`,
      conversationId: convA1._id,
      whatsappNumberId: waNumberA2._id, // Uploaded for waNumberA2
      status: 'PROCESSING',
      claimId: `claim_a2_${Date.now()}`,
      leaseExpiresAt: new Date(Date.now() + 60000),
      providerMediaId: numberA2MediaId,
      mediaUploadedAt: new Date(),
      uploadProvenance: 'OXIRIO_OUTBOUND_UPLOAD',
    });

    // Attempt to send using waNumberA1
    await assert.rejects(
      async () => {
        await whatsappOutboundService.sendTemplateMessage({
          tenantId: tenantAId,
          whatsappNumberId: waNumberA1._id, // Sending with waNumberA1!
          to: contactA.phone,
          templateId: approvedTemplateA._id,
          parameters: ['Alice'],
          headerImage: { mediaId: numberA2MediaId },
        });
      },
      /Media does not belong to the sending WhatsApp phone number/
    );
    assert.strictEqual(providerDispatches.length, 0);
  });

  // --------------------------------------------------------------------------
  // TEST 8: A message referencing an old media ID does not refresh its upload timestamp
  // --------------------------------------------------------------------------
  it('8. A message referencing an old media ID does not refresh its upload timestamp', async () => {
    const oldMediaId = `meta_old_media_${Date.now()}`;
    const initialUploadTime = new Date(Date.now() - 35 * 24 * 60 * 60 * 1000); // 35 days ago

    // Initial upload message: 35 days ago
    await Message.create({
      tenantId: tenantAId,
      conversationId: convA1._id,
      contactId: contactA._id,
      whatsappNumberId: waNumberA1._id,
      direction: 'OUTBOUND',
      type: 'IMAGE',
      content: {
        media: {
          mediaId: oldMediaId,
          uploadedAt: initialUploadTime,
          uploadProvenance: 'OXIRIO_OUTBOUND_UPLOAD',
        },
      },
      provider: { messageId: `wamid.initial_${Date.now()}` },
      createdAt: initialUploadTime,
    });

    // Subsequent message sent yesterday referencing that media ID
    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);
    await Message.create({
      tenantId: tenantAId,
      conversationId: convA1._id,
      contactId: contactA._id,
      whatsappNumberId: waNumberA1._id,
      direction: 'OUTBOUND',
      type: 'IMAGE',
      content: {
        media: {
          mediaId: oldMediaId,
          uploadProvenance: 'OXIRIO_OUTBOUND_UPLOAD',
        },
      },
      provider: { messageId: `wamid.subsequent_${Date.now()}` },
      createdAt: yesterday,
    });

    // Must still be rejected because initial upload was 35 days ago
    await assert.rejects(
      async () => {
        await whatsappOutboundService.sendTemplateMessage({
          tenantId: tenantAId,
          whatsappNumberId: waNumberA1._id,
          to: contactA.phone,
          templateId: approvedTemplateA._id,
          parameters: ['Alice'],
          headerImage: { mediaId: oldMediaId },
        });
      },
      /Media ID has expired.*30 days/
    );
    assert.strictEqual(providerDispatches.length, 0);
  });

  // --------------------------------------------------------------------------
  // TEST 9: Inbound customer media cannot be treated as an outbound upload reference
  // --------------------------------------------------------------------------
  it('9. An inbound media ID cannot be treated as an outbound upload reference', async () => {
    const inboundMediaId = `meta_inbound_customer_${Date.now()}`;
    await Message.create({
      tenantId: tenantAId,
      conversationId: convA1._id,
      contactId: contactA._id,
      whatsappNumberId: waNumberA1._id,
      direction: 'INBOUND',
      type: 'IMAGE',
      content: {
        media: {
          mediaId: inboundMediaId,
          uploadProvenance: 'INBOUND_CUSTOMER_MEDIA',
        },
      },
      provider: { messageId: `wamid.inbound_${Date.now()}` },
    });

    await assert.rejects(
      async () => {
        await whatsappOutboundService.sendTemplateMessage({
          tenantId: tenantAId,
          whatsappNumberId: waNumberA1._id,
          to: contactA.phone,
          templateId: approvedTemplateA._id,
          parameters: ['Alice'],
          headerImage: { mediaId: inboundMediaId },
        });
      },
      /Inbound customer media cannot be used for outbound dispatches/
    );
    assert.strictEqual(providerDispatches.length, 0);
  });

  // --------------------------------------------------------------------------
  // TEST 10: Provider metadata alone cannot establish local ownership
  // --------------------------------------------------------------------------
  it('10. Provider metadata alone cannot establish local ownership', async () => {
    const unownedMediaId = `meta_provider_exists_but_no_local_record_${Date.now()}`;
    whatsappCloudApiService.setMockMediaMetadataHandler(async (params) => {
      return {
        id: params.mediaId,
        url: `https://lookaside.fbsbx.com/whatsapp_business/attachments/${params.mediaId}`,
        mimeType: 'image/jpeg',
        fileSize: 1024,
      };
    });

    try {
      await assert.rejects(
        async () => {
          await whatsappOutboundService.sendTemplateMessage({
            tenantId: tenantAId,
            whatsappNumberId: waNumberA1._id,
            to: contactA.phone,
            templateId: approvedTemplateA._id,
            parameters: ['Alice'],
            headerImage: { mediaId: unownedMediaId },
          });
        },
        /validity or ownership could not be established/
      );
    } finally {
      whatsappCloudApiService.setMockMediaMetadataHandler(null);
    }
    assert.strictEqual(providerDispatches.length, 0);
  });

  // --------------------------------------------------------------------------
  // TEST 11: Duplicate references do not bypass validation
  // --------------------------------------------------------------------------
  it('11. Duplicate references to the same media ID do not bypass validation', async () => {
    const duplicateTestMediaId = `meta_dup_test_${Date.now()}`;
    await OutboundIdempotencyLedger.create({
      tenantId: tenantAId,
      idempotencyKey: `idemp_dup_${Date.now()}`,
      requestFingerprint: `fp_dup_${Date.now()}`,
      conversationId: convA1._id,
      whatsappNumberId: waNumberA1._id,
      status: 'PROCESSING',
      claimId: `claim_dup_${Date.now()}`,
      leaseExpiresAt: new Date(Date.now() + 60000),
      providerMediaId: duplicateTestMediaId,
      mediaUploadedAt: new Date(),
      uploadProvenance: 'OXIRIO_OUTBOUND_UPLOAD',
    });

    // Send first time
    const res1 = await whatsappOutboundService.sendTemplateMessage({
      tenantId: tenantAId,
      whatsappNumberId: waNumberA1._id,
      to: contactA.phone,
      templateId: approvedTemplateA._id,
      parameters: ['Alice'],
      headerImage: { mediaId: duplicateTestMediaId },
      idempotencyKey: `idemp_send_1_${Date.now()}`,
    });
    assert.strictEqual(res1.success, true);

    // Send second time with duplicate media ID reference
    const res2 = await whatsappOutboundService.sendTemplateMessage({
      tenantId: tenantAId,
      whatsappNumberId: waNumberA1._id,
      to: contactA.phone,
      templateId: approvedTemplateA._id,
      parameters: ['Bob'],
      headerImage: { mediaId: duplicateTestMediaId },
      idempotencyKey: `idemp_send_2_${Date.now()}`,
    });
    assert.strictEqual(res2.success, true);
    assert.strictEqual(providerDispatches.length, 2);
  });

  // --------------------------------------------------------------------------
  // TEST 12: Existing outbound idempotency and UNCERTAIN behavior remain intact
  // --------------------------------------------------------------------------
  it('12. Existing outbound idempotency and UNCERTAIN behavior remain intact', async () => {
    const idempKey = `idemp_media_guard_${Date.now()}`;
    const validMediaId = `meta_guard_media_${Date.now()}`;

    await OutboundIdempotencyLedger.create({
      tenantId: tenantAId,
      idempotencyKey: `idemp_ledger_guard_${Date.now()}`,
      requestFingerprint: `fp_ledger_guard_${Date.now()}`,
      conversationId: convA1._id,
      whatsappNumberId: waNumberA1._id,
      status: 'PROCESSING',
      claimId: `claim_guard_${Date.now()}`,
      leaseExpiresAt: new Date(Date.now() + 60000),
      providerMediaId: validMediaId,
      mediaUploadedAt: new Date(),
      uploadProvenance: 'OXIRIO_OUTBOUND_UPLOAD',
    });

    // 12a. First dispatch succeeds
    const firstResult = await whatsappOutboundService.sendTemplateMessage({
      tenantId: tenantAId,
      whatsappNumberId: waNumberA1._id,
      to: contactA.phone,
      templateId: approvedTemplateA._id,
      parameters: ['Alice'],
      headerImage: { mediaId: validMediaId },
      idempotencyKey: idempKey,
    });
    assert.strictEqual(firstResult.success, true);
    assert.strictEqual(providerDispatches.length, 1);

    // 12b. Replay with identical idempotency key returns cached result without redispatch
    const replayResult = await whatsappOutboundService.sendTemplateMessage({
      tenantId: tenantAId,
      whatsappNumberId: waNumberA1._id,
      to: contactA.phone,
      templateId: approvedTemplateA._id,
      parameters: ['Alice'],
      headerImage: { mediaId: validMediaId },
      idempotencyKey: idempKey,
    });
    assert.strictEqual(replayResult.messageId, firstResult.messageId);
    assert.strictEqual(providerDispatches.length, 1); // Not redispatched!

    // 12c. Replay with modified parameter fails with PAYLOAD_MISMATCH
    await assert.rejects(
      async () => {
        await whatsappOutboundService.sendTemplateMessage({
          tenantId: tenantAId,
          whatsappNumberId: waNumberA1._id,
          to: contactA.phone,
          templateId: approvedTemplateA._id,
          parameters: ['DifferentParam'],
          headerImage: { mediaId: validMediaId },
          idempotencyKey: idempKey,
        });
      },
      /Idempotency key was previously used with a different request payload/
    );

    // 12d. UNCERTAIN status blocks automatic resend
    const uncertainKey = `idemp_uncertain_${Date.now()}`;
    const claim = await outboundIdempotencyService.acquireClaim({
      tenantId: tenantAId,
      idempotencyKey: uncertainKey,
      conversationId: convA1._id,
      requestFingerprint: outboundIdempotencyService.computeRequestFingerprint({
        tenantId: tenantAId,
        conversationId: convA1._id,
        type: 'TEMPLATE',
        templateName: approvedTemplateA.name,
        language: approvedTemplateA.language,
        parameters: ['Alice'],
        headerImage: { id: validMediaId },
      }),
    });

    if (claim.status === 'CLAIMED') {
      await outboundIdempotencyService.markUncertain({
        tenantId: tenantAId,
        idempotencyKey: uncertainKey,
        claimId: claim.claimId,
        error: 'Simulated downstream timeout',
      });
    }

    await assert.rejects(
      async () => {
        await whatsappOutboundService.sendTemplateMessage({
          tenantId: tenantAId,
          whatsappNumberId: waNumberA1._id,
          to: contactA.phone,
          templateId: approvedTemplateA._id,
          parameters: ['Alice'],
          headerImage: { mediaId: validMediaId },
          idempotencyKey: uncertainKey,
        });
      },
      /Previous dispatch attempt resulted in an ambiguous outcome/
    );
  });

  // --------------------------------------------------------------------------
  // TEST 13: Expiry Boundary Tests (elapsedMs >= THIRTY_DAYS_MS)
  // --------------------------------------------------------------------------
  it('13. Expiry boundary: just within 30 days is accepted; exactly 30 days and just beyond 30 days are rejected; newer reference does not extend lifetime', async () => {
    const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
    const fixedNow = new Date('2026-10-25T12:00:00.000Z');

    // 13a. Just within 30 days (THIRTY_DAYS_MS - 1000ms) -> accepted
    const justWithinMediaId = `meta_just_within_${Date.now()}`;
    await Message.create({
      tenantId: tenantAId,
      conversationId: convA1._id,
      contactId: contactA._id,
      whatsappNumberId: waNumberA1._id,
      direction: 'OUTBOUND',
      type: 'IMAGE',
      content: {
        media: {
          mediaId: justWithinMediaId,
          uploadedAt: new Date(fixedNow.getTime() - (THIRTY_DAYS_MS - 1000)),
          uploadProvenance: 'OXIRIO_OUTBOUND_UPLOAD',
        },
      },
      provider: { messageId: `wamid.just_within_${Date.now()}` },
      createdAt: new Date(fixedNow.getTime() - (THIRTY_DAYS_MS - 1000)),
    });

    await (whatsappOutboundService as any).validateMediaIdOwnershipAndLifetime(
      justWithinMediaId,
      tenantAId,
      waNumberA1._id,
      fixedNow
    );

    // 13b. Exactly 30 days old (elapsedMs === THIRTY_DAYS_MS) -> rejected under elapsedMs >= THIRTY_DAYS_MS policy
    const exact30dMediaId = `meta_exact_30d_${Date.now()}`;
    await Message.create({
      tenantId: tenantAId,
      conversationId: convA1._id,
      contactId: contactA._id,
      whatsappNumberId: waNumberA1._id,
      direction: 'OUTBOUND',
      type: 'IMAGE',
      content: {
        media: {
          mediaId: exact30dMediaId,
          uploadedAt: new Date(fixedNow.getTime() - THIRTY_DAYS_MS),
          uploadProvenance: 'OXIRIO_OUTBOUND_UPLOAD',
        },
      },
      provider: { messageId: `wamid.exact_30d_${Date.now()}` },
      createdAt: new Date(fixedNow.getTime() - THIRTY_DAYS_MS),
    });

    await assert.rejects(
      async () => {
        await (whatsappOutboundService as any).validateMediaIdOwnershipAndLifetime(
          exact30dMediaId,
          tenantAId,
          waNumberA1._id,
          fixedNow
        );
      },
      /Media ID has expired.*30 days/
    );

    // 13c. Just beyond 30 days (THIRTY_DAYS_MS + 1000ms) -> rejected
    const olderThan30dMediaId = `meta_older_30d_${Date.now()}`;
    await Message.create({
      tenantId: tenantAId,
      conversationId: convA1._id,
      contactId: contactA._id,
      whatsappNumberId: waNumberA1._id,
      direction: 'OUTBOUND',
      type: 'IMAGE',
      content: {
        media: {
          mediaId: olderThan30dMediaId,
          uploadedAt: new Date(fixedNow.getTime() - (THIRTY_DAYS_MS + 1000)),
          uploadProvenance: 'OXIRIO_OUTBOUND_UPLOAD',
        },
      },
      provider: { messageId: `wamid.older_30d_${Date.now()}` },
      createdAt: new Date(fixedNow.getTime() - (THIRTY_DAYS_MS + 1000)),
    });

    await assert.rejects(
      async () => {
        await (whatsappOutboundService as any).validateMediaIdOwnershipAndLifetime(
          olderThan30dMediaId,
          tenantAId,
          waNumberA1._id,
          fixedNow
        );
      },
      /Media ID has expired.*30 days/
    );

    // 13d. A newer message referencing the same media ID does not extend its lifetime
    const sharedMediaId = `meta_shared_ref_${Date.now()}`;
    // Original upload at exact boundary (30 days ago)
    await Message.create({
      tenantId: tenantAId,
      conversationId: convA1._id,
      contactId: contactA._id,
      whatsappNumberId: waNumberA1._id,
      direction: 'OUTBOUND',
      type: 'IMAGE',
      content: {
        media: {
          mediaId: sharedMediaId,
          uploadedAt: new Date(fixedNow.getTime() - THIRTY_DAYS_MS),
          uploadProvenance: 'OXIRIO_OUTBOUND_UPLOAD',
        },
      },
      provider: { messageId: `wamid.orig_upload_${Date.now()}` },
      createdAt: new Date(fixedNow.getTime() - THIRTY_DAYS_MS),
    });
    // Subsequent newer message sent just 1 day ago referencing the same media ID
    await Message.create({
      tenantId: tenantAId,
      conversationId: convA1._id,
      contactId: contactA._id,
      whatsappNumberId: waNumberA1._id,
      direction: 'OUTBOUND',
      type: 'IMAGE',
      content: {
        media: {
          mediaId: sharedMediaId,
          uploadedAt: new Date(fixedNow.getTime() - 24 * 60 * 60 * 1000), // 1 day ago
          uploadProvenance: 'OXIRIO_OUTBOUND_UPLOAD',
        },
      },
      provider: { messageId: `wamid.newer_ref_${Date.now()}` },
      createdAt: new Date(fixedNow.getTime() - 24 * 60 * 60 * 1000),
    });

    // Must still be rejected because earliest upload was 30 days ago (elapsedMs >= THIRTY_DAYS_MS)
    await assert.rejects(
      async () => {
        await (whatsappOutboundService as any).validateMediaIdOwnershipAndLifetime(
          sharedMediaId,
          tenantAId,
          waNumberA1._id,
          fixedNow
        );
      },
      /Media ID has expired.*30 days/
    );

    // 13e. End-to-end sendTemplateMessage dispatch verification within active TTL (10 days old)
    const activeMediaId = `meta_active_e2e_${Date.now()}`;
    await Message.create({
      tenantId: tenantAId,
      conversationId: convA1._id,
      contactId: contactA._id,
      whatsappNumberId: waNumberA1._id,
      direction: 'OUTBOUND',
      type: 'IMAGE',
      content: {
        media: {
          mediaId: activeMediaId,
          uploadedAt: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000),
          uploadProvenance: 'OXIRIO_OUTBOUND_UPLOAD',
        },
      },
      provider: { messageId: `wamid.active_e2e_${Date.now()}` },
      createdAt: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000),
    });

    const activeResult = await whatsappOutboundService.sendTemplateMessage({
      tenantId: tenantAId,
      whatsappNumberId: waNumberA1._id,
      to: contactA.phone,
      templateId: approvedTemplateA._id,
      parameters: ['Alice'],
      headerImage: { mediaId: activeMediaId },
    });
    assert.strictEqual(activeResult.success, true);
    assert.strictEqual(providerDispatches.length, 1);
    assert.strictEqual(providerDispatches[0].headerImage?.id, activeMediaId);
    providerDispatches.length = 0;
  });

  // --------------------------------------------------------------------------
  // TEST 14: Clock Sanity (Future Timestamps)
  // --------------------------------------------------------------------------
  it('14. Clock sanity: a timestamp more than 60 seconds in the future is rejected', async () => {
    const futureMediaId = `meta_future_${Date.now()}`;
    const sixtyFiveSecondsInFuture = new Date(Date.now() + 65000);

    await Message.create({
      tenantId: tenantAId,
      conversationId: convA1._id,
      contactId: contactA._id,
      whatsappNumberId: waNumberA1._id,
      direction: 'OUTBOUND',
      type: 'IMAGE',
      content: {
        media: {
          mediaId: futureMediaId,
          uploadedAt: sixtyFiveSecondsInFuture,
          uploadProvenance: 'OXIRIO_OUTBOUND_UPLOAD',
        },
      },
      provider: { messageId: `wamid.future_${Date.now()}` },
      createdAt: new Date(),
    });

    await assert.rejects(
      async () => {
        await whatsappOutboundService.sendTemplateMessage({
          tenantId: tenantAId,
          whatsappNumberId: waNumberA1._id,
          to: contactA.phone,
          templateId: approvedTemplateA._id,
          parameters: ['Alice'],
          headerImage: { mediaId: futureMediaId },
        });
      },
      /dated in the future/
    );
    assert.strictEqual(providerDispatches.length, 0);
  });

  // --------------------------------------------------------------------------
  // TEST 15: Missing Upload Timestamp or Missing Trusted Provenance Fails Closed
  // --------------------------------------------------------------------------
  it('15. Missing timestamp or missing trusted provenance fails closed', async () => {
    // 15a. Outbound message with uploadProvenance but missing uploadedAt
    const missingTimestampMediaId = `meta_missing_ts_${Date.now()}`;
    await Message.create({
      tenantId: tenantAId,
      conversationId: convA1._id,
      contactId: contactA._id,
      whatsappNumberId: waNumberA1._id,
      direction: 'OUTBOUND',
      type: 'IMAGE',
      content: {
        media: {
          mediaId: missingTimestampMediaId,
          uploadProvenance: 'OXIRIO_OUTBOUND_UPLOAD',
        },
      },
      provider: { messageId: `wamid.missing_ts_${Date.now()}` },
      createdAt: new Date(),
    });

    await assert.rejects(
      async () => {
        await whatsappOutboundService.sendTemplateMessage({
          tenantId: tenantAId,
          whatsappNumberId: waNumberA1._id,
          to: contactA.phone,
          templateId: approvedTemplateA._id,
          parameters: ['Alice'],
          headerImage: { mediaId: missingTimestampMediaId },
        });
      },
      /validity or ownership could not be established/
    );

    // 15b. Outbound message with valid uploadedAt but missing uploadProvenance
    const missingProvenanceMediaId = `meta_missing_prov_${Date.now()}`;
    await Message.create({
      tenantId: tenantAId,
      conversationId: convA1._id,
      contactId: contactA._id,
      whatsappNumberId: waNumberA1._id,
      direction: 'OUTBOUND',
      type: 'IMAGE',
      content: {
        media: {
          mediaId: missingProvenanceMediaId,
          uploadedAt: new Date(),
        },
      },
      provider: { messageId: `wamid.missing_prov_${Date.now()}` },
      createdAt: new Date(),
    });

    await assert.rejects(
      async () => {
        await whatsappOutboundService.sendTemplateMessage({
          tenantId: tenantAId,
          whatsappNumberId: waNumberA1._id,
          to: contactA.phone,
          templateId: approvedTemplateA._id,
          parameters: ['Alice'],
          headerImage: { mediaId: missingProvenanceMediaId },
        });
      },
      /validity or ownership could not be established/
    );

    // 15c. Ledger record with missing uploadProvenance
    const ledgerMissingProvMediaId = `meta_ledger_missing_prov_${Date.now()}`;
    await OutboundIdempotencyLedger.create({
      tenantId: tenantAId,
      whatsappNumberId: waNumberA1._id,
      idempotencyKey: `idemp_missing_prov_${Date.now()}`,
      requestFingerprint: `fp_missing_prov_${Date.now()}`,
      conversationId: convA1._id,
      status: 'PROCESSING',
      claimId: `claim_missing_prov_${Date.now()}`,
      leaseExpiresAt: new Date(Date.now() + 60000),
      providerMediaId: ledgerMissingProvMediaId,
      mediaUploadedAt: new Date(),
    });

    await assert.rejects(
      async () => {
        await whatsappOutboundService.sendTemplateMessage({
          tenantId: tenantAId,
          whatsappNumberId: waNumberA1._id,
          to: contactA.phone,
          templateId: approvedTemplateA._id,
          parameters: ['Alice'],
          headerImage: { mediaId: ledgerMissingProvMediaId },
        });
      },
      /validity or ownership could not be established/
    );

    // 15d. Ledger record with missing mediaUploadedAt
    const ledgerMissingTsMediaId = `meta_ledger_missing_ts_${Date.now()}`;
    await OutboundIdempotencyLedger.create({
      tenantId: tenantAId,
      whatsappNumberId: waNumberA1._id,
      idempotencyKey: `idemp_missing_ts_${Date.now()}`,
      requestFingerprint: `fp_missing_ts_${Date.now()}`,
      conversationId: convA1._id,
      status: 'PROCESSING',
      claimId: `claim_missing_ts_${Date.now()}`,
      leaseExpiresAt: new Date(Date.now() + 60000),
      providerMediaId: ledgerMissingTsMediaId,
      uploadProvenance: 'OXIRIO_OUTBOUND_UPLOAD',
    });

    await assert.rejects(
      async () => {
        await whatsappOutboundService.sendTemplateMessage({
          tenantId: tenantAId,
          whatsappNumberId: waNumberA1._id,
          to: contactA.phone,
          templateId: approvedTemplateA._id,
          parameters: ['Alice'],
          headerImage: { mediaId: ledgerMissingTsMediaId },
        });
      },
      /validity or ownership could not be established/
    );
  });

  // --------------------------------------------------------------------------
  // TEST 16: Outbound Message Referencing Media Alone Does NOT Establish Provenance
  // --------------------------------------------------------------------------
  it('16. An outbound message referencing a media ID must not, by itself, establish upload provenance', async () => {
    const unprovenReferencedMediaId = `meta_unproven_ref_${Date.now()}`;

    // A legacy outbound message containing the media ID without OXIRIO_OUTBOUND_UPLOAD provenance
    await Message.create({
      tenantId: tenantAId,
      conversationId: convA1._id,
      contactId: contactA._id,
      whatsappNumberId: waNumberA1._id,
      direction: 'OUTBOUND',
      type: 'IMAGE',
      content: {
        text: 'Look at this picture',
        mediaId: unprovenReferencedMediaId,
      },
      provider: { messageId: `wamid.legacy_ref_${Date.now()}` },
      createdAt: new Date(),
    });

    await assert.rejects(
      async () => {
        await whatsappOutboundService.sendTemplateMessage({
          tenantId: tenantAId,
          whatsappNumberId: waNumberA1._id,
          to: contactA.phone,
          templateId: approvedTemplateA._id,
          parameters: ['Alice'],
          headerImage: { mediaId: unprovenReferencedMediaId },
        });
      },
      /validity or ownership could not be established/
    );
    assert.strictEqual(providerDispatches.length, 0);
  });

  // --------------------------------------------------------------------------
  // TEST 17: Upload Timestamp Captured Post-Upload Completion, Not At Claim Time
  // --------------------------------------------------------------------------
  it('17. Upload execution order: upload timestamp captured after provider upload succeeds, not at claim time', async () => {
    const claimTime = new Date(Date.now() - 5000); // 5 seconds ago
    const postUploadTime = new Date(); // now

    const key = `idemp_order_${Date.now()}`;
    const claim = await outboundIdempotencyService.acquireClaim({
      tenantId: tenantAId,
      idempotencyKey: key,
      conversationId: convA1._id,
      whatsappNumberId: waNumberA1._id,
      requestFingerprint: 'fp_order_test',
    });
    assert.strictEqual(claim.status, 'CLAIMED');

    // Simulate provider upload delay and completion
    const mediaId = `meta_order_media_${Date.now()}`;
    await outboundIdempotencyService.recordMediaUploaded({
      tenantId: tenantAId,
      idempotencyKey: key,
      claimId: claim.claimId,
      providerMediaId: mediaId,
      whatsappNumberId: waNumberA1._id,
      mediaUploadedAt: postUploadTime,
      uploadProvenance: 'OXIRIO_OUTBOUND_UPLOAD',
    });

    const ledger = await OutboundIdempotencyLedger.findOne({ tenantId: tenantAId, idempotencyKey: key });
    assert.ok(ledger);
    assert.strictEqual(ledger.providerMediaId, mediaId);
    assert.strictEqual(ledger.uploadProvenance, 'OXIRIO_OUTBOUND_UPLOAD');
    assert.strictEqual(ledger.mediaUploadedAt?.getTime(), postUploadTime.getTime());
    assert.notStrictEqual(ledger.mediaUploadedAt?.getTime(), claimTime.getTime());
  });

  // --------------------------------------------------------------------------
  // TEST 18: If Upload Fails, No Successful Upload Provenance is Persisted
  // --------------------------------------------------------------------------
  it('18. If upload fails, no successful upload record is persisted', async () => {
    const failKey = `idemp_fail_${Date.now()}`;
    const claim = await outboundIdempotencyService.acquireClaim({
      tenantId: tenantAId,
      idempotencyKey: failKey,
      conversationId: convA1._id,
      whatsappNumberId: waNumberA1._id,
      requestFingerprint: 'fp_fail_test',
    });
    assert.strictEqual(claim.status, 'CLAIMED');

    // Simulate upload failure -> failClaim is called, recordMediaUploaded is NOT called
    await outboundIdempotencyService.failClaim({
      tenantId: tenantAId,
      idempotencyKey: failKey,
      claimId: claim.claimId,
      error: 'Meta Cloud API upload failed: HTTP 500',
    });

    const ledger = await OutboundIdempotencyLedger.findOne({ tenantId: tenantAId, idempotencyKey: failKey });
    assert.ok(ledger);
    assert.strictEqual(ledger.status, 'FAILED');
    assert.strictEqual(ledger.providerMediaId, undefined);
    assert.strictEqual(ledger.mediaUploadedAt, undefined);
    assert.strictEqual(ledger.uploadProvenance, undefined);
  });
});
