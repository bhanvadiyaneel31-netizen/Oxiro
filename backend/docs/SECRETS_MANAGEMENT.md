# Oxiro Secrets & Key Management Architecture

This document specifies the provisioning, storage, and zero-downtime rotation workflows for cryptographic secrets in Oxiro.

---

## 1. Required Secrets & Entropy Guidelines

| Variable | Min Entropy | Purpose | Storage Provider |
|---|---|---|---|
| `JWT_SECRET` | 256 bits (32+ chars) | User authentication & session tokens | AWS Secrets Manager / GCP Secret Manager / Vault |
| `META_APP_SECRET` | 128+ bits | Meta webhook HMAC-SHA256 signature verification | AWS Secrets Manager / GCP Secret Manager / Vault |
| `WHATSAPP_WEBHOOK_VERIFY_TOKEN` | 128+ bits | Meta webhook verification handshake | AWS Secrets Manager / GCP Secret Manager / Vault |
| `CREDENTIAL_ENCRYPTION_KEY` | 256 bits (32 bytes hex/base64) | AES-256-GCM authenticated encryption at rest | Cloud KMS / AWS KMS / HashiCorp Vault |
| `MONGODB_URI` | — | TLS-encrypted MongoDB Atlas or replica set string | Cloud IAM / Secrets Manager |

---

## 2. Credential Encryption at Rest (AES-256-GCM)

All WhatsApp access tokens are encrypted in MongoDB with `enc:v1:<keyId>:<iv>:<tag>:<ciphertext>`:
- **Cipher**: `aes-256-gcm`
- **Nonce (IV)**: 96-bit random per encryption
- **Tag**: 128-bit authentication tag
- **AAD (Additional Authenticated Data)**: Bound to the owning `tenantId` string.

### Zero-Downtime Key Rotation Workflow
1. Generate new 32-byte key `v2`:
   ```bash
   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
   ```
2. Deploy backend with both keys configured in `CREDENTIAL_KEY_RING`:
   ```env
   CREDENTIAL_KEY_RING=kms:v2:<key_v2_hex>,kms:v1:<key_v1_hex>
   ```
   * The first key in the list (`kms:v2`) automatically becomes the **primary key** for all new encryptions.
   * Existing records encrypted with `kms:v1` continue to be seamlessly decrypted using the key ring.
3. Run background re-encryption migration:
   ```bash
   npx tsx scripts/migrate_credential_encryption.ts
   ```
4. Once all records are re-encrypted with `kms:v2`, safely decommission `kms:v1` from the key ring in the next release.
