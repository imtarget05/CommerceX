# COM-16 live Medusa checkout → outbox → Kafka → inbox drill

Date: 2026-12-27. All services were local and used synthetic fixtures. The
Medusa 2.25 backend ran from this repository on loopback port 9001. A fresh
disposable PostgreSQL 16 database and Redis 7 instance ran on loopback ports
55477 and 16380. `medusa db:migrate` applied the checked-in migrations and
seeded the store. A synthetic admin was provisioned locally. The actual
`event-relay/install.sql` and `event-relay/inbox.sql` were applied to that
database before checkout. A separate disposable Kafka 4.1.2 broker was
created by the relay test helper and removed at the end of that helper.

Observed sequence:

1. `scripts/e2e-checkout.mjs` sent two simultaneous complete requests with
   one idempotency key. Responses were **409 and 200**. It then simulated
   loss of the idempotency acknowledgement after order creation and verified
   that replay returned the same order. The order-cart link count was one.
2. A second database connection saw **one** checkout snapshot and **one**
   outbox event for the order. The original line projected `quantity=1`,
   `currency=EUR`, `amount_minor=1000`, `revision=1`.
3. `event-relay/audit-checkouts.sql` classified that event as `pending` before
   publish. `event-relay/gap-check.js` returned no gap, stuck event or
   conflict.
4. `verifyKafka` injected a failure after broker acknowledgement but before
   setting `published_at`, replayed the same event ID, then consumed both
   deliveries. It reported **accepted, duplicate**, one inbox row and
   committed consumer offset **2**. Node emitted `TimeoutNegativeWarning`.
5. The final database query found one outbox row, one published row, one
   inbox row and zero conflict rows for the synthetic order. The audit
   classified it as `published`; gap detection again returned empty lists.

This joins the real Medusa checkout path, the installed PostgreSQL trigger,
the canonical outbox projection and an isolated real Kafka/inbox replay in
one local run. The Medusa order workflow and checkout receipt are still
separate transactions, so this does **not** prove atomic order creation with
the outbox. The [workflow boundary review](../architecture/checkout-outbox-atomicity.md)
explains why an early order/link trigger could publish a false completed event.
The broker had one node and no durability/failover drill. The
Spring finance journal did not consume this event; external PSP settlement,
multi-host availability and production throughput remain unproven. COM-16
and the related release gates remain partial on those conditions.

## Checkout recovery guard follow-up

On the same date, `npm --prefix app/apps/backend run build` passed (two
pre-existing refund-route lint warnings). `event-relay/verify-checkout-gap.js`
passed against the local Medusa PostgreSQL fixture. `event-relay/verify-http-crash.js`
passed against an isolated PostgreSQL/Redis clone: it injected process exit
after order creation, denied a fresh competing claim (409), denied both HTTP
and worker recovery while the simulator payment was canceled (409/zero
recoveries and no outbox row), then restored the payment and recovered one
intent with one outbox projection and stable replay order ID. The test uses
Medusa's `pp_system_default` payment simulator. It does not prove external
payment provider settlement or atomicity with Medusa's earlier order insert.
