# Handoff checkpoint: CommerceX

- Repository: https://github.com/imtarget05/CommerceX
- Base branch / SHA: `main` / `c39a33830f7cbeec035b54323a3f12b4d564a453`
- Feature branch: `feat/warehouse-allocation-case`
- Test checkpoint commit: `eb26fcb99c6cd5a6c145c8d78b2716b703da64fb`
- Latest source verification SHA: `6510f229d1623f32476c41d9351f111570cdf45c`
- This handoff is a documentation-only follow-on; current branch HEAD is
  recorded in the final S4 checkpoint.
- Worktree scope: seeded allocation-oracle test and case-study documentation;
  no allocation or reservation implementation changes.
- Remote state: no push, PR, merge, or deployment performed.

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
