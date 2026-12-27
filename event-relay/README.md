# COM-16 local delivery drill

From the CommerceX root, with a populated local Medusa PostgreSQL database and a disposable local Kafka broker on localhost port 29092, run

```sh
npm --prefix event-relay ci --ignore-scripts
node --env-file=app/apps/backend/.env event-relay/drill.js
npm --prefix event-relay audit --omit=dev
```

Use local test credentials only. The drill requires an existing eligible single-line order, permission to create a test schema and Kafka topic management. It uses an isolated idempotency table and reads existing order data.

Observed with Ajv 8.20.0 — rollback, process exit after send, lease expiry simulation, replay and durable inbox passed. Outcomes were accepted, duplicate, conflict. Node emitted TimeoutNegativeWarning. The relay production dependency audit reported zero vulnerabilities, scoped to this package.

The outbox shares the checkout completion marker transaction. Atomicity with the earlier Medusa order creation is unproven. No live checkout migration was installed by this drill. Remaining work includes deployed workers, conflict alerts, schema evolution and downstream finance journal verification.

## Simulator payment reconciliation

`install-payment-capture.sql` is a separate, idempotent installation after `install.sql` on a reviewed Medusa PostgreSQL schema. Its capture and order-link triggers share one projection function. If the unique order link exists when Medusa inserts a valid simulator capture, the outbox row is written in the capture transaction. In the observed Medusa API flow, capture came first; the later order-link insertion wrote the outbox row in that link transaction. `install-payment-refund.sql` adds an approval-completion trigger after the refund migration; a valid succeeded simulator refund enters the outbox in the same transaction that finalizes its approval and includes the approval ID. The reconciliation sweep and gap monitor remain backstops for old, invalid or unresolved movements. Installation and outbox health must be checked before enabling these triggers because an unexpected SQL error could abort a Medusa transaction. Disposable PostgreSQL tests cover rollback visibility and exact minor amounts. The API drill on a full disposable Medusa clone exercises capture-before-link, two-person refund API, refund replay, and the resulting approval-linked outbox event. It delivers both capture and refund through isolated Kafka and Spring finance, including post-ACK replay and a finance JVM restart. Multi-host delivery remains unverified. Tests did not install triggers on the source database.

The [disposable full Medusa database clone drill](../docs/validation/com16-capture-clone-2026-12-27.md) also installed both SQL files against a restored copy of the current local database and rolled back a synthetic capture plus outbox row together. It never modified the source database.

`python3 scripts/e2e_capture_api_clone.py` additionally starts Medusa with synthetic credentials on a disposable full database clone and an isolated Kafka broker. It verifies that the Medusa webhook/capture flow creates an outbox event, an acknowledged broker send can replay after a post-ack failure, and the relay inbox persists one row with consumer offset 2. A separate Spring finance JVM consumes those deliveries into one balanced journal, then restarts and rejects a third duplicate without another posting. See the [Medusa-to-finance evidence](../docs/validation/com16-medusa-capture-api-clone-2026-12-27.md). The command requires the local PostgreSQL/Redis services, installed backend Node dependencies, Maven/JDK and cached `apache/kafka:4.1.2` image; it drops its clone and removes temporary files after the run.

Set RECONCILE_SIMULATOR_PAYMENTS=1 on the configured one-shot publisher to scan existing simulator history before draining. Leave unset to skip backfill. This requires the outbox and both Kafka topics. Each capture or successful refund has its own immutable movement ID as provider_ref and aggregate key, with payment session as attempt_id. The single-tenant demo accepts integral minor amounts in EUR/USD/VND and a unique linked order. Unlinked, ambiguous or unsupported records are skipped. Corrections to existing IDs, source deletions between sweeps and skipped-row reporting remain open.

The drill above used two disposable topics and local views. The source's failed refunds were soft deleted, so the test also injected 29 visible failed refunds via a view. Latest result: 78 payment events delivered, 29/29 successful EUR refunds matched order and amount, 0/29 injected failures emitted. A rolled-back sweep was repeatable and the next committed replay inserted zero rows. Checkout crash replay still yielded accepted, duplicate, conflict. This verifies a reconciliation backfill only. It does not share the Medusa payment transaction or prove downstream journal behavior.

## The drill above used two disposable topics and local views. The source's failed refunds were soft deleted, so the test also injected 29 visible failed refunds via a view. Latest result: 78 payment events delivered, 29/29 successful EUR refunds matched order and amount, 0/29 injected failures emitted. A rolled-back sweep was repeatable and the next committed replay inserted zero rows. Checkout crash replay still yielded accepted, duplicate, conflict. This verifies a reconciliation backfill only. It does not share the Medusa payment transaction or prove downstream journal behavior.

## Gap detection and worker

`gap-check.js` scans `commerce_idempotency` against `commerce_outbox` to detect orders completed in Medusa that never produced an outbox event (the checkout→outbox gap). It also reports stuck unpublished events and quarantined conflicts. Exit code 1 on any alert.

`npm --prefix event-relay run worker` starts the worker, which polls `commerce_outbox`, publishes pending events through `publishOne`, and runs health checks between polls. Set `WORKER_MAX_ITERATIONS=continuous`, `RECONCILE_SIMULATOR_PAYMENTS=1` and `RECONCILE_CANCELLATIONS=1` on this process to sweep eligible Medusa capture/refund and cancellation rows before each publication batch; the movement sweeps remain off by default for isolated outbox drills. It dispatches alerts via `alert.js` when gaps, stuck events, or conflicts are found. The movement sweeps are idempotent by business key but still occur after Medusa's own commit, so this is eventual capture-to-outbox recovery rather than one atomic transaction.

With payment reconciliation enabled, worker health also scans simulator capture and approved refund movements older than the configured threshold that still lack an outbox row. The alert reports `paymentGapCount`; rows without a unique order link are classified `missing_or_ambiguous_order_link`, while linked rows are `ready_unprojected`. Run `CHECK_PAYMENT_GAPS=1 node event-relay/gap-check.js` to inspect the same gap independently. A disposable PostgreSQL integration test covers a published capture, missing link, approved refund, pending approval and fresh capture. It does not prove the full Medusa payment workflow or guarantee that every movement can be projected without manual review.

`alert.js` writes structured alert entries to `ALERT_LOG` (default `/tmp/commercex-alert.log`) and stderr.

Order cancellation reconciliation

Set RECONCILE_CANCELLATIONS=1 for an additional sweep after draining the publisher. A cancelled Medusa order reverses only the original published lines in this single-tenant outbox. Retain completion rows until cancellation is no longer possible. Each reversal copies the original amounts and uses the larger of the current order version and the prior event revision plus one. Unpublished lines wait for a subsequent sweep. This is eventual reconciliation, with no atomicity guarantee against the upstream cancellation transaction.

The drill now requires a cancelled single-line order. It verifies no premature cancellation, adds a synthetic second line inside a rolled-back transaction, then races two database connections on the original line. Observed insert counts [0, 1], zero on replay and a single distinct cancellation in the Kafka-backed inbox with matching payload and increased revision. Payment delivery and post-send crash checks passed again. TimeoutNegativeWarning remains.

## Checkout recovery and worker health

Run `node --env-file=../app/apps/backend/.env verify-checkout-gap.js` from event-relay. The local Medusa fixture needs a linked EUR order with a null order_item price and a 10 EUR order_line_item price. The drill uses temporary PostgreSQL relations, a second synthetic line and a recording producer. It rolls back all writes. Only the trigger function name is qualified for temporary schema resolution.

The worker option RECOVER_CHECKOUTS=1 attempts one stale processing claim per iteration before publishing. Claims must be older than five minutes with a single live cart link, a live order and the enabled checkout trigger. The statement locks the claim with SKIP LOCKED. Completing the response and writing intents share a transaction. Medusa order creation remains separate. The worker defaults to one iteration. Install both outbox and inbox tables in its configured schema before running it. Missing completed lines are reported, never silently regenerated from a possibly edited order. Alert thresholds measure minutes since available_at.

Local PostgreSQL verified fresh and ambiguous skips, rollback and retry, two distinct intent IDs, exact 1000 and 4200 EUR cents for fallback and override prices, one missing line and 5 versus 10 minute alert thresholds. This run did not publish to Kafka, install a public schema trigger or terminate a live HTTP checkout. The revision checks below supersede current-version comparisons. A malformed projection can still interrupt recovery.

## Checkout revision and cancellation checks

The same verify-checkout-gap.js drill first reproduced one event instead of two after a simulated edit between order creation and recovery. The trigger now projects Medusa cart revision 1. It records the original line IDs in commerce_checkout_snapshot atomically with the intents. Retain these rows alongside idempotency records. Reapply install.sql in a reviewed migration before enabling this worker. For older rows without snapshots the gap check reads revision 1. Review previously emitted events separately because this change does not rewrite published payloads.

The local drill recovered both original lines despite a replacement in revision 2. A missing original revision raised an error. Rolling back recovery removed the snapshot and intents. Later soft deletion and another completion update emitted no additional event. Removing a single intent still generated the expected alert.

A separate phase in the same transaction copied 146 successful local claims into temporary tables using read-only Medusa views. All 144 distinct original lines matched keys, schema and projected amounts, including 54 orders with later revisions. After simulated publication, 40 cancellations reversed the corresponding payloads with distinct event IDs and increased revisions. Repeating the sweep added zero rows. The transaction rolled back. This does not cover lost original price history, tax/discount allocation, HTTP process termination or delivery to a live broker.

## COM-16 HTTP process crash and Kafka replay

Run from the CommerceX root using Node 24, installed project dependencies, PostgreSQL 16 client tools and Docker Desktop. Use only a synthetic local Medusa seed with a publishable key, purchasable product, shipping option and system payment simulator. The test needs cached postgres:16-alpine, redis:7-alpine and apache/kafka:4.1.2 images. It copies the entire local synthetic database in memory into a temporary loopback container. Do not run against personal or production data.

```sh
(cd app/apps/backend && npm run build)
node --test event-relay/health.test.js
node --env-file=app/apps/backend/.env event-relay/verify-http-crash.js --kafka
```

The harness copies the compiled server to a temporary directory, then adds a process exit for just one random idempotency key after the workflow returns an order. No crash hook ships in the backend. The test observes HTTP disconnect, exit code 73, one committed order link, processing claim and zero outbox rows. It backdates only that claim by six minutes instead of waiting. The recovery SQL updates one row then zero on retry. Restarting with the original build returns the same order and one outbox intent.

The optional Kafka step runs a separate loopback broker. It throws after the broker acknowledges the first send and expedites lease expiry in the isolated database. The second delivery reuses the event ID. The consumer commits offsets after receive returns. Observed accepted then duplicate, one joined inbox row and committed offset 2. This checks at-least-once delivery, not distributed atomicity. The second fault is an exception, not another process kill.

Local run passed with Node 24.18.0. Build emitted five lint warnings and KafkaJS emitted TimeoutNegativeWarning. Backend Jest passed 236 tests with forced exit, relay Node tests passed 2 and the recommendation fixture Vitest suite passed 4. No live schema migration or public deployment was performed. Existing populated relay schemas need a separate migration review.

## Migration review and worker operation

Use PostgreSQL 16 and run install.sql as a single transaction with a maintenance window. The file locks commerce_idempotency against writes while recording pre-existing successful orders without snapshots in commerce_checkout_legacy. Stop publishers during migration. Verify on a disposable restore first. For psql use `psql -X -v ON_ERROR_STOP=1 -1 -f event-relay/install.sql` with the intended local connection configured. Apply inbox.sql separately before worker startup. Do not enable recovery until the historical audit has been reviewed.

Run audit-checkouts.sql read-only against an existing relay schema. It compares revision-one identities, event times, currencies, quantities, amounts and payloads. Investigate missing, unexpected, unverifiable and conflicting rows with the downstream ledger. Pending means recorded but not marked published. A missing historical event is not authorization to reissue it. Old claims remain visible to health checks. A prior successful status rewrite does not emit again. New attempts to project an order in the legacy table fail for review. Retain the ledger and snapshots during upgrades.

The disposable HTTP drill repeated installation before and after checkout. It found 144 historical lines without events in the pre-relay seed, blocked a new key for an old order, and preserved one new intent. The temporary table drill separately injected a conflict, a missing row, a pending row and an unexpected row. It verified all four classifications and no historical replay after status rewrites. No shared database migration was applied.

WORKER_MAX_ITERATIONS=continuous enables the long-running worker. Default one iteration now sends at most 100 events before health checks. SIGINT and SIGTERM request shutdown after the current publication. Node tests exercise backlog health and cooperative cancellation. Extended runtime, alert routing and broker outage recovery remain open.

## Hosted PostgreSQL outbox crash drill

`outbox-postgres.test.js` reads the outbox table definition from `install.sql`, creates an isolated temporary schema in a disposable PostgreSQL database and inserts one synthetic canonical payment event. A child process calls the real `publishOne`, records the send through an IPC producer stub and exits with code 73 after the send but before the published marker. A fresh process observes the durable unpublished row, makes it eligible, publishes it again and marks it sent. The test passes both captured deliveries through the real inbox receiver, proving one accepted and one duplicate; a changed payload with the same event ID is quarantined as one conflict.

The local command `DATABASE_URL=postgres://portfolio_test@127.0.0.1:55456/relay_local node --test event-relay/outbox-postgres.test.js` passed 1/1 against a disposable PostgreSQL cluster. The cluster was stopped after the run. The `finance-journal` CI job now runs this drill against its synthetic PostgreSQL service. The producer is an IPC stub, so this proves the PostgreSQL outbox crash window and inbox idempotency, not Kafka transport, broker acknowledgement durability, Medusa checkout trigger behavior or end-to-end production recovery. Hosted execution is pending.

Hosted [CommerceX CI run 51918229116](https://github.com/imtarget05/CommerceX/actions/runs/51918229116) for commit `b7a6738` completed `Post-send outbox crash and replay on PostgreSQL` successfully. The entire `finance-journal` job and backend job passed. The workflow remains failed only in the strict supply-chain npm audit. This establishes hosted evidence for the database/send crash window and duplicate inbox handling with an IPC producer stub; Kafka transport and actual checkout-to-outbox atomicity remain separate.

## Checkout trigger transaction test

`checkout-trigger-postgres.test.js` creates a synthetic minimum of the Medusa order, line, item and idempotency tables in an isolated PostgreSQL schema, then installs the **actual** `event-relay/install.sql` transaction and trigger. A completed checkout receipt and its projected outbox event are observed from a second database connection with an exact 2,500-cent amount and valid canonical envelope. Rewriting an already-completed status does not emit another event. A second checkout is inserted within an explicit transaction and rolled back; neither its receipt nor its outbox event survives. An invalid negative-priced line makes the trigger reject the insert, leaving no receipt or event.

The local command `DATABASE_URL=postgres://portfolio_test@127.0.0.1:55458/checkout_local node --test event-relay/checkout-trigger-postgres.test.js` passed 1/1 on a disposable PostgreSQL cluster. The first attempt exposed a missing `::text` cast in the test fixture's JSON constructor; the corrected test passed on a fresh cluster. The cluster was stopped. The `finance-journal` hosted job now runs this invariant check. It proves the trigger's transactional behavior on the minimum schema, not full Medusa checkout workflow, payment simulator behavior or external broker delivery. Hosted execution is pending.

Hosted [CommerceX CI run 51918688196](https://github.com/imtarget05/CommerceX/actions/runs/51918688196) for commit `2fc45be` completed `Checkout and outbox transaction invariant` successfully. Finance and backend jobs passed; the workflow failed at the separate strict npm audit. This adds hosted PostgreSQL evidence for the real trigger SQL on a minimum synthetic Medusa table fixture. It does not replace the full local Medusa checkout drill or verify a production PSP/broker.

## Hosted Kafka transport fixture, 26 Dec 2026

`kafka-postgres.test.js` creates its own PostgreSQL schema in a disposable
fixture database and inserts one synthetic canonical `order.completed` event.
It calls the existing `verifyKafka` helper, which starts a separate loopback
Apache Kafka 4.1.2 broker. The first `publishOne` send is acknowledged, then
the injected post-ack failure leaves the outbox row unpublished. A second
send replays the same event ID. The real `receive` path accepts the first
delivery, identifies the second as a duplicate, and commits consumer offset 2.

Local test: `DATABASE_URL=postgres://portfolio_test@127.0.0.1:55460/relay_kafka
node --test event-relay/kafka-postgres.test.js` passed 1/1 using a temporary
PostgreSQL cluster and the cached Kafka image. The cluster and broker stopped
after the run. Hosted [CommerceX CI run 51928598995](https://github.com/imtarget05/CommerceX/actions/runs/51928598995)
at `29bfc8b` also passed the `Kafka acknowledged replay on isolated PostgreSQL`
step, with the log showing two deliveries, one inbox row and offset 2. The
`finance-journal` and backend jobs passed; strict npm audit left the overall
workflow failed. This test covers broker acknowledgement and receiver
deduplication for a synthetic event. It does not cover a live Medusa checkout,
production broker durability, external PSP behavior or an end-to-end recovery
across hosts.
