# CommerceX G12 walkthrough draft — personal verification pending

Status: preparation only. This is not a browser walkthrough, release approval or G12 pass. Use only a separately isolated CommerceX stack with synthetic data. Do not rerun DB-backed E2E scripts against the shared stack or while another repository's recovery drill is active. Never include `.env` values, tokens, customer data or secret-bearing screenshots in evidence.

## Suggested 5–8 minute walkthrough

### 1. Identify the upstream and local work (about 1 minute)

- Open `README.md`, `UPSTREAM_BASELINE.md` and `ORIGINAL_CONTRIBUTIONS.md`.
- Describe Medusa 2.25 as the commerce foundation; point out the local durable idempotency, payment simulator/webhook, reconciliation, cancellation, assistant and MCP extensions.
- Say explicitly that local simulator evidence is not external PSP settlement and synthetic risk/recommendation results are not real-world efficacy.

### 2. Customer and checkout invariants (about 2 minutes)

- The official DTC storefront was not scaffolded in the current local project. Show the customer UI only if a separately isolated storefront is actually available; otherwise record a UI blocker. An API-only demonstration can support route behavior, but it does not satisfy a browser/UI walkthrough.
- In an isolated customer UI or API, show a published synthetic product and authoritative server-side price. Capture which interface was actually used.
- Complete a synthetic cart with an idempotency key; replay the same key/payload and show the same order. If a separate disposable fixture is available, show that changed payload is rejected.
- Explain that reservation uses Medusa's workflow and the configured Redis locking module (`app/apps/backend/medusa-config.ts`); refer to existing `e2e-checkout-restart-replay.mjs` and `e2e-inventory-contention.mjs` evidence.
- Do not launch these scripts against shared PostgreSQL/Redis: they create and remove database fixtures. No fresh browser evidence is recorded by this draft.

### 3. Payment recovery and cancellation (about 1–2 minutes)

- Show the local payment simulator flow: signed webhook, durable inbox, reconciliation and a synthetic cancellation/refund replay.
- Point to `e2e-payment-webhook-processor.mjs`, `e2e-payment-reconciliation.mjs` and `e2e-order-cancellation.mjs` as recorded local evidence.
- State that a simulator capture/refund moves no real money; external provider settlement, timeout and refund behavior remain unverified.

### 4. Assistant/MCP scope (about 1–2 minutes)

- If a model is already available without competing with NexusAI, show a channel-scoped product citation and one supported refusal case. Do not start or expose a model API as part of this draft.
- The current focused assistant route/safety target was re-run against the present working tree: **2 suites / 75 tests passed**. It covers direct/encoded instruction attacks, combining-mark obfuscation, oversized questions, Unicode/word-form price claims, citation matching and confirmed-cart authorization/idempotency. Query, workflow and audit boundaries are in-process mocks; model `fetch` calls are mocked or asserted absent. The official MCP SDK mock separately lists/calls all 10 tools through in-process ASGI and rejects invalid arguments before mocked Medusa/audit calls. These are route/adapter regression results only; they are not live model, live Medusa or production quality evidence.
- The assistant now has a code path for explicit `confirmed_action.add_to_cart`, gated by customer auth, cart ownership, publishable sales channel and a persisted request ID. Its migration is not applied in a live E2E in this evidence set. Do not demonstrate or describe it as runtime verified until an isolated stack applies the migration and verifies success/replay/conflict/audit read-back.
- Use a separately provisioned synthetic customer and staff account to show customer denial for an admin/finance operation and an authorized operation with durable audit evidence. Do not place credentials or raw authorization headers in screenshots/logs.
- Explain the limits: assistant adversarial/answer-quality coverage and live approved cart mutation are partial; finance memberships require operator provisioning; refund compensation is local-simulator-only; `adjust_order` records an idempotent request and does not mutate payment/order state.

### 5. Close with remaining limits (about 1 minute)

- G06 has current read-only public npm audit evidence (2026-12-22): the latest full-tree and `--omit=dev` commands each reported 11 moderate findings and exited 1, with zero high/critical. Ajv (`GHSA-2g4f-4pwh-qvx6`) and semver (`GHSA-rfgr-cjwv-66j6`) remain in the nested Rushstack dependency chain; npm marks those nested packages fixable, but no compatible, tested parent remediation is established. The current scan also reports Medusa and node-schedule's nested cron-parser chain. Counts differ from earlier isolated-workspace scans, so do not combine scopes. The checked-in SBOM has 1,324 components and no blank license fields, but is not a fresh hosted scan. Image scan and legal review remain open; see `G06_COMMERCE_SECURITY_REVIEW.md` for the latest audit detail.
- G07 has no fresh isolated benchmark with matched baseline/candidate, raw samples and host resource profile.
- G09 has no hosted CI run or verified artifact access/retention. The current read-only GitHub check found `portfolio` (public, no matching Commerce/Medusa paths), `E-commerce` (private `gh-pages`, no matching paths) and empty `e-commerce-001`; this checkout has no remote. No candidate is an established destination. Audit/SBOM uploads are separate, use workspace-relative `app/...` paths and fail if files are missing; stderr diagnostics remain in run logs, not the JSON audit artifact. See `G09_COMMERCE_LOCAL_REVIEW.md`.
- G02 clean source provisioning checks are recorded as passed in the portfolio traceability checkpoint (Commerce npm ci, TypeScript, 12/12 Node and 2/2 Python tests); the independent browser/service demo remains incomplete and credential-gated. G11 local Commerce PostgreSQL/Redis and stacked lab restores are recorded as passed, but their timings are not production RTO/RPO evidence. The latest read-only preflight found 13 running containers and about 1.14 GiB Docker-daemon headroom; no isolated stack was started because an authenticated disposable database setup would require a credential action outside current authorization. See `G02_G11_COMMERCE_PREFLIGHT.md` and `G08_COMMERCE_RESOURCE_PROFILE.md`.
- G12 remains pending until the user personally completes this walkthrough and confirms the claims/screenshots.

## Evidence the user should record during the eventual walkthrough

- Date, source commit, local stack profile and confirmation that it is isolated from shared services. Current DTC HEAD comparison is not a substitute for the missing historical starter revision; three Medusa Enterprise packages have exact SRI-matched local tarballs with Enterprise Edition license text.
- Redacted screenshots or output for the customer catalog/cart/order flow and one scope-denial case.
- Existing evidence paths/commands used for each claim; label historical test output separately from what was observed in the walkthrough.
- Any failures, unavailable prerequisites and user corrections. Store evidence in an approved local review folder; do not push or publish it as part of this draft.

## Personal sign-off (not completed)

- [ ] I inspected the demo on an isolated stack and confirmed the customer flow.
- [ ] I verified the authorization boundary and understand which actions are simulator-only.
- [ ] I reviewed the limitations above and confirm the statements match what I observed.
- [ ] I recorded redacted evidence and the source commit without exposing credentials.

Until the user checks these items, G12 remains NOT_RUN.

## Earlier assistant test evidence recheck (superseded by the later 75-test recheck below)

- Reviewed `app/apps/backend/src/lib/__tests__/assistant-safety.unit.spec.ts` and `app/apps/backend/src/api/store/assistant/__tests__/route.unit.spec.ts` before execution. The route test supplies in-memory query/audit/workflow mocks; these files contain no network request, DB pool, server start or spawned process.
- Ran only `npm --prefix app/apps/backend run test:unit -- --runTestsByPath src/lib/__tests__/assistant-safety.unit.spec.ts src/api/store/assistant/__tests__/route.unit.spec.ts --runInBand`: **2 suites / 62 tests passed**. No DB/API/service/model or network was contacted.
- This confirms mocked route/helper regression behavior only. It does not satisfy browser/UI walkthrough, live model answer quality, live cart-action migration/runtime or personal sign-off; G12 remains NOT_RUN.

## Current walkthrough evidence addendum (2026-12-22, later continuation)

- Re-ran only `npm run test:unit -- --runTestsByPath src/lib/__tests__/assistant-safety.unit.spec.ts src/api/store/assistant/__tests__/route.unit.spec.ts` from `app/apps/backend/`: **2 suites / 75 tests passed**. The inspected fixtures mock the Medusa graph/workflow/audit boundary; model fetch is stubbed or asserted not called. No DB/API/server/model/network was used.
- COM-15 handler timing was corrected to start at entry, before customer and catalog reads. Its focused route suite passed **12/12** with a controlled clock. This measures handler elapsed time only; it is not client-observed latency or p50/p95 benchmark evidence.
- The new V2 Commerce P0 work is represented locally by `event-relay/` and `finance/`. Their READMEs record dated broker delivery, reconciliation, settlement, review/concurrency and refund-recovery drills. This continuation did not rerun them: `finance/verify.sh` creates and drops a schema in the running Commerce PostgreSQL database, and the full refund drill permanently records a simulator refund. Treat the README entries as recorded historical local evidence, not as a fresh run in this walkthrough.
- Remaining V2 gaps include Medusa order creation/outbox atomicity, production worker/alert/schema-evolution evidence, a secure finance-to-Medusa requester identity/credential boundary for approved refund dispatch, existing-install migration, broker-outage coverage and production-grade benchmark/deployment evidence. Do not claim COM-16..19 complete from the source directories or local drill notes alone.
- G06 review now records that the currently visible cron schedule input is a fixed source literal and that forcing patched `cron-parser@5.10.1` breaks the `node-schedule@2.1.2` declared dependency/deep-import contract. These reachability notes do not clear npm's 11 moderate findings or replace compatible remediation, current image scanning and legal review.
- The customer UI is still not available in an isolated stack. Local G03 restore results are recorded, but production RTO/RPO is unmeasured; the isolated browser stack remains NO-GO under current credential/resource limits. This document has no user-observed screenshots or sign-off. G12 remains **NOT_RUN**.

## Read-only preflight refresh (2026-12-22)

- A later local host inventory showed 13 running Docker containers across the active portfolio. Commerce PostgreSQL and Redis remain published on all interfaces at `55432` and `6379`; the running inventory does not identify the owner or terminal state of the separate G03 drill.
- The latest `sysctl vm.swapusage` snapshot reports 912.44 MiB free of 4 GiB swap; `memory_pressure` reported 70% system-wide free pages. Earlier same-day samples were higher, so these are momentary observations, not reserved capacity. G03 completion remains unverified, so the conditional authorization to create a separate stack is not actionable. No stack or data was created.
- The shared HTTP telemetry middleware currently assigns/returns an `x-request-id` and logs HTTP method/status/duration/outcome. Checkout route, payment reconciliation job and MCP audit code were inspected: no proven propagation joins one checkout request through payment/reconciliation. This is a source-level limitation; G08/NFR-10 still needs an isolated runtime trace and relevant service/queue metrics.
- Local Trivy image scans of the Compose Postgres/Redis images used a cached vulnerability DB whose update deadline had passed. The resulting CVE counts are diagnostics only, not current image-scan evidence; no Commerce/Medusa app image exists locally. Do not represent G06 image scanning as passed.

## Later read-only preflight refresh (2026-12-22 11:47 UTC)

- Current host inventory shows 13 active portfolio containers, including Commerce Postgres/Redis still wildcard-published at `55432`/`6379`. Host swap is 3 GiB total with 1,106.94 MiB free; system-wide free pages are 63%. No container/process-name-only evidence proves G03 has finished. No stack was created; G02/G11 remains deferred pending positive G03 terminal evidence and a safe resource window.

## Selected working-tree unit regression check (2026-12-22 12:30 UTC)

- Inspected the six focused suites before execution. The refund-approval and payment-event suites replace `pg.Pool` with an in-memory fake and set only a loopback port-1 dummy `DATABASE_URL`; assistant/recommendation routes use supplied graph/workflow/audit mocks; assistant-safety and telemetry suites are in-process. Source/test inspection found no network requests, server startup or child processes in these targets.
- Ran only six explicit Jest paths: refund approvals, payment events, assistant route, recommendations route, assistant safety and request telemetry. **6 suites / 116 tests passed**. Repeated with `--detectOpenHandles`, again **6/6 / 116/116 passed**; Jest identified one open timer originating through Medusa `@core-flows` → framework HTTP → Redis client import from the assistant route. No Redis client connection or socket was shown. This is local unit evidence with that import-time timer limitation; it does not count as live provider/DB/browser evidence or close any release gate.
- After a later Commerce worktree update, re-ran the two pure assistant-safety suites (including the new Vietnamese-injection cases) with `--detectOpenHandles`: **2 suites / 30 tests passed**, no open handle reported. No network or service boundary is present in either suite. The concurrently modified recommendation-ranking tests use the local Vitest package, which is not installed in either existing local dependency tree; no install was attempted and those tests were not run.
- Ran the already-available Jest recommendation-helper unit target separately with `--detectOpenHandles`: **1 suite / 12 tests passed**, no open handle. It covers synthetic ranking input integrity, percentile validation, prototype-shaped handles, and scoped-catalog fallback. It does not run the new Vitest synthetic-dataset evaluation report, and it is not a real workload benchmark.
- Rechecked the current worktree with four explicit Jest paths (assistant route, assistant safety, the current compliance unit file, and recommendation-ranking helper): **4 suites / 92 tests passed**. `--detectOpenHandles` again reports the Medusa import-time Redis command-deadline timer through the assistant route; no Redis socket or service access is shown. This latest run covers the current helper changes but still does not execute the separate Vitest synthetic evaluation report.
- Inspected the new `event-relay/health.test.js`: its database and producer are in-memory fakes, with no Docker/process/network calls, and importing `worker.js` does not enter its live-service main guard. Ran only `node --test event-relay/health.test.js`: **4/4 passed**, covering gap/stuck/conflict health routing, alert iteration bounds, shutdown during an in-flight lease and invalid worker limits. This is COM-16 worker logic evidence only; it does not run PostgreSQL, Kafka, the crash drill or migration.
- Ran `node --check` on `event-relay/worker.js`, `recover-checkout.js`, `verify-checkout-gap.js`, `verify-http-crash.js`, `isolated-kafka.js` and `health.test.js`; all parsed successfully. `git diff --check` also passed. This is syntax validation only; the scripts that connect to PostgreSQL/Kafka or start Docker remain unrun in this continuation.
