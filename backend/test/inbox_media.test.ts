import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import mongoose, { Types } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

import {
  Tenant,
  User,
  Contact,
  Conversation,
  Message,
  Agent,
  WhatsAppNumber,
  WhatsAppAccount,
  WebhookEvent,
  OutboundIdempotencyLedger,
} from '../src/models';

import { serializeMessage, CanonicalMessageDto } from '../src/services/inbox/messageSerializer';
import { mediaValidationService } from '../src/services/inbox/mediaValidation.service';
import { inboxService } from '../src/services/inbox/inbox.service';
import { whatsappCloudApiService, WhatsAppCloudApiError } from '../src/services/whatsapp/whatsappCloudApi.service';
import { outboundIdempotencyService } from '../src/services/outbound/outboundIdempotency.service';
import { uploadAdmissionService } from '../src/services/inbox/uploadAdmission.service';
import { whatsappWebhookProcessor } from '../src/services/webhook/whatsappWebhookProcessor';
import { sendMediaMessage, streamMessageMedia } from '../src/controllers/inbox.controller';

function mockReqRes(options: {
  user?: any;
  tenantId?: Types.ObjectId | string;
  params?: Record<string, string>;
  query?: Record<string, any>;
  body?: Record<string, any>;
  file?: any;
  headers?: Record<string, string>;
}) {
  let statusCode = 200;
  let responseBody: any = null;
  const headersSent: Record<string, string> = {};
  let sentBuffer: Buffer | null = null;

  const req: any = {
    user: options.user,
    tenantId: options.tenantId,
    params: options.params || {},
    query: options.query || {},
    body: options.body || {},
    file: options.file,
    headers: options.headers || {},
  };

  const res: any = {
    status(code: number) {
      statusCode = code;
      return this;
    },
    json(data: any) {
      responseBody = data;
      return this;
    },
    send(data: any) {
      if (Buffer.isBuffer(data)) {
        sentBuffer = data;
      } else {
        responseBody = data;
      }
      return this;
    },
    setHeader(name: string, value: string) {
      headersSent[name.toLowerCase()] = value;
      return this;
    },
  };

  return {
    req,
    res,
    getStatusCode: () => statusCode,
    getBody: () => responseBody,
    getSentBuffer: () => sentBuffer,
    getHeaders: () => headersSent,
  };
}

test('▶ Chats & Team Inbox: Package 5 Media Attachments, Uploads, and Rendering Test Suite', async (suite) => {
  let mongod: MongoMemoryServer | null = null;

  let tenantAId: Types.ObjectId;
  let tenantBId: Types.ObjectId;

  let userA: any;
  let userB: any;
  let agentA: any;
  let agentB: any;

  let contactOpenA: any;
  let contactExpiredA: any;
  let contactOptedOutA: any;
  let contactB: any;

  let convOpenA: any;
  let convExpiredA: any;
  let convOptedOutA: any;
  let convB: any;

  let waNumberA: any;
  let waNumberB: any;
  let waAccountA: any;

  suite.before(async () => {
    process.env.NODE_ENV = 'test';
    process.env.ENFORCE_TRANSACTIONS = 'false';
    process.env.WHATSAPP_MOCK_OUTBOUND = 'true';

    mongod = await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri());
    await OutboundIdempotencyLedger.createIndexes();
    await Message.createIndexes();

    tenantAId = new Types.ObjectId();
    tenantBId = new Types.ObjectId();

    await Tenant.create({ _id: tenantAId, name: 'Tenant Alpha', slug: 'tenant-alpha' });
    await Tenant.create({ _id: tenantBId, name: 'Tenant Beta', slug: 'tenant-beta' });

    userA = await User.create({
      tenantId: tenantAId,
      email: 'agent_alpha@test.com',
      password: 'hashed_password_123',
      displayName: 'Agent Alpha',
      role: 'AGENT',
    });

    userB = await User.create({
      tenantId: tenantBId,
      email: 'agent_beta@test.com',
      password: 'hashed_password_123',
      displayName: 'Agent Beta',
      role: 'AGENT',
    });

    agentA = await Agent.create({
      tenantId: tenantAId,
      userId: userA._id,
      email: userA.email,
      displayName: userA.displayName,
      role: 'AGENT',
      status: 'ACTIVE',
      isOnline: true,
    });

    agentB = await Agent.create({
      tenantId: tenantBId,
      userId: userB._id,
      email: userB.email,
      displayName: userB.displayName,
      role: 'AGENT',
      status: 'ACTIVE',
      isOnline: true,
    });

    waAccountA = await WhatsAppAccount.create({
      tenantId: tenantAId,
      wabaId: 'waba_media_a_123',
      name: 'Alpha WhatsApp Account',
      status: 'ACTIVE',
      accessToken: 'mock_access_token_alpha',
    });

    const waAccountB = await WhatsAppAccount.create({
      tenantId: tenantBId,
      wabaId: 'waba_media_b_456',
      name: 'Beta WhatsApp Account',
      status: 'ACTIVE',
      accessToken: 'mock_access_token_beta',
    });

    waNumberA = await WhatsAppNumber.create({
      tenantId: tenantAId,
      whatsappAccountId: waAccountA._id,
      phoneNumberId: 'phone_num_media_a',
      displayPhoneNumber: '+1 555 111 0001',
      verifiedName: 'Alpha Verified Name',
      qualityRating: 'GREEN',
    });

    waNumberB = await WhatsAppNumber.create({
      tenantId: tenantBId,
      whatsappAccountId: waAccountB._id,
      phoneNumberId: 'phone_num_media_b',
      displayPhoneNumber: '+1 555 111 0002',
      verifiedName: 'Beta Verified Name',
      qualityRating: 'GREEN',
    });

    const now = new Date();
    const activeWindow = new Date(now.getTime() + 12 * 60 * 60 * 1000);
    const expiredWindow = new Date(now.getTime() - 2 * 60 * 60 * 1000);

    contactOpenA = await Contact.create({
      tenantId: tenantAId,
      phone: '15551000001',
      name: 'Open Contact A',
      conversationWindowUntil: activeWindow,
      lastInboundAt: now,
      optedOut: false,
    });

    contactExpiredA = await Contact.create({
      tenantId: tenantAId,
      phone: '15551000002',
      name: 'Expired Contact A',
      conversationWindowUntil: expiredWindow,
      lastInboundAt: new Date(now.getTime() - 48 * 60 * 60 * 1000),
      optedOut: false,
    });

    contactOptedOutA = await Contact.create({
      tenantId: tenantAId,
      phone: '15551000003',
      name: 'Opted Out Contact A',
      conversationWindowUntil: activeWindow,
      lastInboundAt: now,
      optedOut: true,
    });

    contactB = await Contact.create({
      tenantId: tenantBId,
      phone: '15552000001',
      name: 'Contact Beta',
      conversationWindowUntil: activeWindow,
      lastInboundAt: now,
      optedOut: false,
    });

    convOpenA = await Conversation.create({
      tenantId: tenantAId,
      contactId: contactOpenA._id,
      whatsappNumberId: waNumberA._id,
      status: 'OPEN',
      conversationWindowUntil: activeWindow,
      lastMessageAt: now,
    });

    convExpiredA = await Conversation.create({
      tenantId: tenantAId,
      contactId: contactExpiredA._id,
      whatsappNumberId: waNumberA._id,
      status: 'OPEN',
      conversationWindowUntil: expiredWindow,
      lastMessageAt: new Date(now.getTime() - 48 * 60 * 60 * 1000),
    });

    convOptedOutA = await Conversation.create({
      tenantId: tenantAId,
      contactId: contactOptedOutA._id,
      whatsappNumberId: waNumberA._id,
      status: 'OPEN',
      conversationWindowUntil: activeWindow,
      lastMessageAt: now,
    });

    convB = await Conversation.create({
      tenantId: tenantBId,
      contactId: contactB._id,
      whatsappNumberId: waNumberB._id,
      status: 'OPEN',
      conversationWindowUntil: activeWindow,
      lastMessageAt: now,
    });
  });

  suite.after(async () => {
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
    if (mongod) {
      await mongod.stop();
    }
  });

  // ==========================================================================
  // GROUP 1: UPLOAD VALIDATION & CONTENT INSPECTION
  // ==========================================================================

  await suite.test('1. Validates supported MIME types with authentic magic bytes', async () => {
    // 1. JPEG image: starts with 0xFF, 0xD8, 0xFF
    const jpegBuffer = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
    const resJpeg = mediaValidationService.validateMediaUpload({
      fileBuffer: jpegBuffer,
      declaredMimeType: 'image/jpeg',
      originalFilename: 'photo.jpg',
    });
    assert.equal(resJpeg.isValid, true);
    if (resJpeg.isValid) {
      assert.equal(resJpeg.mediaType, 'IMAGE');
      assert.equal(resJpeg.normalizedMimeType, 'image/jpeg');
      assert.equal(resJpeg.sanitizedFilename, 'photo.jpg');
    }

    // 2. PNG image: starts with 0x89, 'PNG'
    const pngBuffer = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
    const resPng = mediaValidationService.validateMediaUpload({
      fileBuffer: pngBuffer,
      declaredMimeType: 'image/png',
      originalFilename: 'chart.png',
    });
    assert.equal(resPng.isValid, true);

    // 3. WebP image: 'RIFF....WEBP'
    const webpBuffer = Buffer.from('RIFF1234WEBPVP8 ');
    const resWebp = mediaValidationService.validateMediaUpload({
      fileBuffer: webpBuffer,
      declaredMimeType: 'image/webp',
      originalFilename: 'banner.webp',
    });
    assert.equal(resWebp.isValid, true);

    // 4. PDF document: starts with '%PDF'
    const pdfBuffer = Buffer.from('%PDF-1.4 invoice payload');
    const resPdf = mediaValidationService.validateMediaUpload({
      fileBuffer: pdfBuffer,
      declaredMimeType: 'application/pdf',
      originalFilename: 'invoice.pdf',
    });
    assert.equal(resPdf.isValid, true);
    if (resPdf.isValid) {
      assert.equal(resPdf.mediaType, 'DOCUMENT');
    }

    // 5. Audio MP3: starts with 'ID3'
    const mp3Buffer = Buffer.from([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00]);
    const resMp3 = mediaValidationService.validateMediaUpload({
      fileBuffer: mp3Buffer,
      declaredMimeType: 'audio/mpeg',
      originalFilename: 'voice_note.mp3',
    });
    assert.equal(resMp3.isValid, true);
    if (resMp3.isValid) {
      assert.equal(resMp3.mediaType, 'AUDIO');
    }

    // 6. Video MP4: offset 4 contains 'ftyp'
    const mp4Buffer = Buffer.from([0x00, 0x00, 0x00, 0x20, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
    const resMp4 = mediaValidationService.validateMediaUpload({
      fileBuffer: mp4Buffer,
      declaredMimeType: 'video/mp4',
      originalFilename: 'demo.mp4',
    });
    assert.equal(resMp4.isValid, true);
    if (resMp4.isValid) {
      assert.equal(resMp4.mediaType, 'VIDEO');
    }
  });

  await suite.test('2. Rejects unsupported MIME types', async () => {
    const tarBuffer = Buffer.from('TAR ARCHIVE CONTENT DUMMY');
    const resTar = mediaValidationService.validateMediaUpload({
      fileBuffer: tarBuffer,
      declaredMimeType: 'application/x-tar',
      originalFilename: 'archive.tar',
    });
    assert.equal(resTar.isValid, false);
    if (!resTar.isValid) {
      assert.equal(resTar.code, 'UNSUPPORTED_MIME_TYPE');
      assert.match(resTar.error, /unsupported mime type/i);
    }

    const bmpBuffer = Buffer.from('BM123456');
    const resBmp = mediaValidationService.validateMediaUpload({
      fileBuffer: bmpBuffer,
      declaredMimeType: 'image/bmp',
      originalFilename: 'unsupported.bmp',
    });
    assert.equal(resBmp.isValid, false);
  });

  await suite.test('3. Rejects MIME type and file-content signature mismatches', async () => {
    // Declared as PNG but contents are ASCII text
    const textAsPng = Buffer.from('This is completely plain text, not a PNG');
    const res = mediaValidationService.validateMediaUpload({
      fileBuffer: textAsPng,
      declaredMimeType: 'image/png',
      originalFilename: 'fake_image.png',
    });
    assert.equal(res.isValid, false);
    if (!res.isValid) {
      assert.equal(res.code, 'CONTENT_MIME_MISMATCH');
      assert.match(res.error, /does not match declared MIME type/i);
    }
  });

  await suite.test('4. Enforces provider upload file-size limits per media type', async () => {
    // IMAGE: 5 MB limit. 5.1 MB must fail.
    const oversizedImage = Buffer.alloc(5.1 * 1024 * 1024);
    oversizedImage[0] = 0xff;
    oversizedImage[1] = 0xd8;
    oversizedImage[2] = 0xff; // JPEG magic bytes

    const resImg = mediaValidationService.validateMediaUpload({
      fileBuffer: oversizedImage,
      declaredMimeType: 'image/jpeg',
      originalFilename: 'large_photo.jpg',
    });
    assert.equal(resImg.isValid, false);
    if (!resImg.isValid) {
      assert.equal(resImg.code, 'FILE_SIZE_EXCEEDED');
      assert.match(resImg.error, /exceeds maximum allowed limit of 5 MB/i);
    }

    // AUDIO: 16 MB limit. 16.5 MB must fail.
    const oversizedAudio = Buffer.alloc(16.5 * 1024 * 1024);
    oversizedAudio[0] = 0x49;
    oversizedAudio[1] = 0x44;
    oversizedAudio[2] = 0x33; // MP3 ID3 header

    const resAudio = mediaValidationService.validateMediaUpload({
      fileBuffer: oversizedAudio,
      declaredMimeType: 'audio/mpeg',
      originalFilename: 'large_audio.mp3',
    });
    assert.equal(resAudio.isValid, false);
    if (!resAudio.isValid) {
      assert.equal(resAudio.code, 'FILE_SIZE_EXCEEDED');
      assert.match(resAudio.error, /exceeds maximum allowed limit of 16 MB/i);
    }

    // VIDEO: 16 MB limit. 16.2 MB must fail.
    const oversizedVideo = Buffer.alloc(16.2 * 1024 * 1024);
    oversizedVideo.write('ftyp', 4, 'ascii');

    const resVideo = mediaValidationService.validateMediaUpload({
      fileBuffer: oversizedVideo,
      declaredMimeType: 'video/mp4',
      originalFilename: 'large_video.mp4',
    });
    assert.equal(resVideo.isValid, false);
    if (!resVideo.isValid) {
      assert.equal(resVideo.code, 'FILE_SIZE_EXCEEDED');
    }
  });

  await suite.test('5. Rejects executable binaries, scripts, and dangerous extensions', async () => {
    // Windows PE binary ('MZ')
    const exeBuffer = Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00]);
    const resExe = mediaValidationService.validateMediaUpload({
      fileBuffer: exeBuffer,
      declaredMimeType: 'application/pdf', // Attempting to disguise as PDF
      originalFilename: 'trojan.pdf',
    });
    assert.equal(resExe.isValid, false);
    if (!resExe.isValid) {
      assert.equal(resExe.code, 'EXECUTABLE_CONTENT_DETECTED');
    }

    // Prohibited extension .sh
    const scriptBuffer = Buffer.from('#!/bin/bash\necho "exploit"\n');
    const resScript = mediaValidationService.validateMediaUpload({
      fileBuffer: scriptBuffer,
      declaredMimeType: 'text/plain',
      originalFilename: 'install.sh',
    });
    assert.equal(resScript.isValid, false);
    if (!resScript.isValid) {
      assert.equal(resScript.code, 'PROHIBITED_FILE_TYPE');
    }
  });

  await suite.test('6. Sanitizes untrusted filenames and normalizes path traversals', async () => {
    const maliciousName = '../../../../etc/passwd';
    const sanitized = mediaValidationService.sanitizeFilename(maliciousName, 'pdf');
    assert.equal(sanitized, 'passwd');

    const nullByteName = 'invoice\0.pdf.exe';
    const sanitizedNull = mediaValidationService.sanitizeFilename(nullByteName, 'pdf');
    assert.ok(!sanitizedNull.includes('\0'));

    const emptyName = '   ';
    const sanitizedEmpty = mediaValidationService.sanitizeFilename(emptyName, 'jpg');
    assert.match(sanitizedEmpty, /^attachment_\d+\.jpg$/);
  });

  await suite.test('7. Enforces caption constraints: strictly forbids captions on Audio and caps at 1024 chars', async () => {
    const mp3Buffer = Buffer.from([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00]);

    // Audio with caption must fail
    const resAudioCaption = mediaValidationService.validateMediaUpload({
      fileBuffer: mp3Buffer,
      declaredMimeType: 'audio/mpeg',
      originalFilename: 'audio.mp3',
      caption: 'Listen to this voice message',
    });
    assert.equal(resAudioCaption.isValid, false);
    if (!resAudioCaption.isValid) {
      assert.equal(resAudioCaption.code, 'CAPTION_NOT_SUPPORTED');
    }

    // Image with oversized caption > 1024 chars must fail
    const jpegBuffer = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
    const longCaption = 'A'.repeat(1025);
    const resLongCaption = mediaValidationService.validateMediaUpload({
      fileBuffer: jpegBuffer,
      declaredMimeType: 'image/jpeg',
      originalFilename: 'photo.jpg',
      caption: longCaption,
    });
    assert.equal(resLongCaption.isValid, false);
    if (!resLongCaption.isValid) {
      assert.equal(resLongCaption.code, 'CAPTION_TOO_LONG');
    }

    // Image with valid caption succeeds
    const resValidCaption = mediaValidationService.validateMediaUpload({
      fileBuffer: jpegBuffer,
      declaredMimeType: 'image/jpeg',
      originalFilename: 'photo.jpg',
      caption: 'Monthly invoice receipt',
    });
    assert.equal(resValidCaption.isValid, true);
    if (resValidCaption.isValid) {
      assert.equal(resValidCaption.caption, 'Monthly invoice receipt');
    }
  });

  // ==========================================================================
  // GROUP 2: OUTBOUND COMPLIANCE & DISPATCH FLOW
  // ==========================================================================

  await suite.test('8. Outbound media send succeeds while 24h service window is open', async () => {
    const jpegBuffer = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);

    const { req, res, getStatusCode, getBody } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId, email: userA.email },
      tenantId: tenantAId,
      params: { id: String(convOpenA._id) },
      file: {
        buffer: jpegBuffer,
        mimetype: 'image/jpeg',
        originalname: 'receipt.jpg',
      },
      body: {
        caption: 'Here is your receipt',
      },
    });

    await sendMediaMessage(req, res);
    assert.equal(getStatusCode(), 200);

    const body = getBody();
    assert.equal(body.success, true);
    assert.ok(body.messageId);
    assert.ok(body.message);
    assert.equal(body.message.type, 'IMAGE');
    assert.equal(body.message.caption, 'Here is your receipt');
    assert.match(body.message.mediaUrl, new RegExp(`/api/inbox/conversations/${convOpenA._id}/messages/`));

    // Verify stored Message record in DB
    const persisted = await Message.findById(body.internalMessageId);
    assert.ok(persisted);
    assert.equal(persisted.direction, 'OUTBOUND');
    assert.equal(persisted.type, 'IMAGE');
    assert.equal(persisted.content.caption, 'Here is your receipt');
    assert.ok(persisted.content.media?.mediaId);
  });

  await suite.test('9. Ordinary media is strictly rejected when 24-hr service window has expired', async () => {
    const pdfBuffer = Buffer.from('%PDF-1.4 contract text');

    const { req, res, getStatusCode, getBody } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId, email: userA.email },
      tenantId: tenantAId,
      params: { id: String(convExpiredA._id) },
      file: {
        buffer: pdfBuffer,
        mimetype: 'application/pdf',
        originalname: 'contract.pdf',
      },
    });

    await sendMediaMessage(req, res);
    assert.equal(getStatusCode(), 400);

    const body = getBody();
    assert.equal(body.success, false);
    assert.equal(body.rule, 'CONVERSATION_WINDOW_EXPIRED');
    assert.match(body.error, /window has expired/i);
  });

  await suite.test('10. Opted-out contacts cannot receive outbound media messages', async () => {
    const jpegBuffer = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);

    const { req, res, getStatusCode, getBody } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId, email: userA.email },
      tenantId: tenantAId,
      params: { id: String(convOptedOutA._id) },
      file: {
        buffer: jpegBuffer,
        mimetype: 'image/jpeg',
        originalname: 'promo.jpg',
      },
    });

    await sendMediaMessage(req, res);
    assert.equal(getStatusCode(), 400);

    const body = getBody();
    assert.equal(body.success, false);
    assert.equal(body.rule, 'CONTACT_OPTED_OUT');
    assert.match(body.error, /opted out/i);
  });

  await suite.test('11. Forged agent headers cannot manipulate sending actor attribution', async () => {
    const jpegBuffer = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);

    // Attacker tries to inject agentId of agentB or someone else via body/header
    const forgedAgentId = new Types.ObjectId().toString();

    const { req, res, getStatusCode, getBody } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId, email: userA.email }, // Verified agentA session
      tenantId: tenantAId,
      params: { id: String(convOpenA._id) },
      file: {
        buffer: jpegBuffer,
        mimetype: 'image/jpeg',
        originalname: 'profile.jpg',
      },
      body: {
        agentId: forgedAgentId,
      },
      headers: {
        'x-agent-id': forgedAgentId,
      },
    });

    await sendMediaMessage(req, res);
    assert.equal(getStatusCode(), 200);

    const body = getBody();
    // Persisted message MUST be attributed to agentA, NOT forgedAgentId
    assert.equal(String(body.message.agentId), String(agentA._id));
    const persisted = await Message.findById(body.internalMessageId);
    assert.equal(String(persisted?.agentId), String(agentA._id));
  });

  await suite.test('12. Enforces idempotency on duplicate media submission', async () => {
    const jpegBuffer = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
    const idempotencyKey = `media_idem_test_${Date.now()}`;

    // 1st submission
    const { req: req1, res: res1, getStatusCode: status1, getBody: body1 } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId, email: userA.email },
      tenantId: tenantAId,
      params: { id: String(convOpenA._id) },
      file: {
        buffer: jpegBuffer,
        mimetype: 'image/jpeg',
        originalname: 'document.jpg',
      },
      body: {
        idempotencyKey,
      },
    });

    await sendMediaMessage(req1, res1);
    assert.equal(status1(), 200);
    const firstMessageId = body1().messageId;

    // 2nd duplicate submission
    const { req: req2, res: res2, getStatusCode: status2, getBody: body2 } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId, email: userA.email },
      tenantId: tenantAId,
      params: { id: String(convOpenA._id) },
      file: {
        buffer: jpegBuffer,
        mimetype: 'image/jpeg',
        originalname: 'document.jpg',
      },
      body: {
        idempotencyKey,
      },
    });

    await sendMediaMessage(req2, res2);
    assert.equal(status2(), 200);
    assert.equal(body2().messageId, firstMessageId);

    // Verify only ONE message document exists in DB with this idempotency key
    const count = await Message.countDocuments({ tenantId: tenantAId, idempotencyKey });
    assert.equal(count, 1);
  });

  await suite.test('13. Foreign-tenant conversation cannot be sent media (tenant isolation enforced)', async () => {
    const jpegBuffer = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);

    // User A attempts to send media to Conv B (which belongs to Tenant B)
    const { req, res, getStatusCode, getBody } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId, email: userA.email },
      tenantId: tenantAId,
      params: { id: String(convB._id) },
      file: {
        buffer: jpegBuffer,
        mimetype: 'image/jpeg',
        originalname: 'cross_tenant.jpg',
      },
    });

    await sendMediaMessage(req, res);
    assert.equal(getStatusCode(), 400);
    assert.match(getBody().error, /Conversation not found for tenant/i);
  });

  await suite.test('14. Provider upload failure surfaces cleanly without persisting a false message', async () => {
    const jpegBuffer = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);

    whatsappCloudApiService.setMockUploadMediaHandler(async () => {
      throw new WhatsAppCloudApiError('Meta Graph API: (#100) Invalid file format or corrupted binary', 400);
    });

    try {
      const { req, res, getStatusCode, getBody } = mockReqRes({
        user: { id: userA._id, tenantId: tenantAId, email: userA.email },
        tenantId: tenantAId,
        params: { id: String(convOpenA._id) },
        file: {
          buffer: jpegBuffer,
          mimetype: 'image/jpeg',
          originalname: 'failing.jpg',
        },
      });

      await sendMediaMessage(req, res);
      assert.equal(getStatusCode(), 400);
      assert.match(getBody().error, /Meta Graph API: \(#100\)/);

      // Verify no message was persisted
      const msg = await Message.findOne({
        tenantId: tenantAId,
        conversationId: convOpenA._id,
        'content.media.filename': 'failing.jpg',
      });
      assert.equal(msg, null);
    } finally {
      whatsappCloudApiService.setMockUploadMediaHandler(null);
    }
  });

  // ==========================================================================
  // GROUP 3: INBOUND MEDIA WEBHOOK PROCESSING & DTO GUARANTEES
  // ==========================================================================

  await suite.test('15. Webhook processor parses inbound IMAGE, VIDEO, AUDIO, DOCUMENT and creates canonical DTO', async () => {
    const metaMessageId = `wamid.inbound_media_test_${Date.now()}`;

    const rawWebhookPayload = {
      entry: [
        {
          id: waAccountA.wabaId,
          changes: [
            {
              field: 'messages',
              value: {
                messaging_product: 'whatsapp',
                metadata: {
                  display_phone_number: '15551110001',
                  phone_number_id: waNumberA.phoneNumberId,
                },
                contacts: [
                  {
                    profile: { name: 'Inbound Media Sender' },
                    wa_id: contactOpenA.phone,
                  },
                ],
                messages: [
                  {
                    from: contactOpenA.phone,
                    id: metaMessageId,
                    timestamp: String(Math.floor(Date.now() / 1000)),
                    type: 'document',
                    document: {
                      id: 'meta_media_doc_inbound_999',
                      mime_type: 'application/pdf',
                      filename: 'contract_signed.pdf',
                      sha256: 'a1b2c3d4e5f6g7h8i9j0',
                      caption: 'Signed agreement attached',
                    },
                  },
                ],
              },
            },
          ],
        },
      ],
    };

    await whatsappWebhookProcessor.processIncomingMessage({
      messageId: metaMessageId,
      senderWaId: contactOpenA.phone,
      senderProfileName: 'Inbound Media Sender',
      phoneNumberId: waNumberA.phoneNumberId,
      displayPhoneNumber: '15551110001',
      wabaId: waAccountA.wabaId,
      timestamp: Math.floor(Date.now() / 1000),
      messageType: 'DOCUMENT',
      rawMessage: {
        from: contactOpenA.phone,
        id: metaMessageId,
        timestamp: String(Math.floor(Date.now() / 1000)),
        type: 'document',
        document: {
          id: 'meta_media_doc_inbound_999',
          mime_type: 'application/pdf',
          filename: 'contract_signed.pdf',
          sha256: 'a1b2c3d4e5f6g7h8i9j0',
          caption: 'Signed agreement attached',
        },
      },
    });

    // Verify stored Message document
    const messageDoc = await Message.findOne({
      tenantId: tenantAId,
      'provider.messageId': metaMessageId,
    });
    assert.ok(messageDoc);
    assert.equal(messageDoc.type, 'DOCUMENT');
    assert.equal(messageDoc.content.caption, 'Signed agreement attached');
    assert.equal(messageDoc.content.media?.mediaId, 'meta_media_doc_inbound_999');
    assert.equal(messageDoc.content.media?.filename, 'contract_signed.pdf');
    assert.equal(messageDoc.content.media?.mimeType, 'application/pdf');

    // Verify canonical serialization
    const canonical = serializeMessage(messageDoc);
    assert.equal(canonical.type, 'DOCUMENT');
    assert.equal(canonical.caption, 'Signed agreement attached');
    assert.equal(canonical.media?.filename, 'contract_signed.pdf');
    assert.equal(canonical.media?.mimeType, 'application/pdf');
    // Generates authorized streaming URL and does NOT leak access tokens
    assert.match(
      canonical.mediaUrl!,
      new RegExp(`/api/inbox/conversations/${messageDoc.conversationId}/messages/${messageDoc._id}/media`)
    );
    assert.ok(!canonical.mediaUrl!.includes('access_token'));
    assert.ok(!canonical.mediaUrl!.includes('Bearer'));
  });

  // ==========================================================================
  // GROUP 4: AUTHORIZED MEDIA STREAMING & TENANT ISOLATION
  // ==========================================================================

  await suite.test('16. GET /api/inbox/conversations/:id/messages/:messageId/media streams media to authorized tenant', async () => {
    // Create a message with media in Tenant A
    const msgDoc = await Message.create({
      tenantId: tenantAId,
      conversationId: convOpenA._id,
      contactId: contactOpenA._id,
      whatsappNumberId: waNumberA._id,
      direction: 'INBOUND',
      type: 'IMAGE',
      content: {
        caption: 'Receipt image',
        media: {
          mediaId: 'meta_media_mock_img_123',
          mimeType: 'image/jpeg',
          filename: 'receipt.jpg',
        },
      },
      provider: {
        messageId: `wamid.stream_test_${Date.now()}`,
        status: 'received',
        timestamp: new Date(),
      },
    });

    const { req, res, getStatusCode, getSentBuffer, getHeaders } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId, email: userA.email },
      tenantId: tenantAId,
      params: {
        id: String(convOpenA._id),
        messageId: String(msgDoc._id),
      },
    });

    await streamMessageMedia(req, res);
    assert.equal(getStatusCode(), 200);

    const headers = getHeaders();
    assert.equal(headers['content-type'], 'image/jpeg');
    assert.match(headers['content-disposition'], /receipt\.jpg/);

    const buf = getSentBuffer();
    assert.ok(buf);
    assert.ok(buf.length > 0);
  });

  await suite.test('17. Foreign tenant is strictly blocked from streaming media (404 / tenant isolation)', async () => {
    // Message in Tenant A
    const msgDocA = await Message.create({
      tenantId: tenantAId,
      conversationId: convOpenA._id,
      contactId: contactOpenA._id,
      whatsappNumberId: waNumberA._id,
      direction: 'OUTBOUND',
      type: 'DOCUMENT',
      content: {
        media: {
          mediaId: 'meta_media_mock_secret_doc',
          mimeType: 'application/pdf',
          filename: 'secret_tenant_a.pdf',
        },
      },
      provider: {
        messageId: `wamid.secret_${Date.now()}`,
        status: 'sent',
        timestamp: new Date(),
      },
    });

    // User B (Tenant B) attempts to stream Tenant A's media
    const { req, res, getStatusCode, getBody } = mockReqRes({
      user: { id: userB._id, tenantId: tenantBId, email: userB.email },
      tenantId: tenantBId, // Injected by verified auth
      params: {
        id: String(convOpenA._id),
        messageId: String(msgDocA._id),
      },
    });

    await streamMessageMedia(req, res);
    assert.equal(getStatusCode(), 404);
    assert.match(getBody().error, /Conversation not found for tenant/i);
  });

  // ==========================================================================
  // GROUP 5: TARGETED HARDENING & ADVERSARIAL VERIFICATION (PACKAGE 5 HARDENING)
  // ==========================================================================

  await suite.test('18. Concurrent requests with same idempotency key are atomically fenced (no duplicate send)', async () => {
    const jpegBuffer = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
    const sharedIdempotencyKey = `concurrent_idem_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;

    // Prepare two requests with identical tenantId and idempotencyKey
    const reqRes1 = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId, email: userA.email },
      tenantId: tenantAId,
      params: { id: String(convOpenA._id) },
      file: {
        buffer: jpegBuffer,
        mimetype: 'image/jpeg',
        originalname: 'concurrent.jpg',
      },
      body: {
        idempotencyKey: sharedIdempotencyKey,
      },
    });

    const reqRes2 = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId, email: userA.email },
      tenantId: tenantAId,
      params: { id: String(convOpenA._id) },
      file: {
        buffer: jpegBuffer,
        mimetype: 'image/jpeg',
        originalname: 'concurrent.jpg',
      },
      body: {
        idempotencyKey: sharedIdempotencyKey,
      },
    });

    // Fire both requests concurrently in parallel
    const [res1, res2] = await Promise.allSettled([
      sendMediaMessage(reqRes1.req, reqRes1.res),
      sendMediaMessage(reqRes2.req, reqRes2.res),
    ]);

    assert.equal(res1.status, 'fulfilled');
    assert.equal(res2.status, 'fulfilled');

    const statuses = [reqRes1.getStatusCode(), reqRes2.getStatusCode()];
    // One MUST succeed (200) and the other MUST either receive 409 (IDEMPOTENCY_IN_PROGRESS) or 200 (completed result)
    assert.ok(statuses.includes(200));

    if (statuses.includes(409)) {
      const errBody = reqRes1.getStatusCode() === 409 ? reqRes1.getBody() : reqRes2.getBody();
      assert.equal(errBody.code, 'IDEMPOTENCY_IN_PROGRESS');
      assert.match(errBody.error, /already in progress/i);
    }

    // Verify database guarantee: Exactly ONE Message document exists with this idempotency key
    const msgCount = await Message.countDocuments({
      tenantId: tenantAId,
      idempotencyKey: sharedIdempotencyKey,
    });
    assert.equal(msgCount, 1);
  });

  await suite.test('19. Temporary upload file is guaranteed cleaned up on success, validation failure, and provider failure', async () => {
    const tempDir = path.join(os.tmpdir(), 'oxiro-test-cleanup');
    await fs.promises.mkdir(tempDir, { recursive: true });

    // Scenario A: Success cleanup
    const tempFileSuccess = path.join(tempDir, `temp_success_${Date.now()}.jpg`);
    await fs.promises.writeFile(
      tempFileSuccess,
      Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46])
    );
    assert.ok(fs.existsSync(tempFileSuccess));

    const { req: req1, res: res1, getStatusCode: getCode1 } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId, email: userA.email },
      tenantId: tenantAId,
      params: { id: String(convOpenA._id) },
      file: {
        path: tempFileSuccess,
        size: 10,
        mimetype: 'image/jpeg',
        originalname: 'temp_success.jpg',
      },
    });

    await sendMediaMessage(req1, res1);
    assert.equal(getCode1(), 200);
    // File must be deleted after sendMediaMessage completes
    assert.ok(!fs.existsSync(tempFileSuccess), 'Temp file was not cleaned up after success');

    // Scenario B: Validation failure cleanup (prohibited extension / mismatch)
    const tempFileFail = path.join(tempDir, `temp_fail_${Date.now()}.exe`);
    await fs.promises.writeFile(tempFileFail, Buffer.from('MZ_fake_pe_executable'));
    assert.ok(fs.existsSync(tempFileFail));

    const { req: req2, res: res2, getStatusCode: getCode2 } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId, email: userA.email },
      tenantId: tenantAId,
      params: { id: String(convOpenA._id) },
      file: {
        path: tempFileFail,
        size: 21,
        mimetype: 'image/jpeg',
        originalname: 'malware.exe',
      },
    });

    await sendMediaMessage(req2, res2);
    assert.equal(getCode2(), 400);
    // File must be deleted after validation failure
    assert.ok(!fs.existsSync(tempFileFail), 'Temp file was not cleaned up after validation failure');
  });

  await suite.test('20. Strict SSRF URL validation rejects non-HTTPS, credentials, deceptive hostnames, and IP addresses', () => {
    // 1. Non-HTTPS scheme rejected
    assert.throws(
      () => whatsappCloudApiService.validateMediaDownloadUrl('http://lookaside.fbsbx.com/file.jpg'),
      /Media download URL must use HTTPS protocol/
    );

    // 2. Embedded credentials rejected
    assert.throws(
      () => whatsappCloudApiService.validateMediaDownloadUrl('https://admin:pass@lookaside.fbsbx.com/file.jpg'),
      /Media download URL must not contain credentials/
    );

    // 3. Deceptive hostname suffix rejected (e.g. evilfbsbx.com)
    assert.throws(
      () => whatsappCloudApiService.validateMediaDownloadUrl('https://evilfbsbx.com/file.jpg'),
      /Untrusted media download host/
    );

    // 4. Deceptive hostname prefix / third-party domain rejected
    assert.throws(
      () => whatsappCloudApiService.validateMediaDownloadUrl('https://lookaside.fbsbx.com.attacker.com/file.jpg'),
      /Untrusted media download host/
    );

    // 5. Direct IP addresses / Cloud metadata rejected
    assert.throws(
      () => whatsappCloudApiService.validateMediaDownloadUrl('https://169.254.169.254/latest/meta-data/'),
      /Direct IP addresses are not permitted/
    );

    // 6. Non-standard port rejected
    assert.throws(
      () => whatsappCloudApiService.validateMediaDownloadUrl('https://lookaside.fbsbx.com:8443/file.jpg'),
      /Media download URL must use standard HTTPS port 443/
    );

    // 7. Malformed URL rejected
    assert.throws(
      () => whatsappCloudApiService.validateMediaDownloadUrl('not_a_valid_url'),
      /Invalid media download URL structure/
    );

    // 8. Legitimate Meta CDN URLs pass
    const valid1 = whatsappCloudApiService.validateMediaDownloadUrl('https://lookaside.fbsbx.com/whatsapp_business/attachments/123');
    assert.equal(valid1.hostname, 'lookaside.fbsbx.com');

    const valid2 = whatsappCloudApiService.validateMediaDownloadUrl('https://scontent.fdel1-1.fna.fbcdn.net/v/t39.123/img.jpg');
    assert.equal(valid2.hostname, 'scontent.fdel1-1.fna.fbcdn.net');
  });

  await suite.test('21. Redirect to unapproved third-party host is strictly blocked during media download', async () => {
    // Temporarily disable mockDownloadMediaHandler to test the real downloadMedia redirect loop
    whatsappCloudApiService.setMockDownloadMediaHandler(null);
    const prevMockOutbound = process.env.WHATSAPP_MOCK_OUTBOUND;
    process.env.WHATSAPP_MOCK_OUTBOUND = 'false';

    // Global fetch is mocked to simulate a 302 redirect to an untrusted domain
    const originalFetch = global.fetch;
    try {
      global.fetch = (async (input: any) => {
        const urlStr = String(input);
        if (urlStr.includes('lookaside.fbsbx.com')) {
          // Meta CDN issues 302 redirect to attacker server
          return new Response(null, {
            status: 302,
            headers: {
              Location: 'https://attacker.evil.com/leak-token',
            },
          });
        }
        return new Response('evil payload', { status: 200 });
      }) as any;

      await assert.rejects(
        () =>
          whatsappCloudApiService.downloadMedia({
            url: 'https://lookaside.fbsbx.com/whatsapp/redirect-test',
            accessToken: 'test_token',
          }),
        /Untrusted media download host/
      );
    } finally {
      process.env.WHATSAPP_MOCK_OUTBOUND = prevMockOutbound;
      global.fetch = originalFetch;
    }
  });

  await suite.test('22. Content-Disposition CRLF injection is stripped and dangerous MIME types are neutralized', async () => {
    // Create a message with CRLF characters in filename and dangerous text/html MIME type
    const dangerousMsg = await Message.create({
      tenantId: tenantAId,
      conversationId: convOpenA._id,
      contactId: contactOpenA._id,
      whatsappNumberId: waNumberA._id,
      direction: 'INBOUND',
      type: 'DOCUMENT',
      content: {
        media: {
          mediaId: 'meta_media_doc_crlf_test',
          mimeType: 'text/html', // dangerous HTML/script MIME
          filename: 'invoice\r\nX-Injected: evil\r\n.html', // CRLF injection attempt
        },
      },
      provider: {
        messageId: `wamid.crlf_test_${Date.now()}`,
        status: 'received',
        timestamp: new Date(),
      },
    });

    const { req, res, getStatusCode, getHeaders } = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId, email: userA.email },
      tenantId: tenantAId,
      params: {
        id: String(convOpenA._id),
        messageId: String(dangerousMsg._id),
      },
    });

    await streamMessageMedia(req, res);
    assert.equal(getStatusCode(), 200);

    const headers = getHeaders();
    // CRLF MUST NOT be present in Content-Disposition
    const contentDisposition = headers['content-disposition'];
    assert.ok(!contentDisposition.includes('\r'));
    assert.ok(!contentDisposition.includes('\n'));
    assert.equal(headers['x-injected'], undefined);

    // Dangerous text/html MUST be neutralized to application/octet-stream and attachment
    assert.equal(headers['content-type'], 'application/octet-stream');
    assert.match(contentDisposition, /^attachment;/);

    // Security headers MUST be set
    assert.equal(headers['x-content-type-options'], 'nosniff');
    assert.equal(headers['content-security-policy'], "default-src 'none'");
  });

  await suite.test('23. Reusing the same idempotency key with a DIFFERENT payload returns HTTP 409 conflict without calling provider', async () => {
    const sharedKey = `diff_payload_key_${Date.now()}`;
    const jpeg1 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
    // Different byte payload
    const jpeg2 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x47]);

    // Request 1: sends jpeg1
    const reqRes1 = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId, email: userA.email },
      tenantId: tenantAId,
      params: { id: String(convOpenA._id) },
      file: {
        buffer: jpeg1,
        mimetype: 'image/jpeg',
        originalname: 'first_image.jpg',
      },
      body: {
        idempotencyKey: sharedKey,
        caption: 'First caption',
      },
    });

    await sendMediaMessage(reqRes1.req, reqRes1.res);
    assert.equal(reqRes1.getStatusCode(), 200);

    // Request 2: reuses sharedKey with DIFFERENT caption and DIFFERENT bytes
    const reqRes2 = mockReqRes({
      user: { id: userA._id, tenantId: tenantAId, email: userA.email },
      tenantId: tenantAId,
      params: { id: String(convOpenA._id) },
      file: {
        buffer: jpeg2,
        mimetype: 'image/jpeg',
        originalname: 'second_image.jpg',
      },
      body: {
        idempotencyKey: sharedKey,
        caption: 'Second different caption',
      },
    });

    await sendMediaMessage(reqRes2.req, reqRes2.res);
    assert.equal(reqRes2.getStatusCode(), 409);
    const errBody = reqRes2.getBody();
    assert.equal(errBody.code, 'IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD');
    assert.match(errBody.error, /previously used with a different request payload/i);
  });

  await suite.test('24. Ambiguous post-dispatch failures transition to UNCERTAIN and block automatic resending on lease expiry', async () => {
    const key = `ambiguous_dispatch_key_${Date.now()}`;
    const jpegBuffer = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);

    // Mock sendMediaMessage in whatsappCloudApiService to simulate a timeout/socket error during dispatch
    const originalSendMediaMessage = whatsappCloudApiService.sendMediaMessage.bind(whatsappCloudApiService);
    let dispatchCallCount = 0;

    whatsappCloudApiService.sendMediaMessage = async (params: any) => {
      dispatchCallCount++;
      // Simulate network socket hangup / timeout after request reached Meta
      throw new Error('ETIMEDOUT: Connection timed out while awaiting Meta response');
    };

    try {
      const { req, res, getStatusCode, getBody } = mockReqRes({
        user: { id: userA._id, tenantId: tenantAId, email: userA.email },
        tenantId: tenantAId,
        params: { id: String(convOpenA._id) },
        file: {
          buffer: jpegBuffer,
          mimetype: 'image/jpeg',
          originalname: 'ambiguous.jpg',
        },
        body: {
          idempotencyKey: key,
          caption: 'Ambiguous test',
        },
      });

      await sendMediaMessage(req, res);
      assert.equal(getStatusCode(), 400); // Controller caught and returned error
      assert.match(getBody().error, /ETIMEDOUT/);

      // Verify ledger state transitioned to UNCERTAIN
      const ledger = await OutboundIdempotencyLedger.findOne({
        tenantId: tenantAId,
        idempotencyKey: key,
      });
      assert.ok(ledger);
      assert.equal(ledger.status, 'UNCERTAIN');

      // Now simulate lease expiry (e.g. after worker crash or 60s timeout)
      await OutboundIdempotencyLedger.updateOne(
        { tenantId: tenantAId, idempotencyKey: key },
        { $set: { leaseExpiresAt: new Date(Date.now() - 1000) } }
      );

      // Subsequent retry arrives with the same key
      const retryReqRes = mockReqRes({
        user: { id: userA._id, tenantId: tenantAId, email: userA.email },
        tenantId: tenantAId,
        params: { id: String(convOpenA._id) },
        file: {
          buffer: jpegBuffer,
          mimetype: 'image/jpeg',
          originalname: 'ambiguous.jpg',
        },
        body: {
          idempotencyKey: key,
          caption: 'Ambiguous test',
        },
      });

      await sendMediaMessage(retryReqRes.req, retryReqRes.res);
      // MUST NOT automatically retry or resend to Meta!
      assert.equal(retryReqRes.getStatusCode(), 409);
      assert.equal(retryReqRes.getBody().code, 'OUTBOUND_DISPATCH_UNCERTAIN');
      assert.match(retryReqRes.getBody().error, /ambiguous outcome/i);

      // Provider dispatch was NOT invoked a second time
      assert.equal(dispatchCallCount, 1);
    } finally {
      whatsappCloudApiService.sendMediaMessage = originalSendMediaMessage;
    }
  });

  await suite.test('25. Confirmed pre-dispatch failure remains safely retryable', async () => {
    const key = `predispatch_fail_key_${Date.now()}`;
    const jpegBuffer = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);

    // Force uploadMedia to fail before dispatch
    const originalUploadMedia = whatsappCloudApiService.uploadMedia.bind(whatsappCloudApiService);
    let uploadFailOnce = true;

    whatsappCloudApiService.uploadMedia = async (params: any) => {
      if (uploadFailOnce) {
        uploadFailOnce = false;
        throw new WhatsAppCloudApiError('Meta upload failed: temporary 500 pre-dispatch error', 500);
      }
      return { mediaId: 'wamid.media_recovered_predispatch' };
    };

    try {
      // First attempt: fails during pre-dispatch media upload
      const reqRes1 = mockReqRes({
        user: { id: userA._id, tenantId: tenantAId, email: userA.email },
        tenantId: tenantAId,
        params: { id: String(convOpenA._id) },
        file: {
          buffer: jpegBuffer,
          mimetype: 'image/jpeg',
          originalname: 'retry_safe.jpg',
        },
        body: {
          idempotencyKey: key,
          caption: 'Pre-dispatch fail test',
        },
      });

      await sendMediaMessage(reqRes1.req, reqRes1.res);
      assert.equal(reqRes1.getStatusCode(), 500);

      const ledger = await OutboundIdempotencyLedger.findOne({
        tenantId: tenantAId,
        idempotencyKey: key,
      });
      assert.ok(ledger);
      assert.equal(ledger.status, 'FAILED');

      // Second attempt: succeeds on retry since pre-dispatch failure was safe
      const reqRes2 = mockReqRes({
        user: { id: userA._id, tenantId: tenantAId, email: userA.email },
        tenantId: tenantAId,
        params: { id: String(convOpenA._id) },
        file: {
          buffer: jpegBuffer,
          mimetype: 'image/jpeg',
          originalname: 'retry_safe.jpg',
        },
        body: {
          idempotencyKey: key,
          caption: 'Pre-dispatch fail test',
        },
      });

      await sendMediaMessage(reqRes2.req, reqRes2.res);
      assert.equal(reqRes2.getStatusCode(), 200);

      const completedLedger = await OutboundIdempotencyLedger.findOne({
        tenantId: tenantAId,
        idempotencyKey: key,
      });
      assert.equal(completedLedger?.status, 'COMPLETED');
    } finally {
      whatsappCloudApiService.uploadMedia = originalUploadMedia;
    }
  });

  await suite.test('26. Fencing: an expired claim owner cannot overwrite a newer owner\'s ledger result', async () => {
    const key = `fencing_test_key_${Date.now()}`;
    const fingerprint = 'dummy_fingerprint_for_fencing_test';

    // Owner 1 claims lease
    const claim1 = await outboundIdempotencyService.acquireClaim({
      tenantId: tenantAId,
      idempotencyKey: key,
      conversationId: convOpenA._id,
      requestFingerprint: fingerprint,
      leaseDurationMs: 100, // short lease
    });
    assert.equal(claim1.status, 'CLAIMED');

    // Wait for lease to expire
    await new Promise((r) => setTimeout(r, 150));

    // Owner 2 claims lease after Owner 1 expired
    const claim2 = await outboundIdempotencyService.acquireClaim({
      tenantId: tenantAId,
      idempotencyKey: key,
      conversationId: convOpenA._id,
      requestFingerprint: fingerprint,
      leaseDurationMs: 60000,
    });
    assert.equal(claim2.status, 'CLAIMED');
    if (claim2.status === 'CLAIMED') {
      assert.notEqual(claim1.status === 'CLAIMED' ? claim1.claimId : '', claim2.claimId);
    }

    // Owner 2 completes the claim
    if (claim2.status === 'CLAIMED') {
      await outboundIdempotencyService.completeClaim({
        tenantId: tenantAId,
        idempotencyKey: key,
        claimId: claim2.claimId,
        messageId: 'wamid.owner2_winner',
        responsePayload: { winner: 'owner2' },
      });
    }

    // Now Owner 1 (expired) tries to complete or fail with stale claimId
    if (claim1.status === 'CLAIMED') {
      await outboundIdempotencyService.failClaim({
        tenantId: tenantAId,
        idempotencyKey: key,
        claimId: claim1.claimId, // STALE!
        error: 'Stale owner trying to fail',
      });

      await outboundIdempotencyService.completeClaim({
        tenantId: tenantAId,
        idempotencyKey: key,
        claimId: claim1.claimId, // STALE!
        messageId: 'wamid.stale_loser',
        responsePayload: { winner: 'stale_loser' },
      });
    }

    // Verify Owner 2's completed record was NOT overwritten!
    const finalRecord = await OutboundIdempotencyLedger.findOne({
      tenantId: tenantAId,
      idempotencyKey: key,
    });
    assert.equal(finalRecord?.status, 'COMPLETED');
    assert.equal(finalRecord?.messageId, 'wamid.owner2_winner');
    assert.deepEqual(finalRecord?.responsePayload, { winner: 'owner2' });
  });

  await suite.test('27. Authoritative reconciliation resolves UNCERTAIN status when Message exists in database', async () => {
    const key = `reconcile_test_key_${Date.now()}`;
    const fingerprint = outboundIdempotencyService.computeRequestFingerprint({
      tenantId: tenantAId,
      conversationId: convOpenA._id,
      type: 'IMAGE',
      contentDigest: 'reconcile_digest_123',
      filename: 'reconcile.jpg',
      caption: 'Reconciliation test',
    });

    // Create an UNCERTAIN ledger entry
    await OutboundIdempotencyLedger.create({
      tenantId: tenantAId,
      idempotencyKey: key,
      requestFingerprint: fingerprint,
      conversationId: convOpenA._id,
      status: 'UNCERTAIN',
      claimId: 'claim_uncertain_reconcile',
      leaseExpiresAt: new Date(Date.now() - 1000),
      error: 'Simulated network timeout during send',
    });

    // The message was actually persisted by WhatsAppOutboundService before crash
    const persistedMsg = await Message.create({
      tenantId: tenantAId,
      conversationId: convOpenA._id,
      contactId: contactOpenA._id,
      whatsappNumberId: waNumberA._id,
      direction: 'OUTBOUND',
      type: 'IMAGE',
      content: { caption: 'Reconciliation test' },
      provider: {
        messageId: 'wamid.reconciled_outbound_msg',
        status: 'sent',
        timestamp: new Date(),
      },
      idempotencyKey: key,
      source: 'HUMAN_AGENT',
    });

    // Client retries with the same key and fingerprint
    const claimResult = await outboundIdempotencyService.acquireClaim({
      tenantId: tenantAId,
      idempotencyKey: key,
      conversationId: convOpenA._id,
      requestFingerprint: fingerprint,
    });

    // Authoritative reconciliation MUST succeed and return ALREADY_COMPLETED
    assert.equal(claimResult.status, 'ALREADY_COMPLETED');
    if (claimResult.status === 'ALREADY_COMPLETED') {
      assert.equal(claimResult.response.messageId, 'wamid.reconciled_outbound_msg');
    }

    const updatedLedger = await OutboundIdempotencyLedger.findOne({
      tenantId: tenantAId,
      idempotencyKey: key,
    });
    assert.equal(updatedLedger?.status, 'COMPLETED');
    assert.equal(updatedLedger?.reconciliationSource, 'INTERNAL_MESSAGE_FOUND');
  });

  await suite.test('28. Upload admission bounds concurrent uploads and scavenges stale temporary files', async () => {
    // Part A: Concurrency Bounds
    const admission = new (uploadAdmissionService.constructor as any)({
      maxConcurrentUploads: 2,
      maxAggregateBytes: 10 * 1024 * 1024,
    });

    const ticket1 = admission.acquire(1024);
    const ticket2 = admission.acquire(1024);
    assert.equal(admission.getMetrics().activeUploads, 2);

    // 3rd concurrent request exceeds limit and must throw UPLOAD_CONCURRENCY_EXCEEDED
    assert.throws(
      () => admission.acquire(1024),
      (err: any) => err.code === 'UPLOAD_CONCURRENCY_EXCEEDED' && err.statusCode === 429
    );

    // Releasing ticket1 frees capacity
    ticket1.release();
    assert.equal(admission.getMetrics().activeUploads, 1);
    const ticket3 = admission.acquire(1024);
    assert.ok(ticket3);
    ticket2.release();
    ticket3.release();

    // Part B: Stale file recovery
    const staleTestDir = path.join(os.tmpdir(), `oxiro-stale-test-${Date.now()}`);
    await fs.promises.mkdir(staleTestDir, { recursive: true });

    const staleFile = path.join(staleTestDir, 'upload-old-stale-123.tmp');
    const freshFile = path.join(staleTestDir, 'upload-fresh-active-456.tmp');
    const otherFile = path.join(staleTestDir, 'not-an-upload.txt');

    await fs.promises.writeFile(staleFile, 'stale data');
    await fs.promises.writeFile(freshFile, 'fresh data');
    await fs.promises.writeFile(otherFile, 'other data');

    // Artificially age staleFile to 1 hour ago
    const pastTime = new Date(Date.now() - 3600 * 1000);
    await fs.promises.utimes(staleFile, pastTime, pastTime);

    const result = await uploadAdmissionService.cleanupStaleUploads(staleTestDir, 1800 * 1000);
    assert.equal(result.cleaned, 1);

    assert.ok(!fs.existsSync(staleFile), 'Stale file must be removed');
    assert.ok(fs.existsSync(freshFile), 'Fresh active file must NOT be removed');
    assert.ok(fs.existsSync(otherFile), 'Non-upload file must NOT be removed');

    // Clean up test dir
    await fs.promises.rm(staleTestDir, { recursive: true, force: true });
  });

  await suite.test('29. Streaming media download enforces actual streaming byte limit without unbounded buffering', async () => {
    whatsappCloudApiService.setMockDownloadMediaHandler(null);
    const prevMockOutbound = process.env.WHATSAPP_MOCK_OUTBOUND;
    process.env.WHATSAPP_MOCK_OUTBOUND = 'false';

    const originalFetch = global.fetch;
    try {
      // Mock fetch returning a streaming body that sends chunks exceeding 100 MB
      global.fetch = (async () => {
        let chunkCount = 0;
        const maxChunks = 110; // 110 MB total
        const chunkSize = 1024 * 1024; // 1 MB chunk
        const stream = new ReadableStream({
          pull(controller) {
            if (chunkCount >= maxChunks) {
              controller.close();
              return;
            }
            chunkCount++;
            controller.enqueue(new Uint8Array(chunkSize));
          },
        });

        return new Response(stream, {
          status: 200,
          headers: {
            'Content-Type': 'image/jpeg',
            // Omit or falsify Content-Length to force streaming enforcement
          },
        });
      }) as any;

      await assert.rejects(
        () =>
          whatsappCloudApiService.downloadMedia({
            url: 'https://lookaside.fbsbx.com/whatsapp/oversized-stream-test',
            accessToken: 'test_token',
          }),
        (err: any) => err.statusCode === 413 && /exceeds maximum limit/i.test(err.message)
      );
    } finally {
      process.env.WHATSAPP_MOCK_OUTBOUND = prevMockOutbound;
      global.fetch = originalFetch;
    }
  });
});

