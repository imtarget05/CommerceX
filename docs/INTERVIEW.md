# Interview guide: CommerceX warehouse allocation

## Case summary

The planner compares a nearest-first baseline with the lowest-cost allocation
that meets a delivery-day cap. It is intentionally separate from reservation:
the customer submits the chosen split to a Medusa workflow that revalidates
current stock under its inventory lock.

## Questions and evidence

1. **Why is greedy allocation sufficient here instead of min-cost flow?**  
   The current problem is one homogeneous demand with independent, linear
   per-unit costs and an SLA eligibility filter. Sorting eligible stock by
   unit cost is optimal by exchange. Fixed shipment costs or coupled orders
   would invalidate those assumptions.

2. **How did you check optimality beyond hand-picked examples?**  
   `warehouse-allocation.contract.unit.spec.ts` generates 100 fixed-seed
   small cases and compares the recommendation with exhaustive enumeration.
   The actual TypeScript allocator passed a Node 26.5.0 runtime harness for
   all 100; the full Jest runner remains blocked because `jest` is not
   installed in this checkout.

3. **What prevents a stale recommendation from overselling stock?**  
   A recommendation is not a reservation. The store route submits the whole
   split to `createReservationsWorkflow`; inventory is revalidated under
   Medusa's configured lock. Existing live E2E assertions cover stock changed
   after planning and concurrent batch contention, but those assertions were
   not rerun for this checkpoint.

4. **How are duplicate requests handled?**  
   The reservation endpoint persists a request hash and ordered reservation
   IDs. Same-key/same-payload requests replay; changed payloads conflict.
   Existing E2E coverage also exercises crash-window recovery, but it was not
   freshly verified here.

5. **What does the current evidence not establish?**  
   The 100-case harness covers only the pure allocator with a stubbed
   `MedusaError`. It does not establish Medusa API behavior, DB atomicity,
   production throughput, real payment behavior, or live warehouse SLAs.

## Attribution

The allocator and Medusa extensions were already present at base revision
`c39a33830f7cbeec035b54323a3f12b4d564a453`. This checkpoint adds the seeded
oracle test and case-study documentation; those edits were AI-assisted. It
adds no third-party dependency or copied upstream code. Medusa workflows
remain upstream behavior.
