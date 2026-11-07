---
trigger: model_decision
---
# MongoDB, Redis, and queue rules
- Inspect existing Mongoose schemas, indexes, migrations/backfill patterns, and repository conventions before changing persistence.
- Preserve tenant scoping in filters and unique indexes; consider compound indexes that include tenant identity.
- Make writes idempotent where retries, webhooks, or BullMQ jobs are possible.
- Use transactions only where supported and already configured; do not assume replica-set capabilities.
- Design queue jobs for retries, deduplication, bounded concurrency, backoff, and safe shutdown.
- Do not run destructive migrations or production data scripts without explicit approval.
- Never use production Redis/Mongo credentials for tests.
