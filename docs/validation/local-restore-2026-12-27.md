# Local PostgreSQL and Redis restore drill — 2026-12-27

Run against the existing, local, synthetic CommerceX containers. Neither source container was stopped or replaced. The PostgreSQL script made a custom-format backup, restored a disposable database, compared row counts for every user table, and dropped the disposable database. The Redis script saved an RDB snapshot, loaded it into a disposable Redis container, and compared key count and serialized-value digest.

| Command | Observed result |
| --- | --- |
| `python3 scripts/e2e_postgres_restore.py` | PASS; 166/166 tables, all row counts match; backup 1,887,903 bytes; backup 1,245.5 ms; restore plus verification 13,754.2 ms; total 26,929.3 ms |
| `python3 scripts/e2e_redis_restore.py` | PASS; 4/4 keys, digest match; snapshot 1,170 bytes; snapshot 127.4 ms; restore plus verification 837.9 ms; total 1,378.6 ms |

The PostgreSQL total includes source and target row-count queries; it is not application recovery time. The Redis script verifies a snapshot, not application reconnect behavior. Neither script injects a source failure or measures time between the last committed write and a recovered write. Consequently these observations do **not** establish RTO, RPO, service availability, or recovery from lost host/volume. G03/G11 remain partial until a full-stack failure and recovery drill with approved targets is run.

## Disposable application and database failure drill

On 27 Dec 2026, ran `node event-relay/verify-http-crash.js --restore-drill`
with `DATABASE_URL` pointing to the existing loopback Medusa source. The
script only read that source with `pg_dump`. It created isolated PostgreSQL
and Redis containers, restored the source snapshot into the isolated DB,
started Medusa on a random loopback port and completed a synthetic simulator
checkout. It then committed a `before-backup` marker, made a new PostgreSQL
snapshot, committed an `after-backup` marker, stopped the disposable backend
and removed its disposable PostgreSQL container. A fresh PostgreSQL container
received the snapshot and a fresh Medusa process served the same order ID.

Observed result: PASS. Time from stopping the disposable backend through
database replacement, restore, Medusa readiness and successful checkout replay
was **7,203 ms**. The last surviving test commit was **465 ms** before failure;
the one post-snapshot committed marker was absent after restore. The prior
order link and exactly one outbox event survived. Both new containers were
removed by the script. `node --check event-relay/verify-http-crash.js` passed.

This is a one-run local snapshot recovery measurement with a deliberate
one-commit loss. It does not show production RTO/RPO, Redis loss, Kafka
failover, retained volumes after host loss, repeated percentile behavior or
an approved recovery objective. G03/G11 remain PARTIAL for those conditions.
