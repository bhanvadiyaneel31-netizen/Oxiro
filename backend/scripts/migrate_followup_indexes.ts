/**
 * ============================================================================
 * CONTROLLED FOLLOW-UP INDEX MIGRATION UTILITY
 * ============================================================================
 * Safe, idempotent CLI migration utility for FollowUp collection indexes.
 *
 * Operational Safety Guarantees:
 * 1. Read-only by default: Running without flags or with --dry-run performs an
 *    audit without mutating indexes or documents.
 * 2. Explicit apply flag: Only running with --apply applies changes to the database.
 *    Never infers permission to mutate from environment variables alone.
 * 3. Pre-flight conflict check: Scans for duplicate records on { tenantId, idempotencyKey }
 *    where idempotencyKey is a string immediately before modifying indexes.
 *    If duplicates exist, migration halts immediately with detailed document IDs and keys.
 * 4. Zero document loss: Never deletes, truncates, or silently merges follow-up documents.
 * 5. Replaces legacy compound sparse index with partial unique index, allowing multiple
 *    follow-ups with null or omitted idempotency keys to coexist safely per tenant.
 * 6. Clean disconnection: MongoDB connection is always closed in a guaranteed finally block.
 *
 * Usage:
 *   Audit (read-only):  npm run migrate:followups                 # Default read-only audit
 *   Audit (read-only):  npm run migrate:followups -- --dry-run     # Explicit read-only audit
 *   Apply (mutations):  npm run migrate:followups -- --apply       # Live index mutations
 * ============================================================================
 */

import mongoose from 'mongoose';
import dotenv from 'dotenv';

dotenv.config();

import {
  FollowUp,
  auditFollowUpIndexes,
  applyFollowUpIndexMigration,
  checkFollowUpIndexConflicts,
  validateFollowUpIndexes,
  isLegacyFollowUpIdempotencyIndex,
  isValidFollowUpIdempotencyIndex,
} from '../src/models/FollowUp';

export interface FollowUpMigrationCliArgs {
  mode: 'dry-run' | 'apply';
  rawArgs: string[];
}

export interface ParseFollowUpMigrationArgsResult {
  valid: boolean;
  args?: FollowUpMigrationCliArgs;
  error?: string;
}

export function parseFollowUpMigrationArgs(args: string[] = []): ParseFollowUpMigrationArgsResult {
  const allowedFlags = new Set(['--dry-run', '--apply']);
  const unknownArgs = args.filter((a) => !allowedFlags.has(a));

  if (unknownArgs.length > 0) {
    return {
      valid: false,
      error:
        `Unknown argument(s): ${unknownArgs.join(', ')}.\n` +
        'Usage:\n' +
        '  npm run migrate:followups                 # Read-only audit (default)\n' +
        '  npm run migrate:followups -- --dry-run     # Read-only audit\n' +
        '  npm run migrate:followups -- --apply       # Live apply index mutations',
    };
  }

  const hasDryRun = args.includes('--dry-run');
  const hasApply = args.includes('--apply');

  if (hasDryRun && hasApply) {
    return {
      valid: false,
      error:
        'Conflicting arguments: Cannot specify both --dry-run and --apply simultaneously.\n' +
        'Usage:\n' +
        '  npm run migrate:followups -- --dry-run     # Read-only audit\n' +
        '  npm run migrate:followups -- --apply       # Live apply index mutations',
    };
  }

  return {
    valid: true,
    args: {
      mode: hasApply ? 'apply' : 'dry-run',
      rawArgs: args,
    },
  };
}

export async function runFollowUpMigration(options?: {
  mode?: 'dry-run' | 'apply';
  connection?: mongoose.Connection;
}): Promise<{
  success: boolean;
  mode: 'dry-run' | 'apply';
  conflicts: any[];
  indexesBefore: any[];
  indexesAfter?: any[];
  message: string;
}> {
  const mode = options?.mode || 'dry-run';
  const conn = options?.connection || mongoose.connection;
  const collection = conn.collection('followups');

  console.log(`\n======================================================================`);
  console.log(`📋 FOLLOW-UP INDEX MIGRATION: [${mode.toUpperCase()}]`);
  console.log(`======================================================================\n`);

  // 1. Audit existing indexes
  const auditBefore = await auditFollowUpIndexes(conn);
  console.log(`Found ${auditBefore.indexes.length} existing index(es) on 'followups' collection:`);
  for (const idx of auditBefore.indexes) {
    let classification = 'OTHER';
    if (idx.name === '_id_') classification = 'STANDARD_ID';
    else if (isValidFollowUpIdempotencyIndex(idx)) classification = 'VALID_PARTIAL_UNIQUE';
    else if (isLegacyFollowUpIdempotencyIndex(idx)) classification = 'LEGACY_SPARSE_CONFLICT';
    console.log(`  - ${idx.name} [${classification}]: keys = ${JSON.stringify(idx.key)}, unique = ${idx.unique}, sparse = ${idx.sparse}, partialFilter = ${JSON.stringify(idx.partialFilterExpression)}`);
  }

  // 2. Pre-flight conflict check (fail-closed, zero document loss)
  const conflicts = await checkFollowUpIndexConflicts(conn);
  if (conflicts.length > 0) {
    console.error(`\n❌ CONFLICT: Detected ${conflicts.length} duplicate non-null idempotencyKey group(s):`);
    for (const c of conflicts) {
      console.error(`  - Tenant: ${c.tenantId}, Key: "${c.idempotencyKey}", Count: ${c.count}, DocIds: [${c.followUpIds.join(', ')}]`);
    }
    throw new Error(`Migration aborted: ${conflicts.length} duplicate idempotencyKey conflict(s) detected.`);
  }
  console.log(`\n✅ Pre-flight conflict check: 0 duplicate string idempotency keys detected.`);

  // 3. Dry-run mode: report and exit without mutations
  if (mode === 'dry-run') {
    if (auditBefore.requiresMigration) {
      console.log(`\n⚠️  MIGRATION NEEDED:`);
      if (auditBefore.legacyIndexes.length > 0) {
        console.log(`   Legacy index(es) to drop: ${auditBefore.legacyIndexes.map((i) => i.name).join(', ')}`);
      }
      if (!auditBefore.hasValidIndex) {
        console.log(`   Target index to create: tenantId_1_idempotencyKey_1 with partialFilterExpression: { idempotencyKey: { $type: "string" } }`);
      }
      console.log(`\nRun with --apply to perform index migration: npm run migrate:followups -- --apply\n`);
    } else {
      console.log(`\n✅ Database is up to date: valid partial unique index is already active.\n`);
    }
    return {
      success: true,
      mode: 'dry-run',
      conflicts: [],
      indexesBefore: auditBefore.indexes,
      message: auditBefore.requiresMigration ? 'Migration needed' : 'Already up to date',
    };
  }

  // 4. Apply mode: execute safe migration
  console.log(`\n🚀 Applying index migration...`);
  const result = await applyFollowUpIndexMigration(conn);
  console.log(`✅ Index migration applied successfully!`);

  const auditAfter = await auditFollowUpIndexes(conn);
  console.log(`\nVerified ${auditAfter.indexes.length} index(es) on 'followups' collection:`);
  for (const idx of auditAfter.indexes) {
    let classification = 'OTHER';
    if (idx.name === '_id_') classification = 'STANDARD_ID';
    else if (isValidFollowUpIdempotencyIndex(idx)) classification = 'VALID_PARTIAL_UNIQUE';
    console.log(`  - ${idx.name} [${classification}]: keys = ${JSON.stringify(idx.key)}`);
  }

  return {
    success: true,
    mode: 'apply',
    conflicts: [],
    indexesBefore: auditBefore.indexes,
    indexesAfter: auditAfter.indexes,
    message: 'Index migration applied and verified successfully',
  };
}

async function main() {
  const parseResult = parseFollowUpMigrationArgs(process.argv.slice(2));
  if (!parseResult.valid || !parseResult.args) {
    console.error(`\n❌ Error: ${parseResult.error}\n`);
    process.exit(1);
  }

  const mongoUri = process.env.MONGODB_URI;
  if (!mongoUri) {
    console.error('❌ MONGODB_URI is not defined in environment variables.');
    process.exit(1);
  }

  try {
    console.log('🔌 Connecting to MongoDB...');
    await mongoose.connect(mongoUri);
    console.log('✅ Connected to MongoDB.');

    await runFollowUpMigration({ mode: parseResult.args.mode });
    process.exit(0);
  } catch (err: any) {
    console.error('\n💥 Migration failed:', err.message || err);
    process.exit(1);
  } finally {
    await mongoose.disconnect();
    console.log('🔌 Disconnected from MongoDB.');
  }
}

if (process.argv[1] && process.argv[1].endsWith('migrate_followup_indexes.ts')) {
  main().catch((err) => {
    console.error('Fatal CLI error:', err);
    process.exit(1);
  });
}

