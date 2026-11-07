---
trigger: always_on
---
# Security and privacy invariants
- Enforce authentication and authorization server-side; frontend hiding is not access control.
- Enforce tenant isolation on every tenant-owned query, mutation, queue job, cache key, file/media access, and event stream.
- Derive tenant identity from verified server-side auth context, not a client-supplied tenant identifier alone.
- Never log access tokens, app secrets, webhook secrets, authorization headers, message contents, or personal data unless explicitly required and safely redacted.
- Store secrets in environment/secret management; never commit real secrets.
- Use least privilege, safe defaults, rate limits, validation, and audit logs for sensitive operations.
- Do not weaken security controls to make tests pass.
