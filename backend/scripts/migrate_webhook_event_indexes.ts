/**
 * ============================================================================
 * WEBHOOK EVENT INDEX MIGRATION UTILITY
 * ============================================================================
 * Safe, idempotent CLI migration utility for WebhookEvent collection indexes.
 *
 * Operational Safety Guarantees:
 * 1. Read-only by default: Running without flags or with --dry-run performs a
 *    read-only preflight audit without mutating indexes.
 * 2. Explicit apply flag: Only running with --apply creates indexes.
 * 3. Non-destructive: Never drops, truncates, or modifies collection data.
 * 4. Clean disconnection: MongoDB connection is always closed in a guaranteed finally block.
 *
 * Usage:
 *   Preflight (read-only): npm run migrate:webhook-events
 *   Preflight (read-only): npm run migrate:webhook-events -- --dry-run
 *   Apply (mutations):     npm run migrate:webhook-events -- --apply
 * ============================================================================
 */

import mongoose from 'mongoose';
import dotenv from 'dotenv';
import { WebhookEvent } from '../src/models/WebhookEvent';

dotenv.config();

export interface WebhookEventMigrationCliArgs {
  mode: 'dry-run' | 'apply';
  rawArgs: string[];
}

export interface ParseWebhookEventMigrationArgsResult {
  valid: boolean;
  args?: WebhookEventMigrationCliArgs;
  error?: string;
}

export interface WebhookEventRequiredIndexSpec {
  name: string;
  key: Record<string, 1 | -1>;
  unique?: boolean;
}

export const REQUIRED_WEBHOOK_EVENT_INDEXES: WebhookEventRequiredIndexSpec[] = [
  {
    name: 'provider_1_providerEventId_1',
    key: { provider: 1, providerEventId: 1 },
    unique: true,
  },
  {
    name: 'provider_1_providerEventId_1_status_1_leaseExpiresAt_1',
    key: { provider: 1, providerEventId: 1, status: 1, leaseExpiresAt: 1 },
    unique: false,
  },
  {
    name: 'attempts_1',
    key: { attempts: 1 },
    unique: false,
  },
];

/**
 * Parses and strictly validates CLI arguments for webhook event index migration.
 */
export function parseWebhookEventMigrationArgs(args: string[] = []): ParseWebhookEventMigrationArgsResult {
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
 * Preflight verification of existing indexes vs required indexes.
 */
export async function auditWebhookEventIndexes(): Promise<{
  existingIndexes: string[];
  missingIndexes: WebhookEventRequiredIndexSpec[];
}> {
  const collection = WebhookEvent.collection;
  const existing = await collection.indexes();
  const existingNames = existing.map((idx) => idx.name || '');

  const missingIndexes = REQUIRED_WEBHOOK_EVENT_INDEXES.filter((req) => {
    return !existingNames.includes(req.name);
  });

  return {
    existingIndexes: existingNames,
    missingIndexes,
  };
}

/**
 * Applies missing indexes to the WebhookEvent collection idempotently.
 */
export async function applyWebhookEventIndexes(): Promise<{
  created: string[];
  alreadyExisted: string[];
}> {
  const audit = await auditWebhookEventIndexes();
  const collection = WebhookEvent.collection;
  const created: string[] = [];
  const alreadyExisted: string[] = [];

  for (const spec of REQUIRED_WEBHOOK_EVENT_INDEXES) {
    if (audit.existingIndexes.includes(spec.name)) {
      alreadyExisted.push(spec.name);
      continue;
    }

    await collection.createIndex(spec.key as any, {
      name: spec.name,
      unique: spec.unique || false,
      background: true,
    });
    created.push(spec.name);
  }

  return { created, alreadyExisted };
}

/**
 * CLI execution entrypoint
 */
export async function runWebhookEventIndexMigration(argv: string[] = process.argv.slice(2)): Promise<number> {
  const parsed = parseWebhookEventMigrationArgs(argv);
  if (!parsed.valid || !parsed.args) {
    console.error(`❌ [Migration Error] ${parsed.error}`);
    return 1;
  }

  const { mode } = parsed.args;
  console.log(`\n======================================================`);
  console.log(`🔍 WebhookEvent Index Migration Utility`);
  console.log(`📋 Execution Mode: ${mode.toUpperCase()} ${mode === 'dry-run' ? '(Read-Only Preflight)' : '(Active Mutation)'}`);
  console.log(`======================================================\n`);

  const mongoUri = process.env.MONGODB_URI;
  if (!mongoUri) {
    console.error('❌ MONGODB_URI environment variable is not defined.');
    return 1;
  }

  try {
    await mongoose.connect(mongoUri, { serverSelectionTimeoutMS: 5000 });
    console.log('🔌 Connected to MongoDB.\n');

    const audit = await auditWebhookEventIndexes();
    console.log(`📊 Existing indexes on WebhookEvent (${audit.existingIndexes.length}):`);
    audit.existingIndexes.forEach((idx) => console.log(`   - ${idx}`));

    if (audit.missingIndexes.length === 0) {
      console.log('\n✅ All required WebhookEvent indexes are already present.');
      return 0;
    }

    console.log(`\n⚠️ Missing indexes to create (${audit.missingIndexes.length}):`);
    audit.missingIndexes.forEach((idx) => console.log(`   - ${idx.name} (keys: ${JSON.stringify(idx.key)})`));

    if (mode === 'dry-run') {
      console.log('\n🔍 [DRY-RUN COMPLETE] No indexes were modified. Run with --apply to create missing indexes.');
      return 0;
    }

    console.log('\n🚀 Applying missing indexes...');
    const result = await applyWebhookEventIndexes();
    console.log(`✅ Successfully created ${result.created.length} index(es):`);
    result.created.forEach((idx) => console.log(`   + ${idx}`));

    return 0;
  } catch (err: any) {
    console.error('❌ Migration failed:', err.message);
    return 1;
  } finally {
    await mongoose.disconnect().catch(() => {});
    console.log('\n🔌 Disconnected from MongoDB.\n');
  }
}

if (require.main === module) {
  runWebhookEventIndexMigration()
    .then((code) => process.exit(code))
    .catch(() => process.exit(1));
}
