# Codex instructions — CommerceX

CommerceX is the portfolio application development project extending Medusa. This standalone public repo does not include the historical shared `specifications/` workspace. Read this repo's `README.md`, [candidate walkthrough](docs/G12_WALKTHROUGH.md), and relevant `docs/validation/` evidence before implementation. Reconcile any separately supplied original spec with current code and CI before treating its traceability or backlog as current.

## Scope and architecture
- Preserve the official Medusa application in `app/` and extend it through supported modules, workflows, routes, subscribers, and admin extension points. Keep `.upstream/medusa` separate and read-only unless a documented, authorized fork is necessary.
- Keep CommerceX independently deployable. PostgreSQL is the source of truth for transaction invariants and durable idempotency; Redis may coordinate supported locks but must not replace database constraints.
- Use only synthetic data and the local payment simulator. Do not call real payment providers or use actual customer/FUTA systems.
- Keep credentials in ignored local env files. Never print or commit secrets. Preserve existing generated files and user changes.

## Required engineering behavior
- Prioritize acceptance gaps in COM-01..COM-15 and applicable G01..G12 gates; do not repeat completed work without a traceability gap.
- For transaction changes, address ownership/authentication, amount and currency validation, idempotency scope, concurrent requests, crash/replay behavior, audit, and compensation where applicable.
- Add or update tests when changing behavior; run the narrow relevant checks and record exact commands/results in the workspace evidence docs. Do not claim external PSP behavior from simulator tests.
- Update `10_TRACEABILITY.md`, `11_BACKLOG.md`, and evidence/checkpoint docs only with directly observed results. Keep PARTIAL where stated conditions remain open.
- Commit locally only when the workspace task calls for it; never publish or deploy paid resources without explicit authorization.

## Interview readiness
Document the original contribution separately from Medusa functionality. For each demonstrable flow, retain the source path, test/evidence path, design trade-off, and known limitation so the candidate can explain and debug it personally.

## Local AWS API evaluation
If CommerceX code actually calls AWS APIs, inventory operations and run local contract tests with pinned AWS Emulator/evaluation-suite fidelity, synthetic fixtures, loopback endpoints, dummy credentials, ephemeral state, and telemetry off. Keep the payment simulator as the acceptance path unless a real AWS integration is explicitly in scope. If there are no AWS API calls, record `NOT_APPLICABLE`; do not add an AWS integration for this test. Emulator tests do not prove AWS payment behavior, IAM/security, durability, or production reliability. Never use real AWS credentials/endpoints.

## Public CV demo deployment
Follow the [no-cost hosting decision](docs/NO_COST_HOSTING_DECISION.md). Keep the Medusa admin, finance/reconciliation/MCP mutation routes, databases and Redis private. Deploy only the customer-facing synthetic storefront/API and simulator flows; verify checkout/idempotency and unauthorized admin/finance denial on the public URL before adding it to the CV.
