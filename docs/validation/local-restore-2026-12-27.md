# Local PostgreSQL and Redis restore drill — 2026-12-27

Run against the existing, local, synthetic CommerceX containers. Neither source container was stopped or replaced. The PostgreSQL script made a custom-format backup, restored a disposable database, compared row counts for every user table, and dropped the disposable database. The Redis script saved an RDB snapshot, loaded it into a disposable Redis container, and compared key count and serialized-value digest.

| Command | Observed result |
| --- | --- |
| `python3 scripts/e2e_postgres_restore.py` | PASS; 166/166 tables, all row counts match; backup 1,887,903 bytes; backup 1,245.5 ms; restore plus verification 13,754.2 ms; total 26,929.3 ms |
| `python3 scripts/e2e_redis_restore.py` | PASS; 4/4 keys, digest match; snapshot 1,170 bytes; snapshot 127.4 ms; restore plus verification 837.9 ms; total 1,378.6 ms |

The PostgreSQL total includes source and target row-count queries; it is not application recovery time. The Redis script verifies a snapshot, not application reconnect behavior. Neither script injects a source failure or measures time between the last committed write and a recovered write. Consequently these observations do **not** establish RTO, RPO, service availability, or recovery from lost host/volume. G03/G11 remain partial until a full-stack failure and recovery drill with approved targets is run.

## Disposable application, PostgreSQL and Redis failure drill

On 27 Dec 2026, ran `node event-relay/verify-http-crash.js --restore-drill`
with `DATABASE_URL` pointing to the existing loopback Medusa source. The
script only read that source with `pg_dump`. It created isolated PostgreSQL
and Redis containers, restored the source snapshot into the isolated DB,
started Medusa on a random loopback port and completed a synthetic simulator
checkout. It then committed `before-backup` markers to PostgreSQL and Redis,
made a PostgreSQL dump and Redis RDB snapshot, and committed `after-backup`
markers to both. It stopped the disposable backend and removed both disposable
data containers. Fresh PostgreSQL and Redis containers received the snapshots;
a fresh Medusa process served the same order ID.

Observed result on the combined PostgreSQL/Redis run: PASS. Time from stopping
the disposable backend through both data-container replacements, restore,
Medusa readiness and successful checkout replay was **7,820 ms**. The last
surviving PostgreSQL marker was **657 ms** before failure; one post-snapshot
PostgreSQL commit and one post-snapshot Redis write were absent after restore.
The prior order link, exactly one outbox event and the pre-snapshot Redis key
survived. The earlier PostgreSQL-only run measured 7,203 ms and 465 ms by the
same method. New containers and snapshots were removed by the script.
`node --check event-relay/verify-http-crash.js` passed.

This is a local snapshot recovery measurement with deliberate post-snapshot
loss. It does not show production RTO/RPO, Kafka failover, retained volumes
after host loss, repeated percentile behavior or an approved recovery
objective. G03/G11 remain PARTIAL for those conditions.
