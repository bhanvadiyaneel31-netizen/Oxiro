---
name: security-audit
description: Perform a focused security review of an Oxiro change or subsystem.
---
# Security Audit

1. Define scope and inspect the relevant routes, middleware, services, models, workers, and frontend assumptions.
2. Check authentication, authorization, tenant isolation, IDOR, validation, injection, file/media handling, SSRF, webhook authenticity/replay, rate limiting, secret management, logging, and dependency risks.
3. For messaging paths, additionally review consent, opt-out, template policy, and abuse prevention.
4. Validate findings with code evidence and tests where safe.
5. Report severity, impact, affected path, reproduction conditions, and minimal remediation.
6. Do not probe production systems or expose secrets.
