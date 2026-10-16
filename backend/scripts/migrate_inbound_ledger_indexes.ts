/**
 * ============================================================================
 * INBOUND MESSAGE LEDGER INDEX MIGRATION UTILITY
 * ============================================================================
 * Safe, idempotent CLI migration utility for InboundMessageLedger collection indexes.
 *
 * Operational Safety Guarantees:
 * 1. Read-only by default: Running without flags or with --dry-run performs a
 *    read-only preflight audit without mutating indexes or documents.
 * 2. Explicit apply flag: Only running with --apply creates indexes.
 *    Never infers permission to mutate from environment variables alone.
 * 3. Pre-flight conflict check: Scans for duplicate records on { provider, providerMessageId }
 *    immediately before creating unique indexes. If duplicates exist, halts immediately.
 * 4. Zero document loss: Never deletes, truncates, drops unrelated indexes, or modifies data.
 * 5. Clean disconnection: MongoDB connection is always closed in a guaranteed finally block.
 *
 * Usage:
 *   Preflight (read-only): npm run migrate:ledger
 *   Preflight (read-only): npm run migrate:ledger -- --dry-run
 *   Apply (mutations):     npm run migrate:ledger -- --apply
 * ============================================================================
 */

import mongoose from 'mongoose';
import dotenv from 'dotenv';
import { InboundMessageLedger } from '../src/models/InboundMessageLedger';

dotenv.config();

export interface LedgerMigrationCliArgs {
  mode: 'dry-run' | 'apply';
  rawArgs: string[];
}

export interface ParseLedgerMigrationArgsResult {
  valid: boolean;
  args?: LedgerMigrationCliArgs;
  error?: string;
}

export interface DuplicateLedgerConflict {
  provider: string;
  providerMessageId: string;
  count: number;
  docIds: string[];
}

export interface LedgerRequiredIndexSpec {
  name: string;
  key: Record<string, 1 | -1>;
  unique?: boolean;
}

export const REQUIRED_LEDGER_INDEXES: LedgerRequiredIndexSpec[] = [
  {
    name: 'provider_1_providerMessageId_1',
    key: { provider: 1, providerMessageId: 1 },
    unique: true,
  },
  {
    name: 'tenantId_1_createdAt_-1',
    key: { tenantId: 1, createdAt: -1 },
    unique: false,
  },
  {
    name: 'status_1_leaseExpiresAt_1',
    key: { status: 1, leaseExpiresAt: 1 },
    unique: false,
  },
  {
    name: 'claimId_1',
    key: { claimId: 1 },
    unique: false,
  },
];

/**
 * Parses and strictly validates CLI arguments for inbound ledger index migration.
 */
export function parseLedgerMigrationArgs(args: string[] = []): ParseLedgerMigrationArgsResult {
  const allowedFlags = new Set(['--dry-run', '--apply']);
  const unknownArgs = args.filter((a) => !allowedFlags.has(a));

  if (unknownArgs.length > 0) {
    return {
      valid: false,
      error: `Unknown argument(s): ${unknownArgs.join(', ')}. Allowed: --dry-run, --apply`,
    };
  }

  const hasDryRun = args.includes('--dry-run');
  const hasApply = args.includes('--apply');

  if (hasDryRun && hasApply) {
    return {
      valid: false,
      error: 'Conflicting arguments: cannot specify both --dry-run and --apply simultaneously.',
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

/**
 * Scans for duplicate keys that would prevent unique index creation.
 */
export async function checkLedgerIndexConflicts(): Promise<DuplicateLedgerConflict[]> {
  const duplicates = await InboundMessageLedger.aggregate([
    {
      $group: {
        _id: { provider: '$provider', providerMessageId: '$providerMessageId' },
        count: { $sum: 1 },
        docs: { $push: '$_id' },
      },
    },
    { $match: { count: { $gt: 1 } } },
  ]).exec();

  return duplicates.map((d: any) => ({
    provider: d._id.provider,
    providerMessageId: d._id.providerMessageId,
    count: d.count,
    docIds: d.docs.map(String),
  }));
}

/**
 * Runs preflight audit on existing indexes and determines missing or incompatible indexes.
 */
export async function auditLedgerIndexes() {
  const collection = InboundMessageLedger.collection;
  const existingIndexes = await collection.indexes().catch(() => []);

  const existingMap = new Map<string, any>();
  for (const idx of existingIndexes) {
    existingMap.set(idx.name, idx);
  }

  const proposedOps: {
    spec: LedgerRequiredIndexSpec;
    action: 'CREATE' | 'ALREADY_EXISTS' | 'INCOMPATIBLE';
    reason?: string;
  }[] = [];

  for (const req of REQUIRED_LEDGER_INDEXES) {
    const existing = existingMap.get(req.name);
    if (!existing) {
      proposedOps.push({ spec: req, action: 'CREATE' });
    } else {
      const isUniqueMatch = Boolean(existing.unique) === Boolean(req.unique);
      if (isUniqueMatch) {
        proposedOps.push({ spec: req, action: 'ALREADY_EXISTS' });
      } else {
        proposedOps.push({
          spec: req,
          action: 'INCOMPATIBLE',
          reason: `Existing index "${req.name}" unique=${Boolean(existing.unique)}, required unique=${Boolean(req.unique)}`,
        });
      }
    }
  }

  return {
    existingIndexes,
    proposedOps,
  };
}

/**
 * Applies required index creations safely.
 */
export async function applyLedgerIndexMigration() {
  const collection = InboundMessageLedger.collection;
  const audit = await auditLedgerIndexes();

  const created: string[] = [];

  for (const op of audit.proposedOps) {
    if (op.action === 'CREATE') {
      await collection.createIndex(op.spec.key, {
        name: op.spec.name,
        unique: op.spec.unique || false,
        background: true,
      });
      created.push(op.spec.name);
    }
  }

  return {
    created,
    audit,
  };
}

/**
 * CLI Entrypoint
 */
export async function runLedgerIndexMigrationCli(args: string[] = process.argv.slice(2)): Promise<{
  success: boolean;
  code: number;
  message: string;
}> {
  const parseResult = parseLedgerMigrationArgs(args);
  if (!parseResult.valid || !parseResult.args) {
    console.error(`❌ [CLI Error] ${parseResult.error}`);
    return { success: false, code: 1, message: parseResult.error || 'Invalid CLI arguments' };
  }

  const { mode } = parseResult.args;
  console.log(`\n======================================================`);
  console.log(`INBOUND MESSAGE LEDGER INDEX MIGRATION`);
  console.log(`Mode: ${mode.toUpperCase()} ${mode === 'dry-run' ? '(Read-only preflight)' : '(Applying live changes)'}`);
  console.log(`======================================================\n`);

  let connectedLocally = false;
  if (mongoose.connection.readyState !== 1) {
    const mongoUri = process.env.MONGODB_URI || 'mongodb://localhost:27017/oxiro';
    console.log(`📡 Connecting to MongoDB...`);
    await mongoose.connect(mongoUri);
    connectedLocally = true;
    console.log(`✅ Connected successfully.\n`);
  }

  try {
    // Step 1: Pre-flight conflict check (duplicate detection)
    console.log(`🔍 [Pre-flight] Checking for duplicate keys on { provider, providerMessageId }...`);
    const conflicts = await checkLedgerIndexConflicts();

    if (conflicts.length > 0) {
      console.error(`\n❌ [ABORT] Duplicate keys detected in inbound_message_ledgers!`);
      console.error(`Unique index creation would fail and cause MongoDB downtime.`);
      console.error(`Found ${conflicts.length} duplicate group(s):`);
      for (const c of conflicts) {
        console.error(`  - Provider: "${c.provider}", ID: "${c.providerMessageId}", Count: ${c.count}, Docs: [${c.docIds.join(', ')}]`);
      }
      console.error(`\nSafety Policy: Migration will NOT delete, merge, or modify documents automatically.`);
      console.error(`Please manually resolve these duplicate records before running index migration.\n`);
      return {
        success: false,
        code: 1,
        message: `Found ${conflicts.length} duplicate keys. Aborted safely.`,
      };
    }
    console.log(`✅ Zero duplicate keys detected.\n`);

    // Step 2: Audit proposed index operations
    console.log(`📋 [Audit] Auditing required indexes for InboundMessageLedger...`);
    const audit = await auditLedgerIndexes();

    console.log(`Existing Indexes (${audit.existingIndexes.length}):`);
    for (const idx of audit.existingIndexes) {
      console.log(`  - ${idx.name}: ${JSON.stringify(idx.key)} (unique: ${Boolean(idx.unique)})`);
    }

    console.log(`\nProposed Operations:`);
    let hasIncompatible = false;
    for (const op of audit.proposedOps) {
      const statusIcon = op.action === 'CREATE' ? '➕ [PROPOSED CREATE]' : op.action === 'ALREADY_EXISTS' ? '✔️ [ALREADY EXISTS]' : '⚠️ [INCOMPATIBLE]';
      console.log(`  ${statusIcon} ${op.spec.name}: ${JSON.stringify(op.spec.key)} (unique: ${Boolean(op.spec.unique)})`);
      if (op.reason) {
        console.log(`     Reason: ${op.reason}`);
        hasIncompatible = true;
      }
    }

    if (hasIncompatible) {
      console.error(`\n❌ [ABORT] Incompatible index definitions detected.`);
      console.error(`An existing index has incompatible options. Manual intervention required.\n`);
      return {
        success: false,
        code: 1,
        message: 'Incompatible index definitions detected. Aborted safely.',
      };
    }

    // Step 3: Execute if --apply, or report dry-run complete
    if (mode === 'dry-run') {
      console.log(`\n======================================================`);
      console.log(`🔍 [DRY-RUN COMPLETE] Read-only preflight completed successfully.`);
      console.log(`Zero indexes or documents were created or modified.`);
      console.log(`To apply these changes, run with: npm run migrate:ledger -- --apply`);
      console.log(`======================================================\n`);
      return {
        success: true,
        code: 0,
        message: 'Dry-run preflight completed successfully. Zero changes applied.',
      };
    }

    // Mode is 'apply'
    console.log(`\n🚀 [Apply] Creating required indexes with background: true...`);
    const applyResult = await applyLedgerIndexMigration();

    console.log(`\n======================================================`);
    console.log(`✅ [APPLY COMPLETE] Index migration finished.`);
    console.log(`Indexes Created (${applyResult.created.length}):`);
    for (const name of applyResult.created) {
      console.log(`  + ${name}`);
    }
    console.log(`======================================================\n`);

    return {
      success: true,
      code: 0,
      message: `Successfully applied migration. Created ${applyResult.created.length} index(es).`,
    };
  } finally {
    if (connectedLocally) {
      await mongoose.disconnect();
      console.log(`🔌 Disconnected from MongoDB.\n`);
    }
  }
}

// Direct invocation
if (require.main === module) {
  runLedgerIndexMigrationCli()
    .then((result) => {
      process.exit(result.code);
    })
    .catch((err) => {
      console.error('Unhandled migration error:', err);
      process.exit(1);
    });
}
