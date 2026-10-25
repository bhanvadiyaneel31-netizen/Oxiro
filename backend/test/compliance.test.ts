import test from 'node:test';
import assert from 'node:assert';
import crypto from 'crypto';
import { verifyAndParseSignedRequest } from '../src/routes/compliance.routes';

/**
 * ============================================================================
 * META APP REVIEW COMPLIANCE & DATA DELETION TEST SUITE
 * ============================================================================
 * Verifies compliance endpoints and cryptographic signed_request handling.
 * ============================================================================
 */

test('Meta Compliance & Data Deletion Verification Suite', async (suite) => {
  const testAppSecret = 'test_meta_app_secret_for_compliance_test_32chars!';

  const createSignedRequest = (payloadObj: any, secret: string): string => {
    const payloadStr = JSON.stringify(payloadObj);
    const encodedPayload = Buffer.from(payloadStr, 'utf8').toString('base64url');
    const signature = crypto
      .createHmac('sha256', secret)
      .update(encodedPayload)
      .digest('base64url');
    return `${signature}.${encodedPayload}`;
  };

  await suite.test('1. Validates and decodes authentic Meta signed_request', () => {
    const payload = {
      user_id: 'meta_user_987654321',
      algorithm: 'HMAC-SHA256',
      issued_at: Math.floor(Date.now() / 1000),
    };

    const signedRequest = createSignedRequest(payload, testAppSecret);
    const result = verifyAndParseSignedRequest(signedRequest, testAppSecret);

    assert.strictEqual(result.valid, true);
    assert.strictEqual(result.payload?.user_id, 'meta_user_987654321');
    assert.strictEqual(result.payload?.algorithm, 'HMAC-SHA256');
  });

  await suite.test('2. CRITICAL SECURITY: Detects payload tampering and rejects invalid signature', () => {
    const originalPayload = { user_id: 'meta_user_original' };
    const tamperedPayload = { user_id: 'meta_user_attacker_forged' };

    const validSignedRequest = createSignedRequest(originalPayload, testAppSecret);
    const [originalSig] = validSignedRequest.split('.');
    const tamperedPayloadEncoded = Buffer.from(JSON.stringify(tamperedPayload), 'utf8').toString('base64url');
    const forgedSignedRequest = `${originalSig}.${tamperedPayloadEncoded}`;

    const result = verifyAndParseSignedRequest(forgedSignedRequest, testAppSecret);

    assert.strictEqual(result.valid, false);
    assert.match(result.error || '', /signature mismatch/i);
  });

  await suite.test('3. Rejects signed_request signed with incorrect secret', () => {
    const payload = { user_id: 'meta_user_123' };
    const wrongSecret = 'different_secret_key_used_by_attacker!';
    const signedRequest = createSignedRequest(payload, wrongSecret);

    const result = verifyAndParseSignedRequest(signedRequest, testAppSecret);

    assert.strictEqual(result.valid, false);
    assert.match(result.error || '', /signature mismatch/i);
  });

  await suite.test('4. Fails safely on malformed or empty inputs', () => {
    assert.strictEqual(verifyAndParseSignedRequest('', testAppSecret).valid, false);
    assert.strictEqual(verifyAndParseSignedRequest(undefined as any, testAppSecret).valid, false);
    assert.strictEqual(verifyAndParseSignedRequest('single_token_without_dot', testAppSecret).valid, false);
    assert.strictEqual(verifyAndParseSignedRequest('a.b.c', testAppSecret).valid, false);
    assert.strictEqual(verifyAndParseSignedRequest('valid.payload', '').valid, false);
  });
});
