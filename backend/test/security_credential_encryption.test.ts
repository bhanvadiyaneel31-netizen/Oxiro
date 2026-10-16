import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import {
  credentialEncryptionService,
  CredentialDecryptionError,
  ENCRYPTION_PREFIX,
} from '../src/services/security/credentialEncryption.service';

test('▶ Authenticated Credential Encryption at Rest (AES-256-GCM)', async (t) => {
  const key1 = crypto.randomBytes(32);
  const key2 = crypto.randomBytes(32);

  credentialEncryptionService.setKeyRing('kms:v1', {
    'kms:v1': key1,
  });

  const testToken = 'EAA_TEST_TOKEN_REDACTED';
  const tenantA = '507f1f77bcf86cd799439011';
  const tenantB = '507f1f77bcf86cd799439022';

  await t.test('1. Encrypts plaintext and returns prefixed payload with keyId', () => {
    const encrypted = credentialEncryptionService.encrypt(testToken, tenantA);
    assert.ok(encrypted.startsWith(ENCRYPTION_PREFIX), 'Must start with enc:v1:');
    assert.ok(encrypted.includes('kms:v1'), 'Must include keyId');
    assert.notEqual(encrypted, testToken, 'Ciphertext must not be plaintext');
  });

  await t.test('2. Decrypts valid ciphertext back to original token', () => {
    const encrypted = credentialEncryptionService.encrypt(testToken, tenantA);
    const decrypted = credentialEncryptionService.decrypt(encrypted, tenantA);
    assert.equal(decrypted, testToken, 'Decrypted token must match original');
  });

  await t.test('3. CRITICAL SECURITY: Detects ciphertext tampering and fails closed', () => {
    const encrypted = credentialEncryptionService.encrypt(testToken, tenantA);
    const parts = encrypted.split(':');
    // Tamper with the ciphertext component (last element)
    const ct = Buffer.from(parts[parts.length - 1], 'base64');
    ct[0] ^= 0xff; // Flip bits
    parts[parts.length - 1] = ct.toString('base64');
    const tampered = parts.join(':');

    assert.throws(
      () => credentialEncryptionService.decrypt(tampered, tenantA),
      (err: any) => err instanceof CredentialDecryptionError && err.code === 'AUTHENTICATION_FAILED',
      'Tampered ciphertext must be rejected by auth tag check'
    );
  });

  await t.test('4. CRITICAL SECURITY: Detects cross-tenant AAD mismatch (tenant isolation defense)', () => {
    const encryptedForTenantA = credentialEncryptionService.encrypt(testToken, tenantA);

    assert.throws(
      () => credentialEncryptionService.decrypt(encryptedForTenantA, tenantB),
      (err: any) => err instanceof CredentialDecryptionError && err.code === 'AUTHENTICATION_FAILED',
      'Decrypting with mismatched tenantId AAD must fail cryptographic verification'
    );
  });

  await t.test('5. Fails closed when keyId is unknown to server KeyRing', () => {
    const encrypted = credentialEncryptionService.encrypt(testToken, tenantA);
    const tamperedKeyId = encrypted.replace('kms:v1', 'kms:unknown-v99');

    assert.throws(
      () => credentialEncryptionService.decrypt(tamperedKeyId, tenantA),
      (err: any) => err instanceof CredentialDecryptionError && err.code === 'UNKNOWN_KEY_ID',
      'Unknown keyId must throw specific UNKNOWN_KEY_ID error'
    );
  });

  await t.test('6. Key Rotation: supports multi-key ring with backward decryption & new encryption', () => {
    // Encrypt with v1
    const v1Encrypted = credentialEncryptionService.encrypt(testToken, tenantA, 'kms:v1');

    // Rotate KeyRing: v2 is primary, v1 remains for decryption
    credentialEncryptionService.setKeyRing('kms:v2', {
      'kms:v2': key2,
      'kms:v1': key1,
    });

    // Decrypt old v1 token using key ring
    const decryptedV1 = credentialEncryptionService.decrypt(v1Encrypted, tenantA);
    assert.equal(decryptedV1, testToken, 'Must decrypt older v1 token using multi-key ring');

    // New encryptions automatically use new primary key v2
    const v2Encrypted = credentialEncryptionService.encrypt(testToken, tenantA);
    assert.ok(v2Encrypted.includes('kms:v2'), 'New encryption must use primary key kms:v2');
    const decryptedV2 = credentialEncryptionService.decrypt(v2Encrypted, tenantA);
    assert.equal(decryptedV2, testToken, 'Must decrypt v2 token');
  });

  await t.test('7. Transparent migration: decrypts legacy plaintext tokens without disruption', () => {
    const legacyPlaintext = 'legacy_unencrypted_token_999';
    const result = credentialEncryptionService.decrypt(legacyPlaintext, tenantA);
    assert.equal(result, legacyPlaintext, 'Must pass through legacy unencrypted token');
  });

  await t.test('8. Token Masking: redaction prevents raw tokens in logs', () => {
    const masked = credentialEncryptionService.maskToken(testToken);
    assert.ok(masked.includes('[REDACTED_LEN_'), 'Masked token must include REDACTED notice');
    assert.ok(!masked.includes(testToken), 'Masked token must never expose full value');
  });

  await t.test('9. Mongoose WhatsAppAccount Model: toJSON and toObject strip accessToken completely', async () => {
    const { WhatsAppAccount } = require('../dist/models/WhatsAppAccount');
    const account = new WhatsAppAccount({
      tenantId: tenantA,
      wabaId: 'test_waba_serialization',
      accessToken: testToken,
      status: 'ACTIVE',
    });

    const json = account.toJSON();
    const obj = account.toObject();

    assert.equal(json.accessToken, undefined, 'toJSON must delete accessToken field');
    assert.equal(obj.accessToken, undefined, 'toObject must delete accessToken field');
    assert.equal(JSON.stringify(json).includes(testToken), false, 'JSON output must never contain raw token');
  });

  await t.test('10. Mongoose WhatsAppAccount Model: getDecryptedAccessToken returns decrypted value', async () => {
    const { WhatsAppAccount } = require('../dist/models/WhatsAppAccount');
    const encrypted = credentialEncryptionService.encrypt(testToken, tenantA);
    const account = new WhatsAppAccount({
      tenantId: tenantA,
      wabaId: 'test_waba_decrypt_helper',
      accessToken: encrypted,
      status: 'ACTIVE',
    });

    const decrypted = account.getDecryptedAccessToken();
    assert.equal(decrypted, testToken, 'getDecryptedAccessToken must return valid decrypted token');
  });
});
