---
name: whatsapp-integration
description: Implement or debug WhatsApp Business Platform integration safely.
---
# Whatsapp Integration

1. Inspect existing Graph API client, API version, account/phone-number models, webhook verification, token storage, queue, and outbound services.
2. Consult current official Meta documentation for changed API/policy details.
3. Keep tenant, WABA, phone number, and credential ownership explicit.
4. Verify webhook signatures/tokens as implemented by the supported contract; handle retries and idempotency.
5. Respect opt-in/opt-out, approved templates, messaging windows, quality and throughput controls.
6. Use mocked HTTP clients and fixtures for tests. Never send real messages or submit templates without explicit approval.
7. Redact credentials and message PII from diagnostics.
