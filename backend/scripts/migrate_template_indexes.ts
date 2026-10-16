/**
 * ============================================================================
 * CONTROLLED TEMPLATE INDEX MIGRATION UTILITY
 * ============================================================================
 * Safe, idempotent CLI migration utility for WhatsApp template collection indexes.
 *
 * Operational Safety Guarantees:
 * 1. Read-only by default: Running without flags or with --dry-run performs an
 *    audit without mutating indexes or documents.
 * 2. Explicit apply flag: Only running with --apply applies changes to the database.
 *    Never infers permission to mutate from environment variables alone.
 * 3. Pre-flight conflict check: Scans for duplicate records on { tenantId, wabaId, name, language }
 *    and { tenantId, providerTemplateId } immediately before modifying indexes.
 *    If duplicates exist, migration halts immediately with detailed document IDs and keys.
 * 4. Zero document loss: Never deletes, truncates, or silently merges template documents.
 * 5. Concurrency advisory: MongoDB index drop and create operations across multiple indexes
 *    are NOT atomic. Template creation and update writes must be paused while running --apply.
 * 6. Clean disconnection: MongoDB connection is always closed in a guaranteed finally block
 *    on success, dry-run completion, duplicate conflicts, validation failures, and errors.
 * 7. Verifies final index state with validateTemplateIndexes() before exiting.
 *
 * Usage:
 *   Audit (read-only):  npm run migrate:templates                 # Default read-only audit
 *   Audit (read-only):  npm run migrate:templates -- --dry-run     # Explicit read-only audit
 *   Apply (mutations):  npm run migrate:templates -- --apply       # Live index mutations
 * ============================================================================
 */

import mongoose from 'mongoose';
import dotenv from 'dotenv';

dotenv.config();

import {
  Template,
  checkTemplateIndexConflicts,
  applyTemplateIndexMigration,
  validateTemplateIndexes,
  DuplicateTemplateConflict,
  isLegacyUniqueIndex,
  isLegacyProviderIndex,
  isLegacyWabaIndex,
  isValidProviderIndex,
  isValidWabaIndex,
  isValidNameLookupIndex,
  isValidWabaLookupIndex,
  matchesExactIndexKey,
  detectConflictingTemplateIndexes,
  auditTemplateIndexes,
  TemplateIndexAuditSummary,
  SchemaRequiredIndexSpec,
} from '../src/models/Template';

export interface MigrationCliArgs {
  mode: 'dry-run' | 'apply';
  rawArgs: string[];
}

export interface ParseMigrationArgsResult {
  valid: boolean;
  args?: MigrationCliArgs;
  error?: string;
}

/**
 * Parses and strictly validates CLI arguments for template index migration.
 * - No arguments: read-only audit
 * - '--dry-run': read-only audit
 * - '--apply': live index mutation
 * - Rejects conflicting (--dry-run + --apply) or unknown arguments with exit status guidance.
 * - Never infers permission to mutate from environment variables alone.
 */
export function parseMigrationArgs(args: string[] = []): ParseMigrationArgsResult {
  const allowedFlags = new Set(['--dry-run', '--apply']);
  const unknownArgs = args.filter((a) => !allowedFlags.has(a));

  if (unknownArgs.length > 0) {
    return {
      valid: false,
      error:
        `Unknown argument(s): ${unknownArgs.join(', ')}.\n` +
        'Usage:\n' +
        '  npm run migrate:templates                 # Read-only audit (default)\n' +
        '  npm run migrate:templates -- --dry-run     # Read-only audit\n' +
        '  npm run migrate:templates -- --apply       # Live apply index mutations',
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
        '  npm run migrate:templates -- --dry-run     # Read-only audit\n' +
        '  npm run migrate:templates -- --apply       # Live apply index mutations',
    };
  }

  if (hasApply) {
    return {
      valid: true,
      args: {
        mode: 'apply',
        rawArgs: args,
      },
    };
  }

  // Default: no arguments or --dry-run is a safe, read-only audit
  return {
    valid: true,
    args: {
      mode: 'dry-run',
      rawArgs: args,
    },
  };
}

export interface MigrationExecutionOptions {
  mongoUri?: string;
  disconnectOnFinish?: boolean;
}

export interface MigrationExecutionResult {
  success: boolean;
  exitCode: number;
  mode: 'dry-run' | 'apply';
  conflictsCount: number;
  validationPassed: boolean;
  targetDatabase?: string;
  auditSummary?: TemplateIndexAuditSummary;
  error?: string;
}

/**
 * Executes the migration flow without direct process.exit() calls in the operational path,
 * ensuring MongoDB disconnects cleanly in finally on all exit paths.
 */
export async function runMigration(
  args: string[] = process.argv.slice(2),
  options: MigrationExecutionOptions = {}
): Promise<MigrationExecutionResult> {
  const parsed = parseMigrationArgs(args);
  if (!parsed.valid || !parsed.args) {
    console.error(`\n❌ CLI Argument Error: ${parsed.error}\n`);
    return {
      success: false,
      exitCode: 1,
      mode: 'dry-run',
      conflictsCount: 0,
      validationPassed: false,
      error: parsed.error,
    };
  }

  const mode = parsed.args.mode;
  const isDryRun = mode === 'dry-run';
  const mongoUri = options.mongoUri || process.env.MONGODB_URI;

  if (!mongoUri) {
    const err = 'MONGODB_URI environment variable is required to run migration.';
    console.error(`❌ ${err}`);
    return {
      success: false,
      exitCode: 1,
      mode,
      conflictsCount: 0,
      validationPassed: false,
      error: err,
    };
  }

  console.log('======================================================================');
  console.log('📑 OXIRO TEMPLATE INDEX MIGRATION UTILITY');
  console.log(
    `Mode: ${isDryRun ? '🔍 DRY RUN (Read-only audit — no changes will be made)' : '⚡ LIVE APPLY (Index mutations will be executed)'}`
  );
  console.log('======================================================================\n');

  if (isDryRun && !args.includes('--dry-run')) {
    console.log('💡 Note: No --apply flag detected. Defaulting to safe read-only audit.');
    console.log('   To apply index changes, execute: npm run migrate:templates -- --apply\n');
  }

  let weOwnConnection = false;
  const result: MigrationExecutionResult = {
    success: false,
    exitCode: 1,
    mode,
    conflictsCount: 0,
    validationPassed: false,
  };

  try {
    if (mongoose.connection.readyState !== 1) {
      weOwnConnection = true;
      console.log('Connecting to MongoDB...');
      await mongoose.connect(mongoUri, {
        autoIndex: false,
        autoCreate: false,
      });
    }

    const dbName = mongoose.connection.name || mongoose.connection.db?.databaseName || 'unknown';
    console.log(`Connected to MongoDB database: "${dbName}".\n`);
    result.targetDatabase = dbName;

    const collection = mongoose.connection.collection('templates');

    // 1. Audit Existing Indexes & Compare Against Schema Requirements
    console.log('1. Auditing existing collection indexes against schema requirements:');
    let existingIndexes: any[] = [];
    let collectionExists = true;
    try {
      const collections = await mongoose.connection.db!.listCollections({ name: 'templates' }).toArray();
      if (!collections || collections.length === 0) {
        collectionExists = false;
        console.log(
          '   (Collection "templates" does not exist yet. Indexes will be initialized on first insert.)'
        );
      } else {
        existingIndexes = await collection.indexes();
      }
    } catch (idxErr: any) {
      if (idxErr.code === 26 || idxErr.codeName === 'NamespaceNotFound') {
        collectionExists = false;
        console.log(
          '   (Collection "templates" does not exist yet. Indexes will be initialized on first insert.)'
        );
      } else {
        throw idxErr;
      }
    }

    const auditSummary = auditTemplateIndexes(existingIndexes);
    result.auditSummary = auditSummary;

    if (collectionExists) {
      for (const entry of auditSummary.existingClassifications) {
        const idx = entry.index;
        let tag = '';
        if (entry.status === 'ALREADY PRESENT AND VALID') {
          tag = '[ALREADY PRESENT AND VALID]';
        } else if (entry.status === 'LEGACY') {
          tag = '[LEGACY - PLANNED DROP]';
        } else if (entry.status === 'MISMATCHED') {
          tag = '[MISMATCHED]';
        } else if (entry.status === 'STANDARD_ID') {
          tag = '[STANDARD _id_]';
        } else {
          tag = '[CUSTOM / UNRELATED - PRESERVED]';
        }

        console.log(
          `   - ${idx.name}:`,
          JSON.stringify(idx.key),
          idx.unique ? '[UNIQUE]' : '',
          idx.partialFilterExpression
            ? `[FILTER: ${JSON.stringify(idx.partialFilterExpression)}]`
            : '',
          tag
        );
      }
    }

    // 2. Schema Required Index Audit
    console.log('\n2. Schema Required Index Audit:');
    for (const comp of auditSummary.requiredComparisons) {
      if (comp.status === 'ALREADY PRESENT AND VALID') {
        console.log(
          `   - [ALREADY PRESENT AND VALID] ${comp.spec.description} (found "${comp.matchedIndex?.name}")`
        );
      } else if (comp.status === 'MISMATCHED') {
        console.log(
          `   - [MISMATCHED] ${comp.spec.description} (mismatched index: ${comp.mismatchedIndexes.map((i) => `"${i.name}"`).join(', ')})`
        );
      } else {
        console.log(`   - [MISSING] ${comp.spec.description}`);
      }
    }

    if (auditSummary.legacyIndexes.length > 0) {
      console.log('\n   Legacy Indexes Identified for Reconcile/Drop:');
      for (const legacy of auditSummary.legacyIndexes) {
        console.log(`   - [LEGACY] "${legacy.name}": ${JSON.stringify(legacy.key)}`);
      }
    }

    // 3. Pre-flight Conflict Audit (immediately before any planned index changes)
    console.log('\n3. Scanning for conflicting duplicate records:');
    const conflicts = await checkTemplateIndexConflicts();
    result.conflictsCount = conflicts.length;

    if (conflicts.length > 0) {
      console.error(`\n❌ Found ${conflicts.length} conflicting duplicate group(s) in collection:`);
      for (const conflict of conflicts) {
        if (conflict.type === 'WABA_NAME_LANGUAGE') {
          console.error('   ⚠️ Duplicate template name across same WABA:');
          console.error(
            `      Tenant: ${conflict.tenantId}, WABA: ${conflict.wabaId}, Name: "${conflict.name}", Language: "${conflict.language}"`
          );
          console.error(
            `      Count: ${conflict.count}, Record IDs: ${conflict.templateIds.join(', ')}`
          );
        } else {
          console.error('   ⚠️ Duplicate Meta template ID across same Tenant:');
          console.error(
            `      Tenant: ${conflict.tenantId}, ProviderTemplateId: "${conflict.providerTemplateId}"`
          );
          console.error(
            `      Count: ${conflict.count}, Record IDs: ${conflict.templateIds.join(', ')}`
          );
        }
      }
      console.error('\n🛑 MIGRATION HALTED TO PRESERVE DATA INTEGRITY:');
      console.error('   Creating unique indexes would fail or risk data inconsistency.');
      console.error('   Zero records were deleted or modified.');
      console.error(
        '   Please review and reconcile these duplicate records manually before migrating.\n'
      );

      result.success = false;
      result.exitCode = 1;
      result.error = `DUPLICATE_RECORDS_EXIST: ${conflicts.length} conflict group(s) found.`;
      return result;
    } else {
      console.log('   ✅ No conflicting duplicate records found.');
    }

    // 3b. Pre-flight Index Conflict Audit (detect unrecognized conflicting definitions)
    const indexConflicts = detectConflictingTemplateIndexes(existingIndexes);
    if (indexConflicts.hasConflicts) {
      console.error(
        `\n❌ Found ${indexConflicts.conflictingIndexes.length} conflicting or unrecognized index definition(s) in collection:`
      );
      for (const reason of indexConflicts.reasons) {
        console.error(`   ⚠️ ${reason}`);
      }
      console.error('\n🛑 MIGRATION HALTED TO PREVENT INDEX CONFLICTS:');
      console.error('   An unexpected index definition conflicts with the migration.');
      console.error('   Zero indexes were dropped or modified.');
      console.error('   Please reconcile these indexes manually before migrating.\n');

      result.success = false;
      result.exitCode = 1;
      result.error = `CONFLICTING_INDEX_DEFINITION: ${indexConflicts.conflictingIndexes.length} conflicting index(es) found.`;
      return result;
    }

    // 4. Planned Operations & Status
    console.log('\n4. Planned Index Changes:');
    const legacyUnique = existingIndexes.find(isLegacyUniqueIndex);
    const legacyProvider = existingIndexes.find(isLegacyProviderIndex);
    const legacyWaba = existingIndexes.find(isLegacyWabaIndex);

    if (legacyUnique) {
      console.log(`   - DROP obsolete unique index: "${legacyUnique.name}" [LEGACY]`);
    } else {
      console.log('   - Legacy unique index already dropped or absent.');
    }
    if (legacyProvider) {
      console.log(
        `   - DROP & RECONCILE legacy provider index lacking partial filter: "${legacyProvider.name}" [LEGACY]`
      );
    }
    if (legacyWaba) {
      console.log(
        `   - DROP & RECONCILE legacy compound index lacking partial filter: "${legacyWaba.name}" [LEGACY]`
      );
    }

    for (const idx of existingIndexes) {
      if (
        matchesExactIndexKey(idx.key, { tenantId: 1, providerTemplateId: 1 }) &&
        !isLegacyProviderIndex(idx) &&
        !isValidProviderIndex(idx)
      ) {
        console.warn(
          `   ⚠️ PRESERVE unexpected index "${idx.name}" with custom partialFilterExpression: ` +
            JSON.stringify(idx.partialFilterExpression) +
            ' (Manual review required).'
        );
      }
      if (
        matchesExactIndexKey(idx.key, { tenantId: 1, wabaId: 1, name: 1, language: 1 }) &&
        !isLegacyWabaIndex(idx) &&
        !isValidWabaIndex(idx)
      ) {
        console.warn(
          `   ⚠️ PRESERVE unexpected index "${idx.name}" with custom partialFilterExpression: ` +
            JSON.stringify(idx.partialFilterExpression) +
            ' (Manual review required).'
        );
      }
    }

    if (auditSummary.plannedCreations.length === 0) {
      console.log('   ✅ All 4 schema required indexes are ALREADY PRESENT AND VALID.');
      console.log('   Zero index creations needed.');
    } else {
      for (const creation of auditSummary.plannedCreations) {
        console.log(`   - CREATE ${creation.description}`);
      }
    }

    if (isDryRun) {
      console.log('\n🔍 DRY RUN COMPLETE: Zero modifications were made to indexes or documents.');
      if (auditSummary.allRequiredValid && auditSummary.plannedDrops.length === 0) {
        console.log('   The database is already fully provisioned with all required schema indexes.');
      } else {
        console.log('   To apply index changes, execute:');
        console.log('   npm run migrate:templates -- --apply\n');
      }

      result.success = true;
      result.exitCode = 0;
      return result;
    }

    // 4. Concurrency Advisory & Live Execution
    console.log('\n⚠️  CONCURRENCY ADVISORY:');
    console.log(
      '   MongoDB multi-index drop and create operations are NOT atomic across individual commands.'
    );
    console.log('   To prevent write collisions or duplicate key errors during index rebuilds,');
    console.log(
      '   template creation and update writes must be paused or drained before proceeding.'
    );
    console.log(
      '   If an index build fails partially, the operation halts immediately, existing documents'
    );
    console.log(
      '   are preserved intact without deletion or truncation, and the failure is surfaced.'
    );
    console.log('\n4. Executing index migration...');

    // Run apply migration with conflict checking immediately before index changes
    await applyTemplateIndexMigration({ throwOnDisconnected: true, checkConflicts: true });

    // 5. Verify Resulting Indexes
    console.log('\n5. Verifying final indexes in collection:');
    const finalValidation = await validateTemplateIndexes();
    result.validationPassed = finalValidation.isValid;

    if (!finalValidation.isValid) {
      console.error('\n❌ Post-migration validation failed:');
      for (const reason of finalValidation.reasons) {
        console.error(`   - ${reason}`);
      }
      result.success = false;
      result.exitCode = 1;
      result.error = `POST_MIGRATION_VALIDATION_FAILED: ${finalValidation.reasons.join('; ')}`;
      return result;
    }

    const finalIndexes = await collection.indexes();
    for (const idx of finalIndexes) {
      console.log(
        `   ✅ ${idx.name}:`,
        JSON.stringify(idx.key),
        idx.unique ? '[UNIQUE]' : '',
        idx.partialFilterExpression
          ? `[FILTER: ${JSON.stringify(idx.partialFilterExpression)}]`
          : ''
      );
    }

    console.log(
      '\n✅ Template collection indexes were successfully migrated and verified against schema constraints.\n'
    );
    result.success = true;
    result.exitCode = 0;
    return result;
  } catch (err: any) {
    console.error('\n❌ Migration failed with error:', err.message);
    if (err.originalError) {
      console.error('Underlying cause:', err.originalError);
    }
    result.success = false;
    result.exitCode = 1;
    result.error = err.message;
    return result;
  } finally {
    const shouldDisconnect =
      options.disconnectOnFinish !== undefined ? options.disconnectOnFinish : weOwnConnection;
    if (shouldDisconnect && mongoose.connection.readyState !== 0) {
      try {
        const dbName = mongoose.connection.name || mongoose.connection.db?.databaseName || '';
        await mongoose.disconnect();
        console.log(
          dbName
            ? `Disconnected from MongoDB database: "${dbName}".`
            : 'Disconnected from MongoDB.'
        );
      } catch (discErr) {
        console.error('Error during MongoDB disconnect:', discErr);
      }
    }
  }
}

// Direct CLI invocation
if (require.main === module) {
  runMigration(process.argv.slice(2))
    .then((result) => {
      process.exit(result.exitCode);
    })
    .catch((err) => {
      console.error('Fatal unhandled migration error:', err);
      process.exit(1);
    });
}
