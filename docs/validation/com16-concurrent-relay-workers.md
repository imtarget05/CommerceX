# COM-16 concurrent relay workers, 27 Dec 2026

`event-relay/multi-worker-postgres.test.js` uses the production outbox table
definition in an isolated schema on disposable PostgreSQL. Two independent
database connections represent separate relay workers. The first worker claims
one synthetic order event and pauses inside the producer send. The second
worker attempts `publishOne` while that claim is held and finds no eligible
event. After the first send completes, the test checks one send, one attempt,
a published marker, and a cleared lease.

The same fixture then inserts a second event, pauses the first worker during
send, and advances its retry deadline. A second worker claims and sends the
same event. The stale worker cannot overwrite the newer lease and reports
`lost outbox lease`. The real inbox receiver accepts one delivery, classifies
the second as a duplicate, and persists one inbox row. The outbox records two
attempts and one published marker. The local command was:

```sh
DATABASE_URL=postgres://portfolio_test:synthetic-ci-only@127.0.0.1:55478/relay_local \
  node --test event-relay/multi-worker-postgres.test.js
```

It passed 1/1 on a disposable `postgres:16-alpine` container. CI runs the same
test against its PostgreSQL service. This proves database claim exclusivity
while an unexpired lease is held across two connections and confirms the
expired-lease duplicate is absorbed by the inbox. The deadline is advanced in
SQL; no 60-second wall-clock wait occurs. It does not prove Kafka delivery,
two distinct hosts, or exactly-once external side effects. Those cases remain
separate COM-16 work.
