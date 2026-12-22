# CommerceX selected local unit recheck

Date: 2026-12-21

## Result

**PASS — 13 suites, 50 tests.** This is a targeted recheck of unit files associated with current CommerceX changes. It is not the full backend unit suite, hosted CI, browser verification, live E2E, or a release-gate pass.

## Scope

The run used the already-installed Jest/SWC transformer with an inline config and no backend setup file. It did not read `.env`, access DB/API services, start a server, or make network requests. PostgreSQL and workflow boundaries were mocked where relevant; assistant route fetch calls use local stubs.

Included test files:

- `app/apps/backend/src/api/hooks/payment-events/__tests__/route.unit.spec.ts`
- `app/apps/backend/src/api/internal/mcp-audit/__tests__/route.unit.spec.ts`
- `app/apps/backend/src/api/admin/refund-approvals/[id]/approve/__tests__/route.unit.spec.ts`
- `app/apps/backend/src/api/admin/refund-approvals/[id]/execute/__tests__/route.unit.spec.ts`
- `app/apps/backend/src/api/admin/order-adjustments/__tests__/route.unit.spec.ts`
- `app/apps/backend/src/api/admin/order-adjustments/__tests__/shared.unit.spec.ts`
- `app/apps/backend/src/api/admin/refund-approvals/__tests__/shared.unit.spec.ts`
- `app/apps/backend/src/api/store/assistant/__tests__/route.unit.spec.ts`
- `app/apps/backend/src/lib/__tests__/assistant-safety.unit.spec.ts`
- `app/apps/backend/src/lib/__tests__/warehouse-allocation.unit.spec.ts`
- `app/apps/backend/src/lib/__tests__/recommendation-ranking.unit.spec.ts`
- `app/apps/backend/src/api/store/recommendations/__tests__/route.unit.spec.ts`
- `app/apps/backend/src/api/store/recommendations/consent/__tests__/route.unit.spec.ts`

Separate Node tests for benchmark-statistics and license-inventory passed 5/5 and 1/1 respectively in earlier targeted runs. Those are not included in the 13-suite Jest count.

## Follow-up: reservation malformed-body boundary

- Added `app/apps/backend/src/api/store/reservations/__tests__/route.unit.spec.ts` and guards in `app/apps/backend/src/api/store/reservations/route.ts`. A missing/non-object body and a `null` reservation element previously threw `TypeError`; they now return HTTP 400 before opening a PostgreSQL connection. Array/number/string elements are also rejected with the same validation contract.
- TDD evidence: the initial four body-shape cases exposed the body guard, then adding item-shape cases reproduced a `TypeError` for `[null]`. After both guards, the exact targeted Jest command passed **1 suite / 8 tests**:
  `../../node_modules/.bin/jest --config '{"rootDir":".","testEnvironment":"node","transform":{"^.+\\.tsx?$":"@swc/jest"}}' --runInBand --runTestsByPath src/api/store/reservations/__tests__/route.unit.spec.ts --forceExit`
  Run from `app/apps/backend`. The inline config omits the backend setup file; fake request/response objects and a mocked `pg` pool ensure no DB connection or service is used. Jest passed all 8 targeted cases without the earlier haste warning.
- Targeted TypeScript check passed from `app/`:
  `./node_modules/.bin/tsc --ignoreConfig --noEmit --target ES2021 --module Node16 --moduleResolution Node16 --skipLibCheck apps/backend/src/api/store/reservations/route.ts apps/backend/src/api/store/reservations/__tests__/route.unit.spec.ts`
- This is a malformed-input boundary check only. It does not cover reservation persistence, authorization, retries, workflow behavior, DB concurrency or service availability, and does not change any G03 evidence or release-gate status.

## Limits

Mocks prove request/helper contracts only. They do not prove PostgreSQL transaction/concurrency behavior, actual refund/payment workflow completion, remote model behavior, browser/UI behavior, hosted artifact upload/access, measured benchmark performance, restore/RTO/RPO, or legal approval. All affected release gates retain their previously recorded partial/open status.
