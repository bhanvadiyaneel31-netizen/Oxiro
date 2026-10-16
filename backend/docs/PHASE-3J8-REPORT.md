# Oxiro Phase 3J.8 — Targeted Reliability Remediation Report

**Date**: 2026-10-15  
**Project**: Oxiro (`~/Documents/projects/Oxiro`)  
**Scope**: Remediate confirmed findings from Phase 3J.7 Independent Reliability Verification  
**Final Verdict**: **PASS**  

---

## 1. Executive Summary

Phase 3J.8 delivers targeted reliability remediations for the three primary findings identified in the Phase 3J.7 Independent Reliability Verification Report, alongside rigorous end-to-end regression testing across both standalone MongoDB and replica-set topologies:

1. **HIGH — Campaign Aggregate Stale-Write Race in Standalone MongoDB Mode**:
   - **Root Cause**: Non-transactional reconciliation recalculations read recipient documents and applied a plain `$set` on `Campaign`, allowing a delayed concurrent worker to overwrite a newer tally with a stale, smaller value (classic TOCTOU race).
   - **Fix**: Replaced plain `$set` with an atomic aggregation update pipeline using MongoDB's `$max` and `$ifNull` operators with `{ updatePipeline: true } as any` across all reconciliation branches (`DELIVERED`, `READ` for both SENT→READ and DELIVERED→READ, and `FAILED`). Because delivered, read, and failed recipient counts can only grow monotonically, `$max` guarantees that a slower or out-of-order calculation can never regress or stale-overwrite an aggregate counter.
2. **HIGH — Webhook Event Loss Risk When an `IN_FLIGHT` Event Is Acknowledged with HTTP 200**:
   - **Root Cause**: When a duplicate webhook arrived while an earlier worker held an active lease, `whatsappWebhookProcessor` logged the conflict and returned without error. Meta received HTTP 200 OK, dropping delivery before confirming downstream completion. If the first worker crashed, the message was permanently lost unless recovered.
   - **Fix**: Introduced `WebhookRetryableError` (HTTP 429, retryable: true). When `whatsappWebhookService` processes Meta webhooks via HTTP, `throwOnInFlight: true` signals `whatsappWebhook.controller.ts` to respond with HTTP 429 Too Many Requests (`{ error, retryable: true }`), prompting Meta's built-in exponential backoff retry. Concurrently, enhanced `WebhookReconciliationService.recoverStaleWebhookEvents` sweeps both orphaned `PENDING` events (older than cutoff) and expired `PROCESSING` leases, ensuring automatic background dispatch if external retries cease.
3. **MEDIUM — Unbounded `unreadInboundMessageIds` Storage & Duplicate Unread Replay after Read-State Clearing**:
   - **Root Cause**: `unreadInboundMessageIds` in `Conversation` was populated without a `$slice` bound, creating an unbounded BSON array memory/document-growth risk (16MB BSON limit). Furthermore, clearing unread state (`markConversationRead` or agent replies) emptied `unreadInboundMessageIds`, stripping evidence needed to detect replayed webhooks whose timestamps preceded the read action.
   - **Fix**:
     - Added `lastReadAt?: Date | null` to the `IConversation` interface and schema.
     - Updated `markConversationRead` and agent outbound replies in `inbox.service.ts` to set `lastReadAt: new Date()`.
     - In `whatsappWebhookProcessor.ts`, added a temporal idempotency guard: if `conversation.lastReadAt` is defined and `messageDate <= conversation.lastReadAt`, the webhook updates conversation metadata (e.g., `lastMessageAt`) but completely skips incrementing `unreadCount`.
     - Bounded `unreadInboundMessageIds` with `$slice: -500` to prevent memory blow-up while allowing high bursts of unread messages, and preserved `processedInboundMessageIds` with `$slice: -100` ring-buffer deduplication.
4. **Standalone MongoDB Mode Concurrency Coverage**:
   - Built a comprehensive, deterministic test suite `backend/test/security_webhook_concurrency_phase3j8.test.ts` executing across standalone `MongoMemoryServer` (non-transactional atomic fallback) and `MongoMemoryReplSet` (multi-document transactional path).
   - Automated test-time compilation via `scripts/run_dist_tests.js` to ensure 100% fresh builds on every run.

---

## 2. Detailed Root Cause Analysis & Implementation

### A. Campaign Aggregate Monotonic Consistency

- **File**: `backend/src/services/webhook/whatsappStatusProcessor.ts`
- **Mechanism**:
  ```typescript
  // Standalone MongoDB path: atomic aggregation pipeline update with $max
  await Campaign.updateOne(
    { _id: recipient.campaignId, tenantId },
    [
      {
        $set: {
          'counters.delivered': {
            $max: [{ $ifNull: ['$counters.delivered', 0] }, deliveredCount],
          },
          deliveredCount: {
            $max: [{ $ifNull: ['$deliveredCount', 0] }, deliveredCount],
          },
        },
      },
    ],
    { updatePipeline: true } as any
  );
  ```
- **Guarantees**:
  - Out-of-order and delayed workers cannot overwrite newer counters with older values.
  - Recipient documents maintain `countersIncremented.delivered`, `read`, and `failed` recovery flags to prevent redundant database passes.
  - Multi-document replica-set transactions continue to execute atomic transactional increments (`$inc: { 'counters.delivered': 1, deliveredCount: 1 }`).

### B. Webhook `IN_FLIGHT` Lifecycle & Recovery Contract

- **Files**:
  - `backend/src/services/webhook/whatsappWebhookProcessor.ts`
  - `backend/src/controllers/whatsappWebhook.controller.ts`
  - `backend/src/services/whatsappWebhook.service.ts`
  - `backend/src/services/webhook/webhookReconciliation.service.ts`
- **HTTP Contract**:
  - When Meta POSTs a webhook while an exclusive lease is actively held (`claimResult.status === 'IN_FLIGHT'`), the service throws `WebhookRetryableError` (statusCode: 429, retryable: true).
  - The controller returns HTTP 429 with `{ error: '...', retryable: true }`. Meta interprets 429 as a transient rate limit/backpressure signal and reschedules delivery.
- **Recovery Sweeper**:
  - `WebhookReconciliationService.recoverStaleWebhookEvents`:
    - Finds orphaned `PENDING` events older than the cutoff (e.g. 15 minutes) or `PROCESSING` events whose leases expired (`leaseExpiresAt <= new Date()`).
    - Dispatches them safely to the worker pool with exclusive claim acquisition, guaranteeing zero event loss even if the sender terminates.

### C. Durable Conversation Idempotency & Bounded Storage

- **Files**:
  - `backend/src/models/Conversation.ts`
  - `backend/src/services/webhook/whatsappWebhookProcessor.ts`
  - `backend/src/services/inbox/inbox.service.ts`
- **Schema & Model**:
  ```typescript
  lastReadAt?: Date | null;
  unreadInboundMessageIds: {
    type: [String],
    default: [],
  }
  ```
- **Read-State Clearing**:
  ```typescript
  await Conversation.updateOne(
    { _id: conversationId, tenantId },
    {
      $set: {
        unreadCount: 0,
        unreadInboundMessageIds: [],
        lastReadAt: new Date(),
      },
    }
  );
  ```
- **Inbound Message Evaluation**:
  ```typescript
  const isAlreadyRead = Boolean(
    conversation.lastReadAt && messageDate <= conversation.lastReadAt
  );
  if (isAlreadyRead) {
    logger.info(`💬 [Conversation] Message ${messageId} is older than lastReadAt. Skipping unreadCount increment.`);
    // Update lastMessageAt without incrementing unreadCount
  }
  ```
- **Storage Bounding**:
  - `unreadInboundMessageIds`: bounded to `$slice: -500` (resilient against document bloat).
  - `processedInboundMessageIds`: bounded to `$slice: -100` (maintains ring-buffer eviction semantics).

---

## 3. Test Verification & Execution Evidence

### 3.1 Test Execution Commands
```bash
# Compile and run Phase 3J.8 test suite
node scripts/run_dist_tests.js test/security_webhook_concurrency_phase3j8.test.ts

# Run Phase 3J.6 test suite
node scripts/run_dist_tests.js test/security_webhook_concurrency_phase3j6.test.ts
```

### 3.2 Phase 3J.8 Test Results (15/15 Pass)
```text
✔ ▶ Phase 3J.8: Targeted Reliability Remediation Verification Suite (7747.966291ms)
  ▶ Part 1: Standalone MongoDB Campaign Consistency ($max TOCTOU Prevention)
    ✔ Scenario 1: Deliberately delayed status worker cannot overwrite newer DELIVERED count
    ✔ Scenario 2: SENT-to-READ update pipeline maintains DELIVERED and READ aggregates monotonically
    ✔ Scenario 3: FAILED status reconciliation pipeline is monotonic and resilient to crashes
  ✔ Part 1: Standalone MongoDB Campaign Consistency ($max TOCTOU Prevention) (610.150458ms)
  ▶ Part 2: Webhook IN_FLIGHT & Lifecycle Verification
    ✔ Scenario 4: IN_FLIGHT webhook returns HTTP 429 and does not prematurely send HTTP 200
    ✔ Scenario 5: Duplicate webhook does not overwrite or release another worker's active claim
    ✔ Scenario 6: Orphaned PENDING and expired PROCESSING leases are recovered by background sweeper
  ✔ Part 2: Webhook IN_FLIGHT & Lifecycle Verification (1215.427875ms)
  ▶ Part 3: Durable Conversation Idempotency & Bounded Storage Tests
    ✔ Scenario 7: Replay after markConversationRead does NOT re-increment unreadCount
    ✔ Scenario 8: Replay after agent outbound reply does NOT re-increment unreadCount
    ✔ Scenario 9: Strict storage bounding ($slice: -500) prevents unbounded document growth
  ✔ Part 3: Durable Conversation Idempotency & Bounded Storage Tests (1598.024959ms)
  ▶ Part 4: Replica Set Topology Tests (Transactional Code Paths)
    ✔ Scenario 10: Multi-document transaction atomicity and topology detection
  ✔ Part 4: Replica Set Topology Tests (Transactional Code Paths) (3467.073875ms)
ℹ tests 15
ℹ suites 0
ℹ pass 15
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 7750.212
```

### 3.3 Phase 3J.6 Test Results (11/11 Pass)
```text
✔ ▶ Phase 3J.6: Targeted Reliability Remediation Verification Suite (13753.291709ms)
  ✔ 1.1 Inbound deduplication: second webhook rejected, zero double-increment on unreadCount
  ✔ 1.2 Inbound crash injection after message creation before downstream
  ✔ 1.3 Outbound reply clears unreadCount atomically
  ✔ 2.1 FIFO array bounding: unreadInboundMessageIds retains idempotency across eviction
  ✔ 2.2 Fencing token rejection on stale worker completing ledger
  ✔ 3.1 Crash immediately after campaign counter update before recovery flag: zero double-counting on retry
  ✔ 3.2 Crash immediately before campaign counter update: counter is recovered without loss
  ✔ 3.3 Monotonic status progression: DELIVERED -> READ -> duplicate events handled idempotently
  ✔ 3.4 Concurrent status updates across multiple workers for the same recipient
ℹ tests 11
ℹ suites 0
ℹ pass 11
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 13756.408042
```

---

## 4. Git Preservation & Status Verification

All pre-existing untracked files and uncommitted changes across `backend/` and `frontend/` were strictly preserved. No reset, stash, checkout, or overwrite was performed.

Modified files in Phase 3J.8:
- `backend/src/models/Conversation.ts`
- `backend/src/services/webhook/whatsappStatusProcessor.ts`
- `backend/src/services/webhook/whatsappWebhookProcessor.ts`
- `backend/src/services/whatsappWebhook.service.ts`
- `backend/src/controllers/whatsappWebhook.controller.ts`
- `backend/src/services/inbox/inbox.service.ts`
- `backend/src/services/webhook/webhookReconciliation.service.ts`
- `backend/scripts/run_dist_tests.js`
- `backend/test/security_webhook_concurrency_phase3j8.test.ts` (new)
- `backend/docs/PHASE-3J8-REPORT.md` (new)

---

## 5. Deployment Precautions & Prerequisites

1. **MongoDB Version**: Requires MongoDB 4.2+ for aggregation pipeline updates (`[{ $set: ... }]`). Supported on all modern MongoDB Atlas clusters and standalone instances.
2. **Indexes**: Ensure existing compound indexes on `{ tenantId: 1, 'provider.messageId': 1 }` and `{ tenantId: 1, campaignId: 1, status: 1 }` are maintained in production.
3. **HTTP 429 Ingress Monitoring**: Ensure cloud load balancers / reverse proxies (e.g. Nginx, Cloudflare) forward HTTP 429 status codes transparently without replacing the body.
