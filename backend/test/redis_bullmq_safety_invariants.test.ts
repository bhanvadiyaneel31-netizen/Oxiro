/**
 * ============================================================================
 * REDIS & BULLMQ SAFETY INVARIANTS TEST SUITE
 * ============================================================================
 * Verifies that:
 * 1. Outbound message idempotency is authoritatively anchored in MongoDB,
 *    not Redis, guaranteeing zero duplicate Meta dispatches across queue restarts.
 * 2. Active lease fencing blocks concurrent workers from double-dispatching (IN_PROGRESS).
 * 3. Completed claims return cached responses (ALREADY_COMPLETED) without re-dispatch.
 * 4. Intent binding rejects modified payloads (PAYLOAD_MISMATCH).
 * 5. Production code forbids destructive Redis flush operations (FLUSHALL / FLUSHDB).
 * 6. BullMQ queue namespaces are isolated and non-conflicting.
 * ============================================================================
 */

import { test, describe, before, after } from 'node:test';
import * as assert from 'node:assert';
import mongoose, { Types } from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import * as fs from 'fs';
import * as path from 'path';

import { OutboundIdempotencyService } from '../src/services/outbound/outboundIdempotency.service';
import { OutboundIdempotencyLedger } from '../src/models/OutboundIdempotencyLedger';
import { OUTBOUND_QUEUE_NAME } from '../src/queues/outbound.queue';
import { CAMPAIGN_SCHEDULER_QUEUE_NAME } from '../src/queues/campaignScheduler.queue';
import { assertSafeTestDatabase } from '../../scripts/migrate_test_to_oxiro';

describe('▶ Redis & BullMQ Safety Invariants Suite', () => {
  let replSet: MongoMemoryReplSet;
  let idempotencyService: OutboundIdempotencyService;

  before(async () => {
    replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
    const uri = replSet.getUri('oxiro');
    assertSafeTestDatabase(uri);
    await mongoose.connect(uri);
    idempotencyService = new OutboundIdempotencyService();
  });

  after(async () => {
    await mongoose.disconnect();
    await replSet.stop();
  });

  // --------------------------------------------------------------------------
  // TEST 1: MongoDB Idempotency Ledger is Authoritative (ALREADY_COMPLETED)
  // --------------------------------------------------------------------------
  test('Invariant 1: Completed claim in MongoDB prevents duplicate Meta dispatch', async () => {
    const tenantId = new Types.ObjectId();
    const conversationId = new Types.ObjectId();
    const idempotencyKey = `idem-${Date.now()}-1`;

    const fingerprint = idempotencyService.computeRequestFingerprint({
      tenantId,
      conversationId,
      type: 'TEXT',
      text: 'Hello Meta',
    });

    // 1. Initial claim
    const claimResult = await idempotencyService.acquireClaim({
      tenantId,
      conversationId,
      idempotencyKey,
      requestFingerprint: fingerprint,
    });
    assert.strictEqual(claimResult.status, 'CLAIMED');

    // 2. Mark completed with response payload
    const mockMetaResponse = {
      messaging_product: 'whatsapp',
      contacts: [{ input: '1234567890', wa_id: '1234567890' }],
      messages: [{ id: 'wamid.HBgLMTIzNDU2Nzg5MA==' }],
    };

    await idempotencyService.completeClaim({
      tenantId,
      idempotencyKey,
      claimId: (claimResult as any).claimId,
      responsePayload: mockMetaResponse,
      messageId: 'wamid.HBgLMTIzNDU2Nzg5MA==',
    });

    // 3. Second claim attempt (e.g. queue retry, worker restart, re-dispatch)
    const replayResult = await idempotencyService.acquireClaim({
      tenantId,
      conversationId,
      idempotencyKey,
      requestFingerprint: fingerprint,
    });

    assert.strictEqual(replayResult.status, 'ALREADY_COMPLETED');
    assert.deepStrictEqual((replayResult as any).response, mockMetaResponse);
  });

  // --------------------------------------------------------------------------
  // TEST 2: Active Lease Fencing (IN_PROGRESS prevents concurrent dispatch)
  // --------------------------------------------------------------------------
  test('Invariant 2: Active worker lease fences concurrent attempts (IN_PROGRESS)', async () => {
    const tenantId = new Types.ObjectId();
    const conversationId = new Types.ObjectId();
    const idempotencyKey = `idem-${Date.now()}-2`;

    const fingerprint = idempotencyService.computeRequestFingerprint({
      tenantId,
      conversationId,
      type: 'TEXT',
      text: 'Concurrent Dispatch Test',
    });

    // Worker 1 acquires claim with 60s lease
    const claim1 = await idempotencyService.acquireClaim({
      tenantId,
      conversationId,
      idempotencyKey,
      requestFingerprint: fingerprint,
      leaseDurationMs: 60000,
    });
    assert.strictEqual(claim1.status, 'CLAIMED');

    // Worker 2 attempts concurrent dispatch with the same key
    const claim2 = await idempotencyService.acquireClaim({
      tenantId,
      conversationId,
      idempotencyKey,
      requestFingerprint: fingerprint,
    });

    assert.strictEqual(claim2.status, 'IN_PROGRESS');
    assert.ok((claim2 as any).leaseExpiresAt > new Date());
  });

  // --------------------------------------------------------------------------
  // TEST 3: Intent Binding: Payload Mismatch Rejection
  // --------------------------------------------------------------------------
  test('Invariant 3: Reusing idempotency key with modified payload is rejected', async () => {
    const tenantId = new Types.ObjectId();
    const conversationId = new Types.ObjectId();
    const idempotencyKey = `idem-${Date.now()}-3`;

    const fingerprint1 = idempotencyService.computeRequestFingerprint({
      tenantId,
      conversationId,
      type: 'TEXT',
      text: 'Original Message',
    });

    const fingerprint2 = idempotencyService.computeRequestFingerprint({
      tenantId,
      conversationId,
      type: 'TEXT',
      text: 'Tampered Message Content',
    });

    await idempotencyService.acquireClaim({
      tenantId,
      conversationId,
      idempotencyKey,
      requestFingerprint: fingerprint1,
    });

    // Replay attempt with modified fingerprint
    const conflictResult = await idempotencyService.acquireClaim({
      tenantId,
      conversationId,
      idempotencyKey,
      requestFingerprint: fingerprint2,
    });

    assert.strictEqual(conflictResult.status, 'PAYLOAD_MISMATCH');
  });

  // --------------------------------------------------------------------------
  // TEST 4: Production Source Code Forbids FLUSHALL / FLUSHDB
  // --------------------------------------------------------------------------
  test('Invariant 4: Runtime codebase contains zero destructive Redis flush calls', () => {
    const srcDir = path.resolve(__dirname, '../src');

    function scanFiles(dir: string): string[] {
      let results: string[] = [];
      const list = fs.readdirSync(dir);
      for (const file of list) {
        const filePath = path.join(dir, file);
        const stat = fs.statSync(filePath);
        if (stat.isDirectory()) {
          results = results.concat(scanFiles(filePath));
        } else if (file.endsWith('.ts') || file.endsWith('.js')) {
          results.push(filePath);
        }
      }
      return results;
    }

    const files = scanFiles(srcDir);
    const flushMatches: string[] = [];

    for (const filePath of files) {
      const content = fs.readFileSync(filePath, 'utf8');
      if (/flushall/i.test(content) || /flushdb/i.test(content)) {
        flushMatches.push(filePath);
      }
    }

    assert.strictEqual(
      flushMatches.length,
      0,
      `Destructive Redis commands found in runtime code: ${flushMatches.join(', ')}`
    );
  });

  // --------------------------------------------------------------------------
  // TEST 5: BullMQ Queue Namespaces are Isolated
  // --------------------------------------------------------------------------
  test('Invariant 5: Queue names are distinct and properly namespaced', () => {
    assert.strictEqual(OUTBOUND_QUEUE_NAME, 'oxiro-outbound');
    assert.strictEqual(CAMPAIGN_SCHEDULER_QUEUE_NAME, 'oxiro-campaign-scheduler');
    assert.notStrictEqual(OUTBOUND_QUEUE_NAME, CAMPAIGN_SCHEDULER_QUEUE_NAME);
  });
});
