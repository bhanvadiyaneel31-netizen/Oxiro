# Oxiro MongoDB Production Index Migration Plan

This document establishes the audit, duplicate-data detection, and background execution plan for MongoDB indexes in production environments.

---

## 1. Required Index Topology

| Collection | Index Specification | Type | Rationale |
|---|---|---|---|
| `users` | `{ tenantId: 1, email: 1 }` | **Unique** | Prevents duplicate user accounts in the same tenant |
| `users` | `{ 'apiKeys.keyHash': 1 }` | **Sparse** | Fast API key lookup across tenants without indexing missing keys |
| `whatsappaccounts` | `{ tenantId: 1, wabaId: 1 }` | **Unique** | Enforces single account record per WABA ID per tenant |
| `whatsappnumbers` | `{ tenantId: 1, phoneNumberId: 1 }` | **Unique** | Guarantees deterministic routing for webhook phone IDs |
| `contacts` | `{ tenantId: 1, phone: 1 }` | **Unique** | Prevents duplicate customer profiles per phone number |
| `contacts` | `{ tenantId: 1, marketingConsent: 1 }` | Standard | High-speed targeting query for campaign dispatch |
| `contacts` | `{ tenantId: 1, optedOut: 1 }` | Standard | High-speed exclusion query for opt-out compliance |
| `conversations` | `{ tenantId: 1, contactId: 1 }` | Standard | 1:1 conversation lookup for incoming message routing |
| `conversations` | `{ tenantId: 1, status: 1, lastMessageAt: -1 }` | Compound | Team inbox sorting and filtering |
| `messages` | `{ tenantId: 1, conversationId: 1, createdAt: 1 }` | Compound | Chat message timeline retrieval |
| `messages` | `{ tenantId: 1, 'provider.messageId': 1 }` | Standard | Status update reconciliation |
| `webhookevents` | `{ provider: 1, providerEventId: 1 }` | **Unique** | Distributed webhook deduplication and idempotency |
| `campaignrecipients` | `{ tenantId: 1, campaignId: 1, contactId: 1 }` | **Unique** | Prevents duplicate sends to the same recipient in a campaign |
| `templates` | `{ tenantId: 1, name: 1, language: 1 }` | **Unique** | Enforces Meta template naming standards per tenant |
| `orders` | `{ tenantId: 1, orderNumber: 1 }` | **Unique** | Prevents duplicate order identifiers |
| `ordercounters` | `{ tenantId: 1, date: 1 }` | **Unique** | Atomic sequence generation for order numbers |

---

## 2. Duplicate Detection Queries (Pre-Migration)

Before applying unique constraints on an existing production database, run these aggregation queries to ensure no existing duplicates exist.

### A. Detect Duplicate WhatsApp Accounts
```javascript
db.whatsappaccounts.aggregate([
  { $group: { _id: { tenantId: "$tenantId", wabaId: "$wabaId" }, count: { $sum: 1 }, ids: { $push: "$_id" } } },
  { $match: { count: { $gt: 1 } } }
]);
```

### B. Detect Duplicate Contacts
```javascript
db.contacts.aggregate([
  { $group: { _id: { tenantId: "$tenantId", phone: "$phone" }, count: { $sum: 1 }, ids: { $push: "$_id" } } },
  { $match: { count: { $gt: 1 } } }
]);
```

### C. Detect Duplicate Users
```javascript
db.users.aggregate([
  { $group: { _id: { tenantId: "$tenantId", email: "$email" }, count: { $sum: 1 }, ids: { $push: "$_id" } } },
  { $match: { count: { $gt: 1 } } }
]);
```

---

## 3. Safe, Non-Blocking Execution Strategy

In production MongoDB replica sets, indexes must **never** be built using foreground blocking commands during business hours.

1. **Background Index Creation**:
   All production indexes should be created using `{ background: true }` (for MongoDB versions prior to 4.2) or using standard rolling index creation on replica sets:
   ```javascript
   db.whatsappaccounts.createIndex({ tenantId: 1, wabaId: 1 }, { unique: true, background: true });
   ```

2. **Reversible Rollback Procedure**:
   If an index causes unexpected lock contention or performance degradation, drop it without impacting primary data:
   ```javascript
   db.whatsappaccounts.dropIndex("tenantId_1_wabaId_1");
   ```
