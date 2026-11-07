---
trigger: always_on
---
# Engineering standards
- Follow existing architecture, naming, error-handling, logging, and test conventions.
- Prefer small, cohesive, typed changes over broad rewrites.
- Trace end-to-end flows before modifying behavior.
- Validate untrusted input at boundaries and return stable, non-sensitive errors.
- Avoid adding dependencies when existing utilities suffice.
- Do not silently swallow errors or use `any` to bypass type safety.
- Add regression tests for bug fixes and behavior tests for new features.
- Keep frontend API types aligned with backend request/response contracts.
- Do not change unrelated files or reformat entire modules.
