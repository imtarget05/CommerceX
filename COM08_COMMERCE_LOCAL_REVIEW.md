# CommerceX COM-08 webhook boundary review

Status: **PARTIAL**. This adds in-process coverage for the untrusted webhook request boundary; it does not prove inbox persistence, payment processing or end-to-end reconciliation.

## Contract checked

`POST /hooks/payment-events` requires a configured verifier secret, a non-empty raw body no larger than 256 KiB, a timestamp within the five-minute window, a valid HMAC-SHA256 signature over the timestamp and raw bytes, valid JSON, and an envelope with a bounded `event_id` and `type`. All these checks occur before the route requests a PostgreSQL connection.

## Verification

- `app/apps/backend/src/api/hooks/payment-events/__tests__/route.unit.spec.ts` — **PASS**, 1 suite / 9 tests. Synthetic in-process requests cover missing verifier configuration, missing/oversized raw body, expired timestamp, invalid HMAC, malformed JSON, invalid envelope and absent event identifiers. A fake PostgreSQL client exercises accepted insert (202), rollback/release after an insert error, same-payload replay (200) and changed-payload conflict (409). No real database was contacted.
- Used the already-installed SWC Jest transformer and inline config without backend setup or `.env`. Both the pool and DB URL are test doubles; a synthetic HMAC secret and synthetic `DATABASE_URL` are set only in the test process. No DB, API service, network or real secret was used.
- Targeted TypeScript check for route and test — **PASS**.
- Exact Jest command (from `app/apps/backend`): `../../node_modules/.bin/jest --config '{"rootDir":".","testEnvironment":"node","transform":{"^.+\\.tsx?$":"@swc/jest"}}' --runInBand --runTestsByPath src/api/hooks/payment-events/__tests__/route.unit.spec.ts --forceExit` — **PASS**, 1 suite / 9 tests. The inline config omits backend setup. The fake DB client verified `BEGIN`, failed `INSERT`, `ROLLBACK`, and `release`; it does not establish actual PostgreSQL behavior.
- Exact targeted TypeScript command (from `app/`): `./node_modules/.bin/tsc --ignoreConfig --noEmit --target ES2021 --module Node16 --moduleResolution Node16 --skipLibCheck apps/backend/src/api/hooks/payment-events/route.ts apps/backend/src/api/hooks/payment-events/__tests__/route.unit.spec.ts` — **PASS**.

## Limits

Accepted/replay/conflict logic was exercised with a fake client only; this does not prove transaction persistence or PostgreSQL concurrency behavior. Downstream processor behavior, payment capture/refund and real provider signatures were not exercised. Existing live E2E evidence is documented separately; it was not rerun in this pass. COM-08 remains **PARTIAL**.
# Payment reconciliation processor request validation (2026-12-22, current continuation)

- Added an in-process boundary suite for `POST /admin/reconciliation/{event_id}/process`. Before the change, missing/null bodies threw while dereferencing `lease_token`, whitespace/empty tokens reached the inbox query, and unknown fields were ignored before querying.
- The processor now normalizes non-object bodies to an empty input, accepts only `lease_token`, rejects blank/oversized tokens and returns 422 before database access for malformed requests.
- Focused command from `app/apps/backend`: `npm run test:unit -- --runTestsByPath 'src/api/admin/reconciliation/[id]/process/__tests__/route.unit.spec.ts'` — **1 suite / 3 tests passed**. Focused TypeScript check over the processor route and test — **exit 0**. Pool and workflow boundaries are mocked; no DB, provider, API, server, or shared service was contacted.
- This validates request handling only. It does not prove a durable inbox, a real payment workflow, retry behavior, lease races, or external PSP handling. COM-08 remains **PARTIAL**.

## Reconciliation claim and delivery request validation (2026-12-22, current continuation)

- The claim route previously treated array/primitive bodies as the default request and coerced a string limit such as `"5"` to a number. It now accepts only an optional object containing `limit` and/or `event_id`; an explicit limit must be a JSON safe integer from 1 to 50. This prevents malformed bodies from silently claiming the default batch.
- The delivery route now normalizes non-object bodies, allows only `lease_token`, `outcome`, and optional `error`, and rejects blank/oversized lease tokens before inbox update queries.
- Focused command from `app/apps/backend` ran claim, delivery, and processor suites together: **3 suites / 9 tests passed**. A targeted NodeNext TypeScript check over all three routes and tests exited 0. Tests mock the PostgreSQL pool and processor workflow; no database, API, provider, server, or shared service was contacted.
- These are request-boundary checks only. They do not validate PostgreSQL lease atomicity/expiry races, real retries, durable processing, or provider outcomes. COM-08 remains **PARTIAL**.

## Reconciliation review/list input validation (2026-12-22, current continuation)

- The review POST now normalizes malformed/non-object bodies and rejects fields outside `decision`, `expected_revision`, and optional `note` before a database call. The reconciliation list GET now rejects malformed/non-positive limits before querying; limits above 100 are still capped at 100.
- Focused Jest across claim, delivery, process, and review routes passed **4 suites / 12 tests**. Targeted NodeNext TypeScript checking over the reconciliation list and all four route/test pairs exited 0. Mock pools verified invalid input never queries the inbox; no DB, server, provider, API, network, or shared service was used.
- This is input validation evidence only. List/review authorization, PostgreSQL consistency, lease races, durable retry and live workflow/provider behavior still need their respective evidence; COM-08 remains **PARTIAL**.

## Finance review authorization contract gap (2026-12-22, current continuation)

- Read-only comparison of `../specifications/Enterprise_Portfolio_Spec/04_API_CONTRACTS.md` (reconciliation list/review scope `finance:review`), `app/apps/backend/src/api/middlewares.ts` (generic authenticated Medusa user middleware), reconciliation route source (actor authentication only), and `20270111-commerce-finance-actors.ts` (only `refund_requester` / `refund_approver`) found no implemented `finance:review` membership or equivalent scoped permission check on reconciliation routes.
- This means the current admin authentication evidence does not prove the API contract's finance-specific scope. Fixing it requires a deliberate permission/role model and migration; that changes access rights and is outside the current authorization boundary. No role, permission, credential, or database state was changed.
- Record as an open security/acceptance blocker for reconciliation. Input validation tests above do not close this authorization requirement.

## Card-field alias redaction follow-up (2026-12-22)

- Expanded the webhook storage redaction list to include normalized `cvv2`, `cvc2`, cardholder-name, and card-expiry/expiration field aliases. The accepted synthetic webhook includes these in nested metadata; the test confirms they are stripped while `session_id`, amount, currency and the raw-payload-derived replay hash remain intact.
- Focused `route.unit.spec.ts`: **10/10 passed**. Targeted TypeScript check exited **0**; `git diff --check` is clean. No DB/service was contacted.
- This remains key-name-based redaction, not provider-schema validation or PCI/legal certification. A future provider contract must enumerate and test its exact payload fields; COM-08/G06 are not closed by this unit test.

## Focused webhook and assistant regression recheck (2026-12-22)

- Re-ran only the modified payment webhook route test and assistant route test from `app/apps/backend`: `../../node_modules/.bin/jest --config jest.config.js --runInBand --runTestsByPath src/api/hooks/payment-events/__tests__/route.unit.spec.ts src/api/store/assistant/__tests__/route.unit.spec.ts --forceExit` — **2 suites / 58 tests passed**.
- Webhook `pg.Pool` is mocked with a synthetic unreachable URL. Assistant catalog graph/workflow are in-process mocks and model fetches are stubbed or asserted absent. No DB socket, service, model API, HTTP test server, or shared fixture was used. Jest printed its standard force-exit/open-handles hint after passing.
- This is a targeted regression recheck only; it does not establish webhook provider schema compatibility, PCI certification, or broad live assistant safety/quality. COM-08 and COM-12 remain PARTIAL.

## Unicode and abbreviated card-field redaction (2026-12-22, current continuation)

- Extended the existing accepted-webhook test with synthetic `card_no`, `cvv_num`, and fullwidth `ｃｖｖ` metadata keys. Before the change, the inbox payload retained all three values and the test failed, establishing a concrete sanitizer bypass.
- The sanitizer now NFKC-normalizes field names before its ASCII key canonicalization and recognizes the card-number/CVV/CVC aliases. The values are removed from the stored payload; non-sensitive payment session, amount and currency fields remain.
- Ran exactly `../../node_modules/.bin/jest --config jest.config.js --runInBand --runTestsByPath src/api/hooks/payment-events/__tests__/route.unit.spec.ts` from `app/apps/backend/`: **1 suite / 10 tests passed**. `../../node_modules/.bin/tsc --noEmit -p tsconfig.json` exited 0; `git diff --check` passed.
- The PostgreSQL pool is mocked and the only secret is a synthetic in-process HMAC test value. No real DB, API, provider, network or shared service was contacted. Redaction remains key-name-based and does not prove provider-schema coverage or PCI/legal compliance; COM-08 remains **PARTIAL**.

## Card-data container redaction (2026-12-22, current continuation)

- Extended the accepted synthetic webhook with `metadata.cardData.value` and `metadata.cardData.verificationValue`. The focused route test failed before the change because the sanitizer treated the generic child keys as ordinary metadata and retained the complete `cardData` object.
- Added normalized parent-key handling for `cardData`, `cardInfo`, `creditCard` and `paymentCard`, plus the `verificationValue` alias. The sanitizer now drops the whole named card-data object, including unrecognized generic children, while retaining non-card payment fields.
- Ran only `../../node_modules/.bin/jest --config jest.config.js --runInBand --runTestsByPath src/api/hooks/payment-events/__tests__/route.unit.spec.ts`: **1 suite / 10 tests passed**. Backend `tsc --noEmit -p tsconfig.json` exited 0; `git diff --check` passed.
- The fake pool remains in-process; no DB/API/provider/network was contacted. This improves key/container redaction coverage but does not prove every provider's payload schema or PCI/legal compliance. COM-08 remains **PARTIAL**.

## Persisted payload name/value assertion (2026-12-22)

- Re-read the webhook route's persistence path: `req.rawBody` is used to verify the signature and derive a keyed replay hash; the inbox payload parameter is `JSON.stringify(storedEvent)` after recursive redaction. No raw-body logging/persistence path was found in the inspected route or webhook processor references.
- Made the focused mocked-insert test explicitly assert that both sensitive sample values and the tested raw key names (`card_no`, `cvv_num`, fullwidth `ｃｖｖ`, `cardData`, `verificationValue`) are absent from the serialized inbox payload. The assertion also expects `metadata` to be empty while safe session/amount/currency fields remain.
- Re-ran exactly `../../node_modules/.bin/jest --config jest.config.js --runInBand --runTestsByPath src/api/hooks/payment-events/__tests__/route.unit.spec.ts`: **1 suite / 10 tests passed**. Backend TypeScript check and `git diff --check` passed. The pool is mocked; no DB/provider/network was contacted.
- This proves only the tested local payload persistence argument and names. It does not prove database logging/backup/access policy or unenumerated provider-specific fields; COM-08/G06 remain **PARTIAL**.
