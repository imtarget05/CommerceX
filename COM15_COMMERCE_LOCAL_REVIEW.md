# CommerceX COM-15 local ranking review

Status: **PARTIAL**. This review hardens synthetic latency-statistic validation and adds focused coverage for a documented cold-start fallback; it does not expand behavioral data or prove recommendation quality/performance.

## Finding and change

The local evaluator's `percentile` helper returned `0` for an empty sample array and could calculate a value from non-finite observations. That could make an invalid latency sample set look like a valid report. The helper now rejects empty samples, negative/non-finite latency values, and percentile parameters outside 0–100 before computing nearest-rank results.

The recommendation route already documents that a failed order-history query falls back to synthetic popularity. A focused route unit test now checks this path returns `cold_start_popularity` and only the visible synthetic product, without requiring a database or service.

The offline evaluator also measured each ranking call twice: one timing contributed to the mean while a second timing contributed to percentiles. It now stores one measured latency per invocation and derives mean/p50/p95/p99 from that same sample set. `summarizeLatencySamples` validates the sample set before calculating any statistic. This improves internal consistency of the synthetic report; it does not convert fixture measurements into production benchmark evidence.

## Verification

- `npm --prefix app/apps/backend run test:unit -- --runTestsByPath src/lib/__tests__/recommendation-ranking.unit.spec.ts` — **PASS**, 1 suite / 2 tests. Synthetic in-process cases verify nearest-rank values and rejection of empty, NaN, infinite, negative and out-of-range inputs. No DB/API/service is invoked.
- Targeted Jest route test — **PASS**, 1 suite / 5 tests. In-process request mocks verify missing/non-customer actors, missing sales-channel scope, missing consent, order-history filtering by authenticated customer ID and channel, and cold-start fallback when the consented history lookup throws. Ran the single test file with the installed SWC transformer and an inline Jest config that omitted backend setup (which loads `.env`). No DB/API/service was invoked. Jest printed a haste naming collision warning for the existing generated `.medusa/server/package.json`; all five tests passed.
- Targeted consent Jest test — **PASS**, 1 suite / 3 tests. In-process mocks verify customer-only opt-in preserves existing metadata and sends the authenticated customer ID, boolean consent and timestamp to the update workflow; denial and malformed-body cases also pass. Used the installed SWC transformer with an inline config that omitted backend setup (which loads `.env`). No DB/API/service was invoked; the workflow itself was mocked, so this does not prove persistence.
- `./app/node_modules/.bin/tsc --ignoreConfig --noEmit --target ES2021 --module Node16 --moduleResolution Node16 --resolveJsonModule --esModuleInterop --skipLibCheck --types node --typeRoots app/node_modules/@types app/apps/backend/src/lib/recommendation-ranking.ts` — **PASS**.
- The same targeted TypeScript options also passed for `app/apps/backend/src/api/store/recommendations/route.ts` and its new focused unit test.
- Targeted typecheck also passed for `app/apps/backend/src/api/store/recommendations/consent/route.ts` and its request-boundary unit test.
- `git diff --check` — **PASS**.
- Focused ranking test via backend Jest — **PASS**, 1 suite / 3 tests. Synthetic observations verify nearest-rank percentiles, rejection of invalid sample sets, and mean plus percentiles from the same observations. No DB/API/service is invoked. Initial attempt with the separate root Vitest setup could not start because that runner is not installed in the workspace; no package was installed, and the existing backend Jest runner was used instead.
- Targeted TypeScript check for `recommendation-ranking.ts` — **PASS** after the shared-sample change.

## Limits

The checked-in evaluation fixture has seven synthetic cases. The new consent test verifies the workflow call contract only; it does not execute or prove workflow persistence. The changed evaluator still uses synthetic fixture data and helper-only timings; it does not add representative behavior data, improve or validate holdout methodology, record a route-level latency benchmark, or establish production recommendation quality. COM-15 remains **PARTIAL**.

## Prototype-shaped handle safety (2026-12-22)

- A pure synthetic test reproduced a prototype collision in `trainRecommendationModel`: training on handle `__proto__` wrote a probe key onto `Object.prototype`, and the candidate was then omitted by ranking. The unit test removes its prototype probe in `finally`, including on the failing RED run.
- Popularity, co-occurrence and personalized score maps now use null-prototype dictionaries. Reads from model/personalization dictionaries require own properties, so inherited names such as `__proto__` and `constructor` are treated as handles only when present in training data.
- Focused backend Jest tests for the ranking helper and mocked recommendation route passed **2 suites / 10 tests**. Targeted TypeScript check for the helper and ranking test under the repository's ES2021 target exited 0. No DB, API, network or service was contacted.
- Whole backend TypeScript check was attempted and remains blocked by six existing test files importing unavailable `vitest`: `assistant-safety.unit.spec.ts`, `com12-com13-adversarial.unit.spec.ts`, `fraud-risk.unit.spec.ts`, `request-telemetry.unit.spec.ts`, `warehouse-allocation.contract.unit.spec.ts` and `warehouse-allocation.unit.spec.ts`. No dependency was installed and those files were left untouched in this follow-up. COM-15 remains **PARTIAL**; this closes only a local prototype-key correctness/security edge, not recommendation quality, consent persistence or production performance evidence.

## Channel-scoped personalized fallback (2026-12-22)

- Added a synthetic regression for a consenting customer's history where its co-occurrence candidates are all hidden from the current publishable sales channel but an unrelated popular product is visible. Before the change, the helper returned no recommendations while labeling the response personalized.
- `rankProducts` now falls back to popularity only when the visible, unseen personalized result set is empty. It still excludes purchased handles and ranks only the caller-provided visible handle set. A companion test verifies that visible personalized candidates stay in personalized mode even if unrelated popular products are also visible.
- Added a mocked route regression using the checked-in synthetic fixture: a purchased `t-shirt` has co-occurrence candidates outside the visible set, while `sweatpants` is visible and popular. The route now returns only that scoped fallback. The exact focused command `npm --prefix app/apps/backend run test:unit -- --runTestsByPath src/lib/__tests__/recommendation-ranking.unit.spec.ts src/api/store/recommendations/__tests__/route.unit.spec.ts --runInBand` passed **2 suites / 13 tests**. Whole backend TypeScript check `./app/node_modules/.bin/tsc --noEmit -p app/apps/backend/tsconfig.json` and `git diff --check` passed. Tests use mocked customer/query modules and the checked-in synthetic fixture; no DB, API, service, network, model or dependency installation was used.
- Correction to the earlier Vitest/typecheck blocker above: the current workspace includes the later Vitest import fixes, and the whole backend TypeScript check now passes. This supersedes that earlier status note; it does not close COM-15's broad holdout or route latency evidence.
- This is one pure ranking fallback behavior; it does not add recommendation data, expand consent scope, or establish quality/performance. COM-15 remains **PARTIAL**.

## NDCG duplicate-handle integrity (2026-12-22, current session)

- Added a synthetic RED case showing `ndcgAtK(['a', 'a'], ['a'], 5)` returned **1.6309**, above the valid NDCG maximum of 1. Duplicate relevant handles also distorted the ideal denominator, and `k=0`/fractional cutoffs were accepted.
- The ranking helper now deduplicates visible handles before returning recommendations. `ndcgAtK` validates positive integer `k` and string handle lists, deduplicates ranked/relevant handles, and computes the ideal DCG from unique relevant items.
- `npm --prefix app/apps/backend run test:unit -- --runTestsByPath src/lib/__tests__/recommendation-ranking.unit.spec.ts --runInBand` — **1 suite / 10 tests passed**. A targeted Node16/ES2021 TypeScript check over the ranking helper and unit test exited 0. No DB/API/service/network or dependency installation occurred.
- This ensures metric integrity for duplicate/malformed synthetic handle lists; it does not improve dataset representativeness, prove model efficacy or add route-level performance evidence. COM-15 remains **PARTIAL**.

## Current focused COM-15 unit recheck (2026-12-22)

- The five-suite in-process verification recorded in `COM12_COMMERCE_LOCAL_REVIEW.md` includes `recommendations/route.unit.spec.ts` and `recommendation-ranking.unit.spec.ts`; all **76/76 tests** across the batch passed. The route/query and ranking data are mocked/synthetic, and no DB, API, service, network or model was contacted.
- This rechecks route contracts and pure ranking behavior only; it does not add representative holdout data, prove consent persistence, or provide route-level measured latency. COM-15 remains **PARTIAL**.

## Recommendation result-limit validation (2026-12-22, current continuation)

- A synthetic RED case confirmed that `rankProducts(..., -1)` did not reject an invalid limit and delegated to `Array.slice`, which can return most of the candidate list. Fractional and non-finite limits were also silently coerced.
- The helper now requires a positive safe-integer result limit and throws `invalid_recommendation_limit` otherwise. The valid case verifies a limit of 2 returns exactly two recommendations.
- Exact target `npm --prefix app/apps/backend run test:unit -- --runTestsByPath src/lib/__tests__/recommendation-ranking.unit.spec.ts --runInBand` passed **1 suite / 11 tests**. Whole backend TypeScript check and `git diff --check` passed. Synthetic in-process only; COM-15 remains **PARTIAL** pending representative holdout and route-level latency evidence.

## Finite-sample mean overflow guard (2026-12-22, current continuation)

- Added a synthetic extreme-value test showing that averaging two individually finite `Number.MAX_VALUE` latency samples via a direct sum returned `Infinity`. This could serialize an otherwise structurally accepted summary as invalid JSON data.
- Replaced direct summation with an incremental mean that remains finite for non-negative finite inputs. The exact target `npm run test:unit -- --runTestsByPath src/lib/__tests__/recommendation-ranking.unit.spec.ts` from `app/apps/backend` passes **1 suite / 12 tests**; focused Node16/ES2021 TypeScript check for the helper/test exits 0.
- This protects summary arithmetic from overflow; it does not supply representative holdout data or route-level performance evidence. COM-15 remains **PARTIAL**.

## Publishable sales-channel context validation (2026-12-22, current continuation)

- The store recommendation route dereferenced `publishable_key_context.sales_channel_ids` without validating the context shape. Added five synthetic cases for missing context, null/non-array IDs, null entries, and blank IDs. Before the fix these cases threw or proceeded toward customer lookup instead of failing closed.
- The route now requires a non-empty array of non-blank string channel IDs and returns 403 `publishable_key_has_no_sales_channel` before resolving the customer or querying data otherwise.
- Focused command from `app/apps/backend`: `npm run test:unit -- --runTestsByPath src/api/store/recommendations/__tests__/route.unit.spec.ts src/lib/__tests__/recommendation-ranking.unit.spec.ts` — **2 suites / 23 tests passed**. Focused Node16/ES2021 TypeScript check over the route, route test, ranking helper and helper test — **exit 0**. Tests use in-process mocks and synthetic values; no DB/API/service/model/network was used.
- This validates malformed channel-scope handling only; representative holdout quality, consent persistence, and route-level production latency remain unverified. COM-15 remains **PARTIAL**.

## Current route and ranking helper recheck (2026-12-22)

- Re-read the recommendation route and helper. The route requires authenticated customer identity and explicit consent before order-history lookup; the history query is constrained to that customer and publishable sales-channel scope; recommendations are mapped only from the published, channel-visible product set. The pure ranker excludes history items, deduplicates visible handles and falls back to popularity when no personalized candidate is visible.
- Re-ran the two focused suites only: `route.unit.spec.ts` and `recommendation-ranking.unit.spec.ts` — **2 suites / 23 tests passed**. Targeted TypeScript check exited **0** with `--resolveJsonModule --esModuleInterop`; `git diff --check` is clean. All query boundaries in these unit tests are mocked.
- Source/unit evidence does not establish live Medusa query semantics, broad holdout quality, or route latency percentiles. No concrete local contract defect was found in this read-only review; COM-15 remains **PARTIAL**.

## Route latency measurement boundary (2026-12-22, current continuation)

- The recommendation GET response's `latency_ms` timer began only after customer lookup, consent validation, and the published/channel-visible product query. That excluded two database reads and underreported successful route-handler latency against COM-15-T's latency comparison requirement.
- Moved the timer start to the beginning of the GET handler. Added an in-process route test with synthetic customer/product/order results and a controlled monotonic clock; it asserts the clock starts before customer and catalog reads and returns their elapsed handler time. The test failed before the change because the first clock event followed the customer read.
- Focused route unit test passed **12/12**. `./node_modules/.bin/tsc --noEmit -p apps/backend/tsconfig.json` exited 0; targeted `git diff --check` passed. No database, API, server, load or external service was used.
- This corrects the route's internal timing window but does not include middleware, network transfer or client-observed duration. There is still no representative holdout or measured p50/p95 route benchmark, so COM-15 remains **PARTIAL**.
