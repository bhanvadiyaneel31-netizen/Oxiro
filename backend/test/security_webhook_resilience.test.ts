import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose, { Types } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { whatsappWebhookProcessor } from '../src/services/webhook/whatsappWebhookProcessor';
import { WebhookEvent, Message, Contact, Conversation, WhatsAppNumber, WhatsAppAccount } from '../src/models';

test('▶ Webhook Resilience, Retries, and Idempotency', async (t) => {
  let mongod: MongoMemoryServer | null = null;

  t.before(async () => {
    if (mongoose.connection.readyState === 0) {
      mongod = await MongoMemoryServer.create();
      await mongoose.connect(mongod.getUri());
    }
  });

  t.after(async () => {
    if (mongod) {
      await mongoose.disconnect();
      await mongod.stop();
    }
  });

  const tenantId = new Types.ObjectId();
  const phone = '919876500111';
  const phoneNumberId = '109988776655443';
  const messageId = `wamid.resilience.test.${Date.now()}`;

  await t.test('1. Deduplication: WebhookEvent marked processed=true is recognized and skipped', async () => {
    // Seed an existing processed event
    await WebhookEvent.create({
      provider: 'WHATSAPP',
      providerEventId: `${messageId}_processed`,
      eventType: 'text',
      payload: { text: { body: 'hello' } },
      processed: true,
      processedAt: new Date(),
    });

    let messageProcessed = false;
    // Process webhook with duplicate messageId
    await whatsappWebhookProcessor.processIncomingMessage({
      phoneNumberId,
      displayPhoneNumber: '15551234567',
      senderWaId: phone,
      senderProfileName: 'Test Resilience User',
      messageId: `${messageId}_processed`,
      timestamp: String(Math.floor(Date.now() / 1000)),
      messageType: 'text',
      textBody: 'hello',
      rawMessage: { text: { body: 'hello' } },
    });

    // Verify no Message was inserted
    const msg = await Message.findOne({ 'provider.messageId': `${messageId}_processed` });
    assert.equal(msg, null, 'Processed WebhookEvent must skip duplicate message creation');
  });

  await t.test('2. Retry resilience: WebhookEvent marked processed=false allows retry processing', async () => {
    const retryMsgId = `${messageId}_failed_retry`;

    // Seed failed WebhookEvent
    const failedEvent = await WebhookEvent.create({
      provider: 'WHATSAPP',
      providerEventId: retryMsgId,
      eventType: 'text',
      payload: { text: { body: 'retry me' } },
      processed: false,
      error: 'Simulated prior connection error',
    });

    // Check that event exists and is not processed
    assert.equal(failedEvent.processed, false);

    // Ensure mock tenant setup exists for resolution
    const account = await WhatsAppAccount.create({
      tenantId,
      wabaId: `waba_${retryMsgId}`,
      status: 'ACTIVE',
    });
    const number = await WhatsAppNumber.create({
      tenantId,
      whatsappAccountId: account._id,
      phoneNumberId,
      displayPhoneNumber: '+15551234567',
      verifiedName: 'Test Resilience',
      qualityRating: 'GREEN',
      status: 'ACTIVE',
    });

    // Attempt processing retry
    await whatsappWebhookProcessor.processIncomingMessage({
      phoneNumberId,
      displayPhoneNumber: '15551234567',
      senderWaId: phone,
      senderProfileName: 'Test Resilience User',
      messageId: retryMsgId,
      timestamp: String(Math.floor(Date.now() / 1000)),
      messageType: 'text',
      textBody: 'retry me',
      rawMessage: { text: { body: 'retry me' } },
    });

    // Verify event is now processed
    const updatedEvent = await WebhookEvent.findById(failedEvent._id);
    assert.equal(updatedEvent?.processed, true, 'Retry must mark WebhookEvent as processed: true');

    // Verify Message was saved
    const createdMsg = await Message.findOne({ 'provider.messageId': retryMsgId });
    assert.ok(createdMsg, 'Retry must store the Message successfully');

    // Cleanup
    await Message.deleteMany({ 'provider.messageId': retryMsgId });
    await WebhookEvent.deleteMany({ providerEventId: retryMsgId });
    await WhatsAppNumber.findByIdAndDelete(number._id);
    await WhatsAppAccount.findByIdAndDelete(account._id);
  });
});
