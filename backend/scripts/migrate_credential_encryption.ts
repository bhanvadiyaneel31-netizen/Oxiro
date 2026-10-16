/**
 * ============================================================================
 * OFFLINE CREDENTIAL ENCRYPTION MIGRATION UTILITY
 * ============================================================================
 * Discovers WhatsAppAccount records with legacy plaintext access tokens,
 * encrypts them at rest using authenticated AES-256-GCM with tenant-bound AAD,
 * and updates records idempotently.
 *
 * Usage:
 *   npx tsx scripts/migrate_credential_encryption.ts [--dry-run]
 *
 * Safety Guarantees:
 * 1. Dry-run mode by default when --dry-run flag is present.
 * 2. Never prints plaintext tokens or keys to terminal, logs, or stdout.
 * 3. Idempotent: skips records that already have "enc:v1:" prefix.
 * 4. Preserves customer connections during and after migration.
 * ============================================================================
 */

import mongoose from 'mongoose';
import dotenv from 'dotenv';
import path from 'path';

dotenv.config();

import { WhatsAppAccount } from '../src/models/WhatsAppAccount';
import { credentialEncryptionService } from '../src/services/security/credentialEncryption.service';
import { logger } from '../src/utils/logger';

async function runMigration() {
  const isDryRun = process.argv.includes('--dry-run');
  const mongoUri = process.env.MONGODB_URI;

  if (!mongoUri) {
    console.error('❌ MONGODB_URI environment variable is required to run migration.');
    process.exit(1);
  }

  console.log('======================================================================');
  console.log('🔐 OXIRO CREDENTIAL ENCRYPTION MIGRATION');
  console.log(`Mode: ${isDryRun ? '🔍 DRY RUN (no modifications)' : '⚡ LIVE MIGRATION'}`);
  console.log('======================================================================\n');

  await mongoose.connect(mongoUri);
  console.log('Connected to MongoDB.');

  try {
    const accounts = await WhatsAppAccount.find({
      accessToken: { $exists: true, $ne: null },
    }).select('+accessToken');

    let totalExamined = 0;
    let alreadyEncrypted = 0;
    let pendingMigration = 0;
    let migratedCount = 0;

    for (const acc of accounts) {
      totalExamined++;
      const rawToken = acc.accessToken;
      if (!rawToken || rawToken.trim() === '') continue;

      if (credentialEncryptionService.isEncrypted(rawToken)) {
        alreadyEncrypted++;
        continue;
      }

      pendingMigration++;
      const masked = credentialEncryptionService.maskToken(rawToken);
      console.log(`[Found Plaintext] Account ID: ${acc._id}, Tenant: ${acc.tenantId}, Token: ${masked}`);

      if (!isDryRun) {
        // Encrypt with tenant AAD
        const aadContext = acc.tenantId ? acc.tenantId.toString() : undefined;
        acc.accessToken = credentialEncryptionService.encrypt(rawToken, aadContext);
        await acc.save();
        migratedCount++;
        console.log(`  ✅ Encrypted & saved account ${acc._id}`);
      }
    }

    console.log('\n======================================================================');
    console.log('📊 MIGRATION SUMMARY');
    console.log('======================================================================');
    console.log(`Total Accounts Examined:   ${totalExamined}`);
    console.log(`Already Encrypted:         ${alreadyEncrypted}`);
    console.log(`Pending Plaintext Records: ${pendingMigration}`);
    if (!isDryRun) {
      console.log(`Successfully Migrated:     ${migratedCount}`);
    } else {
      console.log(`Dry run complete. No records modified. Run without --dry-run to apply.`);
    }
  } finally {
    await mongoose.disconnect();
    console.log('Disconnected from MongoDB.');
  }
}

if (require.main === module) {
  runMigration().catch((err) => {
    console.error('Fatal migration error:', err);
    process.exit(1);
  });
}
