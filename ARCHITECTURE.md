# Oxiro WhatsApp SaaS — System Architecture & Implementation Reference

**Document Version**: 2.0.0  
**Last Updated**: October 18, 2026  
**Architecture Spec (Archify)**: [.archify/architecture-oxiro-system-20261006-222816/candidate.json](file:///Users/neelbhanvadiya/Documents/projects/Oxiro/.archify/architecture-oxiro-system-20261006-222816/candidate.json)  
**Interactive Visual Diagram**: [.archify/architecture-oxiro-system-20261006-222816/architecture-oxiro-system.html](file:///Users/neelbhanvadiya/Documents/projects/Oxiro/.archify/architecture-oxiro-system-20261006-222816/architecture-oxiro-system.html)  

---

## 1. System Baseline & Simplified Architecture Workflow

Oxiro is an enterprise-grade multi-tenant WhatsApp SaaS platform connecting businesses to the Meta WhatsApp Business Platform Cloud API.

```text
┌────────────────────────┐
│  USER / TEAM MEMBER    │ (Uses Oxiro Dashboard)
└───────────┬────────────┘
            │
            ▼
┌────────────────────────┐         HTTPS REST          ┌────────────────────────┐
│       FRONTEND         │────────────────────────────▶│      BACKEND API       │
│  (React 19 SPA & UI)   │◀─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ │(Auth • RBAC • Isolation)│
└────────────────────────┘      Live SSE Stream        └───────────┬────────────┘
            ▲                                                      │ Routes & Business Logic
            │                                                      ▼
┌────────────────────────┐                             ┌────────────────────────┐
│      SSE UPDATES       │◀────────────────────────────│    BUSINESS MODULES    │
│(Realtime Notification) │      Change Notification    │(Inbox • Rules • Camp.) │
└────────────────────────┘                             └─────┬────────────┬─────┘
            ▲                                                │            │
            │ State update                                   │            │ Enqueues
            │                                 Authoritative  │            │ Jobs
┌────────────────────────┐                       Storage     │            ▼
│   WEBHOOK PROCESSING   │───────────────────────────────────┤ ┌────────────────────────┐
│(Validation & Deduplica)│                                   ▼ │     REDIS + BULLMQ     │
└────────────────────────┘                             ┌───────────────┐│ (Queues & Distributed) │
            ▲                                          │    MONGODB    │└───────────┬────────────┘
            │ Delivery & Inbound                       │ (Single Truth)│            │ Outbound
            │ Webhooks                                 └───────────────┘            │ Dispatch
            │                                                                       ▼
┌────────────────────────────────────────────────────────────────────────────────────────┐
│                              WHATSAPP / META CLOUD API                                 │
└────────────────────────────────────────────────────────────────────────────────────────┘
```

### The 9 Core System Blocks
1. **User / Team Member**: Interacts with the Oxiro web dashboard to manage campaigns, conversations, automations, and orders.
2. **Frontend**: Modern React 19 Single Page Application providing responsive, accessible user interfaces.
3. **Backend API**: Express API Gateway enforcing authentication (JWT/API Keys), role-based permissions (`ADMIN` vs `AGENT`), and strict tenant isolation (`tenantId`).
4. **Business Modules**: Modular domain services for Team Inbox, Contacts, Campaigns, Templates, Orders, Responses, Follow-ups, and Auto Replies.
5. **MongoDB**: Authoritative primary database store for all 21 tenant-isolated application models and business state.
6. **Redis + BullMQ**: Transient background jobs, outbound dispatch queues, distributed coordination, and atomic rate limiters/cooldowns.
7. **WhatsApp / Meta API**: Meta WhatsApp Business Platform Cloud Graph API v22.0 for outbound message dispatch and delivery event webhooks.
8. **Webhook Processing**: Validates incoming Meta HMAC-SHA256 signatures, deduplicates deliveries via durable claim ledgers, and safely transitions business records.
9. **SSE Updates**: Server-Sent Events broker informing authorized dashboards of persisted data changes, prompting lightweight client refreshes.

---

## 2. Primary End-to-End Workflows

### Workflow 1: Sending a Campaign
```text
User ──▶ Campaign API ──▶ Validation & RBAC ──▶ Campaign & Recipient Records (MongoDB)
                                                        │
Dashboard Refresh ◀── Database Update ◀── Webhook Ingress ◀── Outbound Queue (BullMQ) ──▶ Meta API
```
- **Step 1**: User configures and launches a campaign via the dashboard.
- **Step 2**: Backend validates template status, audience filters, and schedules a 30s cancellation grace window.
- **Step 3**: Authoritative `Campaign` and `CampaignRecipient` records are persisted in MongoDB.
- **Step 4**: Outbound messages are enqueued into BullMQ for rate-limited dispatch to Meta Cloud API.
- **Step 5**: Meta dispatches delivery-status webhooks back to Oxiro.
- **Step 6**: Webhook processor monotonically updates recipient records and increments campaign counters.
- **Step 7**: SSE broadcast alerts the frontend, refreshing the campaign metrics in real-time.

### Workflow 2: Receiving a Customer Message
```text
Customer ──▶ Meta Cloud API ──▶ Webhook Ingress ──▶ HMAC Verification & Claim Fencing
                                                            │
Authorized Dashboard Update ◀── SSE Broadcast ◀── Response / Inbox / Auto-Reply Logic ◀──┘
```
- **Step 1**: Customer sends an inbound message or reply on WhatsApp.
- **Step 2**: Meta Cloud API delivers a webhook to `/webhooks/whatsapp`.
- **Step 3**: Webhook controller validates `X-Hub-Signature-256` HMAC and claims the event in `WebhookEvent`.
- **Step 4**: Inbound processor persists `Message`, evaluates 72-hour campaign attribution, and runs Auto Replies / keyword triggers.
- **Step 5**: Evaluates ReDoS-sandboxed rules, human handoff pauses, and creates `Response` or `FollowUp` tasks.
- **Step 6**: SSE event streams to active agents assigned to that tenant's Team Inbox.

### Workflow 3: Shared Infrastructure & Strict Tenant Isolation
```text
Dashboard ──▶ Authenticated API (JWT) ──▶ Tenant Filter ({ tenantId }) ──▶ MongoDB ──▶ Scoped Response ──▶ Dashboard
```
- **Tenant Isolation Guarantee**: All dashboards query the single shared MongoDB database through the authenticated API. Every database operation, aggregation pipeline, worker job, and cache key strictly injects `{ tenantId }`. Shared infrastructure never allows cross-tenant data access or information leakage.

---

## 3. Current Development Lifecycle & Project Status

### A. Compact Project Status
- **Completed Modules**: Authentication & Identity, Workspace Dashboard, Team Inbox & Conversations, Contacts & Customer 360, Campaigns & Broadcasts, WhatsApp Templates, Customer Segments, Orders & Commerce, Settings/Channel/Onboarding, Responses & Follow-ups, and Auto Replies & Keyword Triggers. (All verified against current source code and automated test suites).
- **Current Task**: Campaign Reconciliation correctness audit and remediation (verifying counter invariants & status monotonicity).
- **Next Task**: Reports & Analytics implementation (scheduled immediately after reconciliation verification is finalized).
- **Deferred Tasks**: External Meta Tech Provider App Review and Business Verification (pending live production deployment).

### B. Task Card: Campaign Reconciliation

> [!IMPORTANT]
> ### Task Card: Campaign Reconciliation — In Progress
>
> **Purpose**:
> - Rebuild campaign counters from authoritative recipient records.
> - Ensure `REPLIED` recipients are counted correctly across cumulative `sent`, `delivered`, and `replied` funnels.
> - Prevent duplicate events or late status updates from corrupting counters.
> - Preserve tenant isolation and concurrency safety across workers.
> - Add regression tests and verify the backend build.
>
> **Completion Gate**:
> - [x] Targeted reconciliation tests pass (`campaign_reconciliation_invariants.test.ts` — 8/8 pass).
> - [x] Related webhook status tests pass (`security_webhook_concurrency_phase3j12.test.ts` — 11/11 pass, `whatsapp_delivery_status.test.ts` — 9/9 pass).
> - [x] Backend build passes (`npm run build` — 0 errors).
> - [x] Full test suites pass (`npm test` backend 28/28 suites, frontend 14/14 suites).
> - [x] Remaining risks and invariant edge cases documented.
>
> **Verification Status**:
> All implementation and test verification criteria are satisfied. Task card is maintained as *In Progress* pending formal acceptance gate review.

---

## 4. Archify Integration & Visual Topology

Archify manages the interactive, SVG-rendered system architecture diagram in this repository.

### Workflow & CLI
Archify runs via the Node.js runner located at `~/.agents/skills/archify/bin/archify.mjs`:
- **Validation**: `node ~/.agents/skills/archify/bin/archify.mjs validate architecture <candidate.json> --repo-root <path>`
- **Delivery**: `node ~/.agents/skills/archify/bin/archify.mjs deliver architecture <candidate.json> <output.html> --quality showcase --repo-root <path>`
- **Finalization & Proof**: `node ~/.agents/skills/archify/bin/archify.mjs finalize architecture <candidate.json> <output.html> --quality showcase --repo-root <path>`
- **Integrity Checks**: `node ~/.agents/skills/archify/bin/archify.mjs check <output.html>` and `browser-check <output.html>`

### Diagram Artifacts & Git Provenance
- Specification: [.archify/architecture-oxiro-system-20261006-222816/candidate.json](file:///Users/neelbhanvadiya/Documents/projects/Oxiro/.archify/architecture-oxiro-system-20261006-222816/candidate.json)
- Standalone HTML Artifact: [.archify/architecture-oxiro-system-20261006-222816/architecture-oxiro-system.html](file:///Users/neelbhanvadiya/Documents/projects/Oxiro/.archify/architecture-oxiro-system-20261006-222816/architecture-oxiro-system.html)
- Provenance Receipts: `architecture-oxiro-system.delivery.json`, `architecture-oxiro-system.finalize.json`, `architecture-oxiro-system.finalize-summary.json`, and `architecture-oxiro-system.browser-check.json`.
- **Git Provenance Distinction**: The pinned revision `05ac4f8189ced1c7d779dc2d0f07a7bac5c6240c` is the committed Git base used by Archify for source verification. The documented system additionally encompasses active uncommitted working-tree application changes (`Responses & Follow-ups`, `Auto Replies & Keyword Triggers`, `Campaign Reconciliation`, and `Compliance routes`).

---

## 5. Module Inventory & Actual Implementation Status

| # | Module | Backend Services & Controllers | Frontend Components | Status | Verification & Notes |
|---|---|---|---|---|---|
| 1 | **Authentication & Identity** | `auth.routes.ts`, `auth.middleware.ts`, `User.ts`, `Tenant.ts` | `AuthView.tsx`, `AuthContext.tsx` | **ACTIVE** | `security_auth.test.ts` (JWT, API keys, ADMIN/AGENT RBAC) |
| 2 | **Workspace Dashboard** | `order.routes.ts` (`/revenue/summary`), `inbox.routes.ts`, `whatsapp.onboarding.ts` | `DashboardView.tsx` | **ACTIVE** | `dashboard.test.tsx` (Revenue KPIs, active conversations, channel status) |
| 3 | **Team Inbox & Conversations** | `inbox.routes.ts`, `inbox.service.ts`, `inboxEvents.service.ts`, `conversationHandoff.service.ts` | `TeamInbox.tsx`, `ChatPanel.tsx`, `MessageComposer.tsx` | **ACTIVE** | `team_inbox.ts`, `chat.test.tsx` (SSE streaming, human handoff bot pause) |
| 4 | **Contacts & Customer 360** | `contact.routes.ts`, `contact.controller.ts`, `Contact.ts` | `ContactsView.tsx`, `ContactDrawer.tsx` | **ACTIVE** | `customer_360.ts`, `contacts.test.tsx` (Opt-out ledger, 360 profile) |
| 5 | **Campaigns & Broadcasts** | `campaign.routes.ts`, `campaign.service.ts`, `campaignScheduler.service.ts`, `campaignReconciliation.service.ts` | `CampaignsView.tsx`, `CampaignDrawer.tsx` | **ACTIVE** | `campaign_scheduling.test.ts`, `campaigns.test.tsx`, `campaign_reconciliation_invariants.test.ts` (Counters rebuild, 30s grace window) |
| 6 | **WhatsApp Templates** | `template.routes.ts`, `templateSync.service.ts`, `Template.ts` | `TemplatesView.tsx` | **ACTIVE** | `whatsapp_template_sync.test.ts`, `templates.test.tsx` (Meta Graph API sync) |
| 7 | **Customer Segments** | `segment.routes.ts`, `segment.controller.ts`, `Segment.ts` | `SegmentsView.tsx`, `SegmentDrawer.tsx` | **ACTIVE** | `segment_engine.ts`, `segments.test.tsx` (Tag inclusion/exclusion, live preview) |
| 8 | **Orders & Commerce** | `order.routes.ts`, `order.service.ts`, `Order.ts`, `OrderCounter.ts` | `OrdersView.tsx` | **ACTIVE** | `test_orders.ts`, `orders.test.tsx` (Atomic sequence `OX-YYYYMMDD-NNNNNN`) |
| 9 | **Settings, Channel & Onboarding** | `whatsapp.onboarding.ts`, `whatsappPhoneNumber.routes.ts`, `whatsappAccountHealth.service.ts`, `compliance.routes.ts` | `SettingsView.tsx` | **ACTIVE** | `whatsapp_onboarding.test.ts`, `compliance.test.ts`. *Note: Code-level endpoints are implemented; external Meta Tech Provider App Review and Business Verification remain pending manual dashboard actions per `META_WHATSAPP_APPROVAL_CHECKLIST.md`.* |
| 10 | **Responses & Follow-ups** | `response.routes.ts`, `followUp.routes.ts`, `responseCorrelation.service.ts`, `followUp.service.ts` | `ResponsesView.tsx`, `FollowUpModal.tsx` | **ACTIVE** | `responses_and_followup.test.ts`, `responses.test.tsx` (72h correlation, intent/sentiment, tasks) |
| 11 | **Auto Replies & Triggers** | `autoReply.routes.ts`, `autoReply.service.ts`, `AutoReplyRule.ts` | `AutoRepliesView.tsx`, `RuleModal.tsx` | **ACTIVE** | `auto_reply.test.ts`, `autoreplies.test.tsx` (ReDoS VM sandbox, Redis cooldown, dry-run simulation) |
| 12 | **Reports & Analytics** | Planned (`/api/analytics`) — Not implemented in code | Planned (`AnalyticsView.tsx`) — Not implemented | **PLANNED / AUDITED** | Data definitions and API design established during read-only audit turn. No in-repo implementation, tests, or specification files exist yet. |

---

## 6. API Route Catalog

All routes are prefixed with `/api` (except public `/webhooks/whatsapp`). Authenticated routes require `Authorization: Bearer <JWT>` or `X-API-Key: <key>`.

### Authentication (`/api/auth`)
- `POST /register`: Registers tenant & primary ADMIN user.
- `POST /login`: Authenticates user, returns JWT and tenant context.
- `GET /me`: Returns authenticated user profile and tenant information.
- `POST /users`: Provisions new sub-users (ADMIN only).
- `GET /api-keys`: Lists tenant API key previews (ADMIN only).
- `POST /api-keys`: Creates hashed API key (ADMIN only).
- `DELETE /api-keys/:id`: Revokes API key (ADMIN only).

### WhatsApp Cloud API & Webhooks
- `GET /webhooks/whatsapp`: Public Meta challenge verification (`hub.mode`, `hub.verify_token`, `hub.challenge`).
- `POST /webhooks/whatsapp`: Public Meta webhook ingress. Verified by `X-Hub-Signature-256` HMAC-SHA256 raw body digest.
- `GET /api/whatsapp/onboarding/config`: Returns Meta App ID and Embedded Signup configuration (ADMIN only).
- `POST /api/whatsapp/onboarding/exchange`: Exchanges Meta OAuth code for system access token (ADMIN only).
- `GET /api/whatsapp/onboarding/status`: Checks WABA connection status (ADMIN only).
- `POST /api/whatsapp/onboarding/health-check`: On-demand credential and token health probe (ADMIN only).
- `GET /api/whatsapp/phone-numbers`: Lists registered WABA phone numbers (ADMIN only).
- `POST /api/whatsapp/phone-numbers/register`: Submits 2FA registration PIN to Meta Cloud API (ADMIN only).
- `POST /api/whatsapp/send-text`: Sends outbound session text message (Auth).
- `POST /api/whatsapp/send-template`: Sends pre-approved outbound template message (Auth).

### Meta Compliance & Data Deletion (`/api/compliance`)
- `GET /api/compliance/privacy-policy`: Public HTML Privacy Policy.
- `GET /api/compliance/terms`: Public HTML Terms of Service.
- `POST /api/compliance/data-deletion`: Public endpoint receiving signed Meta Data Deletion requests.
- `GET /api/compliance/data-deletion-status/:code`: Public status endpoint for tracked deletion requests.

### Campaigns & Scheduling (`/api/campaigns`)
- `GET /`: Lists campaigns with filtering and pagination (Auth).
- `POST /`: Creates draft campaign (ADMIN only).
- `GET /:id`: Retrieves campaign details with embedded `counters` (Auth).
- `PUT /:id`: Updates draft campaign parameters (ADMIN only).
- `POST /:id/test-send`: Sends test dispatch to single recipient (ADMIN only).
- `POST /:id/schedule`: Schedules campaign for future execution (ADMIN only).
- `POST /:id/launch`: Initiates dispatch with 30s undo grace window (ADMIN only).
- `POST /:id/pause`: Pauses active dispatch (ADMIN only).
- `POST /:id/resume`: Resumes paused dispatch (ADMIN only).
- `POST /:id/cancel`: Cancels scheduled or running campaign (ADMIN only).
- `GET /:id/recipients`: Lists campaign recipient records with status (Auth).
- `POST /:id/reconcile`: Rebuilds counters authoritatively from `CampaignRecipient` (ADMIN only).

### Team Inbox & Realtime Events (`/api/inbox`)
- `GET /conversations`: Lists conversations with filter by status (`OPEN`/`CLOSED`) and assignment (Auth).
- `GET /conversations/:id`: Returns conversation details and customer profile (Auth).
- `GET /conversations/:id/messages`: Paginated message thread history (Auth).
- `POST /conversations/:id/messages`: Sends human agent reply; automatically pauses bot for 30m (Auth).
- `PATCH /conversations/:id/assign`: Assigns conversation to agent (Auth).
- `PATCH /conversations/:id/resolve`: Closes conversation, calculates `resolutionTimeSeconds` (Auth).
- `PATCH /conversations/:id/reopen`: Reopens closed conversation (Auth).
- `POST /conversations/:id/notes`: Adds internal team note (Auth).
- `GET /events`: Server-Sent Events stream (`text/event-stream`) broadcasting real-time updates (Auth).
- `GET /canned-responses`: Lists saved canned responses (Auth).
- `POST /canned-responses`: Creates canned response shortcut (ADMIN only).

### Responses & Follow-ups (`/api/responses` & `/api/follow-ups`)
- `GET /api/responses`: Lists classified inbound responses with intent/sentiment filters (Auth).
- `GET /api/responses/stats`: Aggregated response distribution by status, intent, and sentiment (Auth).
- `GET /api/responses/:id`: Returns single response record (Auth).
- `PATCH /api/responses/:id`: Updates response status or classification (Auth).
- `GET /api/follow-ups`: Lists tasks filtered by status, priority, or overdue state (Auth).
- `GET /api/follow-ups/stats`: Aggregates pending, overdue, due-today, and completed task tallies (Auth).
- `POST /api/follow-ups`: Creates follow-up task with deduplicating `idempotencyKey` (Auth).
- `PATCH /api/follow-ups/:id`: Updates task details or marks completed (Auth).
- `PATCH /api/follow-ups/:id/snooze`: Postpones task due date (Auth).
- `PATCH /api/follow-ups/:id/cancel`: Cancels task with reason (Auth).
- `DELETE /api/follow-ups/:id`: Deletes task and unlinks from response (Auth).

### Auto Replies & Triggers (`/api/auto-replies`)
- `GET /`: Lists auto-reply rules ordered by priority (Auth).
- `POST /`: Creates auto-reply rule with ReDoS pattern validation (ADMIN only).
- `GET /:id`: Retrieves specific rule (Auth).
- `PUT /:id` & `PATCH /:id`: Updates rule configuration (ADMIN only).
- `PATCH /:id/toggle`: Enables or disables rule (ADMIN only).
- `DELETE /:id`: Deletes rule (ADMIN only).
- `POST /simulate`: Dry-run simulator evaluating test input against active rules without side effects (Auth).

### Contacts, Segments & Orders
- `GET /api/contacts`: Paginated contacts list (Auth).
- `PATCH /api/contacts/:id/opt-out`: Records explicit opt-out with immutable consent history (Auth).
- `PATCH /api/contacts/:id/opt-in`: Records re-opt-in consent (Auth).
- `GET /api/contacts/:id/360`: Customer 360 profile with message, order, and conversation history (Auth).
- `GET /api/segments`: Lists audience segments with cached count (Auth).
- `POST /api/segments/preview`: Computes matching contact count and sample contacts in real-time (Auth).
- `GET /api/orders`: Lists e-commerce orders (Auth).
- `POST /api/orders`: Creates order with collision-safe sequence number `OX-YYYYMMDD-NNNNNN` (Auth).
- `GET /api/orders/revenue/summary`: Revenue KPIs across presets (`today`, `last7days`, `last30days`) in minor units (Auth).

---

## 7. Database Schema & Data Dictionary

All **21 Mongoose domain models** enforce `{ tenantId: 1 }` multi-tenant indexes (centralized in `backend/src/models/index.ts`).

```text
┌──────────────┐          ┌───────────────────┐          ┌───────────────────┐
│    Tenant    │◀─────────┤   WhatsAppAccount │◀─────────┤  WhatsAppNumber   │
└──────┬───────┘          └───────────────────┘          └─────────┬─────────┘
       │                                                           │
       ├───────────────┬───────────────────┬───────────────────────┤
       ▼               ▼                   ▼                       ▼
┌──────────────┐┌──────────────┐    ┌──────────────┐        ┌──────────────┐
│     User     ││   Contact    │    │ Conversation │◀───────┤   Message    │
└──────┬───────┘└──────┬───────┘    └──────┬───────┘        └──────────────┘
       │               │                   │
       ▼               ├───────────────────┤
┌──────────────┐       ▼                   ▼
│    Agent     │┌──────────────┐    ┌──────────────┐        ┌──────────────┐
└──────────────┘│   Response   │◀───┤   FollowUp   │        │AutoReplyRule │
                └──────────────┘    └──────────────┘        └──────────────┘
```

### Complete Inventory of the 21 Domain Models
1. **`Tenant`**: Multi-tenant workspace record. Unique index: `{ slug: 1 }`.
2. **`User`**: Admin and agent user credentials. Compound unique: `{ tenantId: 1, email: 1 }`. Password hash excluded by default (`select: false`).
3. **`Agent`**: Live agent routing profiles. Indexes: `{ tenantId: 1, status: 1, isOnline: 1, lastAutoAssignmentAt: 1 }`, sparse unique on `{ tenantId: 1, email: 1 }`.
4. **`WhatsAppAccount`**: Meta WABA connection and credentials. Encrypted access tokens (`getDecryptedAccessToken()`). Health metadata tracked in `health`.
5. **`WhatsAppNumber`**: Registered phone numbers with Meta. Compound unique: `{ tenantId: 1, phoneNumberId: 1 }`. Tracks `qualityRating` and `messagingTier`.
6. **`Contact`**: Customer record and marketing consent ledger. Compound unique: `{ tenantId: 1, phone: 1 }`. Indexes: `{ tenantId: 1, optedOut: 1 }`, `{ tenantId: 1, tags: 1 }`.
7. **`Conversation`**: Chat thread state. Compound unique: `{ tenantId: 1, contactId: 1 }`. Indexes: `{ tenantId: 1, status: 1, lastMessageAt: -1 }`, `{ tenantId: 1, assignedAgentId: 1, status: 1 }`.
8. **`ConversationNote`**: Internal agent notes on conversations. Index: `{ tenantId: 1, conversationId: 1, createdAt: -1 }`.
9. **`CannedResponse`**: Saved agent shortcuts for rapid replies. Compound unique: `{ tenantId: 1, shortcut: 1 }`.
10. **`Message`**: Chat message log. Indexes: `{ tenantId: 1, conversationId: 1, createdAt: 1 }`, `{ tenantId: 1, 'provider.messageId': 1 }`, sparse unique `{ 'provider.messageId': 1 }`, sparse `{ tenantId: 1, idempotencyKey: 1 }`.
11. **`Template`**: Pre-approved Meta message templates. Compound unique: `{ tenantId: 1, metaTemplateId: 1 }`. Indexes: `{ tenantId: 1, status: 1 }`, `{ tenantId: 1, category: 1 }`.
12. **`Campaign`**: Broadcast campaigns. Indexes: `{ tenantId: 1, status: 1 }`, `{ tenantId: 1, createdAt: -1 }`. Tracks embedded `counters` reconciled authoritatively.
13. **`CampaignRecipient`**: Canonical recipient delivery status ledger. Compound unique: `{ tenantId: 1, campaignId: 1, contactId: 1 }`. Indexes: `{ tenantId: 1, campaignId: 1, status: 1 }`, sparse `{ tenantId: 1, providerMessageId: 1 }`.
14. **`Segment`**: Dynamic contact filter rules. Index: `{ tenantId: 1, name: 1 }`. Caches contact count.
15. **`Order`**: E-commerce orders. Compound unique: `{ tenantId: 1, orderNumber: 1 }`. Status: `PENDING`, `PAID`, `SHIPPED`, `DELIVERED`, `CANCELLED`, `REFUNDED`.
16. **`OrderCounter`**: Atomic per-day order sequence generator. Compound unique: `{ tenantId: 1, dateString: 1 }`.
17. **`WebhookEvent`**: Inbound webhook idempotency ledger. Unique: `{ provider: 1, providerEventId: 1 }`. TTL index on `processedAt` (30 days retention).
18. **`InboundMessageLedger`**: Step-by-step downstream webhook processing ledger. Unique: `{ provider: 1, providerMessageId: 1 }`.
19. **`Response`**: Classified customer responses. Compound unique: `{ tenantId: 1, messageId: 1 }`. Indexes: `{ tenantId: 1, status: 1, receivedAt: -1 }`, `{ tenantId: 1, campaignId: 1, receivedAt: -1 }`.
20. **`FollowUp`**: Actionable tasks. Compound unique: `{ tenantId: 1, idempotencyKey: 1 }` (sparse). Indexes: `{ tenantId: 1, status: 1, dueAt: 1 }`, `{ tenantId: 1, assignedAgentId: 1, status: 1 }`.
21. **`AutoReplyRule`**: Keyword and intent automation rules. Compound index: `{ tenantId: 1, enabled: 1, priority: -1, updatedAt: -1, _id: -1 }`.

---

## 8. Development, Environment & Verification Runbook

### Prerequisites
- Node.js v22.x
- npm v10.x
- MongoDB Replica Set (or MongoMemoryServer for tests)
- Redis 6.x or 7.x

### Environment Variables Template (`backend/.env.example`)
```env
PORT=5001
NODE_ENV=development
FRONTEND_URL=http://localhost:5173
MONGODB_URI=mongodb://localhost:27017/oxiro?replicaSet=rs0
REDIS_URL=redis://localhost:6379
JWT_SECRET=development_jwt_secret_min_32_characters_long
CREDENTIAL_ENCRYPTION_KEY=REPLACE_WITH_A_RANDOM_32_CHAR_HEX_KEYREPLACE_WITH_A_RANDOM_32_CHAR_HEX_KEY
WHATSAPP_WEBHOOK_VERIFY_TOKEN=development_verify_token
META_APP_ID=
META_APP_SECRET=
```

### Running Locally
```bash
# Backend
cd backend
npm install
npm run dev

# Frontend
cd frontend
npm install
npm run dev
```

### Running Tests
```bash
# Fast precompiled dist security & feature suites
cd backend
npm run build
node scripts/run_dist_tests.js test/auto_reply.test.ts

# Full backend suite (23 suites)
npm test

# Frontend vitest suite (14 files, 69 tests)
cd frontend
npm test
```

### Health & Readiness Endpoints
- `GET /health/live`: Process liveness probe.
- `GET /health/ready`: Database connectivity readiness probe.
- `GET /health`: Comprehensive status including webhook reconciliation backlog metrics.
