---
name: implement-feature
description: Implement a scoped feature safely across Oxiro frontend and backend.
---
# Implement Feature

1. Clarify acceptance criteria from the request; ask only for genuinely blocking ambiguity.
2. Inspect Git state and preserve existing changes.
3. Trace the complete feature flow and identify impacted contracts.
4. Write a small plan with files, risks, and tests.
5. Implement minimal cohesive changes; update types and validation on both sides.
6. Add tests for expected behavior, invalid input, auth, tenant isolation, and failure cases as applicable.
7. Run targeted tests, type checks, and relevant builds.
8. Review `git diff --check` and the complete diff; report evidence and limitations.
