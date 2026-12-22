# Codex instructions — CommerceX

CommerceX is the portfolio application development project extending Medusa. The shared specification is [`../specifications/Enterprise_Portfolio_Spec/`](../specifications/Enterprise_Portfolio_Spec/). Read its `README.md`, `AGENTS.md`, and the relevant numbered docs before implementation; use `10_TRACEABILITY.md` and `11_BACKLOG.md` for current status and next work.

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
If CommerceX code actually calls AWS APIs, follow [`../specifications/AWS_EMULATOR_LOCAL_EVALUATION.md`](../specifications/AWS_EMULATOR_LOCAL_EVALUATION.md): inventory operations and run local contract tests with pinned AWS Emulator/evaluation-suite fidelity, synthetic fixtures, loopback endpoints, dummy credentials, ephemeral state, and telemetry off. Keep the payment simulator as the acceptance path unless a real AWS integration is explicitly in scope. If there are no AWS API calls, record `NOT_APPLICABLE`; do not add an AWS integration for this test. Emulator tests do not prove AWS payment behavior, IAM/security, durability, or production reliability. Never use real AWS credentials/endpoints.

## Public CV demo deployment
Follow [`../specifications/CLOUD_DEMO_DEPLOYMENT.md`](../specifications/CLOUD_DEMO_DEPLOYMENT.md). Keep the Medusa admin, finance/reconciliation/MCP mutation routes, databases and Redis private. Deploy only the customer-facing synthetic storefront/API and simulator flows; verify checkout/idempotency and unauthorized admin/finance denial on the public URL before adding it to the CV.
