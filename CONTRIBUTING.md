# Contributing to Oxiro

Thank you for considering a contribution.

## Before you start

1. Read [README.md](README.md) for project setup and [ARCHITECTURE.md](ARCHITECTURE.md) for system context.
2. Check existing issues and pull requests to avoid duplicate work.
3. For significant changes, open an issue first to discuss the proposed behavior and scope.
4. Do not include secrets, production data, customer messages, access tokens, or personally identifiable information in issues, commits, fixtures, or pull requests.

## Development principles

- Keep the existing React frontend, Express backend, MongoDB data model, Redis/BullMQ infrastructure, and modular-monolith architecture unless a change is justified and discussed.
- Treat MongoDB as the authoritative source of business data; Redis is for transient queueing, coordination, and caching.
- Enforce tenant isolation and authorization server-side. Never trust a client-supplied tenant identifier as proof of access.
- Preserve webhook signature verification, idempotency, consent, opt-out, approved-template, and WhatsApp messaging-window rules.
- Keep tenant, WABA, phone-number, credential, and outbound-job ownership explicit.
- Prefer small, reviewable changes with regression tests.
- Do not add a new dependency or infrastructure component without explaining why it is needed.

## Suggested workflow

1. Create a focused branch from the current default branch.
2. Make the smallest change that addresses the issue.
3. Add or update tests for changed behavior, including security and tenant-isolation cases where relevant.
4. Run the relevant checks locally.
5. Review the final diff for unrelated changes, secrets, generated artifacts, and accidental data exposure.
6. Open a pull request describing the problem, implementation, verification, and any migration or configuration impact.

## Verification commands

From the repository root:

```bash
npm run build:backend
npm run build:frontend
npm --prefix backend test
npm --prefix frontend test
npm --prefix frontend run typecheck
```

Run the checks relevant to your change. Some test suites require local MongoDB / Redis services or test-specific environment configuration. In your pull request, report exactly which commands you ran and whether they passed.

## Pull request checklist

- [ ] The change has a clear scope and rationale.
- [ ] Existing behavior and unrelated work are preserved.
- [ ] Tests cover the changed behavior.
- [ ] Tenant isolation and authorization are enforced where applicable.
- [ ] Consent, opt-out, template, and messaging-window rules are preserved where applicable.
- [ ] No secrets, customer data, or personal information are included.
- [ ] Documentation and configuration examples are updated when needed.
- [ ] Verification commands and actual results are listed in the pull request.

## Reporting security issues

Do not disclose vulnerabilities in a public issue. Follow the private reporting guidance in [SECURITY.md](SECURITY.md).

## License

By submitting a contribution, you agree that your contribution is provided under the repository's [MIT License](LICENSE), subject to applicable law and any separate written agreement.
