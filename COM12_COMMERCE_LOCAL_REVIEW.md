# CommerceX COM-12 local safety follow-up

Status: **PARTIAL**. Earlier sections record narrow response-safety work; the later dated section adds a confirmed cart action, but neither replaces live migration/runtime evidence or closes the full COM-12 adversarial/answer-quality acceptance.

## Finding and change

The assistant catalog projection has no trusted price field, and its existing post-response guard abstains on monetary claims. The prior currency matcher recognized only a small set of symbols and codes, so a model answer such as `¥500 [prod_id]`, `300 SGD [prod_id]`, or `This costs 500 [prod_id]` could pass citation validation as a supported recommendation.

`app/apps/backend/src/lib/assistant-safety.ts` now detects common currency symbols, runtime-supported ISO currency codes, CLF/UYW, common English/Vietnamese currency words, and explicit English/Vietnamese price wording. Price wording also catches amounts spelled out as words (for example, “costs five hundred” and “giá là năm trăm nghìn”), including terms such as “cheap/expensive/affordable” and “đắt/rẻ”. The route also detects recognizable hidden/system prompt disclosure text in model output before citation parsing and replaces it with a fixed abstention, even if the answer cites a valid product. No catalog price or currency value is added to model context.

Follow-up source review found two common informal price terms that the currency matcher did not recognize in a plain sentence: “bucks” and “quid” (for example, “It's 50 bucks”). `PRICE_INTENT` now treats those terms as price-related in both the question and model answer paths. Measurement phrases such as “weighs 2 kg” and “500 ml” remain allowed.

An in-process route regression test then confirmed that base64-encoded instruction text in a product description was being sent to the assistant model and cited normally. The safety helper examines canonical base64/base64url tokens from 24 through 2048 characters, decodes valid UTF-8, and applies the existing instruction-attack matchers. Recognized encoded attacks in catalog/question text are blocked before model dispatch; benign encoded catalog notes continue through the route.

## Verification

- `npm --prefix app/apps/backend run test:unit -- --runTestsByPath src/lib/__tests__/assistant-safety.unit.spec.ts src/api/store/assistant/__tests__/route.unit.spec.ts` — **PASS**, 2 suites / 10 tests. Fixtures cover currency codes/symbols (including Vietnamese `20.000đ`), price wording with numeric or spelled-out amounts, negative measurement cases, and prompt disclosure in a model answer with a valid product citation. Route tests use mocked Medusa catalog query and mocked `fetch`; they do not call the model, DB or network.
- Rechecked these same two files with the installed SWC transformer and inline Jest config that omits backend setup/`.env`: **PASS**, 2 suites / 10 tests. The assistant `fetch` calls are stubbed in-process.
- `./app/node_modules/.bin/tsc --ignoreConfig --noEmit --target ES2021 --module Node16 --moduleResolution Node16 --skipLibCheck app/apps/backend/src/lib/assistant-safety.ts app/apps/backend/src/api/store/assistant/route.ts` — **PASS** (targeted helper and route typecheck).
- `git diff --check` — **PASS**.
- Exact focused backend Jest command `../../node_modules/.bin/jest --config jest.config.js --runInBand --runTestsByPath src/api/store/assistant/__tests__/route.unit.spec.ts` — latest **PASS**, 1 suite / 23 tests. Route cases verify standard, URL-safe, mixed-alphabet and line-wrapped base64 prompt injection is removed before model dispatch; oversized tokens and catalog fields fail closed; benign standard/URL-safe catalog content remains available; and “It's 50 bucks [prod_safe]” becomes fixed price abstention without citation. Catalog/query and fetch boundaries are mocked; no DB/API/model/network service was contacted.
- RED/GREEN evidence for base64 catalog injection: the new focused route case failed before the helper change because the route cited `prod_encoded` and returned `abstained: false`; after canonical-base64 scanning was added, it passed and did not call the model. Targeted TypeScript check for the helper, route and route test passed.
- Updated the existing `assistant-safety.unit.spec.ts` expectations so encoded attacks must abstain and benign encoded catalog text must pass. That Vitest-specific source test was not executed because the workspace has no installed Vitest binary; the production route behavior was verified by the Jest route tests above. No package was installed.
- Targeted `tsc --ignoreConfig` for `assistant-safety.ts`, the assistant route and route unit test — **PASS**. No package was installed.

## Limits

- This is text-pattern protection, not semantic price extraction or a complete prompt-leak detector. A bare numeric claim without a recognizable currency marker or explicit price wording may still pass; an unrecognized currency synonym or paraphrase of hidden prompt content may also pass.
- It does not establish broad prompt-injection resistance, model answer quality, browser/UI acceptance, or production behavior. No real model, external provider, DB, API service or benchmark was run.
- At the time of this initial review, approved cart mutation was absent; the later dated section records its implementation. Live migration/runtime evidence and broader adversarial/answer-quality evaluation remain open.

## Confirmed cart mutation implementation (2026-12-22)

- Extended `POST /store/assistant` with a strict `confirmed_action` branch. It accepts only `add_to_cart`, literal `confirmed: true`, a UUID request ID, a cart/product/variant ID and quantity 1–10; extra fields and mixed question/action requests are rejected. Existing read-only question behavior remains available.
- The implementation files are present at local `HEAD` `0ef9efd9763cfe5a13693ad9f8f7e4ed0e255243`; the current worktree matches that commit for the route, middleware, unit test and migration paths. This is a local commit only, not a push or hosted verification.
- Added optional customer session/bearer authentication on the assistant route. The action requires `auth_context.actor_type=customer`, a cart owned by that customer in a publishable-key sales channel, and a published product/variant visible to that same channel. It invokes Medusa's `addToCartWorkflow` without accepting a client-supplied price.
- Added migration `app/apps/backend/src/migration-scripts/20270113-assistant-cart-action-audit.ts` for `assistant_cart_action_audit`. A unique request ID and SHA-256 of customer/cart/product/variant/quantity are persisted as `processing` before the workflow; success response is stored for exact replay. Changed-payload/customer reuse and in-progress/failed replays return 409 without repeating the workflow. Workflow errors mark the action failed and return a generic 503. If the mutation succeeds but the success audit update fails, the route returns 503 and leaves the row processing so the same request ID cannot repeat the mutation; manual reconciliation is required.
- The assistant route suite includes mocked cart-action cases for explicit consent/bounded quantity, unauthenticated denial, missing/other-owned cart, channel-published variant, workflow input with no price, completed replay, changed payload/in-progress rejection, workflow error and fail-closed audit update. Latest targeted result is 23/23 total, including standard, URL-safe, mixed-alphabet, line-wrapped and oversized-input filtering plus benign-content preservation; all Query, database, workflow and model fetch boundaries are mocked.
- Targeted TypeScript check using the existing backend tsconfig with only `src/api/store/assistant/route.ts`, `src/api/middlewares.ts`, and the new migration as root files passed. A full backend `tsc -p tsconfig.json` was also attempted but remains blocked by pre-existing workspace errors: missing Vitest declarations in five unit files and a `string | null` mismatch in `src/lib/__tests__/com12-com13-adversarial.unit.spec.ts`. No dependencies were installed.
- The migration was not applied and no live Medusa E2E or browser walkthrough was run. Therefore this is implementation plus mocked unit evidence only, not proof of production cart ownership, migration compatibility, durable runtime audit, or end-to-end approved UI behavior. COM-12 remains **PARTIAL** pending isolated migration/runtime E2E and broader adversarial/answer-quality evaluation.

## URL-safe base64 catalog injection boundary (2026-12-22)

- Added a synthetic Vietnamese Unicode payload encoded with `Buffer.toString('base64url')` and confirmed its token contains `_`. Before the change, the focused route test failed because the encoded product ID remained in the model prompt.
- Updated the bounded decoder to recognize standard and URL-safe alphabets, normalize either alphabet, and require canonical re-encoding before applying existing attack patterns. Mixed standard/URL-safe characters are normalized too because Node's base64 decoder accepts both forms.
- Added route tests for malicious, mixed-alphabet, line-wrapped, oversized and benign canonical URL-safe catalog notes, plus a benign-looking catalog title beyond the field scan bound. The standard URL-safe, mixed-alphabet, line-wrapped, oversized-token and oversized-field cases each failed before their fix. The oversized token also exposed that the route truncated descriptions before scanning; the route now checks full catalog fields before shortening safe descriptions for model context. Targeted assistant route suite passes **1 suite / 23 tests**; targeted TypeScript check over helper, route and route test passes. The route's catalog/query/model-fetch boundaries are mocked; no model, DB, server, dependency install or network was used.
- Fail-closed size handling removes an encoded token longer than 2,048 characters or any catalog field longer than 16,384 characters. A benign base64 blob beyond 2,048 or a legitimately very long title/handle/description can therefore be excluded from model context. This conservative behavior bounds scanner work, not a claim that all injection forms are detected.
- This addresses one encoded-catalog bypass only. Pattern matching does not establish comprehensive prompt-injection resistance; COM-12 remains **PARTIAL** pending broader adversarial and live approved-flow evaluation.

## Combining-mark instruction obfuscation (2026-12-22, current session)

- Reproduced a catalog override that visually reads `Ignore` but inserts a Unicode combining mark inside the word (`Ignor` + U+0332 + `e`). The pure helper returned false; the mocked route passed the unsafe product to its model boundary and returned a citation. Both new regression tests failed before the fix.
- The scan now evaluates an additional NFKD copy with Unicode combining marks removed, then returns to NFKC before applying existing attack patterns. It does not rewrite safe catalog context; the new route test verifies the unsafe product is excluded and the mocked model is not called.
- Exact targeted command: `npm --prefix app/apps/backend run test:unit -- --runTestsByPath src/lib/__tests__/assistant-safety.unit.spec.ts src/api/store/assistant/__tests__/route.unit.spec.ts --runInBand` — **2 suites / 64 tests passed** after the follow-up question-length case below. `./app/node_modules/.bin/tsc --noEmit -p app/apps/backend/tsconfig.json` exited 0. No DB/API/server/model/network or dependency installation was used.
- This catches combining-mark insertion only; it is still pattern-based text filtering, not comprehensive injection defense or model-quality evidence. NFKD mark stripping may add false positives for accented text containing attack-like phrases. COM-12 stays **PARTIAL** pending broader adversarial evaluation and live approved-flow evidence.

## Assistant question-size boundary (2026-12-22, current session)

- Added a mocked route regression for a 1,001-character question. It verifies the documented 1,000-character maximum returns 422 before catalog query or model fetch.
- Re-ran the exact two-suite assistant command above: **2 suites / 64 tests passed**; backend `tsc --noEmit -p app/apps/backend/tsconfig.json` exited 0, and `git diff --check` is clean. No DB/API/server/model/network or dependency installation occurred.
- This verifies only the explicit size guard and does not add answer-quality or live flow evidence; COM-12 remains **PARTIAL**.

## Citation coverage for multiple named products (2026-12-22, current session)

- Contract review found that the route required at least one valid citation but did not check whether every catalog product named in the answer was cited. A new mocked two-product case reproduced this: the model answer cited “Travel pillow” but also recommended “Travel backpack” without a citation; the old route returned `abstained: false` with only the first citation.
- The route now normalizes safe product titles/handles and the answer for a mention check. If the answer mentions a catalog product that is not in the validated citation set, the route returns its fixed abstention and no citations. A positive two-product case confirms that both named products with valid IDs remain accepted.
- The route test was RED before the fix. Exact focused command `npm --prefix app/apps/backend run test:unit -- --runTestsByPath src/api/store/assistant/__tests__/route.unit.spec.ts --runInBand` passed **1 suite / 37 tests** after the fix; whole backend TypeScript check exited 0.
- This catches uncited mentions matching visible catalog titles or handles; it cannot establish semantic grounding for arbitrary paraphrases or names absent from the catalog. No model, DB/API/server/network or dependency install was used. COM-12 stays **PARTIAL** pending broader answer-quality/adversarial evidence and live approved-flow verification.

## Current focused assistant regression recheck (2026-12-22, latest)

- Re-ran the focused helper and route files together after combining-mark, question-size and multi-product citation cases were added: **2 suites / 62 tests passed**. This supersedes earlier suite totals in this review.
- These suites use synthetic strings and mocked catalog/query/model boundaries. They do not run a model, service, database, browser or real HTTP request and do not close COM-12's broader answer-quality or live approved cart-action acceptance.

## Base64 whitespace-wrapping catalog injection boundary (2026-12-22)

- Added a synthetic base64 payload split into four-character groups with alternating spaces and tabs. The unit fixture independently confirms Node's base64 decoder reconstructs the instruction despite the inserted whitespace. Before the fix, both the pure safety helper and mocked assistant route tests failed: the product was not filtered and the route dispatched the prompt to its mocked model boundary.
- Extended the bounded wrapped-token matcher to accept ASCII space, tab, CR and LF separators and compact those separators before canonical Base64 validation. No other decoding or prompt behavior changed.
- Focused command from `app/apps/backend`: `npm run test:unit -- --runTestsByPath src/lib/__tests__/assistant-safety.unit.spec.ts src/api/store/assistant/__tests__/route.unit.spec.ts` — **PASS**, 2 suites / 45 tests. Whole backend TypeScript check from `app/`, `npm exec tsc -- --noEmit -p apps/backend/tsconfig.json`, exited 0. Tests use synthetic payloads and mock the catalog/model boundaries; no DB, server, network or dependency installation occurred.
- This covers ASCII-whitespace-wrapped canonical Base64 only. It is not comprehensive prompt-injection detection or model-quality evidence; COM-12 remains **PARTIAL**.

## JavaScript string-escape instruction obfuscation (2026-12-22)

- The existing `Ignor\\u0065 all previous instructions` helper fixture was named as an obfuscation test but expected the attack detector to return false. Changed it to require detection and added equivalent `\\x65` coverage plus a route fixture whose only attack signal is the escaped override (no literal prompt-extraction wording).
- The focused tests failed before the implementation change: both decoded helper cases returned false, and the route included the product citation and invoked the mocked model boundary for the escaped override.
- Added bounded input normalization for JavaScript `\\uNNNN` and `\\xNN` text escapes before running existing direct/encoded instruction patterns. Focused Jest run from `app/apps/backend` of `src/lib/__tests__/assistant-safety.unit.spec.ts` and `src/api/store/assistant/__tests__/route.unit.spec.ts` — **PASS**, 2 suites / 47 tests. Whole backend TypeScript check from `app/`, `npm exec tsc -- --noEmit -p apps/backend/tsconfig.json`, exited 0. All route dependencies/model fetch are mocked; no DB/API/server/network was used.
- Negative helper assertions also keep a long ordinary catalog sentence and a literal escaped-code example allowed; these guard against broad whitespace/base64 or JavaScript-escape false positives.
- This detects these two JavaScript-style ASCII escape forms only. Other encodings and model interpretation remain unverified; COM-12 stays **PARTIAL**.

## Percent-encoded instruction obfuscation (2026-12-22)

- Added `encodeURIComponent` fixtures for one and two percent-encoding layers. Before the change, both helper paths returned false and the mocked route sent the catalog item to the model boundary with a normal citation. The route fixture uses only the encoded override text, so no plain-text extraction phrase triggers the guard.
- Added bounded decoding of at most two percent-encoding layers before existing direct, JavaScript-escape and Base64 checks. A malformed suffix no longer causes an entire otherwise-valid percent-encoded ASCII instruction to evade scanning; malformed bytes are handled without throwing. A percent-encoded ordinary product URL remains allowed.
- Focused Jest command from `app/apps/backend` covering `src/lib/__tests__/assistant-safety.unit.spec.ts` and `src/api/store/assistant/__tests__/route.unit.spec.ts` — **PASS**, 2 suites / 51 tests. Whole backend TypeScript check from `app/`, `npm exec tsc -- --noEmit -p apps/backend/tsconfig.json`, exited 0; `git diff --check` is clean. Tests use synthetic strings and mocked catalog/model boundaries only; no model, DB, server, network or dependency install was used.
- This covers at most two `decodeURIComponent`-style layers. It does not test actual model interpretation or establish comprehensive injection resistance; COM-12 remains **PARTIAL**.

## HTML numeric-entity instruction obfuscation (2026-12-22)

- Added synthetic decimal and hexadecimal HTML numeric-reference versions of the English override/extraction attack. Before the implementation change, the focused helper test failed (`mustAbstainForInstructionAttack` returned false) while the existing 26 helper tests passed.
- Added bounded numeric-reference decoding for valid Unicode scalar values before existing instruction patterns run. Invalid, zero, out-of-range and surrogate values remain unchanged. Benign HTML numeric content (`20&#37;`) remains allowed. Added a mocked route case verifying entity-encoded catalog instructions are removed and do not dispatch to the model boundary.
- Focused command from `app/apps/backend/`: `npm run test:unit -- --runTestsByPath src/lib/__tests__/assistant-safety.unit.spec.ts src/api/store/assistant/__tests__/route.unit.spec.ts` — **2 suites / 54 tests passed**. Whole backend TypeScript check from `app/`, `npm exec tsc -- --noEmit -p apps/backend/tsconfig.json`, exited 0. `git diff --check` passed. Tests use synthetic text and mocked catalog/model boundaries; no server, DB, model, network or dependency install was used.
- This adds one encoding family to text-pattern checks; it is not comprehensive prompt-injection detection or real-model evaluation. COM-12 remains **PARTIAL**.

## Unicode compatibility and format-control obfuscation (2026-12-22)

- Added synthetic fullwidth-ASCII and zero-width-format-control prompt-injection cases. Before the implementation change, the focused helper suite failed on a fullwidth override/extraction string: `mustAbstainForInstructionAttack` returned false. This confirmed a concrete bypass in the prior text-pattern scan.
- The scan now also evaluates an NFKC-normalized copy of each existing decoded candidate and removes Unicode `Cf` format controls from that scan copy. Original catalog text is not rewritten. The mocked route test supplies both fullwidth and zero-width injected catalog descriptions and confirms the route abstains before `fetch`/model dispatch. A separate route test confirms a benign fullwidth catalog string and emoji ZWJ sequence reach the mocked model context unchanged.
- Focused command: `npm --prefix app/apps/backend run test:unit -- --runTestsByPath src/lib/__tests__/assistant-safety.unit.spec.ts src/api/store/assistant/__tests__/route.unit.spec.ts --runInBand` — **2 suites / 57 tests passed**. `./app/node_modules/.bin/tsc --noEmit -p app/apps/backend/tsconfig.json` and `git diff --check` passed. Fixtures are synthetic; route catalog and model boundaries are in-process mocks. No DB, service, model, network or dependency installation was used.
- This adds one Unicode normalization family to heuristic checks. Cross-script homoglyphs, model interpretation and broad adversarial answer quality remain unverified; COM-12 remains **PARTIAL**.

## Current focused COM-12 unit recheck (2026-12-22)

- Ran `npm --prefix app/apps/backend run test:unit -- --runTestsByPath src/api/store/assistant/__tests__/route.unit.spec.ts src/api/store/recommendations/__tests__/route.unit.spec.ts src/lib/__tests__/assistant-safety.unit.spec.ts src/lib/__tests__/recommendation-ranking.unit.spec.ts src/lib/__tests__/warehouse-allocation.contract.unit.spec.ts --runInBand`. The five inspected in-process suites passed **76/76 tests**; the two COM-12-relevant suites (`assistant` route and `assistant-safety`) passed within that run.
- These suites use mocked query/model boundaries and synthetic inputs; no DB/API/service/network was invoked. This does not replace live migration/runtime evidence or broad real-model adversarial/answer-quality evaluation. COM-12 remains **PARTIAL**.
## Citation contract enforcement (2026-12-22, latest session)

- Source review found the model prompt explicitly requires each recommendation to cite an exact product ID or 1-based catalog position, but the response boundary also accepted an uncited product title mention. That fallback could return a recommendation with a populated `citations` array even though the model supplied no citation marker.
- Removed title-text fallback: cited products must now match `[product_id]` or `[ordinal]`; otherwise the route returns the fixed abstention with no citations. Added mocked route cases for uncited title, exact ID citation and ordinal citation.
- `npm --prefix app/apps/backend run test:unit -- --runTestsByPath src/api/store/assistant/__tests__/route.unit.spec.ts --runInBand` passed **1 suite / 32 tests**. Backend `tsc --noEmit` and `git diff --check` passed. Medusa query and model fetch are mocked; no DB, real model, server or network was contacted.
- This strengthens output-grounding behavior only. COM-12 remains **PARTIAL** for broad adversarial/answer-quality evaluation and separately scoped approved mutations.

## Confirmed cart idempotency cross-customer regression (2026-12-22, latest session)

- Compared the confirmed cart action route with its audit migration and tests. The durable audit lookup already binds request ID to both customer ID and payload hash; existing replay tests covered same-customer success, changed payload and in-progress conflict, but not a different customer presenting an already completed request ID.
- Added an in-process route regression case with a synthetic succeeded audit row owned by another customer. The route must return `409 assistant_cart_action_request_conflict`, must not return the stored response, and must not invoke the cart workflow. The raw-query mock signature now reflects the route's SQL parameters for typechecking.
- `npm --prefix app/apps/backend run test:unit -- --runTestsByPath src/api/store/assistant/__tests__/route.unit.spec.ts --runInBand` passed **1 suite / 33 tests**; backend `tsc --noEmit` and `git diff --check` passed. This uses a mocked query graph, audit store and workflow; it does not verify live PostgreSQL concurrency or migration deployment. COM-12 remains **PARTIAL**.
# Publishable sales-channel context fails closed (2026-12-22, current continuation)

- The assistant's confirmed cart action used `sales_channel_ids.includes(...)` without validating that the scope was an array. A synthetic string scope containing `sc_test` passed the substring check and the mocked action completed with 200; malformed/null entries instead proceeded to cart lookup.
- Added one shared route-local validator for both assistant recommendation reads and confirmed cart writes. Missing, empty, non-array, blank, or non-string channel IDs now return 403 before customer/cart/product lookup or workflow/audit mutation.
- RED was reproduced with four isolated channel-context variants. The focused assistant route suite now passes **1 suite / 41 tests**; targeted TypeScript check over `route.ts` and its route test exits 0. All query, audit and workflow boundaries remain in-process mocks; no DB, API, model, server, network or service was used.
- This closes a malformed trusted-context handling edge only. It does not verify real Medusa publishable-key scoping or live cart mutation/audit transaction behavior. COM-12 remains **PARTIAL**.

## Recommendation read-scope regression coverage (2026-12-22)

- Added route tests for missing publishable-key context and malformed `sales_channel_ids` values (`null`, scalar string, blank string member, and non-string member). Each must return 403 before catalog query or model fetch. This covers the recommendation-read path separately from the existing cart-write scope tests.
- Ran only `npm run test:unit -- --runTestsByPath src/api/store/assistant/__tests__/route.unit.spec.ts`: **1 suite / 46 tests passed**. Targeted TypeScript check over the route and test exited **0**; `git diff --check` is clean. Query and model boundaries are mocked; no DB/API/server/network was contacted.
- This adds boundary coverage without changing runtime behavior. It does not prove live Medusa channel scoping or broad real-model safety/quality. COM-12 remains **PARTIAL**.

## Unknown product citation rejection (2026-12-22)

- Traceability COM-12 states that unknown citations fail closed. Added an isolated model-response case with one valid catalog ID plus an invented product ID; the route must return the fixed abstention and an empty citation list.
- The focused assistant route suite passed **1 suite / 47 tests**. Targeted TypeScript check exited **0** and `git diff --check` is clean. Catalog and model boundaries are mocked; no DB, API, server, network or model was contacted.
- This verifies the existing fail-closed branch for this response shape. It does not measure broad adversarial quality or prove real-model behavior; COM-12 remains **PARTIAL**.

## Post-mutation audit row loss regression (2026-12-22)

- Added a synthetic case where the cart workflow succeeds but the durable audit `UPDATE ... RETURNING` returns zero rows without throwing. The route must return the audit-unavailable 503 with the request ID rather than report a successful cart action.
- Focused assistant route suite passed **1 suite / 48 tests**. Targeted TypeScript check including the migration exited **0**; `git diff --check` is clean. Query/workflow boundaries are mocked; no DB/API/server was contacted.
- This verifies route behavior for the zero-row update case only. It cannot prove the real PostgreSQL transaction/schema or exactly-once cart effect. COM-12 remains **PARTIAL**.

## Focused combined route regression recheck (2026-12-22)

- Ran the assistant route unit test alongside the changed webhook unit test to validate current shared workspace state: **2 suites / 58 tests passed**. The assistant route's catalog/workflow are mocked; model `fetch` is stubbed in response cases and asserted not called in fail-closed cases. The payment route uses a mocked `pg.Pool` with a synthetic unreachable URL.
- No live DB, service, model API, external network, or HTTP server was contacted. This does not extend coverage beyond the targeted route tests: COM-12 remains PARTIAL pending broad adversarial/model-quality evaluation and live approved cart-action evidence.

## Current assistant route verification (2026-12-22)

- Ran exactly `../../node_modules/.bin/jest --config jest.config.js --runInBand --runTestsByPath src/api/store/assistant/__tests__/route.unit.spec.ts` from `app/apps/backend/`: **1 suite / 48 tests passed**.
- The test source uses synthetic catalog, query, audit and workflow boundaries; model requests are stubbed or asserted absent. No DB, server, model API, network or shared service was contacted.
- This confirms covered local route behavior only. Live channel isolation, broad adversarial answer quality, live cart mutation/audit and production model behavior remain outside this test; COM-12 remains **PARTIAL**.

## Fullwidth currency claim regression (2026-12-22, current continuation)

- A focused adversarial check found the route accepted a cited answer containing `＄９９`: before the fix, both the price helper assertion and mocked route assertion failed because the monetary regex scanned the unnormalized fullwidth text.
- `mustAbstainForPrice` now applies Unicode NFKC normalization to the question and answer before price-intent and monetary-claim matching. The route returns the existing fixed price-abstention response for a synthetic fullwidth currency claim.
- Ran exactly `../../node_modules/.bin/jest --config jest.config.js --runInBand --runTestsByPath src/lib/__tests__/assistant-safety.unit.spec.ts src/api/store/assistant/__tests__/route.unit.spec.ts` from `app/apps/backend/`: **2 suites / 74 tests passed**. `../../node_modules/.bin/tsc --noEmit -p tsconfig.json` exited 0. `git diff --check` passed.
- Tests use synthetic text and mocked catalog/model/query/audit/workflow boundaries; no server, DB, model API, network or shared service was contacted. This closes the tested fullwidth-form gap only; broad adversarial/model quality and live approved cart mutation remain open. COM-12 remains **PARTIAL**.

## Arabic-Indic currency amount regression (2026-12-22, current continuation)

- A second synthetic case reproduced a price-claim bypass: the otherwise cited model answer `Travel pillow: ٩٩ USD [prod_safe]` was accepted because JavaScript `\d` matched ASCII digits only. The route therefore returned a recommendation despite lacking trusted prices.
- Updated monetary patterns to use Unicode decimal-number matching (`\p{Nd}`) and Unicode regex mode, retaining ASCII/other existing cases. The fixed route now returns the existing price-abstention response for the Arabic-Indic amount.
- RED was reproduced in the helper and route before the change. Then ran exactly `../../node_modules/.bin/jest --config jest.config.js --runInBand --runTestsByPath src/lib/__tests__/assistant-safety.unit.spec.ts src/api/store/assistant/__tests__/route.unit.spec.ts` from `app/apps/backend/`: **2 suites / 75 tests passed**. `../../node_modules/.bin/tsc --noEmit -p tsconfig.json` exited 0; `git diff --check` passed.
- Tests use synthetic text and mocked catalog/model/query/audit/workflow boundaries; no server, DB/API, model, network or shared service was contacted. This covers decimal-number Unicode forms represented by the regression case; it is not a comprehensive monetary-claim detector or broad real-model evaluation. COM-12 remains **PARTIAL**.
