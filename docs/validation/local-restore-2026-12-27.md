# Local PostgreSQL and Redis restore drill — 2026-12-27

Run against the existing, local, synthetic CommerceX containers. Neither source container was stopped or replaced. The PostgreSQL script made a custom-format backup, restored a disposable database, compared row counts for every user table, and dropped the disposable database. The Redis script saved an RDB snapshot, loaded it into a disposable Redis container, and compared key count and serialized-value digest.

| Command | Observed result |
| --- | --- |
| `python3 scripts/e2e_postgres_restore.py` | PASS; 166/166 tables, all row counts match; backup 1,887,903 bytes; backup 1,245.5 ms; restore plus verification 13,754.2 ms; total 26,929.3 ms |
| `python3 scripts/e2e_redis_restore.py` | PASS; 4/4 keys, digest match; snapshot 1,170 bytes; snapshot 127.4 ms; restore plus verification 837.9 ms; total 1,378.6 ms |

The PostgreSQL total includes source and target row-count queries; it is not application recovery time. The Redis script verifies a snapshot, not application reconnect behavior. Neither script injects a source failure or measures time between the last committed write and a recovered write. Consequently these observations do **not** establish RTO, RPO, service availability, or recovery from lost host/volume. G03/G11 remain partial until a full-stack failure and recovery drill with approved targets is run.
