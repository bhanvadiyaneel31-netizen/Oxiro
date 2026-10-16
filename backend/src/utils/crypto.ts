import crypto from 'crypto';

/**
 * ============================================================================
 * CRYPTOGRAPHIC SECURITY MODULE FOR MULTI-TENANT SAAS
 * ============================================================================
 * Provides cryptographically secure password hashing, timing-safe JWT tokens,
 * API key generation, and Meta webhook HMAC-SHA256 signature verification.
 * Built using Node.js built-in 'crypto' to prevent native dependency issues.
 * ============================================================================
 */

const SCRYPT_KEYLEN = 64;
const SALT_BYTES = 16;

/**
 * Securely hashes a plain-text password using scrypt with a cryptographically
 * random salt. Output format: `<salt_hex>:<derived_key_hex>`
 */
export async function hashPassword(password: string): Promise<string> {
  if (!password || typeof password !== 'string') {
    throw new Error('Password must be a non-empty string');
  }

  return new Promise((resolve, reject) => {
    const salt = crypto.randomBytes(SALT_BYTES).toString('hex');
    crypto.scrypt(password, salt, SCRYPT_KEYLEN, (err, derivedKey) => {
      if (err) return reject(err);
      resolve(`${salt}:${derivedKey.toString('hex')}`);
    });
  });
}

/**
 * Verifies a plain-text password against a stored scrypt hash using
 * timingSafeEqual to guard against timing attacks.
 */
export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  if (!password || !storedHash || typeof storedHash !== 'string') {
    return false;
  }

  const parts = storedHash.split(':');
  if (parts.length !== 2) {
    return false;
  }

  const [salt, expectedKeyHex] = parts;
  if (!salt || !expectedKeyHex) {
    return false;
  }

  return new Promise((resolve) => {
    crypto.scrypt(password, salt, SCRYPT_KEYLEN, (err, derivedKey) => {
      if (err) return resolve(false);

      const expectedBuffer = Buffer.from(expectedKeyHex, 'hex');
      if (derivedKey.length !== expectedBuffer.length) {
        return resolve(false);
      }

      const isValid = crypto.timingSafeEqual(derivedKey, expectedBuffer);
      resolve(isValid);
    });
  });
}

/**
 * Base64url encoding and decoding helpers
 */
function base64UrlEncode(input: string | Buffer): string {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input, 'utf8');
  return buf.toString('base64url');
}

function base64UrlDecode(input: string): string {
  return Buffer.from(input, 'base64url').toString('utf8');
}

export interface JwtPayload {
  userId: string;
  tenantId: string;
  role: 'ADMIN' | 'AGENT';
  email?: string;
  iat?: number;
  exp?: number;
  [key: string]: any;
}

/**
 * Generates an HMAC-SHA256 signed JSON Web Token (HS256)
 */
export function createJwt(payload: JwtPayload, secret: string, expiresInSeconds: number = 86400): string {
  if (!secret || secret.trim() === '') {
    throw new Error('JWT secret is required and cannot be empty');
  }

  const now = Math.floor(Date.now() / 1000);
  const fullPayload: JwtPayload = {
    ...payload,
    iat: now,
    exp: now + expiresInSeconds,
  };

  const header = { alg: 'HS256', typ: 'JWT' };
  const encodedHeader = base64UrlEncode(JSON.stringify(header));
  const encodedPayload = base64UrlEncode(JSON.stringify(fullPayload));

  const signingInput = `${encodedHeader}.${encodedPayload}`;
  const signature = crypto
    .createHmac('sha256', secret)
    .update(signingInput)
    .digest('base64url');

  return `${signingInput}.${signature}`;
}

/**
 * Verifies an HMAC-SHA256 signed JWT.
 * Validates format, signature using timingSafeEqual, and expiration timestamp.
 */
export function verifyJwt<T extends JwtPayload = JwtPayload>(token: string, secret: string): T {
  if (!token || typeof token !== 'string') {
    throw new Error('Invalid token format');
  }
  if (!secret || secret.trim() === '') {
    throw new Error('JWT secret is required for verification');
  }

  const parts = token.split('.');
  if (parts.length !== 3) {
    throw new Error('Invalid JWT segment structure');
  }

  const [encodedHeader, encodedPayload, receivedSignature] = parts;
  const signingInput = `${encodedHeader}.${encodedPayload}`;

  const expectedSignature = crypto
    .createHmac('sha256', secret)
    .update(signingInput)
    .digest('base64url');

  const receivedSigBuf = Buffer.from(receivedSignature, 'utf8');
  const expectedSigBuf = Buffer.from(expectedSignature, 'utf8');

  if (receivedSigBuf.length !== expectedSigBuf.length || !crypto.timingSafeEqual(receivedSigBuf, expectedSigBuf)) {
    throw new Error('Invalid token signature');
  }

  let payload: T;
  try {
    payload = JSON.parse(base64UrlDecode(encodedPayload));
  } catch {
    throw new Error('Invalid token payload encoding');
  }

  const now = Math.floor(Date.now() / 1000);
  if (payload.exp && payload.exp < now) {
    throw new Error('Token has expired');
  }

  return payload;
}

/**
 * Generates an API key with SHA-256 hash for secure storage.
 * The raw key is returned only once to present to the user.
 */
export function generateApiKey(prefix: string = 'ox_live_'): {
  rawKey: string;
  keyHash: string;
  preview: string;
} {
  const entropy = crypto.randomBytes(32).toString('hex');
  const rawKey = `${prefix}${entropy}`;
  const keyHash = hashSha256(rawKey);
  const preview = `${rawKey.substring(0, 12)}...`;

  return { rawKey, keyHash, preview };
}

/**
 * Hashes a string using SHA-256 (used for API Key lookups)
 */
export function hashSha256(data: string): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

export interface SignatureValidationResult {
  valid: boolean;
  reason?: 'APP_SECRET_MISSING' | 'SIGNATURE_HEADER_MISSING' | 'MALFORMED_HEADER' | 'SIGNATURE_MISMATCH' | 'RAW_BODY_MISSING';
}

/**
 * Validates Meta WhatsApp Webhook X-Hub-Signature-256.
 * Meta computes HMAC-SHA256 of the raw payload using the Meta App Secret.
 * Uses timingSafeEqual to protect against side-channel timing attacks.
 */
export function verifyMetaWebhookSignature(
  rawBody: Buffer | string | undefined,
  signatureHeader: string | undefined,
  appSecret: string | undefined
): SignatureValidationResult {
  if (!appSecret || appSecret.trim() === '') {
    return { valid: false, reason: 'APP_SECRET_MISSING' };
  }

  if (!signatureHeader || typeof signatureHeader !== 'string') {
    return { valid: false, reason: 'SIGNATURE_HEADER_MISSING' };
  }

  if (!signatureHeader.startsWith('sha256=')) {
    return { valid: false, reason: 'MALFORMED_HEADER' };
  }

  if (rawBody === undefined || rawBody === null) {
    return { valid: false, reason: 'RAW_BODY_MISSING' };
  }

  const receivedHash = signatureHeader.slice('sha256='.length).trim();
  const rawBuffer = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody, 'utf8');

  const expectedHash = crypto
    .createHmac('sha256', appSecret)
    .update(rawBuffer)
    .digest('hex');

  const receivedBuffer = Buffer.from(receivedHash, 'utf8');
  const expectedBuffer = Buffer.from(expectedHash, 'utf8');

  if (receivedBuffer.length !== expectedBuffer.length) {
    return { valid: false, reason: 'SIGNATURE_MISMATCH' };
  }

  const isValid = crypto.timingSafeEqual(receivedBuffer, expectedBuffer);
  return {
    valid: isValid,
    reason: isValid ? undefined : 'SIGNATURE_MISMATCH',
  };
}
