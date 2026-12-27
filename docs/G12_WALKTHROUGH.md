# Candidate walkthrough — CommerceX

This is a self-assessment sheet, not a signed G12 result. The portfolio owner
must run the commands, explain the code without reading a prepared answer, and
record the date, environment, failures, fixes and reviewer notes.

## Demonstrate

1. Open the [synthetic public checkout](https://commercex-lab-tan.pages.dev/).
   Create and confirm an order, reload it, then replay the confirmation.
   Explain that Pages/D1 is a narrow public slice and Medusa/finance are local.
2. Trace `app/apps/backend/src/api/store/idempotent-carts/[id]/complete/route.ts`
   through `event-relay/install.sql`, `event-relay/recover-checkout.js` and
   `finance/src/main/java/demo/finance/PaymentListener.java`. Identify the
   PostgreSQL transaction boundary and where Kafka delivery can repeat.
3. Run `EDGE_DEMO_URL=https://commercex-lab-tan.pages.dev node scripts/edge_demo_smoke.mjs`.
   In a configured local Medusa environment, run
   `node event-relay/verify-http-crash.js --restore-drill` with the required
   loopback `DATABASE_URL`; the script uses disposable database containers.

## Debug aloud

- A competing checkout arrives after `order_cart` exists but before payment
  authorization. Show why it must not publish `order.completed`.
- The relay crashes after Kafka acknowledges a record. Explain why finance
  uses an inbox and how one journal results from duplicate deliveries.
- A backup precedes one committed write. Predict which marker survives a
  snapshot restore and explain the measured local RTO/RPO limits.

Write down the exact test output and any code you changed yourself. G12 remains
open until the owner can reproduce and explain these behaviors. See
[checkout boundary](architecture/checkout-outbox-atomicity.md) and
[restore evidence](validation/local-restore-2026-12-27.md).
