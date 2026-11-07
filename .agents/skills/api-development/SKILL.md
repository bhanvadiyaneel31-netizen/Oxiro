---
name: api-development
description: Add or modify an Oxiro REST API endpoint consistently.
---
# Api Development

1. Inspect route registration, middleware, controller/service patterns, DTOs, error conventions, and API tests.
2. Define request/response shape and validate all untrusted input.
3. Enforce authentication, role authorization, and tenant scope server-side.
4. Keep business logic in the appropriate service layer; avoid controller duplication.
5. Add tests for success, malformed input, unauthenticated/unauthorized access, cross-tenant access, and dependency failures.
6. Update frontend API client/types and docs if the endpoint is consumed by the UI.
7. Run targeted backend and frontend checks as applicable.
