import test from 'node:test';
import assert from 'node:assert';
import crypto from 'crypto';
import { verifyMetaWebhookSignature } from '../src/utils/crypto';
import { verifyWebhookSignature } from '../src/middleware/webhookSignature.middleware';

/**
 * ============================================================================
 * SECURITY TEST SUITE: META WEBHOOK HMAC-SHA256 SIGNATURE VERIFICATION
 * ============================================================================
 */

test('Meta Webhook HMAC-SHA256 Cryptographic Verification Utility', async (t) => {
  const secret = 'meta_test_app_secret_998877665544332211';
  const payloadString = JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [{ id: '123456789', changes: [{ field: 'messages', value: { messaging_product: 'whatsapp' } }] }],
  });
  const rawBody = Buffer.from(payloadString, 'utf8');

  // Compute authentic HMAC-SHA256 signature
  const validHash = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  const validHeader = `sha256=${validHash}`;

  await t.test('accepts valid HMAC-SHA256 signature', () => {
    const result = verifyMetaWebhookSignature(rawBody, validHeader, secret);
    assert.strictEqual(result.valid, true);
    assert.strictEqual(result.reason, undefined);
  });

  await t.test('rejects when signature header is missing', () => {
    const result = verifyMetaWebhookSignature(rawBody, undefined, secret);
    assert.strictEqual(result.valid, false);
    assert.strictEqual(result.reason, 'SIGNATURE_HEADER_MISSING');
  });

  await t.test('rejects malformed signature header missing "sha256=" prefix', () => {
    const result = verifyMetaWebhookSignature(rawBody, validHash, secret);
    assert.strictEqual(result.valid, false);
    assert.strictEqual(result.reason, 'MALFORMED_HEADER');
  });

  await t.test('rejects invalid signature calculated with wrong secret', () => {
    const wrongSecretHash = crypto.createHmac('sha256', 'wrong_secret').update(rawBody).digest('hex');
    const result = verifyMetaWebhookSignature(rawBody, `sha256=${wrongSecretHash}`, secret);
    assert.strictEqual(result.valid, false);
    assert.strictEqual(result.reason, 'SIGNATURE_MISMATCH');
  });

  await t.test('CRITICAL SECURITY: rejects payload tampering when payload is altered after signing', () => {
    // Generate signature for original payload
    const signatureForOriginal = `sha256=${validHash}`;

    // Attacker tampers with the payload (e.g. injects malicious message or status)
    const tamperedPayload = Buffer.from(
      JSON.stringify({
        object: 'whatsapp_business_account',
        entry: [{ id: '123456789', changes: [{ field: 'messages', value: { text: 'TAMPERED INJECTION' } }] }],
      }),
      'utf8'
    );

    const result = verifyMetaWebhookSignature(tamperedPayload, signatureForOriginal, secret);
    assert.strictEqual(result.valid, false, 'Tampered payload must be rejected');
    assert.strictEqual(result.reason, 'SIGNATURE_MISMATCH');
  });

  await t.test('fails closed when META_APP_SECRET is missing or empty', () => {
    const result = verifyMetaWebhookSignature(rawBody, validHeader, '');
    assert.strictEqual(result.valid, false);
    assert.strictEqual(result.reason, 'APP_SECRET_MISSING');
  });
});

test('Webhook Signature Verification Middleware (Express Request Pipeline)', async (t) => {
  const secret = 'configured_meta_app_secret_123';
  const originalSecret = process.env.META_APP_SECRET;

  t.beforeEach(() => {
    process.env.META_APP_SECRET = secret;
  });

  t.afterEach(() => {
    process.env.META_APP_SECRET = originalSecret;
  });

  const payload = { object: 'whatsapp_business_account', entry: [] };
  const rawBody = Buffer.from(JSON.stringify(payload), 'utf8');
  const validHash = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');

  await t.test('allows GET requests through untouched (Meta verification challenge)', () => {
    let nextCalled = false;
    const req: any = { method: 'GET', headers: {} };
    const res: any = {};

    verifyWebhookSignature(req, res, () => { nextCalled = true; });

    assert.strictEqual(nextCalled, true, 'GET requests must pass to verification challenge handler');
  });

  await t.test('allows POST request with valid signature and passes to webhook handler', () => {
    let nextCalled = false;
    const req: any = {
      method: 'POST',
      headers: { 'x-hub-signature-256': `sha256=${validHash}` },
      rawBody,
      body: payload,
    };
    const res: any = {};

    verifyWebhookSignature(req, res, () => { nextCalled = true; });

    assert.strictEqual(nextCalled, true);
  });

  await t.test('rejects POST request with missing signature header (401)', () => {
    let nextCalled = false;
    let statusCode = 0;
    let jsonBody: any = null;

    const req: any = {
      method: 'POST',
      headers: {},
      rawBody,
      body: payload,
    };
    const res: any = {
      status(code: number) { statusCode = code; return this; },
      json(body: any) { jsonBody = body; return this; },
    };

    verifyWebhookSignature(req, res, () => { nextCalled = true; });

    assert.strictEqual(nextCalled, false);
    assert.strictEqual(statusCode, 401);
    assert.strictEqual(jsonBody.error.includes('Missing X-Hub-Signature-256 header'), true);
  });

  await t.test('rejects POST request with malformed signature header (401)', () => {
    let nextCalled = false;
    let statusCode = 0;
    let jsonBody: any = null;

    const req: any = {
      method: 'POST',
      headers: { 'x-hub-signature-256': validHash }, // Missing sha256= prefix
      rawBody,
      body: payload,
    };
    const res: any = {
      status(code: number) { statusCode = code; return this; },
      json(body: any) { jsonBody = body; return this; },
    };

    verifyWebhookSignature(req, res, () => { nextCalled = true; });

    assert.strictEqual(nextCalled, false);
    assert.strictEqual(statusCode, 401);
    assert.strictEqual(jsonBody.error.includes('Malformed X-Hub-Signature-256 header'), true);
  });

  await t.test('rejects POST request with forged/invalid signature (401)', () => {
    let nextCalled = false;
    let statusCode = 0;
    let jsonBody: any = null;

    const req: any = {
      method: 'POST',
      headers: { 'x-hub-signature-256': 'sha256=0000000000000000000000000000000000000000000000000000000000000000' },
      rawBody,
      body: payload,
    };
    const res: any = {
      status(code: number) { statusCode = code; return this; },
      json(body: any) { jsonBody = body; return this; },
    };

    verifyWebhookSignature(req, res, () => { nextCalled = true; });

    assert.strictEqual(nextCalled, false);
    assert.strictEqual(statusCode, 401);
    assert.strictEqual(jsonBody.error.includes('Invalid webhook signature'), true);
  });

  await t.test('CRITICAL SECURITY: fails closed with 500 when META_APP_SECRET is unconfigured', () => {
    delete process.env.META_APP_SECRET;

    let nextCalled = false;
    let statusCode = 0;
    let jsonBody: any = null;

    const req: any = {
      method: 'POST',
      headers: { 'x-hub-signature-256': `sha256=${validHash}` },
      rawBody,
      body: payload,
    };
    const res: any = {
      status(code: number) { statusCode = code; return this; },
      json(body: any) { jsonBody = body; return this; },
    };

    verifyWebhookSignature(req, res, () => { nextCalled = true; });

    assert.strictEqual(nextCalled, false, 'Must never allow request when META_APP_SECRET is not configured');
    assert.strictEqual(statusCode, 500);
    assert.strictEqual(jsonBody.error.includes('META_APP_SECRET is not configured'), true);
  });
});
