---
name: meta-template-debugging
description: Investigate WhatsApp template creation, approval, sync, and sending issues.
---
# Meta Template Debugging

1. Trace template state from local draft to Meta submission, webhook/sync, persisted status, preview, and send-time resolution.
2. Distinguish local draft, submitted, pending/in-review, approved, rejected, paused, and deleted states according to actual API responses.
3. Inspect component structure, language, category, parameter examples, header format, media handles/URLs, and variable mapping.
4. Compare the actual outbound payload with current official Meta API requirements.
5. Check tenant/account/phone-number association and permissions.
6. Use captured redacted payloads and mocked Graph API responses; do not submit/delete/sync live templates without approval.
7. Add regression tests for text, media header, variable mapping, status transitions, and failure handling where relevant.
