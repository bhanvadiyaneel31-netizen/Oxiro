---
name: oxiro-change
description: Safely implement, debug, test, review, or refactor Oxiro application changes while preserving tenant isolation, the single database source of truth, reliability, security, performance, and existing work.
---

# Oxiro Change Procedure

Follow this mandatory 6-step lifecycle whenever implementing, debugging, testing, reviewing, or refactoring changes across the Oxiro codebase.

## A. Inspect
1. **Read Rules**: Review the repository's root `AGENTS.md` and any relevant existing instructions.
2. **Check Git Status**: Run `git status --short` before making any modifications and note all pre-existing uncommitted changes.
3. **Analyze Code & Architecture**: Inspect the relevant code, data models, callers, downstream consumers, tests, and architecture.
4. **Search Existing Patterns**: Search for existing implementations, services, and utility functions before introducing a new abstraction.
5. **Verify Independently**: Never assume a previous agent report or test summary proves that code or tests currently pass. Validate the actual current state.

## B. Establish the Plan
1. **Restate Goals & Invariants**: Restate the requested outcome and the architectural invariants that must be maintained.
2. **Minimal Safe Scope**: Identify the smallest safe change that fully satisfies the requirement.
3. **Risk & Test Mapping**: List the files to change, potential regression risks, and test coverage needed.
4. **Clarify Ambiguities**: Ask before proceeding if an ambiguity materially affects data integrity, security boundaries, or destructive actions.

## C. Implement
1. **Targeted Changes**: Make only changes directly related to the task.
2. **Preserve Existing Work**: Preserve all unrelated code and uncommitted changes intact.
3. **Reuse Established Patterns**: Prefer existing services, models, and patterns; avoid broad rewrites or adding external infrastructure without concrete justification.
4. **Enforce Tenant Scoping**: Ensure every business-data mutation and query enforces backend tenant isolation (`tenantId`) and role-based authorization.
5. **Authoritative Consistency**: Ensure related dashboards and views continue using the same authoritative database entities.
6. **No Weakening of Invariants**: Never silently weaken an existing security, authorization, or correctness guarantee to make tests pass.

## D. Test
1. **Focused Tests First**: Run the most relevant focused tests first to validate the behavior or fix.
2. **Regression Testing**: Add regression test cases for any demonstrated defect or edge condition.
3. **Critical Path Scenarios**: Test permission boundaries, multi-tenant isolation, duplicate event idempotency, retries, and failure paths where applicable.
4. **Full Verification**: Run relevant backend tests, frontend tests, and TypeScript/build checks.
5. **Fresh Artifacts**: Verify that test executions use current compiled code when applicable.
6. **Honest Reporting**: Report actual test execution output, passing/failing status, and any untested scenarios honestly.

## E. Review
1. **Inspect Diffs**: Inspect `git diff` and `git status --short`.
2. **Integrity & Safety Checks**: Verify there are no accidental edits, leaked secrets/credentials/PII, unsafe database operations, or missing authorization guards.
3. **Compliance with Oxiro Rules**: Ensure all modifications strictly adhere to the permanent guidelines in `AGENTS.md`.
4. **Operational Guardrails**: Do not commit, push, deploy, migrate production indexes, or send real WhatsApp messages without explicit authorization.

## F. Report
Provide a structured completion report covering:
1. **What changed and why**: Summary of changes and underlying rationale.
2. **Files changed**: Exact list of modified or created files.
3. **Tests and exact results**: Commands run and honest test execution results.
4. **Architectural implications**: Security, tenant isolation, data consistency, and dashboard synchronization analysis.
5. **Remaining risks or untested cases**: Explicit disclosure of any known limitations or untested edge paths.
6. **Required manual action**: Any environment configuration, index migrations, or actions requiring explicit approval.

Do not claim success without supporting evidence.
