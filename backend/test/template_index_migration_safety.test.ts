import test from 'node:test';
import assert from 'node:assert';
import mongoose, { Types } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import {
  Template,
  TemplateIndexMigrationError,
  validateTemplateIndexes,
  applyTemplateIndexMigration,
  ensureTemplateIndexes,
  checkTemplateIndexConflicts,
  matchesExactIndexKey,
  isLegacyUniqueIndex,
  isLegacyProviderIndex,
  isLegacyWabaIndex,
  isValidProviderIndex,
  isValidWabaIndex,
  detectConflictingTemplateIndexes,
  isExactProviderPartialFilter,
  isExactWabaPartialFilter,
  isValidNameLookupIndex,
  isValidWabaLookupIndex,
  auditTemplateIndexes,
} from '../src/models/Template';
import {
  runMigration,
  parseMigrationArgs,
} from '../scripts/migrate_template_indexes';

/**
 * ============================================================================
 * TEMPLATE INDEX MIGRATION SAFETY TEST SUITE
 * ============================================================================
 * Tests separation of index validation from index mutation:
 * 1. Production startup does not alter indexes.
 * 2. Startup fails with actionable guidance when legacy index state remains.
 * 3. Dry-run conflict audits leave documents and indexes unchanged.
 * 4. Duplicate conflicts prevent destructive migration (zero document loss).
 * 5. Explicit apply path creates intended indexes and removes legacy unique constraint.
 * 6. Repeated migration execution is idempotent and safe.
 * 7. Migration failures are surfaced explicitly without silent continuation.
 * ============================================================================
 */

test('Template Index Migration Safety Suite', async (suite) => {
  let mongod: MongoMemoryServer;

  suite.before(async () => {
    mongod = await MongoMemoryServer.create();
    const uri = mongod.getUri();
    await mongoose.connect(uri, {
      autoIndex: false,
      autoCreate: false,
    });
  });

  suite.after(async () => {
    await mongoose.disconnect();
    await mongod.stop();
  });

  suite.beforeEach(async () => {
    // Drop templates collection between tests for isolated state
    try {
      await mongoose.connection.collection('templates').drop();
    } catch (err: any) {
      if (err.code !== 26) throw err;
    }
  });

  await suite.test('1. Application startup in validation mode does not alter or create indexes', async () => {
    const collection = mongoose.connection.collection('templates');
    // Ensure collection exists
    await collection.insertOne({
      tenantId: new Types.ObjectId(),
      name: 'bootstrap_check',
      language: 'en_US',
      category: 'MARKETING',
      status: 'APPROVED',
      components: [],
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const indexesBefore = await collection.indexes();
    assert.strictEqual(indexesBefore.length, 1, 'Only default _id_ index should exist initially');

    // Run ensureTemplateIndexes in validate mode (simulating production startup on unindexed DB)
    // It must reject with MIGRATION_REQUIRED and NOT create any indexes
    await assert.rejects(
      ensureTemplateIndexes({ mode: 'validate' }),
      (err: any) => {
        assert.ok(err instanceof TemplateIndexMigrationError);
        assert.strictEqual(err.code, 'MIGRATION_REQUIRED');
        return true;
      }
    );

    const indexesAfter = await collection.indexes();
    assert.strictEqual(indexesAfter.length, 1, 'Validation mode must NOT create or alter indexes');
    assert.strictEqual(indexesAfter[0].name, '_id_');
  });

  await suite.test('2. Startup fails with actionable error when legacy unique index remains', async () => {
    const collection = mongoose.connection.collection('templates');
    // Create legacy unique index on { tenantId, name, language }
    await collection.createIndex(
      { tenantId: 1, name: 1, language: 1 },
      { name: 'tenantId_1_name_1_language_1', unique: true }
    );

    const indexesBefore = await collection.indexes();
    assert.ok(indexesBefore.some((idx) => idx.name === 'tenantId_1_name_1_language_1'));

    // In validation mode (or production), ensureTemplateIndexes must throw MIGRATION_REQUIRED
    await assert.rejects(
      ensureTemplateIndexes({ mode: 'validate' }),
      (err: any) => {
        assert.ok(err instanceof TemplateIndexMigrationError);
        assert.strictEqual(err.code, 'MIGRATION_REQUIRED');
        assert.ok(err.message.includes('npm run migrate:templates -- --dry-run'));
        assert.ok(err.message.includes('npm run migrate:templates -- --apply'));
        return true;
      }
    );

    // Verify the legacy index was NOT dropped during validation (strictly read-only)
    const indexesAfter = await collection.indexes();
    const stillPresent = indexesAfter.find((idx) => idx.name === 'tenantId_1_name_1_language_1');
    assert.ok(stillPresent, 'Validation must not drop indexes during failed check');
    assert.strictEqual(stillPresent.unique, true);
  });

  await suite.test('3. Dry-run conflict audit leaves index definitions and documents unchanged', async () => {
    const collection = mongoose.connection.collection('templates');
    const tId = new Types.ObjectId();

    await collection.insertOne({
      _id: new Types.ObjectId(),
      tenantId: tId,
      name: 'dry_run_sample',
      language: 'en_US',
      category: 'UTILITY',
      status: 'APPROVED',
      components: [],
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const docsBefore = await collection.countDocuments();
    const indexesBefore = await collection.indexes();

    // Run read-only checks
    const conflicts = await checkTemplateIndexConflicts();
    const validation = await validateTemplateIndexes();

    assert.strictEqual(conflicts.length, 0);
    assert.strictEqual(validation.isValid, false, 'Validation reports indexes missing');

    const docsAfter = await collection.countDocuments();
    const indexesAfter = await collection.indexes();

    assert.strictEqual(docsAfter, docsBefore, 'Documents must not be modified by dry-run audit');
    assert.strictEqual(indexesAfter.length, indexesBefore.length, 'Indexes must not be altered by dry-run audit');
  });

  await suite.test('4. Duplicate conflicts prevent destructive migration and preserve all documents', async () => {
    const collection = mongoose.connection.collection('templates');
    const tId = new Types.ObjectId();
    const doc1Id = new Types.ObjectId();
    const doc2Id = new Types.ObjectId();

    // Insert 2 conflicting duplicate documents on same WABA with same name and language
    await collection.insertMany([
      {
        _id: doc1Id,
        tenantId: tId,
        wabaId: 'waba_dup_test',
        name: 'shipping_update',
        language: 'en_US',
        category: 'UTILITY',
        status: 'APPROVED',
        providerTemplateId: 'meta_dup_1',
        components: [],
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        _id: doc2Id,
        tenantId: tId,
        wabaId: 'waba_dup_test',
        name: 'shipping_update',
        language: 'en_US',
        category: 'UTILITY',
        status: 'APPROVED',
        providerTemplateId: 'meta_dup_2',
        components: [],
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);

    // Pre-flight conflict audit must detect the conflict
    const conflicts = await checkTemplateIndexConflicts();
    assert.strictEqual(conflicts.length, 1);
    assert.strictEqual(conflicts[0].type, 'WABA_NAME_LANGUAGE');
    assert.strictEqual(conflicts[0].count, 2);
    assert.ok(conflicts[0].templateIds.includes(doc1Id.toString()));
    assert.ok(conflicts[0].templateIds.includes(doc2Id.toString()));

    // Running apply migration with conflict checking must halt and throw
    await assert.rejects(
      applyTemplateIndexMigration({ checkConflicts: true }),
      (err: any) => {
        assert.ok(err instanceof TemplateIndexMigrationError);
        assert.strictEqual(err.code, 'DUPLICATE_RECORDS_EXIST');
        return true;
      }
    );

    // Verify zero documents were deleted or merged
    const doc1 = await collection.findOne({ _id: doc1Id });
    const doc2 = await collection.findOne({ _id: doc2Id });
    assert.ok(doc1, 'Document 1 must be preserved intact');
    assert.ok(doc2, 'Document 2 must be preserved intact');
    assert.strictEqual(await collection.countDocuments(), 2);
  });

  await suite.test('5. The explicit apply path produces the intended indexes and drops legacy unique constraint', async () => {
    const collection = mongoose.connection.collection('templates');

    // Create legacy unique index first
    await collection.createIndex(
      { tenantId: 1, name: 1, language: 1 },
      { name: 'tenantId_1_name_1_language_1', unique: true }
    );

    // Execute apply migration
    await applyTemplateIndexMigration({ checkConflicts: true });

    const finalIndexes = await collection.indexes();

    // Verify legacy unique index was dropped
    const legacyUnique = finalIndexes.find(
      (idx) => idx.name === 'tenantId_1_name_1_language_1' && idx.unique === true
    );
    assert.strictEqual(legacyUnique, undefined, 'Legacy unique index must be removed');

    // Verify new compound WABA unique index exists with partial filter
    const wabaIdx = finalIndexes.find(
      (idx) => idx.name === 'tenantId_1_wabaId_1_name_1_language_1'
    );
    assert.ok(wabaIdx, 'New compound WABA index must exist');
    assert.strictEqual(wabaIdx.unique, true);
    assert.deepStrictEqual(wabaIdx.partialFilterExpression, { wabaId: { $type: 'string' } });

    // Verify providerTemplateId unique index exists with partial filter
    const providerIdx = finalIndexes.find(
      (idx) => idx.name === 'tenantId_1_providerTemplateId_1'
    );
    assert.ok(providerIdx, 'New providerTemplateId index must exist');
    assert.strictEqual(providerIdx.unique, true);
    assert.deepStrictEqual(providerIdx.partialFilterExpression, {
      providerTemplateId: { $type: 'string' },
    });

    // Validate that validation now passes
    const validation = await validateTemplateIndexes();
    assert.strictEqual(validation.isValid, true, 'Indexes must be fully valid after migration');
  });

  await suite.test('6. Re-running a completed migration is safe and idempotent', async () => {
    // Run migration twice in succession
    await applyTemplateIndexMigration();
    await applyTemplateIndexMigration();

    const validation = await validateTemplateIndexes();
    assert.strictEqual(validation.isValid, true);
  });

  await suite.test('7. Migration failures are surfaced and do not silently continue', async () => {
    // When disconnected with throwOnDisconnected: true, must throw DB_NOT_CONNECTED
    const disconnectedState = { readyState: 0 } as any;
    const origReadyState = mongoose.connection.readyState;

    Object.defineProperty(mongoose.connection, 'readyState', {
      value: 0,
      configurable: true,
      writable: true,
    });

    try {
      await assert.rejects(
        ensureTemplateIndexes({ throwOnDisconnected: true, mode: 'validate' }),
        (err: any) => {
          assert.ok(err instanceof TemplateIndexMigrationError);
          assert.strictEqual(err.code, 'DB_NOT_CONNECTED');
          return true;
        }
      );
    } finally {
      delete (mongoose.connection as any).readyState;
    }
  });

  await suite.test(
    '8. CLI argument parsing: rejects unknown or conflicting arguments and enforces read-only default',
    async () => {
      // No arguments defaults to read-only audit
      const defaultArgs = parseMigrationArgs([]);
      assert.strictEqual(defaultArgs.valid, true);
      assert.strictEqual(defaultArgs.args?.mode, 'dry-run');

      // Explicit --dry-run is read-only audit
      const dryRunArgs = parseMigrationArgs(['--dry-run']);
      assert.strictEqual(dryRunArgs.valid, true);
      assert.strictEqual(dryRunArgs.args?.mode, 'dry-run');

      // Explicit --apply is live mutation
      const applyArgs = parseMigrationArgs(['--apply']);
      assert.strictEqual(applyArgs.valid, true);
      assert.strictEqual(applyArgs.args?.mode, 'apply');

      // Conflicting arguments are rejected
      const conflictArgs = parseMigrationArgs(['--dry-run', '--apply']);
      assert.strictEqual(conflictArgs.valid, false);
      assert.ok(conflictArgs.error?.includes('Conflicting arguments'));

      // Unknown arguments are rejected
      const unknownArgs = parseMigrationArgs(['--invalid-flag']);
      assert.strictEqual(unknownArgs.valid, false);
      assert.ok(unknownArgs.error?.includes('Unknown argument'));

      // Running migration with invalid arguments returns exitCode 1 without executing
      const cliResult = await runMigration(['--unknown-arg'], { mongoUri: 'mock' });
      assert.strictEqual(cliResult.success, false);
      assert.strictEqual(cliResult.exitCode, 1);

      // Running migration with conflicting arguments returns exitCode 1 without executing
      const cliConflictResult = await runMigration(['--dry-run', '--apply'], { mongoUri: 'mock' });
      assert.strictEqual(cliConflictResult.success, false);
      assert.strictEqual(cliConflictResult.exitCode, 1);

      // Environment variables alone NEVER grant permission to mutate
      const originalEnv = process.env.NODE_ENV;
      try {
        process.env.NODE_ENV = 'production';
        const unprivilegedDefault = parseMigrationArgs([]);
        assert.strictEqual(
          unprivilegedDefault.args?.mode,
          'dry-run',
          'Production env must not automatically turn on apply mode'
        );
      } finally {
        process.env.NODE_ENV = originalEnv;
      }
    }
  );

  await suite.test(
    '9. CLI cleanup guarantee: MongoDB disconnects cleanly on dry-run, conflict, unexpected error, validation failure, and success',
    async () => {
      // Spin up an isolated memory server for testing CLI connection lifecycle
      const isolatedMongod = await MongoMemoryServer.create();
      const isolatedUri = isolatedMongod.getUri();

      // Ensure mongoose is disconnected initially
      if (mongoose.connection.readyState !== 0) {
        await mongoose.disconnect();
      }

      try {
        // 1. Dry run cleanup: must cleanly disconnect in finally
        const dryRunResult = await runMigration(['--dry-run'], {
          mongoUri: isolatedUri,
          disconnectOnFinish: true,
        });
        assert.strictEqual(dryRunResult.success, true);
        assert.strictEqual(dryRunResult.exitCode, 0);
        assert.strictEqual(
          mongoose.connection.readyState,
          0,
          'MongoDB must be disconnected following dry-run completion'
        );

        // 2. Conflict abortion cleanup: seed duplicate documents into isolated DB
        await mongoose.connect(isolatedUri, { autoIndex: false, autoCreate: false });
        const coll = mongoose.connection.collection('templates');
        const dupTenantId = new Types.ObjectId();
        await coll.insertMany([
          {
            tenantId: dupTenantId,
            wabaId: 'waba_cli_dup',
            name: 'dup_order_alert',
            language: 'en_US',
            category: 'UTILITY',
            status: 'APPROVED',
            components: [],
            createdAt: new Date(),
            updatedAt: new Date(),
          },
          {
            tenantId: dupTenantId,
            wabaId: 'waba_cli_dup',
            name: 'dup_order_alert',
            language: 'en_US',
            category: 'UTILITY',
            status: 'APPROVED',
            components: [],
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        ]);
        await mongoose.disconnect();

        // Run live apply on collection with duplicates: must fail with exitCode 1 and disconnect in finally
        const conflictResult = await runMigration(['--apply'], {
          mongoUri: isolatedUri,
          disconnectOnFinish: true,
        });
        assert.strictEqual(conflictResult.success, false);
        assert.strictEqual(conflictResult.exitCode, 1);
        assert.strictEqual(conflictResult.conflictsCount, 1);
        assert.strictEqual(
          mongoose.connection.readyState,
          0,
          'MongoDB must be disconnected following duplicate conflict abortion'
        );

        // 3. Unexpected error cleanup: simulate unexpected database error
        await mongoose.connect(isolatedUri, { autoIndex: false, autoCreate: false });
        const errColl = mongoose.connection.collection('templates');
        const origCollIndexes = errColl.indexes.bind(errColl);
        (errColl as any).indexes = () => {
          throw new Error('Simulated unexpected database failure');
        };
        await mongoose.disconnect();

        const unexpectedErrorResult = await runMigration(['--dry-run'], {
          mongoUri: isolatedUri,
          disconnectOnFinish: true,
        });
        assert.strictEqual(unexpectedErrorResult.success, false);
        assert.strictEqual(unexpectedErrorResult.exitCode, 1);
        assert.ok(unexpectedErrorResult.error?.includes('Simulated unexpected database failure'));
        assert.strictEqual(
          mongoose.connection.readyState,
          0,
          'MongoDB must be disconnected following unexpected database error'
        );

        // Restore collection method
        await mongoose.connect(isolatedUri, { autoIndex: false, autoCreate: false });
        (mongoose.connection.collection('templates') as any).indexes = origCollIndexes;
        // Clean out duplicate documents for subsequent steps
        await mongoose.connection.collection('templates').deleteMany({});
        await mongoose.disconnect();

        // 4. Validation failure cleanup & non-zero exit status
        await mongoose.connect(isolatedUri, { autoIndex: false, autoCreate: false });
        const valColl = mongoose.connection.collection('templates');
        let valIndexCallCount = 0;
        const origValIndexes = valColl.indexes.bind(valColl);
        (valColl as any).indexes = async () => {
          valIndexCallCount++;
          // Post-migration validation is call #3 in the apply flow
          if (valIndexCallCount >= 3) {
            return [{ v: 2, key: { _id: 1 }, name: '_id_' }];
          }
          return origValIndexes();
        };
        await mongoose.disconnect();

        const valFailResult = await runMigration(['--apply'], {
          mongoUri: isolatedUri,
          disconnectOnFinish: true,
        });
        assert.strictEqual(valFailResult.success, false);
        assert.strictEqual(valFailResult.exitCode, 1);
        assert.strictEqual(valFailResult.validationPassed, false);
        assert.strictEqual(
          mongoose.connection.readyState,
          0,
          'MongoDB must be disconnected following validation failure'
        );

        // 5. Successful apply cleanup: complete migration cleanly
        await mongoose.connect(isolatedUri, { autoIndex: false, autoCreate: false });
        (mongoose.connection.collection('templates') as any).indexes = origValIndexes;
        await mongoose.disconnect();

        const successResult = await runMigration(['--apply'], {
          mongoUri: isolatedUri,
          disconnectOnFinish: true,
        });
        assert.strictEqual(successResult.success, true);
        assert.strictEqual(successResult.exitCode, 0);
        assert.strictEqual(successResult.validationPassed, true);
        assert.strictEqual(
          mongoose.connection.readyState,
          0,
          'MongoDB must be disconnected following successful migration completion'
        );
      } finally {
        await isolatedMongod.stop();
        // Reconnect to main test suite mongod for remaining suite tests
        if (mongoose.connection.readyState === 0) {
          await mongoose.connect(mongod.getUri(), { autoIndex: false, autoCreate: false });
        }
      }
    }
  );

  await suite.test(
    '10. CLI validation failure produces exit code 1 and surfaces validation errors',
    async () => {
      const collection = mongoose.connection.collection('templates');
      const uri = mongod.getUri();

      // Ensure clean state without legacy unique indexes
      await collection.drop().catch((err: any) => {
        if (err.code !== 26) throw err;
      });

      // Create legacy unique index
      await collection.createIndex(
        { tenantId: 1, name: 1, language: 1 },
        { name: 'tenantId_1_name_1_language_1', unique: true }
      );

      // Verify dry-run succeeds as read-only audit
      const dryResult = await runMigration(['--dry-run'], {
        mongoUri: uri,
        disconnectOnFinish: false,
      });
      assert.strictEqual(dryResult.exitCode, 0);

      // Intercept collection.indexes during post-migration validation to simulate index verification failure
      let indexCallCount = 0;
      const origIndexes = collection.indexes.bind(collection);
      (collection as any).indexes = async () => {
        indexCallCount++;
        // Post-migration validation is call #3 in the apply flow
        if (indexCallCount >= 3) {
          return [{ v: 2, key: { _id: 1 }, name: '_id_' }];
        }
        return origIndexes();
      };

      try {
        const failedApplyResult = await runMigration(['--apply'], {
          mongoUri: uri,
          disconnectOnFinish: false,
        });
        assert.strictEqual(failedApplyResult.success, false);
        assert.strictEqual(failedApplyResult.exitCode, 1);
        assert.strictEqual(failedApplyResult.validationPassed, false);
        assert.ok(
          failedApplyResult.error?.includes('POST_MIGRATION_VALIDATION_FAILED')
        );
      } finally {
        collection.indexes = origIndexes;
      }
    }
  );

  await suite.test(
    '11. Fail-closed: simulated aggregation/database error during conflict check aborts migration without suppressing error',
    async () => {
      const collection = mongoose.connection.collection('templates');
      await collection.insertOne({
        tenantId: new Types.ObjectId(),
        name: 'fail_closed_test',
        language: 'en_US',
        category: 'UTILITY',
        status: 'APPROVED',
        components: [],
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const origAggregate = collection.aggregate.bind(collection);
      (collection as any).aggregate = () => {
        throw new Error('Simulated aggregation failure: cursor timeout');
      };

      try {
        // checkTemplateIndexConflicts must throw CONFLICT_CHECK_FAILED, NOT return []
        await assert.rejects(
          checkTemplateIndexConflicts(),
          (err: any) => {
            assert.ok(err instanceof TemplateIndexMigrationError);
            assert.strictEqual(err.code, 'CONFLICT_CHECK_FAILED');
            assert.ok(err.message.includes('Simulated aggregation failure'));
            return true;
          }
        );

        // CLI runMigration must also fail closed and return exitCode 1
        const cliResult = await runMigration(['--apply'], {
          mongoUri: mongod.getUri(),
          disconnectOnFinish: false,
        });
        assert.strictEqual(cliResult.success, false);
        assert.strictEqual(cliResult.exitCode, 1);
        assert.ok(cliResult.error?.includes('Simulated aggregation failure'));
      } finally {
        collection.aggregate = origAggregate;
      }
    }
  );

  await suite.test(
    '12. Safety: No index is dropped when conflict detection fails',
    async () => {
      const collection = mongoose.connection.collection('templates');
      // Create legacy unique index on { tenantId, name, language }
      await collection.createIndex(
        { tenantId: 1, name: 1, language: 1 },
        { name: 'tenantId_1_name_1_language_1', unique: true }
      );

      const indexesBefore = await collection.indexes();
      assert.ok(indexesBefore.some((idx) => idx.name === 'tenantId_1_name_1_language_1'));

      const origAggregate = collection.aggregate.bind(collection);
      (collection as any).aggregate = () => {
        throw new Error('Simulated network failure on group stage');
      };

      try {
        // Attempting apply must fail closed
        await assert.rejects(
          applyTemplateIndexMigration({ checkConflicts: true }),
          (err: any) => {
            assert.ok(err instanceof TemplateIndexMigrationError);
            assert.strictEqual(err.code, 'CONFLICT_CHECK_FAILED');
            return true;
          }
        );

        // Verify that NO index was dropped
        const indexesAfter = await collection.indexes();
        const legacyIndex = indexesAfter.find(
          (idx) => idx.name === 'tenantId_1_name_1_language_1' && idx.unique === true
        );
        assert.ok(
          legacyIndex,
          'Legacy unique index must NOT be dropped when conflict check fails'
        );
      } finally {
        collection.aggregate = origAggregate;
      }
    }
  );

  await suite.test(
    '13. Semantics: Duplicate provider IDs for the same tenant are rejected',
    async () => {
      const collection = mongoose.connection.collection('templates');
      const tenantId = new Types.ObjectId();
      const doc1Id = new Types.ObjectId();
      const doc2Id = new Types.ObjectId();

      await collection.insertMany([
        {
          _id: doc1Id,
          tenantId,
          name: 'tpl_alpha',
          language: 'en_US',
          category: 'MARKETING',
          status: 'APPROVED',
          providerTemplateId: 'meta_dup_provider_101',
          components: [],
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        {
          _id: doc2Id,
          tenantId,
          name: 'tpl_beta',
          language: 'en_US',
          category: 'MARKETING',
          status: 'APPROVED',
          providerTemplateId: 'meta_dup_provider_101',
          components: [],
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ]);

      const conflicts = await checkTemplateIndexConflicts();
      assert.strictEqual(conflicts.length, 1);
      assert.strictEqual(conflicts[0].type, 'PROVIDER_TEMPLATE_ID');
      assert.strictEqual(conflicts[0].tenantId, tenantId.toString());
      assert.strictEqual(conflicts[0].providerTemplateId, 'meta_dup_provider_101');
      assert.strictEqual(conflicts[0].count, 2);
      assert.ok(conflicts[0].templateIds.includes(doc1Id.toString()));
      assert.ok(conflicts[0].templateIds.includes(doc2Id.toString()));

      // Migration must abort and preserve both documents
      await assert.rejects(
        applyTemplateIndexMigration({ checkConflicts: true }),
        (err: any) => {
          assert.ok(err instanceof TemplateIndexMigrationError);
          assert.strictEqual(err.code, 'DUPLICATE_RECORDS_EXIST');
          return true;
        }
      );

      assert.strictEqual(await collection.countDocuments(), 2);
    }
  );

  await suite.test(
    '14. Semantics: Identical provider IDs across different tenants are handled according to intended compound index',
    async () => {
      const collection = mongoose.connection.collection('templates');
      const tenantA = new Types.ObjectId();
      const tenantB = new Types.ObjectId();

      // Tenant A and Tenant B both have a template with identical Meta providerTemplateId
      await collection.insertMany([
        {
          tenantId: tenantA,
          name: 'promo_spring',
          language: 'en_US',
          category: 'MARKETING',
          status: 'APPROVED',
          providerTemplateId: 'shared_global_meta_id_888',
          components: [],
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        {
          tenantId: tenantB,
          name: 'promo_spring',
          language: 'en_US',
          category: 'MARKETING',
          status: 'APPROVED',
          providerTemplateId: 'shared_global_meta_id_888',
          components: [],
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ]);

      // Cross-tenant identical provider ID is NOT a conflict under { tenantId: 1, providerTemplateId: 1 }
      const conflicts = await checkTemplateIndexConflicts();
      assert.strictEqual(
        conflicts.length,
        0,
        'No conflict for identical provider ID across different tenants'
      );

      // Migration must succeed cleanly
      await applyTemplateIndexMigration({ checkConflicts: true });

      const validation = await validateTemplateIndexes();
      assert.strictEqual(validation.isValid, true);
      assert.strictEqual(await collection.countDocuments(), 2);
    }
  );

  await suite.test(
    '15. Preservation: Existing legacy records without wabaId or providerTemplateId are preserved intact',
    async () => {
      const collection = mongoose.connection.collection('templates');
      const tenantId = new Types.ObjectId();
      const legacyDocId = new Types.ObjectId();

      // Seed a legacy custom template with no wabaId and no providerTemplateId
      await collection.insertOne({
        _id: legacyDocId,
        tenantId,
        name: 'legacy_custom_notice',
        language: 'en_US',
        category: 'UTILITY',
        status: 'DRAFT',
        components: [{ type: 'BODY', text: 'Legacy content' }],
        variableCount: 0,
        createdAt: new Date('2025-01-01'),
        updatedAt: new Date('2025-01-01'),
      });

      // Conflict check must pass (partialFilterExpression protects wabaId-less docs)
      const conflicts = await checkTemplateIndexConflicts();
      assert.strictEqual(conflicts.length, 0);

      // Execute migration
      await applyTemplateIndexMigration({ checkConflicts: true });

      // Verify the legacy document is preserved 100% intact
      const preservedDoc = await collection.findOne({ _id: legacyDocId });
      assert.ok(preservedDoc);
      assert.strictEqual(preservedDoc.name, 'legacy_custom_notice');
      assert.strictEqual(preservedDoc.status, 'DRAFT');
      assert.strictEqual(preservedDoc.wabaId, undefined);
      assert.strictEqual(preservedDoc.providerTemplateId, undefined);
    }
  );

  await suite.test(
    '16. Missing collection in production validation: fails safely and does not report validation as successful',
    async () => {
      const collection = mongoose.connection.collection('templates');
      // Ensure templates collection is completely dropped
      await collection.drop().catch((err: any) => {
        if (err.code !== 26) throw err;
      });

      // Default production validation MUST report invalid when collection does not exist
      const defaultValidation = await validateTemplateIndexes();
      assert.strictEqual(
        defaultValidation.isValid,
        false,
        'Default validation must NOT report valid when templates collection is absent'
      );
      assert.strictEqual(defaultValidation.collectionExists, false);
      assert.ok(
        defaultValidation.reasons.some((r) =>
          r.includes('Collection "templates" does not exist in the database')
        )
      );

      // Startup in validation mode must reject with MIGRATION_REQUIRED
      await assert.rejects(
        ensureTemplateIndexes({ mode: 'validate' }),
        (err: any) => {
          assert.ok(err instanceof TemplateIndexMigrationError);
          assert.strictEqual(err.code, 'MIGRATION_REQUIRED');
          assert.ok(err.message.includes('Collection "templates" does not exist'));
          return true;
        }
      );

      // Explicit allowMissingCollection option permits fresh database initialization
      const freshDbValidation = await validateTemplateIndexes({ allowMissingCollection: true });
      assert.strictEqual(freshDbValidation.isValid, true);
      assert.strictEqual(freshDbValidation.collectionExists, false);
    }
  );

  await suite.test(
    '17. Exact index matching: unexpected compound indexes and non-unique lookups are NEVER dropped',
    async () => {
      const collection = mongoose.connection.collection('templates');

      // Drop clean
      await collection.drop().catch((err: any) => {
        if (err.code !== 26) throw err;
      });

      // Seed documents to verify data preservation across migration
      const testDocId = new Types.ObjectId();
      await collection.insertOne({
        _id: testDocId,
        tenantId: new Types.ObjectId(),
        name: 'sample_preserved_tpl',
        language: 'en_US',
        category: 'MARKETING',
        status: 'APPROVED',
        components: [],
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      const docCountBefore = await collection.countDocuments();

      // 1. Create standard legacy unique index on { tenantId, name, language }
      await collection.createIndex(
        { tenantId: 1, name: 1, language: 1 },
        { name: 'tenantId_1_name_1_language_1', unique: true }
      );

      // 2. Create unexpected custom index with extra field: { tenantId: 1, name: 1, language: 1, category: 1 }
      await collection.createIndex(
        { tenantId: 1, name: 1, language: 1, category: 1 },
        { name: 'custom_extra_field_idx', unique: true }
      );

      // 3. Create unexpected provider index with extra field: { tenantId: 1, providerTemplateId: 1, extraField: 1 }
      await collection.createIndex(
        { tenantId: 1, providerTemplateId: 1, extraField: 1 },
        { name: 'custom_provider_extra_idx' }
      );

      // 4. Create an unrelated custom index: { category: 1, status: 1 }
      await collection.createIndex(
        { category: 1, status: 1 },
        { name: 'unrelated_category_status_idx' }
      );

      // Apply migration
      await applyTemplateIndexMigration({ checkConflicts: true });

      const finalIndexes = await collection.indexes();

      // Legacy unique index MUST be dropped
      const legacyUnique = finalIndexes.find(
        (idx) => idx.name === 'tenantId_1_name_1_language_1' && idx.unique === true
      );
      assert.strictEqual(legacyUnique, undefined, 'Obsolete legacy unique index must be dropped');

      // Unexpected indexes with additional fields MUST be preserved intact!
      const unexpectedCompound = finalIndexes.find((idx) => idx.name === 'custom_extra_field_idx');
      assert.ok(unexpectedCompound, 'Index with extra field must NOT be dropped');
      assert.strictEqual(
        matchesExactIndexKey(unexpectedCompound.key, {
          tenantId: 1,
          name: 1,
          language: 1,
          category: 1,
        }),
        true
      );

      const unexpectedProvider = finalIndexes.find((idx) => idx.name === 'custom_provider_extra_idx');
      assert.ok(unexpectedProvider, 'Provider index with extra field must NOT be dropped');
      assert.strictEqual(
        matchesExactIndexKey(unexpectedProvider.key, {
          tenantId: 1,
          providerTemplateId: 1,
          extraField: 1,
        }),
        true
      );

      // Unrelated index MUST be preserved intact!
      const unrelatedIdx = finalIndexes.find((idx) => idx.name === 'unrelated_category_status_idx');
      assert.ok(unrelatedIdx, 'Unrelated index must NOT be dropped');
      assert.strictEqual(
        matchesExactIndexKey(unrelatedIdx.key, { category: 1, status: 1 }),
        true
      );

      // Replacement indexes must exist
      const wabaIdx = finalIndexes.find((idx) => idx.name === 'tenantId_1_wabaId_1_name_1_language_1');
      assert.ok(wabaIdx, 'Replacement compound WABA index must exist');
      assert.strictEqual(wabaIdx.unique, true);

      // Verify documents remained completely unchanged
      const docCountAfter = await collection.countDocuments();
      assert.strictEqual(docCountAfter, docCountBefore, 'Documents must remain intact');
      const preservedDoc = await collection.findOne({ _id: testDocId });
      assert.ok(preservedDoc);
      assert.strictEqual(preservedDoc.name, 'sample_preserved_tpl');
    }
  );

  await suite.test(
    '18. Index creation failure after legacy index drop provides clear recovery instructions and halts with non-zero exit status',
    async () => {
      const collection = mongoose.connection.collection('templates');
      await collection.drop().catch((err: any) => {
        if (err.code !== 26) throw err;
      });

      // Seed document to verify preservation during failure
      const failDocId = new Types.ObjectId();
      await collection.insertOne({
        _id: failDocId,
        tenantId: new Types.ObjectId(),
        name: 'sample_before_fail',
        language: 'en_US',
        category: 'UTILITY',
        status: 'APPROVED',
        components: [],
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      // Create legacy unique index
      await collection.createIndex(
        { tenantId: 1, name: 1, language: 1 },
        { name: 'tenantId_1_name_1_language_1', unique: true }
      );

      // Mock Template.createIndexes to simulate a failure during index creation
      const origCreateIndexes = Template.createIndexes.bind(Template);
      (Template as any).createIndexes = async () => {
        throw new Error('Simulated index build constraint failure');
      };

      try {
        await assert.rejects(
          applyTemplateIndexMigration(),
          (err: any) => {
            assert.ok(err instanceof TemplateIndexMigrationError);
            assert.strictEqual(err.code, 'INDEX_CREATION_FAILED');
            assert.ok(err.message.includes('PARTIAL STATE REPORT:'));
            assert.ok(err.message.includes('tenantId_1_name_1_language_1'));
            assert.ok(err.message.includes('Recovery Instructions:'));
            assert.ok(err.message.includes('npm run migrate:templates -- --apply'));
            assert.ok(err.message.includes('writes remain paused'));
            assert.ok(err.message.includes('documents remain preserved'));
            return true;
          }
        );

        // CLI runMigration must also capture the recovery error and return exitCode 1
        const cliResult = await runMigration(['--apply'], {
          mongoUri: mongod.getUri(),
          disconnectOnFinish: false,
        });
        assert.strictEqual(cliResult.success, false);
        assert.strictEqual(cliResult.exitCode, 1);
        assert.ok(cliResult.error?.includes('PARTIAL STATE REPORT:'));
        assert.ok(cliResult.error?.includes('Recovery Instructions:'));

        // Verify document remained intact
        const preservedDoc = await collection.findOne({ _id: failDocId });
        assert.ok(preservedDoc);
        assert.strictEqual(preservedDoc.name, 'sample_before_fail');
      } finally {
        Template.createIndexes = origCreateIndexes;
      }
    }
  );

  await suite.test(
    '19. Connection failure cleanup: runMigration handles connection errors gracefully and attempts cleanup',
    async () => {
      // Disconnect first so runMigration attempts a fresh connection
      if (mongoose.connection.readyState !== 0) {
        await mongoose.disconnect();
      }

      try {
        // Test invalid MongoDB URI with fast timeout
        const badUri = 'mongodb://127.0.0.1:1/nonexistent_test_db?serverSelectionTimeoutMS=200';

        const result = await runMigration(['--dry-run'], {
          mongoUri: badUri,
          disconnectOnFinish: true,
        });

        assert.strictEqual(result.success, false);
        assert.strictEqual(result.exitCode, 1);
        assert.ok(result.error);
        assert.strictEqual(
          mongoose.connection.readyState,
          0,
          'Mongoose connection must be closed/idle after connection failure'
        );
      } finally {
        // Reconnect to test suite mongod
        if (mongoose.connection.readyState === 0) {
          await mongoose.connect(mongod.getUri(), { autoIndex: false, autoCreate: false });
        }
      }
    }
  );

  await suite.test(
    '20. Custom partial indexes on provider or WABA keys are preserved and reported, not dropped',
    async () => {
      const collection = mongoose.connection.collection('templates');
      await collection.drop().catch((err: any) => {
        if (err.code !== 26) throw err;
      });

      const seedDocId = new Types.ObjectId();
      await collection.insertOne({
        _id: seedDocId,
        tenantId: new Types.ObjectId(),
        name: 'custom_partial_sample',
        language: 'en_US',
        category: 'MARKETING',
        status: 'APPROVED',
        components: [],
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      // 1. Explicitly recognized legacy provider index lacking partial filter
      await collection.createIndex(
        { tenantId: 1, providerTemplateId: 1 },
        { name: 'legacy_unfiltered_provider_idx' }
      );

      // 2. Custom partial provider index with custom filter: { status: 'APPROVED' }
      await collection.createIndex(
        { tenantId: 1, providerTemplateId: 1 },
        {
          name: 'custom_provider_partial_idx',
          partialFilterExpression: { status: 'APPROVED' },
        }
      );

      // 3. Custom partial WABA index with custom filter: { status: 'APPROVED' }
      await collection.createIndex(
        { tenantId: 1, wabaId: 1, name: 1, language: 1 },
        {
          name: 'custom_waba_partial_idx',
          partialFilterExpression: { status: 'APPROVED' },
        }
      );

      const beforeIndexes = await collection.indexes();
      const legacyIdx = beforeIndexes.find((i) => i.name === 'legacy_unfiltered_provider_idx');
      const customProviderIdx = beforeIndexes.find((i) => i.name === 'custom_provider_partial_idx');
      const customWabaIdx = beforeIndexes.find((i) => i.name === 'custom_waba_partial_idx');

      assert.strictEqual(isLegacyProviderIndex(legacyIdx), true);
      assert.strictEqual(isLegacyProviderIndex(customProviderIdx), false);
      assert.strictEqual(isValidProviderIndex(customProviderIdx), false);
      assert.strictEqual(isLegacyWabaIndex(customWabaIdx), false);
      assert.strictEqual(isValidWabaIndex(customWabaIdx), false);

      // Apply migration
      await applyTemplateIndexMigration({ checkConflicts: true });

      const afterIndexes = await collection.indexes();

      // Legacy un-filtered provider index must be dropped
      const droppedLegacy = afterIndexes.find((i) => i.name === 'legacy_unfiltered_provider_idx');
      assert.strictEqual(droppedLegacy, undefined, 'Recognized legacy un-filtered provider index must be dropped');

      // Custom partial indexes MUST be preserved intact!
      const preservedCustomProvider = afterIndexes.find((i) => i.name === 'custom_provider_partial_idx');
      assert.ok(preservedCustomProvider, 'Custom partial provider index must NOT be dropped');
      assert.deepStrictEqual(preservedCustomProvider.partialFilterExpression, { status: 'APPROVED' });

      const preservedCustomWaba = afterIndexes.find((i) => i.name === 'custom_waba_partial_idx');
      assert.ok(preservedCustomWaba, 'Custom partial WABA index must NOT be dropped');
      assert.deepStrictEqual(preservedCustomWaba.partialFilterExpression, { status: 'APPROVED' });

      // Valid schema replacement indexes must exist
      const schemaWaba = afterIndexes.find(isValidWabaIndex);
      assert.ok(schemaWaba, 'Valid schema compound WABA index must be created');

      // Documents must remain untouched
      const docCount = await collection.countDocuments();
      assert.strictEqual(docCount, 1);
    }
  );

  await suite.test(
    '21. validateTemplateIndexes identifies index matching both complete key pattern and all required options even when a custom partial index shares the same keys',
    async () => {
      const collection = mongoose.connection.collection('templates');
      await collection.drop().catch((err: any) => {
        if (err.code !== 26) throw err;
      });

      // 1. Custom partial index sharing provider key
      await collection.createIndex(
        { tenantId: 1, providerTemplateId: 1 },
        {
          name: 'custom_provider_filter_sharing_key',
          partialFilterExpression: { status: 'APPROVED' },
        }
      );

      // 2. Valid schema provider index
      await collection.createIndex(
        { tenantId: 1, providerTemplateId: 1 },
        {
          name: 'tenantId_1_providerTemplateId_1',
          unique: true,
          partialFilterExpression: { providerTemplateId: { $type: 'string' } },
        }
      );

      // 3. Valid schema WABA index
      await collection.createIndex(
        { tenantId: 1, wabaId: 1, name: 1, language: 1 },
        {
          name: 'tenantId_1_wabaId_1_name_1_language_1',
          unique: true,
          partialFilterExpression: { wabaId: { $type: 'string' } },
        }
      );

      // 4. Secondary lookup index
      await collection.createIndex(
        { tenantId: 1, name: 1, language: 1 },
        { name: 'tenantId_1_name_1_language_1' }
      );

      const validation = await validateTemplateIndexes({ allowMissingCollection: false });
      assert.strictEqual(
        validation.isValid,
        true,
        `Validation should pass because the valid schema index exists: ${validation.reasons.join('; ')}`
      );
      assert.strictEqual(validation.missingIndexes.length, 0);
    }
  );

  await suite.test(
    '22. Production startup in ensureTemplateIndexes blocks mode: apply and prohibits allowMissingCollection: true',
    async () => {
      const originalEnv = process.env.NODE_ENV;
      process.env.NODE_ENV = 'production';

      try {
        // 1. ensureTemplateIndexes with mode: 'apply' must throw AUTOMATIC_MUTATION_DISABLED in production
        await assert.rejects(
          ensureTemplateIndexes({ mode: 'apply' }),
          (err: any) => {
            assert.ok(err instanceof TemplateIndexMigrationError);
            assert.strictEqual(err.code, 'AUTOMATIC_MUTATION_DISABLED');
            assert.ok(err.message.includes('disabled in production'));
            return true;
          }
        );

        // 2. ensureTemplateIndexes in production forces allowMissingCollection: false
        const collection = mongoose.connection.collection('templates');
        await collection.drop().catch((err: any) => {
          if (err.code !== 26) throw err;
        });

        await assert.rejects(
          ensureTemplateIndexes({ allowMissingCollection: true }),
          (err: any) => {
            assert.ok(err instanceof TemplateIndexMigrationError);
            assert.strictEqual(err.code, 'MIGRATION_REQUIRED');
            assert.ok(
              err.message.includes('Collection "templates" does not exist') ||
                err.message.includes('validation failed in production')
            );
            return true;
          }
        );
      } finally {
        process.env.NODE_ENV = originalEnv;
      }
    }
  );

  await suite.test(
    '23. Unexpected database definitions fail validation safely without modifying existing indexes',
    async () => {
      const collection = mongoose.connection.collection('templates');
      await collection.drop().catch((err: any) => {
        if (err.code !== 26) throw err;
      });

      // Create an index on providerTemplateId that is non-unique and lacks partial filter
      await collection.createIndex(
        { tenantId: 1, providerTemplateId: 1 },
        { name: 'bad_provider_idx' }
      );

      const indexesBefore = await collection.indexes();
      const countBefore = indexesBefore.length;

      const validation = await validateTemplateIndexes({ allowMissingCollection: false });
      assert.strictEqual(validation.isValid, false);
      assert.ok(validation.mismatchedIndexes.includes('bad_provider_idx'));
      assert.ok(
        validation.reasons.some((r) =>
          r.includes('bad_provider_idx') && r.includes('lacks required unique constraint')
        )
      );

      // Verify validation was strictly read-only and did not drop or modify indexes
      const indexesAfter = await collection.indexes();
      assert.strictEqual(indexesAfter.length, countBefore);
      assert.ok(indexesAfter.some((i) => i.name === 'bad_provider_idx'));
    }
  );

  await suite.test(
    '24. Unexpected conflicting index definition causes apply migration to abort before any index mutation',
    async () => {
      const collection = mongoose.connection.collection('templates');
      await collection.drop().catch((err: any) => {
        if (err.code !== 26) throw err;
      });

      const seedDocId = new Types.ObjectId();
      await collection.insertOne({
        _id: seedDocId,
        tenantId: new Types.ObjectId(),
        name: 'sample_conflict_doc',
        language: 'en_US',
        category: 'UTILITY',
        status: 'APPROVED',
        components: [],
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      // 1. Create a legacy index that WOULD normally be dropped
      await collection.createIndex(
        { tenantId: 1, name: 1, language: 1 },
        { name: 'tenantId_1_name_1_language_1', unique: true }
      );

      // 2. Create an unexpected conflicting index on providerTemplateId with an incompatible filter
      await collection.createIndex(
        { tenantId: 1, providerTemplateId: 1 },
        {
          name: 'incompatible_provider_type_idx',
          partialFilterExpression: { providerTemplateId: { $type: 'int' } },
        }
      );

      const beforeIndexes = await collection.indexes();
      const countBefore = beforeIndexes.length;

      // applyTemplateIndexMigration must detect the conflict and abort BEFORE dropping any index
      await assert.rejects(
        applyTemplateIndexMigration(),
        (err: any) => {
          assert.ok(err instanceof TemplateIndexMigrationError);
          assert.strictEqual(err.code, 'CONFLICTING_INDEX_DEFINITION');
          assert.ok(err.message.includes('incompatible_provider_type_idx'));
          assert.ok(err.message.includes('Zero indexes were dropped or created'));
          return true;
        }
      );

      // Verify that NO index was dropped (legacy unique index must still exist!)
      const afterIndexes = await collection.indexes();
      assert.strictEqual(afterIndexes.length, countBefore, 'Zero indexes must be dropped on conflict abort');
      const legacyUniqueStillExists = afterIndexes.some(
        (i) => i.name === 'tenantId_1_name_1_language_1' && i.unique === true
      );
      assert.strictEqual(legacyUniqueStillExists, true, 'Legacy unique index must NOT be dropped when preflight aborts');

      // Verify document remains intact
      const doc = await collection.findOne({ _id: seedDocId });
      assert.ok(doc);
      assert.strictEqual(doc.name, 'sample_conflict_doc');

      // Also verify CLI runMigration aborts with exit code 1
      const cliResult = await runMigration(['--apply'], {
        mongoUri: mongod.getUri(),
        disconnectOnFinish: false,
      });
      assert.strictEqual(cliResult.success, false);
      assert.strictEqual(cliResult.exitCode, 1);
      assert.ok(cliResult.error?.includes('CONFLICTING_INDEX_DEFINITION'));
    }
  );

  await suite.test(
    '25. Ambiguous or undefined runtime configuration defaults safely to read-only validation without automatic mutation',
    async () => {
      const originalEnv = process.env.NODE_ENV;
      // Simulate ambiguous / missing environment
      delete process.env.NODE_ENV;

      try {
        // ensureTemplateIndexes with mode: 'apply' must be rejected in ambiguous environments
        await assert.rejects(
          ensureTemplateIndexes({ mode: 'apply' }),
          (err: any) => {
            assert.ok(err instanceof TemplateIndexMigrationError);
            assert.strictEqual(err.code, 'AUTOMATIC_MUTATION_DISABLED');
            return true;
          }
        );

        // Server startup with default options must strictly validate and not mutate
        const collection = mongoose.connection.collection('templates');
        await collection.drop().catch((err: any) => {
          if (err.code !== 26) throw err;
        });

        await assert.rejects(
          ensureTemplateIndexes(),
          (err: any) => {
            assert.ok(err instanceof TemplateIndexMigrationError);
            assert.strictEqual(err.code, 'MIGRATION_REQUIRED');
            return true;
          }
        );
      } finally {
        process.env.NODE_ENV = originalEnv;
      }
    }
  );

  await suite.test(
    '26. Exact partial-filter validation accepts intended definitions and rejects incorrect filters',
    async () => {
      // 1. Provider partial filter exactness
      assert.strictEqual(isExactProviderPartialFilter({ providerTemplateId: { $type: 'string' } }), true);
      // Literal string equality must be rejected (not equivalent to $type: "string")
      assert.strictEqual(isExactProviderPartialFilter({ providerTemplateId: 'string' }), false);
      assert.strictEqual(isExactProviderPartialFilter({ providerTemplateId: { $type: 'int' } }), false);
      assert.strictEqual(isExactProviderPartialFilter({ providerTemplateId: { $exists: true } }), false);
      assert.strictEqual(isExactProviderPartialFilter({ providerTemplateId: { $type: 'string', $gt: 'a' } }), false);
      assert.strictEqual(isExactProviderPartialFilter({ otherField: { $type: 'string' } }), false);
      assert.strictEqual(isExactProviderPartialFilter({ providerTemplateId: { $type: 'string' }, extra: 1 }), false);
      assert.strictEqual(isExactProviderPartialFilter(null), false);
      assert.strictEqual(isExactProviderPartialFilter(undefined), false);

      // Verify isValidProviderIndex rejects literal string equality
      assert.strictEqual(
        isValidProviderIndex({
          key: { tenantId: 1, providerTemplateId: 1 },
          unique: true,
          partialFilterExpression: { providerTemplateId: 'string' },
        }),
        false,
        'isValidProviderIndex must reject literal string equality'
      );

      // 2. WABA partial filter exactness
      assert.strictEqual(isExactWabaPartialFilter({ wabaId: { $type: 'string' } }), true);
      // Literal string equality must be rejected (not equivalent to $type: "string")
      assert.strictEqual(isExactWabaPartialFilter({ wabaId: 'string' }), false);
      assert.strictEqual(isExactWabaPartialFilter({ wabaId: { $type: 'int' } }), false);
      assert.strictEqual(isExactWabaPartialFilter({ wabaId: { $exists: true } }), false);
      assert.strictEqual(isExactWabaPartialFilter({ wabaId: { $type: 'string', $gt: 'a' } }), false);
      assert.strictEqual(isExactWabaPartialFilter({ otherField: { $type: 'string' } }), false);
      assert.strictEqual(isExactWabaPartialFilter({ wabaId: { $type: 'string' }, extra: 1 }), false);
      assert.strictEqual(isExactWabaPartialFilter(null), false);
      assert.strictEqual(isExactWabaPartialFilter(undefined), false);

      // Verify isValidWabaIndex rejects literal string equality
      assert.strictEqual(
        isValidWabaIndex({
          key: { tenantId: 1, wabaId: 1, name: 1, language: 1 },
          unique: true,
          partialFilterExpression: { wabaId: 'string' },
        }),
        false,
        'isValidWabaIndex must reject literal string equality'
      );
    }
  );

  await suite.test(
    '27. Fully provisioned database audit: all required schema indexes are classified as ALREADY PRESENT AND VALID, zero planned creations, and dry-run omits CREATE operations',
    async () => {
      const collection = mongoose.connection.collection('templates');
      await collection.drop().catch((err: any) => {
        if (err.code !== 26) throw err;
      });

      // Provision all 4 schema required indexes
      await collection.createIndex(
        { tenantId: 1, providerTemplateId: 1 },
        {
          name: 'tenantId_1_providerTemplateId_1',
          unique: true,
          partialFilterExpression: { providerTemplateId: { $type: 'string' } },
        }
      );
      await collection.createIndex(
        { tenantId: 1, wabaId: 1, name: 1, language: 1 },
        {
          name: 'tenantId_1_wabaId_1_name_1_language_1',
          unique: true,
          partialFilterExpression: { wabaId: { $type: 'string' } },
        }
      );
      await collection.createIndex(
        { tenantId: 1, name: 1, language: 1 },
        { name: 'tenantId_1_name_1_language_1' }
      );
      await collection.createIndex(
        { tenantId: 1, wabaId: 1 },
        { name: 'tenantId_1_wabaId_1' }
      );
      // Plus an unrelated custom index
      await collection.createIndex({ status: 1 }, { name: 'status_1' });

      const indexes = await collection.indexes();
      const countBefore = indexes.length;

      // 1. Audit function check
      const audit = auditTemplateIndexes(indexes);
      assert.strictEqual(audit.allRequiredValid, true);
      assert.strictEqual(audit.plannedCreations.length, 0, 'Zero planned creations for fully provisioned DB');
      assert.strictEqual(audit.plannedDrops.length, 0, 'Zero planned drops when no legacy indexes exist');
      for (const comp of audit.requiredComparisons) {
        assert.strictEqual(
          comp.status,
          'ALREADY PRESENT AND VALID',
          `Index ${comp.spec.id} must be ALREADY PRESENT AND VALID`
        );
      }

      // 2. CLI dry-run execution
      const cliResult = await runMigration(['--dry-run'], {
        mongoUri: mongod.getUri(),
        disconnectOnFinish: false,
      });
      assert.strictEqual(cliResult.success, true);
      assert.strictEqual(cliResult.exitCode, 0);
      assert.strictEqual(cliResult.auditSummary?.plannedCreations.length, 0);
      assert.ok(cliResult.targetDatabase, 'Target database name must be captured');

      // Verify zero mutations
      const indexesAfter = await collection.indexes();
      assert.strictEqual(indexesAfter.length, countBefore, 'Zero index changes during dry-run');
    }
  );

  await suite.test(
    '28. Missing indexes audit: accurately identifies MISSING indexes and lists only missing indexes under planned creations',
    async () => {
      const collection = mongoose.connection.collection('templates');
      await collection.drop().catch((err: any) => {
        if (err.code !== 26) throw err;
      });

      // Provision only the non-unique name lookup index
      await collection.createIndex(
        { tenantId: 1, name: 1, language: 1 },
        { name: 'tenantId_1_name_1_language_1' }
      );

      const indexes = await collection.indexes();
      const audit = auditTemplateIndexes(indexes);

      assert.strictEqual(audit.allRequiredValid, false);
      assert.strictEqual(audit.plannedCreations.length, 3, 'Must plan creation of the 3 missing indexes');

      const nameLookup = audit.requiredComparisons.find((c) => c.spec.id === 'name_lookup');
      assert.strictEqual(nameLookup?.status, 'ALREADY PRESENT AND VALID');

      const wabaUnique = audit.requiredComparisons.find((c) => c.spec.id === 'waba_unique');
      assert.strictEqual(wabaUnique?.status, 'MISSING');

      const providerUnique = audit.requiredComparisons.find((c) => c.spec.id === 'provider_unique');
      assert.strictEqual(providerUnique?.status, 'MISSING');

      const wabaLookup = audit.requiredComparisons.find((c) => c.spec.id === 'waba_lookup');
      assert.strictEqual(wabaLookup?.status, 'MISSING');
    }
  );

  await suite.test(
    '29. Mismatched filters audit: accurately identifies MISMATCHED indexes and rejects non-conforming filters',
    async () => {
      const collection = mongoose.connection.collection('templates');
      await collection.drop().catch((err: any) => {
        if (err.code !== 26) throw err;
      });

      // 1. Provider index with literal string equality instead of $type
      await collection.createIndex(
        { tenantId: 1, providerTemplateId: 1 },
        {
          name: 'literal_provider_idx',
          unique: true,
          partialFilterExpression: { providerTemplateId: 'string' },
        }
      );

      // 2. WABA index with wrong type 'int'
      await collection.createIndex(
        { tenantId: 1, wabaId: 1, name: 1, language: 1 },
        {
          name: 'wrong_type_waba_idx',
          unique: true,
          partialFilterExpression: { wabaId: { $type: 'int' } },
        }
      );

      const indexes = await collection.indexes();
      const audit = auditTemplateIndexes(indexes);

      assert.strictEqual(audit.allRequiredValid, false);

      const providerComp = audit.requiredComparisons.find((c) => c.spec.id === 'provider_unique');
      assert.strictEqual(providerComp?.status, 'MISMATCHED');

      const wabaComp = audit.requiredComparisons.find((c) => c.spec.id === 'waba_unique');
      assert.strictEqual(wabaComp?.status, 'MISMATCHED');
    }
  );

  await suite.test(
    '30. Unexpected conflicting definitions fail closed before any mutations in apply mode',
    async () => {
      const collection = mongoose.connection.collection('templates');
      await collection.drop().catch((err: any) => {
        if (err.code !== 26) throw err;
      });

      // Create an unexpected index on { tenantId: 1, wabaId: 1 } with unique: true (conflicts with non-unique lookup)
      await collection.createIndex(
        { tenantId: 1, wabaId: 1 },
        { name: 'conflicting_unique_waba_lookup', unique: true }
      );

      // Also create a legacy unique index that WOULD normally be dropped
      await collection.createIndex(
        { tenantId: 1, name: 1, language: 1 },
        { name: 'tenantId_1_name_1_language_1', unique: true }
      );

      const beforeIndexes = await collection.indexes();
      const countBefore = beforeIndexes.length;

      // CLI apply migration must detect the conflict and abort with exit code 1
      const cliResult = await runMigration(['--apply'], {
        mongoUri: mongod.getUri(),
        disconnectOnFinish: false,
      });
      assert.strictEqual(cliResult.success, false);
      assert.strictEqual(cliResult.exitCode, 1);
      assert.ok(cliResult.error?.includes('CONFLICTING_INDEX_DEFINITION'));

      // Zero indexes were dropped or created
      const afterIndexes = await collection.indexes();
      assert.strictEqual(afterIndexes.length, countBefore);
      assert.ok(afterIndexes.some((i) => i.name === 'tenantId_1_name_1_language_1' && i.unique === true));
    }
  );

  await suite.test(
    '31. Default (no args) and explicit dry-run modes verify zero mutations on indexes and documents while confirming target database name',
    async () => {
      const collection = mongoose.connection.collection('templates');
      await collection.drop().catch((err: any) => {
        if (err.code !== 26) throw err;
      });

      const docId = new Types.ObjectId();
      await collection.insertOne({
        _id: docId,
        tenantId: new Types.ObjectId(),
        name: 'sample_dry_run_doc',
        language: 'en_US',
        category: 'UTILITY',
        status: 'APPROVED',
        components: [],
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      // Create a legacy unique index
      await collection.createIndex(
        { tenantId: 1, name: 1, language: 1 },
        { name: 'tenantId_1_name_1_language_1', unique: true }
      );

      const countBefore = (await collection.indexes()).length;

      // 1. Default invocation (no args): safe read-only audit
      const defaultResult = await runMigration([], {
        mongoUri: mongod.getUri(),
        disconnectOnFinish: false,
      });
      assert.strictEqual(defaultResult.success, true);
      assert.strictEqual(defaultResult.exitCode, 0);
      assert.strictEqual(defaultResult.mode, 'dry-run');
      assert.ok(defaultResult.targetDatabase, 'Target database must be reported');

      // 2. Explicit --dry-run invocation
      const dryRunResult = await runMigration(['--dry-run'], {
        mongoUri: mongod.getUri(),
        disconnectOnFinish: false,
      });
      assert.strictEqual(dryRunResult.success, true);
      assert.strictEqual(dryRunResult.exitCode, 0);
      assert.strictEqual(dryRunResult.mode, 'dry-run');

      // Zero modifications
      const indexesAfter = await collection.indexes();
      assert.strictEqual(indexesAfter.length, countBefore, 'Zero indexes dropped or created');

      const doc = await collection.findOne({ _id: docId });
      assert.ok(doc);
      assert.strictEqual(doc.name, 'sample_dry_run_doc');
    }
  );
});

