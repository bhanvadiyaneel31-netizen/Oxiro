# Security Policy

## Supported project

Oxiro is under active development. Security fixes are prioritized for the current default branch.

## Reporting a vulnerability

Please do not report exploitable vulnerabilities in a public GitHub issue or discussion.

Use GitHub's **Report a vulnerability** feature on the repository's Security tab to submit a private vulnerability report:

https://github.com/bhanvadiyaneel31-netizen/Oxiro/security

Include, where possible:

- A concise description and potential impact.
- Affected component, endpoint, or file.
- Steps to reproduce in a local or test environment.
- Relevant logs, screenshots, or proof of concept with secrets and personal data removed.
- Any suggested mitigation.

Please allow the maintainer reasonable time to investigate and prepare a fix before public disclosure. Do not access, modify, or retain another person's data while investigating a suspected issue.

## Security-sensitive areas

Oxiro handles multi-tenant business data and messaging integrations. Particular care is required around:

- Tenant isolation and role-based access control.
- Authentication, API keys, and credential storage.
- Meta OAuth and WhatsApp webhook signature verification.
- Webhook replay, deduplication, and idempotency.
- Customer consent, opt-outs, approved templates, and messaging-window enforcement.
- Background jobs, exports, media handling, and realtime event streams.
- Logs and diagnostics that could expose tokens, message content, or personal data.

## Secret handling

Never publish access tokens, app secrets, webhook verification tokens, encryption keys, database credentials, Redis credentials, customer data, or production logs. Rotate any credential that may have been exposed.
