# COM-16 concurrent relay workers, 27 Dec 2026

`event-relay/multi-worker-postgres.test.js` uses the production outbox table
definition in an isolated schema on disposable PostgreSQL. Two independent
database connections represent separate relay workers. The first worker claims
one synthetic order event and pauses inside the producer send. The second
worker attempts `publishOne` while that claim is held and finds no eligible
event. After the first send completes, the test checks one send, one attempt,
a published marker, and a cleared lease. The local command was:

```sh
DATABASE_URL=postgres://portfolio_test:synthetic-ci-only@127.0.0.1:55478/relay_local \
  node --test event-relay/multi-worker-postgres.test.js
```

It passed 1/1 on a disposable `postgres:16-alpine` container. CI runs the same
test against its PostgreSQL service. This proves database claim exclusivity
while an unexpired lease is held across two connections. It does not prove
Kafka delivery, two distinct hosts, lease expiry under a slow send, or
exactly-once external side effects. Those cases remain separate COM-16 work.
