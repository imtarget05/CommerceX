# CommerceX focused local verification — 2026-12-22

## Scope

Ran only explicitly named backend unit files covering order adjustments, refund approval routes, assistant safety, recommendation ranking, warehouse allocation, request telemetry, MCP/refund boundary validation and synthetic fraud scoring. These tests are in-process: route DB access is replaced by Jest mocks using a deliberately unreachable loopback URL; helper and telemetry tests use synthetic values. No server, real database, network request, container or shared service was started or queried. No dependency was installed.

## Changes required for the focused tests to run

- Changed `vitest` imports to `@jest/globals` in `app/apps/backend/src/lib/__tests__/assistant-safety.unit.spec.ts` and `warehouse-allocation.unit.spec.ts`. This workspace's test command uses Jest and does not have Vitest installed; the first explicit run failed to load those two suites for that reason.
- Renamed `warehouse-allocation.contract.jest.ts` to `warehouse-allocation.contract.unit.spec.ts`. The prior filename did not match the backend Jest `testMatch` (`**/src/**/__tests__/**/*.unit.spec.[jt]s`) and was silently skipped even when passed to `--runTestsByPath`.
- Changed remaining `vitest` imports in `com12-com13-adversarial.unit.spec.ts` and `fraud-risk.unit.spec.ts` to Jest. Corrected the adversarial test helper's idempotency-key input type to `unknown`, matching its runtime type guard and null case.

## Results

- Command from `app/apps/backend/`: `npm run test:unit -- --runTestsByPath` followed by the ten exact file paths. Result: **10 suites passed, 83 tests passed**.
- A separate explicit run of the MCP/refund validation and fraud-scoring suites passed **2 suites / 20 tests**.
- Targeted TypeScript check over the affected routes/helpers/tests using `tsc --ignoreConfig --noEmit --target ES2022 --module NodeNext --moduleResolution NodeNext --esModuleInterop --skipLibCheck`: exit 0.
- Whole backend TypeScript command from `app/`, `npm exec tsc -- --noEmit -p apps/backend/tsconfig.json`, exited 0 after fixing the test-only runner/type issues.
- `git diff --check`: clean.

## Follow-up verification: remaining Jest import blockers

- The backend TypeScript check exposed six test files importing `vitest`, although the configured backend runner is Jest and no Vitest dependency is present. Updated only those imports to `@jest/globals`; the request telemetry test now uses Jest's `jest.fn`.
- Explicit command from `app/apps/backend/`: `npm run test:unit -- --runTestsByPath` with the six named assistant-safety, adversarial, fraud-risk, request-telemetry, and warehouse-allocation unit files. Result: **6 suites passed, 54 tests passed**.
- Re-ran whole backend TypeScript check from `app/`: `npm exec tsc -- --noEmit -p apps/backend/tsconfig.json`. Result: **exit 0**.
- `git diff --check`: clean.

These results cover the six named test files and whole-backend type analysis only; the complete backend test suite, build, hosted CI and release gates remain unverified/open.

## Current G07/G09 harness and SBOM checks

- Ran `node --test tests-node/verify-commerce-sbom.test.mjs tests-node/inventory-contention-cleanup.test.mjs`: **10/10 tests passed**. These use synthetic lock/SBOM objects and a fake query adapter; they do not connect to a database.
- Ran `node scripts/verify-commerce-sbom.mjs`: **1,324 package/version identities passed**, source `package-lock.json`.
- `node --check scripts/e2e-inventory-contention.mjs` and `git diff --check` passed.
- Read-only audience check: this checkout still has no configured Git remote. The intended GitHub repository, artifact readership and retention remain unknown. No push or hosted Actions run was performed; G09 is not CI-verified. SBOM lock identity consistency does not prove license correctness or fresh scan provenance; G06 remains partial. Cleanup tests are adapter-only and do not prove a real DB drill; G07/G11 remain open.

This is local unit/type evidence only. It does not prove whole-backend unit-suite/build success, hosted CI, integration behavior against a real DB/API, browser workflow, security scan closure, benchmark evidence, recovery/RTO/RPO, or release-gate completion.
