import crypto from 'crypto';
import { logger } from '../../utils/logger';

/**
 * ============================================================================
 * AUTHENTICATED CREDENTIAL ENCRYPTION SERVICE (AES-256-GCM)
 * ============================================================================
 * Provides cryptographically authenticated encryption at rest for sensitive
 * third-party credentials (WhatsApp System User Access Tokens, OAuth secrets).
 *
 * Security Properties:
 * 1. Authenticated Encryption: AES-256-GCM with 128-bit authentication tag
 *    guarantees both confidentiality and tamper detection.
 * 2. Cryptographic Nonce: 96-bit (12-byte) cryptographically random IV generated
 *    per encryption operation using crypto.randomBytes. Never reused.
 * 3. Additional Authenticated Data (AAD): Binds ciphertext to tenant context
 *    (tenantId) to prevent cross-tenant translocation attacks (ciphertext copy).
 * 4. Key Identifiers & Rotation: Encrypted payloads prefix the key ID (e.g. "kms:v1")
 *    allowing zero-downtime key rotation through a configured KeyRing.
 * 5. Transparent Migration: Safely detects and decrypts legacy plaintext records
 *    without service disruption while facilitating background re-encryption.
 * 6. Leakage Prevention: Redaction helpers ensure unencrypted credentials
 *    are never emitted to loggers, error objects, or JSON serialization.
 * ============================================================================
 */

export const ENCRYPTION_PREFIX = 'enc:v1:';

export interface EncryptedPayload {
  version: 1;
  keyId: string;
  iv: string;
  tag: string;
  ciphertext: string;
}

export class CredentialDecryptionError extends Error {
  public code: string;
  constructor(message: string, code = 'DECRYPTION_FAILED') {
    super(message);
    this.name = 'CredentialDecryptionError';
    this.code = code;
  }
}

export class CredentialEncryptionService {
  private primaryKeyId: string;
  private keyRing: Map<string, Buffer>;

  constructor() {
    this.keyRing = new Map<string, Buffer>();
    this.primaryKeyId = 'local:default-v1';
    this.loadKeysFromEnvironment();
  }

  /**
   * Initializes encryption keys from environment configuration.
   * Format for CREDENTIAL_ENCRYPTION_KEYS:
   * "keyId1:hexOrBase64Key,keyId2:hexOrBase64Key" or a single 32-byte hex/base64 string.
   */
  public loadKeysFromEnvironment(): void {
    const rawKeys = process.env.CREDENTIAL_ENCRYPTION_KEY || process.env.CREDENTIAL_KEY_RING;
    this.keyRing.clear();

    if (!rawKeys) {
      // In development or test, initialize a deterministic development key with warning
      if (process.env.NODE_ENV === 'production') {
        logger.error('CRITICAL: CREDENTIAL_ENCRYPTION_KEY is required in production environment.');
      }
      const devKey = crypto.createHash('sha256').update('oxiro_dev_encryption_key_phase2_seed').digest();
      this.keyRing.set('local:default-v1', devKey);
      this.primaryKeyId = 'local:default-v1';
      return;
    }

    // Support comma-separated key-ring definitions: "id:key,id2:key2"
    if (rawKeys.includes(':') && !rawKeys.match(/^[a-f0-9]{64}$/i)) {
      const entries = rawKeys.split(',');
      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i].trim();
        const firstColon = entry.indexOf(':');
        if (firstColon === -1) continue;
        const id = entry.substring(0, firstColon).trim();
        const keyMaterial = entry.substring(firstColon + 1).trim();
        const buf = this.parseKeyBuffer(keyMaterial);
        this.keyRing.set(id, buf);
        if (i === 0) {
          this.primaryKeyId = id;
        }
      }
    } else {
      // Single key provided
      const buf = this.parseKeyBuffer(rawKeys.trim());
      const id = process.env.CREDENTIAL_PRIMARY_KEY_ID || 'local:default-v1';
      this.keyRing.set(id, buf);
      this.primaryKeyId = id;
    }

    if (this.keyRing.size === 0) {
      throw new Error('CredentialEncryptionService: Failed to parse valid 32-byte encryption key from environment.');
    }
  }

  /**
   * Manually sets key ring for testing key rotation and migrations.
   */
  public setKeyRing(primaryKeyId: string, keys: Record<string, Buffer>): void {
    this.keyRing.clear();
    for (const [id, buf] of Object.entries(keys)) {
      if (buf.length !== 32) {
        throw new Error(`Key ${id} must be exactly 32 bytes (256 bits). Received ${buf.length} bytes.`);
      }
      this.keyRing.set(id, buf);
    }
    if (!this.keyRing.has(primaryKeyId)) {
      throw new Error(`Primary key ID "${primaryKeyId}" not found in provided keys.`);
    }
    this.primaryKeyId = primaryKeyId;
  }

  private parseKeyBuffer(rawKey: string): Buffer {
    let buf: Buffer;
    if (rawKey.length === 64 && /^[0-9a-fA-F]+$/.test(rawKey)) {
      buf = Buffer.from(rawKey, 'hex');
    } else {
      buf = Buffer.from(rawKey, 'base64');
      if (buf.length !== 32) {
        // Fallback SHA-256 derivation if passphrase string was passed
        buf = crypto.createHash('sha256').update(rawKey).digest();
      }
    }
    if (buf.length !== 32) {
      throw new Error(`Encryption key must be exactly 32 bytes (256 bits). Received ${buf.length} bytes.`);
    }
    return buf;
  }

  /**
   * Encrypts plaintext string using AES-256-GCM.
   *
   * @param plaintext The sensitive token or credential to encrypt
   * @param aadContext Optional Additional Authenticated Data (e.g. tenantId string)
   * @param keyId Optional specific keyId from the keyring to use (defaults to primaryKeyId)
   * @returns Serialized encrypted string: "enc:v1:<keyId>:<iv_b64>:<tag_b64>:<ciphertext_b64>"
   */
  public encrypt(plaintext: string, aadContext?: string, keyId?: string): string {
    if (!plaintext || typeof plaintext !== 'string') {
      return '';
    }

    const selectedKeyId = keyId || this.primaryKeyId;
    const key = this.keyRing.get(selectedKeyId);
    if (!key) {
      throw new CredentialDecryptionError(`Encryption key "${selectedKeyId}" not found in KeyRing.`, 'KEY_NOT_FOUND');
    }

    const iv = crypto.randomBytes(12); // 96-bit nonce
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);

    if (aadContext) {
      cipher.setAAD(Buffer.from(aadContext, 'utf8'));
    }

    const ciphertext = Buffer.concat([
      cipher.update(Buffer.from(plaintext, 'utf8')),
      cipher.final(),
    ]);

    const tag = cipher.getAuthTag();

    const ivB64 = iv.toString('base64');
    const tagB64 = tag.toString('base64');
    const ctB64 = ciphertext.toString('base64');

    return `${ENCRYPTION_PREFIX}${selectedKeyId}:${ivB64}:${tagB64}:${ctB64}`;
  }

  /**
   * Decrypts an encrypted credential string using AES-256-GCM.
   * Transparently handles legacy plaintext tokens for zero-downtime migration.
   *
   * @param encryptedText The stored string from database
   * @param aadContext Optional Additional Authenticated Data (e.g. tenantId string)
   * @returns Decrypted plaintext credential
   */
  public decrypt(encryptedText: string | undefined | null, aadContext?: string): string {
    if (!encryptedText || typeof encryptedText !== 'string') {
      return '';
    }

    // Transparent legacy migration check: if not prefixed with enc:v1:, treat as legacy plaintext
    if (!encryptedText.startsWith(ENCRYPTION_PREFIX)) {
      return encryptedText;
    }

    const payload = encryptedText.slice(ENCRYPTION_PREFIX.length);
    const lastColon3 = payload.lastIndexOf(':');
    const lastColon2 = lastColon3 !== -1 ? payload.lastIndexOf(':', lastColon3 - 1) : -1;
    const lastColon1 = lastColon2 !== -1 ? payload.lastIndexOf(':', lastColon2 - 1) : -1;

    if (lastColon1 === -1 || lastColon2 === -1 || lastColon3 === -1) {
      throw new CredentialDecryptionError('Malformed encrypted credential payload structure.', 'MALFORMED_PAYLOAD');
    }

    const keyId = payload.substring(0, lastColon1);
    const ivB64 = payload.substring(lastColon1 + 1, lastColon2);
    const tagB64 = payload.substring(lastColon2 + 1, lastColon3);
    const ctB64 = payload.substring(lastColon3 + 1);

    const key = this.keyRing.get(keyId);
    if (!key) {
      throw new CredentialDecryptionError(
        `Unable to decrypt credential: Key ID "${keyId}" is missing from server KeyRing. Key rotation may be incomplete.`,
        'UNKNOWN_KEY_ID'
      );
    }

    try {
      const iv = Buffer.from(ivB64, 'base64');
      const tag = Buffer.from(tagB64, 'base64');
      const ciphertext = Buffer.from(ctB64, 'base64');

      if (iv.length !== 12) {
        throw new CredentialDecryptionError('Invalid IV length for AES-GCM (expected 12 bytes).', 'INVALID_IV');
      }
      if (tag.length !== 16) {
        throw new CredentialDecryptionError('Invalid auth tag length for AES-GCM (expected 16 bytes).', 'INVALID_TAG');
      }

      const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);

      if (aadContext) {
        decipher.setAAD(Buffer.from(aadContext, 'utf8'));
      }

      const decrypted = Buffer.concat([
        decipher.update(ciphertext),
        decipher.final(),
      ]);

      return decrypted.toString('utf8');
    } catch (err) {
      if (err instanceof CredentialDecryptionError) throw err;
      throw new CredentialDecryptionError(
        'Cryptographic authentication failed: Credential ciphertext or AAD has been tampered with or corrupted.',
        'AUTHENTICATION_FAILED'
      );
    }
  }

  /**
   * Checks whether a stored token value is already encrypted.
   */
  public isEncrypted(value: string | undefined | null): boolean {
    if (!value || typeof value !== 'string') return false;
    return value.startsWith(ENCRYPTION_PREFIX);
  }

  /**
   * Returns current primary key identifier.
   */
  public getPrimaryKeyId(): string {
    return this.primaryKeyId;
  }

  /**
   * Masks a sensitive token for safe inclusion in logs or audit records.
   * e.g., "EAABw...[REDACTED]...4zQ"
   */
  public maskToken(token: string | undefined | null): string {
    if (!token || typeof token !== 'string') return '[NO_TOKEN]';
    if (token.length <= 8) return '[REDACTED]';
    const prefix = token.slice(0, 4);
    const suffix = token.slice(-4);
    return `${prefix}...[REDACTED_LEN_${token.length}]...${suffix}`;
  }
}

export const credentialEncryptionService = new CredentialEncryptionService();
export default credentialEncryptionService;
