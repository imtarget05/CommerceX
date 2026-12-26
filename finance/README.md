# COM-17 sandbox finance projection

Run `bash finance/verify.sh` from CommerceX with Java 17, Maven, Node, Docker and local Medusa PostgreSQL on 55432. This uses the ignored backend environment and creates a disposable schema in infra-postgres-1. The production migration strategy and dedicated least-privilege role remain open.

Spring Boot JDBC posts an immutable movement keyed by tenant and event, with a second uniqueness constraint for provider movement and type. The view derives two equal legs from one positive minor amount. Refunds invert both sides. This design covers two-account simulator postings only. It assumes an authenticated upstream caller and exposes no network endpoint.

Observed two separate Maven test runs against the same temporary schema. Twenty capture submissions across eight workers returned one ID. Changing the amount conflicted. A fault after refund posting rolled back the transaction. Retrying yielded two balanced EUR journals and a clearing net of 1000 minor units (1250 minus 250). DELETE was rejected. A fresh JVM read the original ID and replayed the capture without increasing the count. The DB remained online throughout.

Open work includes signed settlement imports, match and mismatch cases, scoped HTTP access and reviewer workflows. This test does not cover COM-19 reviewer concurrency.

## Kafka payment projection

The listener treats a Kafka tombstone or JSON `null` as an invalid envelope and records its topic/partition/offset in `finance_reject`, then continues to the next record. A disposable PostgreSQL and embedded Kafka test on 2026-12-26 sent a tombstone before a valid capture, replay, conflict and malformed object; `PaymentBrokerTest` passed 1/1 with one journal, two invalid-envelope rejects and no duplicate posting. This verifies malformed input handling in the simulator consumer, not broker authentication or production poison-message operations.

Run from CommerceX with the event-relay drill prerequisites and Java/Maven installed.

```sh
VERIFY_FINANCE=1 node --env-file=app/apps/backend/.env event-relay/drill.js
```

The drill starts a Spring test context on a disposable topic and schema. On 2026-12-22 DeliveryTest ran once with zero skips/failures/errors. All 78 simulator payment movements matched their journal amounts, currency, references and types. A repeat left counts unchanged. Changed attempt ID and foreign tenant produced two pointer-only rejects at offsets 79 and 80. The standalone restart test also passed twice.

The listener is disabled by default. FINANCE_CONSUME=true enables it with Spring datasource and Kafka settings, a pre-provisioned finance.sql schema and existing commerce.payments.v1 topic. Use only a trusted simulator broker. The tenant is fixed to commerce-demo. The record listener returns after the Spring transaction commits. Failure stops the container for operator intervention, including reuse of a provider reference under a different event ID. Database and Kafka are not a distributed transaction. Broker authentication, service supervision, crash testing between commit and acknowledgement and settlement import remain open.

## Signed settlement service

The same VERIFY_FINANCE drill now calls Settlement.ingest after Kafka delivery. Use an X.509 DER Ed25519 public key encoded as standard Base64 in finance.verification-key. The signed bytes are the UTF-8 tenant commerce-demo, LF, source ID, LF and exact CSV bytes. Only simple ASCII rows with header provider_ref,currency,minor_amount and positive integral EUR/USD/VND minor units are accepted. Limit 5000 unique references and 1 MiB. An import is a point-in-time comparison against previously posted movements. Currency and missing-reference exceptions have no numerical difference. The signed file never creates a missing provider movement.

Observed 2026-12-22 via the Spring service in DeliveryTest. Three EUR Medusa references from the Kafka projection and one absent reference yielded EXACT, AMOUNT (+17), CURRENCY and MISSING in order. Source substitution failed verification. A signed malformed trailing row rolled back all preceding cases. Replay with the same and a new request key returned one import. A different signed payload reusing the second key conflicted. Test keys are ephemeral.

HTTP import and case endpoints, authenticated operator identity, repeat matching after late events and atomic journal/case creation remain open. The current journal commits on Kafka delivery separately from the import transaction.

## Private HTTP API — COM-17 and partial COM-18

The HTTP layer is disabled by default. Set SPRING_MAIN_WEB_APPLICATION_TYPE=servlet, FINANCE_JWT_KEY (Base64 X.509 RSA public key), FINANCE_ISSUER and FINANCE_VERIFICATION_KEY (separate settlement signing public key). Keep the listener bound to loopback. JWTs require subject, expiry, configured issuer, commerce-finance audience and commerce-demo tenant_id.

- POST /finance/v1/imports requires finance:import, Idempotency-Key and multipart source_id, file and binary signature. A verified import returns 202 with counts.
- GET /finance/v1/cases requires finance:read and supports status, currency, from/to timestamps, limit 1–100 and a UUID cursor. Pagination is a live view, so concurrent updates can move records.
- GET /finance/v1/journals/{id} requires finance:read and returns the two posting lines with totals.

The 2026-12-22 VERIFY_FINANCE drill started embedded Tomcat on a random loopback port. DeliveryTest ran once with zero failures, errors or skips. HTTP assertions included malformed and foreign-tenant JWT 401, wrong scopes 403 in both directions, bad file signature 422, 202 with three mismatches, idempotent replay, two distinct filtered pages and equal journal totals. Separate JVM restart checks also passed. These checks supersede earlier HTTP limitations for these three routes. Keys were transient. Operator audit attribution, review, refund intent and atomic settlement journal/case posting remain open.

## Case review and indexed queue

POST /finance/v1/cases/{id}/review requires finance:review. The JWT subject must differ from the original importer. Supply expected_revision, decision (RESOLVED or ESCALATED), reason and operation_key. Only MISMATCH is eligible. The transaction claims a unique case/revision receipt and updates the JPA versioned entity. An identical winning request returns the same outcome. A changed request or stale competitor returns 409. The uniqueness constraint can arbitrate before JPA flush, so this race does not isolate the JPA exception branch. Review does not change provider state.

2026-12-22 VERIFY_FINANCE drill: first run exposed a 403 masking 409 during error dispatch. After mapping the response directly, 20 distinct JWT subjects synchronized at a barrier returned one 200 and nineteen 409s, one receipt and revision 2. Importer and read-only subject received 403. Replay returned 200 and changed reason 409.

The standalone verify.sh also ran both JVM checks and src/test/plan.sql. On 10000 synthetic rows with 1000 mismatches, EXPLAIN ANALYZE used finance_case_queue and settlement_line_pkey for the first 26 matching records. The single 0.136 ms execution is a plan observation only. The fixture rolled back. Existing installations require a separate importer identity migration. Refund intent and provider reconciliation remain open.

## Refund intent and review rollback

The 2026-12-22 VERIFY_FINANCE drill also exercised a test-schema trigger suppressing a versioned JPA update. A sequence marker confirmed the receipt was visible before suppression. HTTP 409 left zero receipts for that case, revision 1, no reviewer and MISMATCH. Removing the trigger and retrying the same request produced one receipt and revision 2.

POST /finance/v1/refund-intents requires finance:refund and Idempotency-Key with order_ref, amount_minor, currency and reason. The projected available amount is a preflight only. A separate subject with finance:approve can POST /finance/v1/refund-intents/{id}/approve. The test verified read-only denial, stable replay, changed amount conflict, second active key rejection, self-approval denial even with both scopes, repeated checker approval and one approved row. This stops at APPROVED. No Medusa request or refund is made by this step. Core revalidation, submission and UNKNOWN reconciliation remain open.

## Medusa response-loss drill

From app/apps/backend run `../../node_modules/.bin/medusa develop --host 127.0.0.1 --port 9001` with Node 24. From CommerceX run `node --env-file=app/apps/backend/.env event-relay/verify-core.js`. Use only the local simulator with a dedicated local test account in .codex-local/medusa-reconciliation-user.json and an available synthetic EUR capture. The drill temporarily grants refund_requester if absent, submits a one-cent pending approval and removes its own pending fixture and temporary grant. No execution endpoint is called.

2026-12-22 local run passed. RefundDispatch used a committed UNKNOWN claim and stable finance-<intent UUID> key. The test deliberately discarded HTTP 201 after the real Medusa route returned. PostgreSQL retained UNKNOWN. Two calls using the same Medusa requester returned SUBMITTED and the core table contained one pending approval. After cleanup both fixture and temporary role counts were zero. All preceding Kafka and review checks also passed.

This internal service requires an explicit caller and stable requester identity. It targets loopback only. Pending approval is not a completed refund. A scheduled dispatcher, separate core approval and execution, and final event correlation are unverified. Preserve the same core actor across retries because the core request key is actor scoped.

## Full simulator execution and event recovery

With the same local server and credentials, run from CommerceX:

```sh
EXECUTE_SIMULATOR=1 node --env-file=app/apps/backend/.env event-relay/verify-core.js
```

Unlike the pending-only drill, each invocation consumes an eligible synthetic capture and permanently records a EUR 0.01 simulator refund. It creates a temporary independent checker through Medusa, approves and executes with the same execution key twice, checks the single durable refund, publishes the linked movement and verifies the corresponding Finance journal. Temporary checker access is removed. Do not run on real providers.

Two local runs passed on 2026-12-22. The second started with 79 simulator movements. A linked refund confirms the matching tenant, approval, order, amount and currency during journal ingestion. A scheduled reconciliation pass (60 seconds by default, 500 ms in this drill) also repaired a deliberately restored UNKNOWN intent after the journal was present. A mismatched amount remained UNKNOWN. The scheduled check reads only existing evidence. It cannot recover an absent approval ID or missing event. A sweep before Medusa persists its completion response could still emit a refund without the approval link. The requester retry is explicit and the execution harness is test-only.

## Late approval and scheduled lookup follow-up

The relay now defers a successful refund when its execution key and payment identify an approval lacking the completed refund reference. The drill temporarily shadows one completed approval in the isolated schema. It verifies one fewer movement before linkage, exactly one correlated insert after linkage and zero on replay. It requires an existing completed simulator approval with a matching execution key.

Set FINANCE_LOOKUP_TOKEN to a local Medusa refund requester bearer token for the original requester. The scheduled worker checks at most ten UNKNOWN rows per pass (finance.lookup-ms defaults to 30000) using GET /admin/refund-approvals with the original Idempotency-Key. Lookup requires current role and requester ownership. Missing or expired credentials cannot authorize a new submission. The service never infers completion from an HTTP approval alone. Rotate test credentials outside the repository.

Both verify-core.js modes passed with 80 initial events. The lost 201 was recovered by scheduled GET before explicit POST replay. The full mode added one EUR 0.01 simulator refund and verified linked Kafka confirmation and scheduled recovery. Backend tsc --noEmit passed. This supersedes the earlier late-response limitation for linked executions. Existing malformed historical envelopes are not rewritten. A genuinely missing core request remains UNKNOWN for operator investigation.

## COM-17 late settlement matching

The import and journal paths acquire transaction-scoped PostgreSQL advisory locks for tenant and provider reference. Imports take locks in sorted order. When an event arrives after a file, posting now links unreviewed MISSING cases and updates their difference, reason, state and revision in the inbox transaction. The settlement line retains the original import result for replay. A payment already posted before the file remains an independent immutable fact. A later file failure cannot roll that fact back.

VERIFY_FINANCE DeliveryTest verified 81 broker movements and a separate synthetic late event delivered directly to the transactional listener. A disposable PostgreSQL trigger observed the inserted journal and raised an error during the case update. After rollback the event and journal were absent and the original case remained revision 1. Retry and duplicate yielded one linked MATCHED case at revision 2 with zero difference. Signed import replay returned its original receipt. Standalone verify.sh passed both JVM runs and the 10000-row plan. This fault test does not inject a Kafka broker outage.

## Default private HTTP listener configuration

- `application.properties` now selects servlet mode by default and binds Finance HTTP to `127.0.0.1:8081`; before this change `spring.main.web-application-type=none` disabled the controllers outside test contexts. The dedicated port avoids the existing local RAGFlow listener on 8080. No server was started.
- Added `FinanceRuntimeConfigurationTest`, which reads the packaged properties resource and checks servlet mode, loopback bind and port. `mvn -o -q -f finance/pom.xml -Dtest=FinanceRuntimeConfigurationTest test` passed **1/1** with Maven offline. The test does not start Spring, connect to PostgreSQL/Kafka, or prove the live HTTP API; `DeliveryTest` and `verify.sh` were not run because they use the running Commerce database/broker.
- This corrects the default runtime mode only. Database/JWT configuration, broker health, live API behavior, isolated provisioning and container-network access remain subject to their own deployment tests. G12 and release gates remain open.

## Hosted PostgreSQL journal verification

The `finance-journal` GitHub Actions job provisions an ephemeral PostgreSQL 16 service and an isolated `finance_test_5a5a5a5a` schema. It runs `JournalTest` twice in separate JVMs. The first run exercises 20 concurrent capture submissions, changed-payload conflict, transaction rollback, balanced capture/refund lines and DELETE rejection. The second process reads the committed journal and checks replay does not create another row. The database and password are synthetic CI fixtures; no CommerceX production or shared local database is used.

Before adding the job, the same test ran locally twice against a disposable PostgreSQL cluster on loopback port 55451, with both Maven commands exiting 0 and the second Surefire report recording one test, zero failures/errors/skips. `actionlint .github/workflows/ci.yml` passed. Hosted results still need confirmation. This adds real PostgreSQL evidence for the journal invariant; it does not run the Kafka-backed `DeliveryTest`, the 20-reviewer HTTP race, or production failover/RTO/RPO.

Hosted [CommerceX CI run 51916896642](https://github.com/imtarget05/CommerceX/actions/runs/51916896642) for commit `53ddc2d` completed `finance-journal` successfully: PostgreSQL service initialization, isolated schema creation, journal concurrency/rollback and persistence in a fresh JVM all passed. The backend job also passed. The overall workflow remains failed in the separate supply-chain job at the enforced npm audit; this hosted DB result does not close G06 or the Kafka/reviewer acceptance work.

## Isolated COM-19 reviewer acceptance

`ReviewConcurrencyTest` seeds its own synthetic settlement import, line and mismatch case inside the finance test schema, without Kafka or Medusa order/payment mutations. It calls the secured HTTP review endpoint with 20 simultaneous distinct reviewer identities and asserts exactly one 200 response, 19 conflicts, a single revision-2 case and one durable review receipt. It also checks reader and importer denial, same-key replay, changed-payload conflict, and a PostgreSQL trigger fault between receipt insert and JPA case update. The fault must roll both writes back; retry then resolves the case with one receipt.

A disposable local PostgreSQL cluster on loopback port 55452 ran `mvn -q -f finance/pom.xml -Dtest=ReviewConcurrencyTest test` with **2 tests, 0 failures/errors/skips**. The cluster was stopped after the run. The `finance-journal` hosted job now runs this test after the journal restart test. Hosted evidence is pending. This proves the isolated finance HTTP/DB invariant only; it does not include broker delivery, payment provider behavior or production concurrency capacity.

Hosted [CommerceX CI run 51917268220](https://github.com/imtarget05/CommerceX/actions/runs/51917268220) for commit `a6af65c` completed the `Twenty reviewer race and receipt rollback` step and the full `finance-journal` job successfully. The backend job also passed. The workflow remains failed at the separate strict npm audit in supply-chain. COM-19 now has independent hosted PostgreSQL evidence for the 20-reviewer revision race and rollback subchecks; broker-coupled and production claims remain separate.

## Broker-backed payment projection test

`PaymentBrokerTest` starts an embedded Kafka broker with one private test topic and uses the isolated PostgreSQL finance schema. It sends a synthetic `payment.captured` envelope through the real `@KafkaListener`, waits for one inbox row and one 1,250-cent journal, then sends the identical event again, a conflicting body with the same event ID, and an invalid envelope. The conflict and invalid envelope produce distinct pointer-only rejects; the journal and inbox remain single-row, and the two derived journal legs balance. It does not read the Medusa payment table or call an external processor.

A disposable local PostgreSQL cluster on loopback port 55454 ran `mvn -q -f finance/pom.xml -Dtest=PaymentBrokerTest test` with **1 test, 0 failures/errors/skips**. The first attempt exposed an ambiguous column name in the test's final balance query; the corrected test passed on a fresh cluster. The `finance-journal` CI job now runs the same broker-backed test. Hosted execution remains pending. The test does not prove outbox publication, broker crash recovery, a real multi-node Kafka cluster or production throughput.

Hosted [CommerceX CI run 51917754255](https://github.com/imtarget05/CommerceX/actions/runs/51917754255) for commit `5426359` completed `Kafka payment delivery and replay` and the entire `finance-journal` job successfully; backend also passed. The embedded-broker result covers one test topic and one PostgreSQL service on the runner. The overall workflow remains red only in supply-chain because the strict npm audit still reports unresolved moderate dependencies. Outbox crash injection and production broker recovery remain separate acceptance gates.
