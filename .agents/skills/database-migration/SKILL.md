---
name: database-migration
description: Safely change MongoDB/Mongoose persistence and indexes.
---
# Database Migration

1. Inspect schema, indexes, existing migration/backfill conventions, and all readers/writers.
2. Define compatibility for old and new documents; prefer additive, backward-compatible rollout.
3. Consider tenant-aware compound indexes and uniqueness.
4. Make backfills resumable and idempotent; provide dry-run and bounded batches where relevant.
5. Test against isolated test data and verify query plans/index assumptions where practical.
6. Never execute destructive or production migrations without explicit approval.
7. Document rollout, rollback, and data integrity checks.
