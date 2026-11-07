---
name: release-verification
description: Verify an Oxiro change before a release without deploying it.
---
# Release Verification

1. Inspect Git status and scope of changed files.
2. Discover scripts from root/frontend/backend package.json; do not assume scripts.
3. Run targeted tests, full relevant tests, type checks, lint, and production builds as available.
4. Verify critical local health/readiness checks only if a local environment is already configured and safe.
5. Review tenant isolation, secrets, migrations, queue behavior, and WhatsApp external-action safeguards.
6. Run `git diff --check`; inspect final diff and ensure no accidental generated files/secrets.
7. Do not commit, push, tag, deploy, or run live messaging. Report exact commands and exit statuses.
