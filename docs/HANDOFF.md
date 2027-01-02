# Handoff checkpoint: CommerceX

- Repository: https://github.com/imtarget05/CommerceX
- Base branch / SHA: `main` / `c39a33830f7cbeec035b54323a3f12b4d564a453`
- Feature branch: `feat/warehouse-allocation-case`
- Test checkpoint commit: `eb26fcb99c6cd5a6c145c8d78b2716b703da64fb`
- Latest source verification SHA: `6510f229d1623f32476c41d9351f111570cdf45c`
- Current final HEAD: `e902e1e2f92cf7c8499365400db753e27d43d6a4`.
- Worktree scope: seeded allocation-oracle test and case-study documentation;
  no allocation or reservation implementation changes.
- Feature branch was pushed; no PR, merge, or deployment was performed.

## Files changed

- `app/apps/backend/src/lib/__tests__/warehouse-allocation.contract.unit.spec.ts`
  — deterministic 100-case exhaustive oracle coverage.
- `README.md` — describes greedy optimality assumptions and current test-runner
  blocker.
- `docs/CASE_STUDY.md` — architecture, alternatives, source-to-proof, and
  verified limits.
- `docs/INTERVIEW.md` — grounded interview prompts and contribution boundary.
- `docs/HANDOFF.md` — this checkpoint.
- Existing root/app `AGENTS.md` files were read and left unchanged.

## Commands and results

- `node --version` — `v26.5.0`; `npm --version` — `11.17.0`.
- `npm --prefix app --workspace @dtc/backend run test:unit -- --runTestsByPath src/lib/__tests__/warehouse-allocation.contract.unit.spec.ts`
  — exit 127, `jest: command not found`; `app/node_modules` is absent.
- Prior `npm ci` attempt failed on npm registry `ECONNRESET`; offline retry
  could not find cached `typescript-5.9.3.tgz`.
- A direct Node 26.5.0 runtime harness loaded
  `app/apps/backend/src/lib/warehouse-allocation.ts` using native TS
  type-stripping and an in-memory `MedusaError` stub. With seed `0x84_2027`,
  brute-force comparison passed **100/100** small cases for feasible cost,
  status, quantity, SLA, and stock invariants.
- Fresh rerun at source SHA `6510f229d1623f32476c41d9351f111570cdf45c`
  passed the same 100 seeded oracle cases, the 8-of-10 planner bound, invalid
  quantity rejection, and duplicate-location rejection; raw JSON is in
  `docs/evidence/2027-01-01-allocation-oracle.json`.
- This remains pure planning evidence. It does not prove one-winner/no-partial
  reservation contention or stale-plan rejection; the live E2E was not run
  against the local database.
- This direct harness does not replace Jest or exercise the Medusa route,
  PostgreSQL transaction, Redis lock, or live E2E.
- `git diff --check` passed.

## Existing evidence and blockers

- The baseline already contains the greedy planner, admin recommendation route,
  idempotent batch reservation route, numeric safety tests, and live E2E
  assertions for stale stock, contention, replay, and payload conflict.
- The live E2E was not rerun in this checkpoint because the project dependency
  tree is absent and local Medusa services were not started.
- Existing README includes prior local latency and E2E results; they are not
  fresh measurements from this branch.
- No npm dependency, payment integration, or upstream source was added.
- README/`ORIGINAL_CONTRIBUTIONS.md` retain unresolved Medusa Enterprise license
  and dependency audit gates. This work does not clear them.

## Product gate follow-up

At source SHA `6510f229d1623f32476c41d9351f111570cdf45c`, the direct
seeded oracle remains the only fresh allocation proof: **100/100** cases,
8-of-10 stock bound, invalid request rejection, and duplicate-location
rejection. The repository-native Jest gate was attempted at
`edea51f4c5dadbac1fce06c511e47829bf7596a7` and failed before test discovery:

```text
jest: command not found
npm error code 127
```

`app/node_modules` is absent. This exact dependency/runtime blocker prevents
claiming Medusa route, PostgreSQL contention, Redis lock, stale-plan, or
live reservation operability. The prior direct harness is planning evidence
only; no real order or payment was used.

## Latest S4 recheck

- At recheck, `feat/warehouse-allocation-case` and its local
  `origin/feat/warehouse-allocation-case` tracking ref both pointed to
  `e902e1e2f92cf7c8499365400db753e27d43d6a4`; branch base remains
  `c39a33830f7cbeec035b54323a3f12b4d564a453`. The worktree was clean before
  this handoff-only update.
- No allocation tests were repeated. The 100/100 seeded planner oracle remains
  the latest allocation evidence at source SHA
  `6510f229d1623f32476c41d9351f111570cdf45c`; it verifies planning constraints,
  not reservation concurrency or stale-plan rejection.
- The repository-native Jest gate remains blocked because `app/node_modules`
  is absent. Prior `npm ci` failed with registry `ECONNRESET`, and offline
  install lacked the locked TypeScript tarball. No dependency setup was
  retried.
- No source/test changes, real order or payment, commit, push, merge, or
  deployment was made in this recheck. This note preserves the exact current
  SHA and blocker for the next operator.
- Next gate: when locked dependencies are available, run the focused allocation
  Jest test, then a disposable local service test for stale-plan rejection and
  concurrent all-or-nothing reservation. The broad existing E2E mutates local
  Medusa data and should not be run without isolating/resetting its test data.

## Next action

Restore the locked npm dependency tree when registry access is available, then
run the focused Jest test, backend typecheck/unit suite, and local live
`scripts/e2e-extension-routes-live.mjs` against disposable synthetic services.
Record exact results and confirm the documented two-request stock invariant
before claiming the transactional path is verified in this environment.

## Portfolio article

**When Cheapest Inventory Is Not the Closest Warehouse** — explain when greedy
allocation is optimal, why reservation is a separate locked transaction,
show the seeded oracle, and state that full Medusa/PostgreSQL contention
remains unverified in this checkpoint.
