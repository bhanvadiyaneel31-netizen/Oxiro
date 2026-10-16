# Oxiro Engineering Guidelines & Rules

## 1. Architectural Stack & Structure
- **Core Technology Stack**: Keep the established React frontend, Node.js/Express backend, MongoDB Atlas database, Redis/BullMQ queue/cache layer, and WhatsApp Cloud API integration unless a demonstrated requirement justifies a change.
- **Maintainable Modular Monolith**: Maintain Oxiro as a modular monolith. Do not introduce microservices or additional infrastructure without a demonstrated need and explicit authorization.
- **Single Source of Truth**: Use one shared MongoDB database as the authoritative source of business data. Redis and BullMQ are transient caching and queueing mechanisms; they must never become competing sources of business truth.
- **Unified Dashboard State**: All dashboards must read the same authoritative entities through the backend. Relevant changes must propagate to every dashboard authorized to see them.

## 2. Multi-Tenancy, Security & Compliance
- **Tenant Isolation & RBAC**: Strictly enforce tenant isolation (`tenantId`) and role-based authorization on every applicable API, database query, aggregation pipeline, background job, live event, export, and cache entry.
- **Security Boundaries**: Preserve authentication, webhook verification, consent tracking, opt-out enforcement, credential protection, and backend authorization.
- **Zero Secret & PII Exposure**: Never expose secrets, credentials, tokens, or personal identifiable data (PII) in logs, reports, commit messages, or test fixtures.

## 3. Data Integrity, Concurrency & Transactions
- **Atomic Operations & Idempotency**: Use atomic database operations (`$set`, `$inc`, `$push` with conditional filters), durable idempotency ledgers, and worker claim fencing to guarantee safety under concurrent execution.
- **MongoDB Transactions**: Use MongoDB multi-document transactions where cross-document atomicity is required and supported.
- **Strict Transactional Guarantee**: Never claim that an operation is transactional unless all participating database operations explicitly use the transaction session (`{ session }`).
- **Resilience**: Ensure retries, process crashes, webhook redeliveries, queue recovery, and status updates are safe, idempotent, and testable.

## 4. Performance & Scalability
- **Evidence-Based Optimization**: Optimize queries and aggregations using evidence: verified indexes, cursor-based or paginated queries, minimal projections, efficient filters, bounded worker concurrency, and selective caching.

## 5. Operational Safety & Discipline
- **Preserve Uncommitted & Existing Work**: Preserve existing working behavior and uncommitted changes across turns. Never reset, overwrite, or revert unrelated changes.
- **Restricted Production Operations**: Never run production migrations, mutate production data, send real WhatsApp messages, commit, push, deploy, or modify credentials without explicit authorization.
