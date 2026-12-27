# COM-17 live simulator payment → Kafka → Spring journal drill

Date: 2026-12-27. This local run used the checked-in Medusa 2.25 backend and
Spring Boot 3.5.16 finance service. A fresh disposable PostgreSQL 16 database,
Redis 7 and single-node Kafka 4.1.2 broker were bound to loopback only. Medusa
and finance used separate schemas in that one disposable database. The actual
Medusa migrations, `event-relay/install.sql`, `event-relay/inbox.sql` and
`finance.sql` were installed. Synthetic credentials and files were ignored by
Git and removed after the drill.

The first payment attempt was rejected because the seeded region enabled only
the default provider. The local administrator then enabled the payment
simulator through `POST /admin/regions/{id}`; the region-provider link was
verified in PostgreSQL. Re-running `scripts/e2e-payment-webhook-processor.mjs`
with the simulator passed: the provider process was killed after its durable
capture, the signed webhook was accepted and processed, Medusa stored a
captured payment and linked order, duplicate capture and late authorization
were idempotent, and an amount mismatch was denied and reviewed.

The checked-in `event-relay/reconcile-payments.sql` inserted exactly one
`payment.captured` outbox event for that simulator movement: **2,000 EUR
cents**. A dedicated `commerce.payments.v1` topic was created. Spring ran as
a separate non-web JVM with `FINANCE_CONSUME=true`, a dedicated group and a
JDBC connection restricted to the finance schema. The publisher injected a
failure after the first Kafka acknowledgement and before marking the outbox
row published, then replayed it. Kafka delivered two records. The finance
group committed offset **2** while its database held one inbox row, one
journal, zero rejects and two balanced legs:

| Account | Side | Minor amount |
| --- | --- | ---: |
| PROCESSOR_CLEARING | DEBIT | 2000 |
| MERCHANT_PAYABLE | CREDIT | 2000 |

A verification query joined the immutable journal source event to the outbox
event ID and its provider reference to the Medusa `capture` row. It also
checked the order link, amount and currency; exactly one row matched. Spring
was then stopped and started as a fresh JVM on the same finance schema and
consumer group. Sending the identical event a third time advanced the
committed offset to **3** while the counts stayed at one journal, one inbox,
zero rejects, one debit and one credit.

This exercises the actual Medusa simulator capture, signed webhook, outbox
reconciliation, Kafka replay and Spring finance listener in one local run.
The capture-to-outbox sweep remains **eventual** rather than atomic with
Medusa's payment transaction; the database query and service shared one
physical PostgreSQL instance for this drill. It does not prove separate-host
durability, broker failover, signed external PSP settlement, production
throughput or a production finance identity. COM-16/17 and release gates
remain partial on those conditions.
