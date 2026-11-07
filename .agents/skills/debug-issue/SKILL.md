---
name: debug-issue
description: Diagnose and fix a reproducible Oxiro bug using root-cause analysis.
---
# Debug Issue

1. Capture exact steps, expected/actual behavior, command output, and stack trace.
2. Reproduce safely with local/test data; inspect logs with secrets redacted.
3. Trace the failing request/job through all layers.
4. Check recent changes and related tests before editing.
5. State the root cause and why the fix addresses it.
6. Add a regression test; implement the smallest fix.
7. Re-run the failing scenario and related tests; inspect regressions.
8. Report actual results. Never claim a fix without verification.
