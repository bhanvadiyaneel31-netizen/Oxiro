---
trigger: model_decision
---
# WhatsApp Business Platform constraints
- Treat Meta policy and API behavior as versioned external contracts; consult current official Meta documentation before policy-sensitive changes.
- Campaigns and auto-replies must send through the specific tenant's connected WhatsApp Business number/account.
- Respect documented opt-in and opt-out state, approved template requirements, category rules, customer-service windows, quality limits, throughput limits, and account eligibility.
- Process opt-out keywords reliably and prevent further marketing sends where required.
- Keep tenant/account/phone-number identity explicit in outbound jobs and audit records.
- Never trigger a real campaign, message, template submission/deletion, or account synchronization during development verification without explicit approval.
- Prefer mocked Graph API clients and deterministic fixtures for tests.
