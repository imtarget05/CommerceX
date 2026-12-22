# CommerceX COM-13 local contract follow-up

Status: **PARTIAL**. Local route validation and mocked idempotency behavior are covered, but COM-13 acceptance, durable DB replay, and adjustment approval/execution remain unverified or incomplete.

## Finding and change

The order-adjustment API contract requires unknown fields to be rejected. `POST /admin/order-adjustments` already validated known values and checked `requester_id` against the authenticated actor, but silently ignored extra body properties. The route now rejects any key outside `order_id`, `adjustment_type`, `adjustment_amount`, `reason`, `requester_id`, and optional `line_item_id` before it obtains a database connection.

The internal MCP audit route also assumed `req.body` was an object. The new test reproduced a `TypeError` for an absent body. The route now returns the existing `invalid_audit_event` 400 response for absent, null, non-object or array bodies before touching PostgreSQL. Its shared-secret comparison now uses `timingSafeEqual` after rejecting byte-length mismatches.

## Refund currency-code validation follow-up

`Intl.NumberFormat` accepts syntactically valid but unknown/non-payment codes such as `ZZZ`, `XXX`, and `XTS` and assigns them a default two-digit scale. The refund minor-unit helper now accepts currency codes reported by the current runtime's `Intl.supportedValuesOf('currency')`, plus the existing `CLF` and `UYW` four-decimal contract cases. It rejects the unrecognized/test codes before converting a minor amount to a Medusa decimal amount.

`remainingCapturedAmount` previously converted PostgreSQL numeric strings to `Number` before checking Medusa and simulator amounts. That could erase a nonzero digit beyond currency precision or collapse distinct unsafe integers to the same floating-point value. It now parses decimal strings into integer minor units with `BigInt`, permits only trailing zeroes beyond the currency's fractional digits, and fails closed if the minor-unit result is not a safe integer. The `Intl` type is locally cast for the project's ES2021 type target; the runtime minimum is Node 22.22+.

- TDD evidence: tests failed before the guards because `ZZZ` returned scale 100 and `USD 1.001` was accepted as a remaining captured amount. The expanded `app/apps/backend/src/api/admin/refund-approvals/__tests__/shared.unit.spec.ts` now passes **1 suite / 7 tests**. Fixtures cover VND, USD, KWD, CLF, UYW, malformed/unknown/test currency codes, exact minor/major conversion, valid USD decimal values, trailing-zero PostgreSQL numeric strings, sub-minor values, and unsafe large amounts, alongside refund amount/replay helper cases.
- Exact Jest command (from `app/apps/backend`, run with Node 24.18.0): `/home/developer/.nvm/versions/node/v24.18.0/bin/node ../../node_modules/jest/bin/jest.js --config '{"rootDir":".","testEnvironment":"node","transform":{"^.+\\.tsx?$":"@swc/jest"}}' --runInBand --runTestsByPath src/api/admin/refund-approvals/__tests__/shared.unit.spec.ts --forceExit` — **PASS**, 1 suite / 7 tests.
- Exact targeted TypeScript command (from `app/`, run with Node 24.18.0): `/home/developer/.nvm/versions/node/v24.18.0/bin/node ./node_modules/typescript/bin/tsc --ignoreConfig --noEmit --target ES2021 --module Node16 --moduleResolution Node16 --skipLibCheck apps/backend/src/api/admin/refund-approvals/shared.ts apps/backend/src/api/admin/refund-approvals/__tests__/shared.unit.spec.ts` — **PASS**.
- The helper suite also passed previously on local Node 26.5.0. Hosted CI was not invoked. This is pure helper validation with synthetic amounts. It does not test an executed refund, database state, processor behavior, or provider payment. The supported currency list follows the installed Node/ICU runtime; this check does not claim an external processor accepts every listed code.
- Node 24.18.0 TypeScript command (from `app/`): `/home/developer/.nvm/versions/node/v24.18.0/bin/node ./node_modules/typescript/bin/tsc --ignoreConfig --noEmit --target ES2021 --module Node16 --moduleResolution Node16 --skipLibCheck apps/backend/src/api/admin/refund-approvals/shared.ts apps/backend/src/api/admin/refund-approvals/__tests__/shared.unit.spec.ts` — **PASS**.

## Exact amount through refund execution

- Refund request validation now compares the requested integer `amount_minor` directly with remaining captured minor units, without converting either side to a floating-point major amount.
- The execute route builds a decimal string from the stored safe integer minor amount and currency scale, passes that string to Medusa's refund workflow (`BigNumberInput` accepts strings in the pinned source), and verifies/reconciles the returned PostgreSQL refund amount back to exact integer minor units. It no longer uses `Number(amount_minor) / scale` or floating-tolerance refund-row comparisons.
- Focused in-process route tests use mocked PostgreSQL and workflow boundaries with synthetic approvals. They confirm a near-limit USD amount reaches the workflow as `90071992547409.91`, a matching stored amount converts back to the same minor units, and a workflow result without a matching durable refund returns 503 and marks both execution and approval `uncertain`. The request-boundary test covers zero, negative, fractional, unsafe, string, and null `amount_minor` values and confirms they are rejected before requesting a DB connection. No database/API/service was contacted.
- Exact Node 24.18.0 Jest command (from `app/apps/backend`): `/home/developer/.nvm/versions/node/v24.18.0/bin/node ../../node_modules/jest/bin/jest.js --config '{"rootDir":".","testEnvironment":"node","transform":{"^.+\\.tsx?$":"@swc/jest"}}' --runInBand --runTestsByPath src/api/admin/refund-approvals/__tests__/route.unit.spec.ts src/api/admin/refund-approvals/__tests__/shared.unit.spec.ts 'src/api/admin/refund-approvals/[id]/execute/__tests__/route.unit.spec.ts' --forceExit` — **PASS**, 3 suites / 12 tests.
- Exact Node 24.18.0 TypeScript command (from `app/apps/backend`): `/home/developer/.nvm/versions/node/v24.18.0/bin/node ../../node_modules/typescript/bin/tsc --ignoreConfig --noEmit --target ES2021 --module Node16 --moduleResolution Node16 --skipLibCheck src/api/admin/refund-approvals/shared.ts src/api/admin/refund-approvals/route.ts 'src/api/admin/refund-approvals/[id]/execute/route.ts' src/api/admin/refund-approvals/__tests__/route.unit.spec.ts src/api/admin/refund-approvals/__tests__/shared.unit.spec.ts 'src/api/admin/refund-approvals/[id]/execute/__tests__/route.unit.spec.ts'` — **PASS**.
- These are helper and route-contract checks with synthetic data and mocks only. They do not verify Medusa/DB runtime integration or actual payment/refund execution.

## Verification

- Exact Node 24.18.0 Jest command (from `app/apps/backend`): `/home/developer/.nvm/versions/node/v24.18.0/bin/node ../../node_modules/jest/bin/jest.js --config '{"rootDir":".","testEnvironment":"node","transform":{"^.+\\.tsx?$":"@swc/jest"}}' --runInBand --runTestsByPath src/api/admin/order-adjustments/__tests__/route.unit.spec.ts --forceExit` — **PASS**, 1 suite / 4 tests. Covers unknown fields rejected before DB connect, finance-role denial before order access, matching line-item replay without current-state lookup, and changed-payload conflict without current-state lookup.
- Added and ran `app/apps/backend/src/api/admin/refund-approvals/[id]/execute/__tests__/route.unit.spec.ts` with an inline SWC Jest config: **PASS**, 1 suite / 2 tests. The synthetic `DATABASE_URL`, mocked `pg.Pool`, missing-actor and invalid-key cases both assert no `connect()` call and no refund workflow invocation. No `.env`, real DB, API service or network was used.
- Targeted TypeScript check for the refund-execute route and new test — **PASS**.
- Added and ran `app/apps/backend/src/api/admin/refund-approvals/[id]/approve/__tests__/route.unit.spec.ts` with the same in-process isolation: **PASS**, 1 suite / 2 tests. Missing actor and negative/fractional/unsafe/non-number revisions are rejected before `pg.Pool.connect()`. Targeted typecheck passed; no `.env`, real DB, API service or network was used.
- Added and ran `app/apps/backend/src/api/internal/mcp-audit/__tests__/route.unit.spec.ts` with mocked `pg.Pool` and a synthetic secret/URL: **PASS**, 1 suite / 4 tests. Null/absent/array/malformed events, wrong secrets (both different and equal byte lengths), unknown tools/outcomes and invalid latency values are rejected without a query; a valid synthetic event reaches the parameterized `INSERT` mock. Targeted typecheck passed. No `.env`, real DB, API service or network was used.
- Exact Node 24.18.0 TypeScript command (from `app/apps/backend`): `/home/developer/.nvm/versions/node/v24.18.0/bin/node ../../node_modules/typescript/bin/tsc --ignoreConfig --noEmit --target ES2021 --module Node16 --moduleResolution Node16 --skipLibCheck src/api/admin/order-adjustments/route.ts src/api/admin/order-adjustments/shared.ts src/api/admin/order-adjustments/__tests__/route.unit.spec.ts` — **PASS**.
- Hardened `adjust_order` idempotency ordering: after finance-role validation and the request-key advisory lock, an existing request is checked before the route checks current order or line-item state. The request hash is compared from the row already selected `FOR UPDATE`, avoiding a redundant second database query. A matching payload replays the stored adjustment even if the referenced item is no longer active; a changed payload returns 409. Mocked route tests confirm the denial and replay/conflict paths skip unauthorized order access. The route and its focused test typecheck; Jest passes **1 suite / 4 tests**. No live DB or MCP service was used.
- `git diff --check` — **PASS**.

## Limits

No valid new adjustment was submitted and no DB/API service was used. The mocked test verifies replay control flow but not durable persistence or replay against a live database. Finance authorization, approval/execution, audit persistence, and the official MCP SDK path remain outside this test. COM-13 remains **PARTIAL**.

## Local adjustment create-path coverage (2026-12-22, later)

- Added two mocked route cases to `app/apps/backend/src/api/admin/order-adjustments/__tests__/route.unit.spec.ts`: a finance-authorized price-adjustment request is inserted with status `requested` and the currency read from the order's payment collection; a line-item request whose item is not on the order returns 422 and never inserts an adjustment.
- Exact focused Jest command from `app/apps/backend`: `../../node_modules/.bin/jest --config jest.config.js --runInBand src/api/admin/order-adjustments/__tests__/route.unit.spec.ts` — **PASS**, 1 suite / 6 tests. It imports the route with mocked `pg.Pool`; `DATABASE_URL` is a synthetic unreachable URL and no socket/DB is opened.
- Targeted TypeScript command from `app/apps/backend`: `../../node_modules/.bin/tsc --pretty false -p /tmp/commercex-order-adjustment-tsconfig.json` — **PASS**. The temporary config includes only the adjustment route/shared helper/focused test.
- This adds mocked create-path/line-item ownership evidence only. It does not apply the migration, invoke PostgreSQL/MCP, approve or execute adjustments, or verify live audit persistence. COM-13 remains **PARTIAL**.

## Refund request boundary coverage (2026-12-22, later)

- Added focused cases for absent requester authentication and absent/malformed `Idempotency-Key` values (empty, whitespace-containing, newline-containing and over 200 characters). Each is rejected before the mocked PostgreSQL pool's `connect()` method is called. The existing invalid `amount_minor` boundary case remains in the same focused test file.
- Exact command from `app/apps/backend`: `../../node_modules/.bin/jest --config '{"rootDir":".","testEnvironment":"node","transform":{"^.+\\.tsx?$":"@swc/jest"}}' --runInBand --runTestsByPath src/api/admin/refund-approvals/__tests__/route.unit.spec.ts --forceExit` — latest **PASS**, 1 suite / 6 tests. The malformed-key fixture follows this helper's actual contract (printable ASCII, 1–200 chars); it is not a UUID-only contract.
- Targeted `tsc --ignoreConfig` over refund shared helpers, request route and unit test — **PASS**. The `pg.Pool` module is mocked, and no DB socket, service or external payment provider is contacted.
- This verifies request-boundary behavior only. It does not test role lookup against PostgreSQL, durable approval creation, MCP SDK execution, refund workflow, or real processor settlement. COM-13 remains **PARTIAL**.

## Refund request replay and payload conflict coverage (2026-12-22, later)

- Added mocked transaction tests for a repeated requester/idempotency key with the same canonical request payload and for the same key with a changed amount. Same-payload replay returns the existing approval with `replayed: true`; changed payload returns 409. Both assert the route does not query the payment simulator or issue a second approval insert after the idempotency-row lookup.
- The targeted refund request boundary suite now passes **1 suite / 5 tests**, covering unauthenticated denial, malformed key, invalid amount, exact replay and changed-payload conflict. The same focused TypeScript check passed. DB and payment state are mocked; no server/provider is contacted.
- This confirms local query/control-flow expectations, not cross-process advisory-lock behavior, PostgreSQL durability, or live payment state. COM-13 remains **PARTIAL**.

## Refund request transaction failure cleanup coverage (2026-12-22, later)

- Added an injected mock failure during the finance-role query after `BEGIN`. The route propagates the synthetic error, issues `ROLLBACK`, releases the client once, and sends no response body.
- The same focused refund request suite now passes **1 suite / 6 tests**. Targeted TypeScript check for the shared helper, request route and test passed. This covers catch/finally cleanup control flow only; it does not prove PostgreSQL rollback behavior or network failure recovery. COM-13 remains **PARTIAL**.

## Refund execution approver ownership coverage (2026-12-22, later)

- Added a mocked transaction case where the authenticated finance actor differs from `commerce_refund_approval.approved_by`. The route returns 403, releases the mocked client, and never invokes `refundPaymentWorkflow` or the follow-up pool queries.
- Exact focused command from `app/apps/backend`: `../../node_modules/.bin/jest --config '{"rootDir":".","testEnvironment":"node","transform":{"^.+\\.tsx?$":"@swc/jest"}}' --runInBand --runTestsByPath 'src/api/admin/refund-approvals/[id]/execute/__tests__/route.unit.spec.ts' --forceExit` — latest **PASS**, 1 suite / 8 tests. This file covers missing actor, malformed key, approver ownership, replay/recovery, exact decimal execution with mocked durable refund read-back, and uncertain outcome handling.
- Targeted TypeScript check for the refund helper, execute route and focused unit test — **PASS**; `git diff --check` — **PASS**. All PostgreSQL and Medusa workflow boundaries in the test are mocked; no DB/service/provider call occurred.
- This does not replace the existing live simulator E2E or establish external PSP settlement. COM-13 remains **PARTIAL**.

## Refund execution idempotency recovery coverage (2026-12-22, later)

- Added mocked cases for completed request replay, recovery of a previously processing request from a matching durable refund row, and a durable refund row whose amount mismatches the approval. Completed replay returns the saved response without calling `refundPaymentWorkflow` or additional pool queries. Exact recovery marks execution and approval completed without rerunning the workflow. Amount mismatch returns non-retryable 503, marks both records uncertain, and does not invoke the workflow.
- Exact focused Jest command from `app/apps/backend`: `../../node_modules/.bin/jest --config '{"rootDir":".","testEnvironment":"node","transform":{"^.+\\.tsx?$":"@swc/jest"}}' --runInBand --runTestsByPath 'src/api/admin/refund-approvals/[id]/execute/__tests__/route.unit.spec.ts' --forceExit` — **PASS**, 1 suite / 8 tests. Targeted TypeScript check for `shared.ts`, execute route and focused test — **PASS**; `git diff --check` — **PASS**.
- These tests assert mocked route/query ordering only. They do not prove PostgreSQL transaction isolation, concurrent execution, durable row behavior or external PSP semantics; COM-13 remains **PARTIAL**.

## Refund approval self-approval denial coverage (2026-12-22, later)

- Added a mocked approval transaction with an authenticated finance requester who is also the recorded refund requester. The route returns 403 and the test verifies no approval `UPDATE` is issued; the mocked transaction client is released.
- Exact focused command from `app/apps/backend`: `../../node_modules/.bin/jest --config '{"rootDir":".","testEnvironment":"node","transform":{"^.+\\.tsx?$":"@swc/jest"}}' --runInBand --runTestsByPath 'src/api/admin/refund-approvals/[id]/approve/__tests__/route.unit.spec.ts' --forceExit` — latest **PASS**, 1 suite / 7 tests.
- Targeted TypeScript check over the approval route and unit test — **PASS**; all DB calls are mocked and no service is opened. COM-13 still needs durable live role/approval evidence and remains **PARTIAL**.

## Refund approval role and stale revision coverage (2026-12-22, later)

- Added a mocked role-denial test: an actor without `refund_approver` receives 403 before the refund approval row is read.
- Added a stale-revision test: when the conditional `UPDATE ... WHERE status='pending' AND revision=$2` returns zero rows, the route returns 409 and releases the mock transaction client. The test confirms the expected approval ID, revision and actor are passed to the conditional update.
- The focused approve route suite now passes **1 suite / 7 tests** (missing actor, invalid revisions, self-approval denial, role denial, stale revision, and two transaction-failure rollback cases). Targeted TypeScript check passed. These are mocked control-flow/SQL parameter checks, not a live role or concurrent revision test; COM-13 remains **PARTIAL**.

## Refund approval transaction failure cleanup coverage (2026-12-22, later)

- Added injected failures in the finance-role query and conditional revision update. Both test cases verify that the original synthetic error is propagated, `ROLLBACK` is issued, the client is released exactly once, and no response body is sent.
- The focused approval test now passes **1 suite / 7 tests**. Targeted TypeScript check for approval route/test and `git diff --check` pass. This is mock transaction cleanup evidence only, not a live PostgreSQL rollback/failover guarantee. COM-13 remains **PARTIAL**.

## Focused finance-route regression recheck (2026-12-22)

- Ran one targeted Jest invocation over the order-adjustment request route and the refund request, approval, and execution route tests: **4 suites / 28 tests passed**. All database/workflow boundaries in these test files are mocked; no live DB, provider, API, or service was contacted.
- Ran a combined targeted TypeScript `--ignoreConfig` check over those four route modules and their four unit-test files using NodeNext resolution: **exit 0**.
- This is route/control-flow regression evidence only. It does not verify durable PostgreSQL locking/transactions, live Medusa workflows, external payment settlement, or user/admin browser flows. COM-13 remains **PARTIAL**.
# Additional unit coverage (2026-12-22)

- Added a focused route test that injects a synthetic PostgreSQL failure after `BEGIN` and proves the handler attempts `ROLLBACK`, does not `COMMIT`, propagates the original error, and releases its mocked client exactly once.
- Focused command: `npm run test:unit -- --runTestsByPath src/api/admin/order-adjustments/__tests__/route.unit.spec.ts` from `app/apps/backend`; result: 1 suite, 8/8 tests passed.
- The test replaces `pg.Pool` with an in-process mock and uses a non-routable local test URL; it did not open a DB connection or contact a service. This adds transaction cleanup coverage only; COM-13 remains PARTIAL for the broader missing write tools and production authorization/evidence limits.

## Refund request rejects fields outside its contract (2026-12-22)

- The refund request accepts only `order_id`, `amount_minor`, and `reason`, but previously ignored additional body fields. Added a synthetic `currency_code` case; before the fix the route continued into the DB branch instead of rejecting the body.
- The route now returns 422 `Unknown refund request fields are not allowed` before opening a PostgreSQL client when any other field is present.
- Focused command from `app/apps/backend`: `npm run test:unit -- --runTestsByPath src/api/admin/refund-approvals/__tests__/route.unit.spec.ts` — **1 suite / 7 tests passed**. Focused TypeScript check over the route and test with NodeNext resolution — **exit 0**. The test uses a mocked pool and synthetic input; no DB or service was contacted.
- This tightens request validation only. COM-13 remains **PARTIAL** for broader write-tool coverage and live authorization/audit/payment evidence.

## Refund approval rejects fields outside its contract (2026-12-22)

- Approval accepts only `expected_revision`, but previously ignored fields such as a caller-supplied `approved_by`. Added a synthetic extra-field case; before the fix the request continued into the mocked DB connection path.
- The route now returns 422 `Unknown refund approval fields are not allowed` before connecting to PostgreSQL when any field other than `expected_revision` is present.
- Focused command from `app/apps/backend`: `npm run test:unit -- --runTestsByPath 'src/api/admin/refund-approvals/[id]/approve/__tests__/route.unit.spec.ts'` — **1 suite / 8 tests passed**. Focused TypeScript check for the route/test — **exit 0**. No DB/service was contacted.
- This rejects ambiguous request payloads; it does not add live role, database concurrency, or payment evidence. COM-13 remains **PARTIAL**.

## Focused finance-route regression check (2026-12-22, current continuation)

- Ran the refund-request, refund-approval, and order-adjustment request route tests together with one targeted Jest command: **3 suites / 23 tests passed**. Then ran `tsc --ignoreConfig` over those three route modules and test files with NodeNext resolution: **exit 0**.
- All three suites replace their database/pool boundaries with in-process mocks and synthetic inputs. No DB, payment provider, API, server, or shared service was contacted. This does not verify PostgreSQL concurrency/durability, the real payment simulator, missing write-tool scope, or browser flows; COM-13 remains **PARTIAL**.

## Current finance request/refund route recheck (2026-12-22)

- Ran only the order-adjustment request and refund request/approve/execute route suites: **4 suites / 31 tests passed**. Targeted TypeScript check for those route/test pairs exited **0**; `git diff --check` is clean.
- The tests use mocked PostgreSQL and workflow boundaries; no DB, server, API, provider or network was contacted. This reconfirms request validation, actor checks, idempotency/recovery and transaction cleanup in their covered cases.
- No adjustment approval/execution behavior was added: the current acceptance documents do not define whether a price or line-item adjustment changes Medusa order/payment state, and choosing mutation semantics without that contract would be unsafe. COM-13 remains **PARTIAL** for adjustment approval/execution and live durable authorization evidence.

## MCP SDK adjustment adapter coverage (2026-12-22)

- The first expanded SDK mock showed `adjust_order` silently accepted an unknown `untrusted_override` field: pinned FastMCP 1.30.0 disabled low-level JSON Schema validation and generated schemas omitted `additionalProperties`. This violated the shared contract's reject-unknown-fields rule.
- `mcp_server.py` now uses a small `StrictFastMCP` subclass: it publishes `additionalProperties: false` on every top-level tool argument schema and re-registers the pinned SDK's built-in `tools/call` JSON Schema validation. The official Streamable HTTP SDK fixture runs over in-process ASGI with Starlette lifespan; it no longer starts Uvicorn or binds a socket. The harness covers all 10 tool schemas/calls, rejects unknown fields for search and adjustment, invalid adjustment enum/ID, negative/zero/fractional/boolean/string amounts, and verifies invalid calls caused no extra Medusa HTTP or audit invocation. The valid adjustment verifies synthetic Medusa path, POST method, forwarded bearer, idempotency key, exact JSON body, and decoded response.
- Exact command: `.venv-mcp/bin/python scripts/e2e_commerce_mcp.py` — **PASS** (Python 3.15.3, existing `.venv-mcp`, pinned `mcp==1.30.0`). Syntax compile and `git diff --check` also passed. The Medusa `urlopen` boundary is patched to `commercex-unit.invalid`; no DNS/network/Medusa/DB/service was contacted. Audit persistence and finance behavior remain mocked.
- `StrictFastMCP` overrides a protected SDK setup method; revalidate this behavior before changing the pinned MCP SDK. This closes the local MCP argument-validation and adapter coverage gap only. It does not prove live MCP authorization, database audit durability, adjustment approval/execution semantics, browser operation, or external PSP behavior. COM-13 remains **PARTIAL**.

## Current in-process MCP adapter recheck (2026-12-22)

- Re-ran exactly `.venv-mcp/bin/python scripts/e2e_commerce_mcp.py` against the current worktree. Result: **PASS**, all 10 tools listed/called; unknown fields and invalid adjustment type, ID, and amount forms were rejected; one valid adjustment produced exactly one mocked upstream request.
- Re-read the harness boundary: official SDK requests use `httpx.ASGITransport`, and Medusa URL calls, adjustment `urlopen`, and audit persistence are patched. No listener/socket, DNS/network, live Medusa, DB, or shared service was contacted.
- This reconfirms only MCP schema/adapter behavior against the pinned local SDK. Authorization, durable audit and finance behavior remain mocked; adjustment execution semantics and live product flow are not proven. COM-13 remains **PARTIAL**.
