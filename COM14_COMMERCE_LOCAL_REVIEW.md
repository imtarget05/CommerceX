# CommerceX COM-14 local allocation review

Status: **PARTIAL**. This closes numeric/snapshot validation gaps in the pure allocation helper; it does not verify live multi-warehouse reservation or performance acceptance.

## Finding and change

The allocator accepted individually safe integer quantities and unit costs, but their product or accumulated total could exceed JavaScript's exact integer range. That could return an inaccurate `total_cost_cents`. It also accepted duplicate location IDs, which could count one warehouse snapshot more than once. The helper now rejects unsafe line/total cost arithmetic and duplicate locations with explicit invalid-data errors.

## Verification

- `npm --prefix app/apps/backend run test:unit -- --runTestsByPath src/lib/__tests__/warehouse-allocation.unit.spec.ts` — **PASS**, 1 suite / 3 tests. Synthetic in-process cases cover per-line overflow, total overflow from individually safe lines, and duplicate location snapshots. No DB/API/service is invoked.
- Rechecked this exact file with the installed SWC transformer and inline Jest config that omits backend setup/`.env`: **PASS**, 1 suite / 3 tests.
- `./app/node_modules/.bin/tsc --ignoreConfig --noEmit --target ES2021 --module Node16 --moduleResolution Node16 --skipLibCheck app/apps/backend/src/lib/warehouse-allocation.ts` — **PASS**.
- `git diff --check` — **PASS**.

## Limits

No live allocation route, stock reservation or contention test was run. The API still revalidates inventory at reservation time; this helper only recommends an allocation from the supplied snapshot. COM-14 remains **PARTIAL** for live two-location contention and benchmark evidence.

## Baseline and no-oversell contract follow-up (2026-12-22)

- Added a synthetic in-process case for the explicit COM-14-T contract in `specifications/Enterprise_Portfolio_Spec/03_USE_CASES.md`: nearest-first baseline and lowest-cost eligible recommendation are both checked against per-location available quantities, their total quantities and costs are checked, and a too-slow location is excluded.
- The same case requests one unit more than eligible stock and verifies `manual_resolution_required`, a null recommendation, a baseline capped at available eligible stock, and `allocation_within_available_stock=true`. It does not imply that an unfulfilled baseline is a successful plan.
- Preserved the existing Vitest suite and added a separate backend-Jest contract file, since the workspace does not have the root Vitest runner installed. Exact focused command from `app/apps/backend`: `../../node_modules/.bin/jest --config '{"rootDir":".","testEnvironment":"node","transform":{"^.+\\.tsx?$":"@swc/jest"}}' --runInBand --runTestsByPath src/lib/__tests__/warehouse-allocation.contract.jest.ts --forceExit` — **PASS**, 1 suite / 1 test. The first assertion run exposed an arithmetic error in the expected baseline cost; after correcting 2×300 + 3×100 + 1×250 to 1,150 cents, the contract test passed. No DB/API/service was invoked.
- Targeted `tsc --ignoreConfig` for `warehouse-allocation.ts` and the new Jest contract file — **PASS**. No package was installed.
- This is helper-level synthetic contract evidence only. It does not prove concurrent inventory safety, reservation, live Medusa route behavior, or latency comparison. COM-14 remains **PARTIAL**.

## Adjustment request missing-order boundary (2026-12-22)

- Added a focused route unit case for an authenticated finance actor whose requested order lookup returns no active order/payment collection. It verifies 404, no adjustment INSERT, transaction COMMIT, and client release.
- Exact Jest target from `app/apps/backend`: `../../node_modules/.bin/jest --config jest.config.js --runInBand --runTestsByPath src/api/admin/order-adjustments/__tests__/route.unit.spec.ts` — **PASS**, 1 suite / 7 tests. The file uses a mocked `pg.Pool` and synthetic request/results; no DB connection or service was contacted.
- Targeted TypeScript check over `route.ts` and this route test with `--ignoreConfig`, NodeNext resolution, and `--skipLibCheck` — **PASS**. This is focused route evidence only; live order adjustments and warehouse contention remain unverified, so COM-14 stays **PARTIAL**.

## Bounded brute-force allocator contract check (2026-12-22)

- Added a small exhaustive synthetic oracle to `warehouse-allocation.contract.unit.spec.ts`. Across three fixed 3-location snapshots, delivery caps 0–4 and requests from 1 through one above total stock, the test compares the helper's optimized cost/status with all bounded integer allocations. It also asserts eligible delivery days and distinguishes infeasible plans as `manual_resolution_required` with no recommendation.
- Exact targeted command: `npm --prefix app/apps/backend run test:unit -- --runTestsByPath src/lib/__tests__/warehouse-allocation.unit.spec.ts src/lib/__tests__/warehouse-allocation.contract.unit.spec.ts --runInBand` — **2 suites / 5 tests passed**. Whole backend TypeScript check and `git diff --check` passed. The suites use synthetic in-process data only; no DB/API/service, network, benchmark or fixture file was used.
- Correction: an earlier section named `warehouse-allocation.contract.jest.ts`; the current checked-in file is `warehouse-allocation.contract.unit.spec.ts`, and the command above is the verified current invocation. This strengthens the pure optimizer contract only; live route behavior, concurrent stock reservation and latency comparison remain open. COM-14 stays **PARTIAL**.

## Allocation route rejects incomplete warehouse snapshots (2026-12-22)

- Route review found that a location with positive available stock but no cost/SLA policy was silently omitted. If another location could fulfill the request, the route returned `recommended` despite not comparing all available warehouses. Malformed policy values and invalid stock/reservation quantities could likewise be filtered out.
- The route now rejects the full recommendation with 503 `warehouse_allocation_snapshot_incomplete` if any positive-available location lacks a valid non-negative safe-integer cost/delivery policy, or if stocked/reserved quantities are invalid or reserved exceeds stocked. Fully reserved/zero-stock locations do not require a policy because they cannot contribute to an allocation. No stock is reserved by this endpoint.
- A new route test first reproduced the partial-policy bug: it expected 503 but received 200 with a misleading recommendation. After the fix, route mocks cover missing and negative-cost policies, valid stock-location metadata policy with numeric database strings, a fully reserved location without policy, and reserved quantity exceeding stock. The combined exact target for route and helper contract tests passed **3 suites / 10 tests**; whole backend TypeScript check and `git diff --check` passed. No DB/API/service/network or dependency installation occurred.
- This prevents a recommendation from claiming completeness over an incomplete policy snapshot. It does not prove live Medusa query behavior or concurrent no-oversell; COM-14 remains **PARTIAL** pending isolated live contention and measured comparison.

## Current focused COM-14 unit recheck (2026-12-22)

- The combined five-suite command recorded in the current COM-12 review also ran `recommendation-ranking.unit.spec.ts` and `warehouse-allocation.contract.unit.spec.ts`; all **76/76 tests** across the five suites passed. These two suites check synthetic ranking statistics/inputs and the warehouse allocation contract with in-process data.
- No live inventory API, DB, service or benchmark harness was invoked. This does not verify concurrent reservation behavior or measured baseline/candidate performance; COM-14 remains **PARTIAL**.

## Malformed location-level fail-closed check (2026-12-22, current continuation)

- Added a synthetic route case with one valid inventory level and one `null` level. RED reproduced an uncaught `TypeError` while collecting location IDs, before the existing incomplete-snapshot check.
- The route now validates levels while gathering location IDs and returns 503 `warehouse_allocation_snapshot_incomplete` for a malformed entry or non-array snapshot. Exact target `npm --prefix app/apps/backend run test:unit -- --runTestsByPath src/api/admin/allocation/recommend/__tests__/route.unit.spec.ts --runInBand` passed **1 suite / 13 tests**. Whole backend TypeScript check and `git diff --check` passed.
- Test uses mocked query and synthetic in-memory data; no DB/API/service was contacted. COM-14 remains **PARTIAL** because this does not establish live multi-location contention or measured performance.
# Missing stock-location relation fails closed (2026-12-22)

- Route review found a gap in the “complete snapshot” contract: when a stock level referenced a location omitted from Medusa's location query, a configured policy for that ID still let the endpoint return a recommendation. The new synthetic test reproduced this before the fix (expected 503, received 200).
- The route now requires the location query result to be an array of unique, valid IDs containing every location referenced by the stock-level snapshot. Missing, malformed, or duplicate location rows return 503 `warehouse_allocation_snapshot_incomplete` before optimization.
- Focused command from `app/apps/backend`: `npm run test:unit -- --runTestsByPath src/api/admin/allocation/recommend/__tests__/route.unit.spec.ts` — **1 suite / 14 tests passed**. Focused TypeScript check over the route and route test using `tsc --ignoreConfig --noEmit --target ES2022 --module NodeNext --moduleResolution NodeNext --skipLibCheck` — **exit 0**. All data/query boundaries are in-process mocks; no DB, server, or service was used.
- This verifies response behavior for synthetic snapshots, not Medusa live query consistency or reservation-time concurrency. COM-14 remains **PARTIAL** pending isolated live contention and measured comparison.
