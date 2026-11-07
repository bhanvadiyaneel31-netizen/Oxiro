import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose, { Types } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

import {
  Tenant,
  Contact,
  Conversation,
  FollowUp,
  Agent,
  ConversationNote,
  applyFollowUpIndexMigration,
  auditFollowUpIndexes,
  checkFollowUpIndexConflicts,
  validateFollowUpIndexes,
  isLegacyFollowUpIdempotencyIndex,
  isValidFollowUpIdempotencyIndex,
  FollowUpIndexMigrationError,
} from '../src/models';
import { followUpService } from '../src/services/response/followUp.service';
import { runFollowUpMigration, parseFollowUpMigrationArgs } from '../scripts/migrate_followup_indexes';

/**
 * ============================================================================
 * FOLLOW-UP IDEMPOTENCY & PARTIAL UNIQUE INDEX MIGRATION TEST SUITE
 * ============================================================================
 * Verifies:
 * 1. Safe, non-destructive index migration from legacy sparse index to partial unique index.
 * 2. Ability for multiple follow-ups without an idempotency key (or null/undefined) to coexist per tenant.
 * 3. Rescheduling existing follow-up preserves _id and updates dueAt.
 * 4. Saving a follow-up note / conversation note.
 * 5. Scheduling another follow-up for the same contact/tenant without collision.
 * 6. Marking a follow-up completed idempotently.
 * 7. Retrying the same idempotent request returns the existing task without duplicate creation.
 * 8. Attempting duplicate non-null idempotency keys for the same tenant is rejected or deduplicated.
 * 9. Two different tenants can use the same idempotency key independently without collision.
 * ============================================================================
 */

test('▶ Follow-up Idempotency & Partial Unique Index Migration Suite', async (suite) => {
  let mongod: MongoMemoryServer;
  let tenantAId: Types.ObjectId;
  let tenantBId: Types.ObjectId;
  let contactAId: Types.ObjectId;
  let contactBId: Types.ObjectId;
  let convAId: Types.ObjectId;
  let convBId: Types.ObjectId;

  suite.before(async () => {
    mongod = await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri(), {
      autoIndex: false,
      autoCreate: false,
    });

    tenantAId = new Types.ObjectId();
    tenantBId = new Types.ObjectId();

    await Tenant.create([
      { _id: tenantAId, name: 'Tenant A', slug: `tenant-a-${Date.now()}`, status: 'ACTIVE' },
      { _id: tenantBId, name: 'Tenant B', slug: `tenant-beta-${Date.now()}`, status: 'ACTIVE' },
    ]);

    contactAId = new Types.ObjectId();
    contactBId = new Types.ObjectId();

    await Contact.create([
      { _id: contactAId, tenantId: tenantAId, name: 'Alice Smith', phone: '+15551001001' },
      { _id: contactBId, tenantId: tenantBId, name: 'Bob Jones', phone: '+15552002002' },
    ]);

    convAId = new Types.ObjectId();
    convBId = new Types.ObjectId();
    const whatsappNumberA = new Types.ObjectId();
    const whatsappNumberB = new Types.ObjectId();

    await Conversation.create([
      { _id: convAId, tenantId: tenantAId, contactId: contactAId, whatsappNumberId: whatsappNumberA, status: 'OPEN', channel: 'WHATSAPP' },
      { _id: convBId, tenantId: tenantBId, contactId: contactBId, whatsappNumberId: whatsappNumberB, status: 'OPEN', channel: 'WHATSAPP' },
    ]);
  });

  suite.after(async () => {
    await mongoose.disconnect();
    await mongod.stop();
  });

  await suite.test('0. Migration CLI argument parser strictly validates flags', async () => {
    const defaultArgs = parseFollowUpMigrationArgs([]);
    assert.strictEqual(defaultArgs.valid, true);
    assert.strictEqual(defaultArgs.args?.mode, 'dry-run');

    const dryRunArgs = parseFollowUpMigrationArgs(['--dry-run']);
    assert.strictEqual(dryRunArgs.valid, true);
    assert.strictEqual(dryRunArgs.args?.mode, 'dry-run');

    const applyArgs = parseFollowUpMigrationArgs(['--apply']);
    assert.strictEqual(applyArgs.valid, true);
    assert.strictEqual(applyArgs.args?.mode, 'apply');

    const conflicting = parseFollowUpMigrationArgs(['--dry-run', '--apply']);
    assert.strictEqual(conflicting.valid, false);
    assert.ok(conflicting.error?.includes('Conflicting arguments'));

    const unknown = parseFollowUpMigrationArgs(['--invalid-flag']);
    assert.strictEqual(unknown.valid, false);
    assert.ok(unknown.error?.includes('Unknown argument'));
  });

  await suite.test('0.1. Reproduce and safely migrate legacy sparse index to partial unique index', async () => {
    const collection = mongoose.connection.collection('followups');

    // Create legacy index simulating old schema: { tenantId: 1, idempotencyKey: 1 }, { unique: true, sparse: true }
    await collection.createIndex(
      { tenantId: 1, idempotencyKey: 1 },
      { unique: true, sparse: true, name: 'tenantId_1_idempotencyKey_1' }
    );

    // Verify audit detects legacy index
    const auditBefore = await auditFollowUpIndexes();
    assert.strictEqual(auditBefore.legacyIndexes.length, 1);
    assert.strictEqual(auditBefore.hasValidIndex, false);
    assert.strictEqual(auditBefore.requiresMigration, true);

    // Insert first follow-up with idempotencyKey: null
    await collection.insertOne({
      _id: new Types.ObjectId(),
      tenantId: tenantAId,
      contactId: contactAId,
      conversationId: convAId,
      title: 'Initial Follow-up',
      dueAt: new Date(Date.now() + 3600000),
      priority: 'MEDIUM',
      status: 'PENDING',
      type: 'MANUAL_FOLLOWUP',
      idempotencyKey: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    // Attempting a second insert with idempotencyKey: null under legacy sparse compound index fails with E11000
    await assert.rejects(
      collection.insertOne({
        _id: new Types.ObjectId(),
        tenantId: tenantAId,
        contactId: contactAId,
        conversationId: convAId,
        title: 'Second Follow-up Under Legacy Index',
        dueAt: new Date(Date.now() + 7200000),
        priority: 'HIGH',
        status: 'PENDING',
        type: 'MANUAL_FOLLOWUP',
        idempotencyKey: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
      (err: any) => {
        assert.strictEqual(err.code, 11000, 'Legacy compound sparse index erroneously rejected second null key');
        return true;
      }
    );

    // Run dry-run migration - ensures no mutation happens
    const dryRunResult = await runFollowUpMigration({ mode: 'dry-run' });
    assert.strictEqual(dryRunResult.success, true);
    assert.strictEqual(dryRunResult.mode, 'dry-run');

    const auditStillLegacy = await auditFollowUpIndexes();
    assert.strictEqual(auditStillLegacy.legacyIndexes.length, 1, 'Dry run must not alter indexes');

    // Apply migration
    const applyResult = await runFollowUpMigration({ mode: 'apply' });
    assert.strictEqual(applyResult.success, true);
    assert.strictEqual(applyResult.mode, 'apply');

    // Verify new index is active and valid
    const auditAfter = await auditFollowUpIndexes();
    assert.strictEqual(auditAfter.legacyIndexes.length, 0);
    assert.strictEqual(auditAfter.hasValidIndex, true);
    assert.strictEqual(auditAfter.requiresMigration, false);

    // Clean up collection documents for operational scenarios
    await collection.deleteMany({});
  });

  await suite.test('1 & 2. Create first follow-up and second follow-up for same tenant without idempotency keys', async () => {
    // 1. Create first follow-up for tenant A
    const first = await followUpService.createFollowUp({
      tenantId: tenantAId,
      contactId: contactAId,
      conversationId: convAId,
      title: 'First Customer Follow-up',
      dueAt: new Date(Date.now() + 86400000),
      priority: 'MEDIUM',
    });

    assert.ok(first._id);
    assert.strictEqual(first.title, 'First Customer Follow-up');
    assert.strictEqual(first.idempotencyKey, undefined);

    // 2. Create second follow-up for tenant A without an idempotency key (must NOT collide with E11000)
    const second = await followUpService.createFollowUp({
      tenantId: tenantAId,
      contactId: contactAId,
      conversationId: convAId,
      title: 'Second Customer Follow-up',
      dueAt: new Date(Date.now() + 172800000),
      priority: 'HIGH',
    });

    assert.ok(second._id);
    assert.notStrictEqual(String(second._id), String(first._id));
    assert.strictEqual(second.title, 'Second Customer Follow-up');
    assert.strictEqual(second.idempotencyKey, undefined);

    // Verify both exist simultaneously in the database
    const totalTenantAFollowUps = await FollowUp.countDocuments({ tenantId: tenantAId });
    assert.strictEqual(totalTenantAFollowUps, 2, 'Both follow-ups must coexist without collision');
  });

  await suite.test('3. Reschedule an existing follow-up preserving original document ID', async () => {
    const list = await followUpService.listFollowUps(tenantAId);
    assert.ok(list.followUps.length >= 2);
    const target = list.followUps[0];
    const originalId = String(target._id);

    const rescheduledDate = new Date(Date.now() + 259200000); // 3 days ahead
    const updated = await followUpService.updateFollowUp(tenantAId, originalId, {
      dueAt: rescheduledDate,
    });

    assert.ok(updated);
    assert.strictEqual(String(updated._id), originalId, 'Task identifier must be preserved during reschedule');
    assert.strictEqual(new Date(updated.dueAt).getTime(), rescheduledDate.getTime());

    // Verify count did not increase
    const countAfter = await FollowUp.countDocuments({ tenantId: tenantAId });
    assert.strictEqual(countAfter, list.total, 'Rescheduling must update existing document, not insert a duplicate');
  });

  await suite.test('4. Save a follow-up note', async () => {
    const note = await ConversationNote.create({
      tenantId: tenantAId,
      conversationId: convAId,
      authorId: new Types.ObjectId(),
      authorName: 'Agent Alice',
      body: 'Customer requested a callback regarding package pricing.',
    });

    assert.ok(note._id);
    assert.strictEqual(note.body, 'Customer requested a callback regarding package pricing.');
  });

  await suite.test('5. Schedule another follow-up for the same contact', async () => {
    const third = await followUpService.createFollowUp({
      tenantId: tenantAId,
      contactId: contactAId,
      conversationId: convAId,
      title: 'Follow-up regarding quotation',
      dueAt: new Date(Date.now() + 345600000),
      priority: 'URGENT',
    });

    assert.ok(third._id);
    const total = await FollowUp.countDocuments({ tenantId: tenantAId });
    assert.strictEqual(total, 3);
  });

  await suite.test('6. Mark a follow-up completed idempotently', async () => {
    const list = await followUpService.listFollowUps(tenantAId, { filter: 'pending' });
    const target = list.followUps[0];

    const completed = await followUpService.completeFollowUp(
      tenantAId,
      String(target._id),
      new Types.ObjectId(),
      'Discussed quotation and customer agreed to proposal'
    );

    assert.ok(completed);
    assert.strictEqual(completed.status, 'COMPLETED');
    assert.strictEqual(completed.completionNotes, 'Discussed quotation and customer agreed to proposal');
    assert.ok(completed.completedAt);

    // Retrying complete on already completed task is idempotent
    const retryCompleted = await followUpService.completeFollowUp(tenantAId, String(target._id));
    assert.ok(retryCompleted);
    assert.strictEqual(retryCompleted.status, 'COMPLETED');
  });

  await suite.test('7 & 8. Retry the same idempotent request & deduplicate key for same tenant', async () => {
    const testKey = `test-idempotency-key-${Date.now()}`;

    // First request with idempotency key
    const initial = await followUpService.createFollowUp({
      tenantId: tenantAId,
      contactId: contactAId,
      conversationId: convAId,
      title: 'Contract Signing Follow-up',
      dueAt: new Date(Date.now() + 400000000),
      priority: 'HIGH',
      idempotencyKey: testKey,
    });

    assert.ok(initial._id);
    assert.strictEqual(initial.idempotencyKey, testKey);

    // Second request with EXACT same key returns existing record without creating duplicate
    const duplicateRequest = await followUpService.createFollowUp({
      tenantId: tenantAId,
      contactId: contactAId,
      conversationId: convAId,
      title: 'Contract Signing Follow-up',
      dueAt: new Date(Date.now() + 400000000),
      priority: 'HIGH',
      idempotencyKey: testKey,
    });

    assert.strictEqual(String(duplicateRequest._id), String(initial._id), 'Idempotent request must return existing record');

    // Attempting direct MongoDB insert with duplicate key on same tenant fails with E11000
    const collection = mongoose.connection.collection('followups');
    await assert.rejects(
      collection.insertOne({
        _id: new Types.ObjectId(),
        tenantId: tenantAId,
        contactId: contactAId,
        conversationId: convAId,
        title: 'Collision Attempt',
        dueAt: new Date(),
        priority: 'MEDIUM',
        status: 'PENDING',
        type: 'MANUAL_FOLLOWUP',
        idempotencyKey: testKey,
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
      (err: any) => {
        assert.strictEqual(err.code, 11000, 'Duplicate non-null string key on same tenant must be rejected');
        return true;
      }
    );
  });

  await suite.test('9. Use the same valid idempotency key for two different tenants independently', async () => {
    const crossTenantKey = `cross-tenant-shared-key-${Date.now()}`;

    // Tenant A creates with crossTenantKey
    const taskA = await followUpService.createFollowUp({
      tenantId: tenantAId,
      contactId: contactAId,
      conversationId: convAId,
      title: 'Tenant A Follow-up',
      dueAt: new Date(Date.now() + 500000000),
      priority: 'MEDIUM',
      idempotencyKey: crossTenantKey,
    });

    assert.ok(taskA._id);
    assert.strictEqual(String(taskA.tenantId), String(tenantAId));

    // Tenant B creates with the EXACT same crossTenantKey (must succeed without collision)
    const taskB = await followUpService.createFollowUp({
      tenantId: tenantBId,
      contactId: contactBId,
      conversationId: convBId,
      title: 'Tenant B Follow-up',
      dueAt: new Date(Date.now() + 500000000),
      priority: 'MEDIUM',
      idempotencyKey: crossTenantKey,
    });

    assert.ok(taskB._id);
    assert.strictEqual(String(taskB.tenantId), String(tenantBId));
    assert.notStrictEqual(String(taskA._id), String(taskB._id), 'Different tenants must have independent tasks');
  });

  await suite.test('10. Validate follow-up indexes passes in healthy state', async () => {
    const validation = await validateFollowUpIndexes();
    assert.strictEqual(validation.hasValidIndex, true);
    assert.strictEqual(validation.legacyIndexes.length, 0);
  });
});

