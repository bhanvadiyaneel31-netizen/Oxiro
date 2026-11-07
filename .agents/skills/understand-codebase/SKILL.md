---
name: understand-codebase
description: Build a verified map of the Oxiro repository before a substantial task.
---
# Understand Codebase

1. Run `pwd`, `git status --short`, and inspect the root tree.
2. Read root, frontend, and backend package manifests and lockfiles.
3. Identify app entrypoints, route registration, auth middleware, API client, models, services, workers, webhook handlers, tests, and environment examples.
4. Trace the requested feature from UI/API entrypoint through persistence and async processing.
5. Record verified facts separately from assumptions in `docs/ai-context/`.
6. Do not dump secrets or full `.env` values. Never change code during discovery unless asked.
