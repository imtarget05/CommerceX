# When Cheapest Inventory Is Not the Closest Warehouse

## Problem

A nearest-first warehouse plan can cost more than necessary, while choosing
cheap stock without an SLA constraint can ship too slowly. Recommendations are
only snapshots; inventory may change before a customer reservation is
committed. The system must distinguish planning from reservation and must not
leave a partially reserved split order under contention.

## Architecture and decision

```mermaid
flowchart LR
    Admin[Admin allocation request] --> Route[Recommendation API]
    Route --> Query[Medusa inventory and location policy snapshot]
    Query --> Greedy[Pure SLA-filtered allocation planner]
    Greedy --> Response[Baseline and recommended plan]
    Response --> Store[Store reservation request with idempotency key]
    Store --> Workflow[Medusa createReservationsWorkflow]
    Workflow --> Lock[Inventory lock and stock revalidation]
    Workflow --> Ledger[Durable batch idempotency rows]
```

The planner filters out warehouses beyond the delivery-day limit, then sorts
eligible locations by unit cost. For the current model—one homogeneous demand,
linear per-unit costs, and independent warehouse capacities—greedy allocation
is optimal: if a feasible solution uses a more expensive eligible unit while a
cheaper unit remains, exchanging those units cannot increase cost and
preserves feasibility. A min-cost-flow solver is unnecessary for that model.
If future requirements add fixed dispatch costs, multiple coupled orders, or
cross-item constraints, this proof no longer applies and the optimizer must be
revisited.

Planning does not reserve stock. The store reservation route passes the whole
split plan to Medusa's reservation workflow, which owns inventory locking and
revalidation. The durable idempotency ledger records the batch result for
replay and rejects changed payloads. This case does not claim ownership of
Medusa's workflow or payment behavior.

## Evidence

- Base SHA: `c39a33830f7cbeec035b54323a3f12b4d564a453`
- Feature branch: `feat/warehouse-allocation-case`
- Test checkpoint commit: `eb26fcb99c6cd5a6c145c8d78b2716b703da64fb`
- Added contract test: `app/apps/backend/src/lib/__tests__/warehouse-allocation.contract.unit.spec.ts`
- The committed test uses a fixed seed (`0x84_2027`) and compares 100 small
  inventory/SLA cases with exhaustive quantity enumeration.
- Runtime harness loaded the actual TypeScript allocator with Node 26.5.0's
  type stripping and a minimal in-memory stub for `MedusaError`; exact
  recommendation cost, requested quantity, SLA, and stock bounds passed in
  **100/100** cases.
- The normal Jest test command was attempted:
  `npm --prefix app --workspace @dtc/backend run test:unit -- --runTestsByPath src/lib/__tests__/warehouse-allocation.contract.unit.spec.ts`
  It exited 127 because `jest` is not installed (`app/node_modules` is absent).
- Dependency setup had already failed against the npm registry with
  `ECONNRESET`; the offline retry lacked the cached `typescript-5.9.3.tgz`.
- The existing live E2E script includes stale-stock rejection, batch replay and
  payload conflict, plus two concurrent 8-unit requests against 10 units.
  That database-backed script was not rerun in this checkout. README latency
  numbers and previous live results are prior evidence, not measurements from
  this test run.
- A fresh Node 26.5.0 direct-runtime harness at exact source SHA
  `6510f229d1623f32476c41d9351f111570cdf45c` reran the committed seed and
  brute-force oracle: **100/100** plans matched, including quantity, minimum
  feasible cost, SLA and stock bounds. It also checked an 8-unit synthetic
  recommendation against a 10-unit snapshot and rejected invalid quantity and
  duplicate locations. Raw result: [allocation oracle output](evidence/2027-01-01-allocation-oracle.json).
- This is a planner correctness result, not a reservation race. The live
  Medusa/PostgreSQL contention and stale-plan test was not run because its
  dependency tree is absent and its broad E2E script mutates local Medusa
  orders, payment-simulator records, users and inventory.

## Source to proof

- `app/apps/backend/src/lib/warehouse-allocation.ts`:
  validates the request/snapshot, filters by SLA, sorts costs, rejects unsafe
  integer cost totals, and emits a manual-resolution result when eligible
  inventory is insufficient.
- `app/apps/backend/src/api/admin/allocation/recommend/route.ts`:
  reads inventory and per-location policies; it recommends but does not reserve.
- `app/apps/backend/src/api/store/reservations/route.ts`:
  normalizes split reservations, hashes the request, checks same-key replay and
  payload conflict, recovers the workflow crash window, and runs the full batch
  through Medusa's reservation workflow.
- `app/apps/backend/src/lib/__tests__/warehouse-allocation.contract.unit.spec.ts`:
  includes the seeded brute-force oracle regression.
- `scripts/e2e-extension-routes-live.mjs`: has the live stale-stock,
  contention, replay and conflict assertions. Not freshly run for this
  checkpoint.

## Boundaries and next work

Only synthetic stock, prices, and local simulator behavior are in scope. This
checkpoint did not run Medusa, PostgreSQL, Redis, or the full live E2E and does
not verify production concurrency, payment settlement, or live warehouse
service levels. Run the focused Jest test and existing live E2E after restoring
the locked npm dependencies and local Medusa services.

No dependency or upstream implementation was added. Existing README and
`ORIGINAL_CONTRIBUTIONS.md` identify the Medusa/upstream boundary; the 100-case
test is the contribution in this checkpoint.
