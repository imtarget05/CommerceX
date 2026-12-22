# CommerceX G08/NFR-14 resource snapshot

Status: **PARTIAL — READ-ONLY IDLE SNAPSHOT ONLY**. This is not a load profile or evidence that the host has capacity for a new stack.

## Snapshot

Captured 2026-12-21 16:16 UTC using `docker stats --no-stream`, read-only `docker inspect`, `df -h .` and `sysctl`:

| Resource | Commerce local dependencies | Host / Docker context |
|---|---|---|
| PostgreSQL `infra-postgres-1` | 1.49% CPU; 106.1 MiB resident of Docker's 7.75 GiB available; no container CPU/memory limit configured | Docker daemon: 8 CPUs, about 7.75 GiB RAM |
| Redis `infra-redis-1` | 0.79% CPU; 7.914 MiB resident of Docker's 7.75 GiB available; no container CPU/memory limit configured | Host: 16 GiB RAM |
| Swap | Not attributable by container from this snapshot | 12.27 GiB used of 13 GiB; about 745 MiB free |
| Filesystem containing this repo | Not a per-container metric | 460 GiB size, 206 GiB used, 218 GiB available, 49% capacity |

Docker network and block I/O counters are cumulative since container start, not interval rates. This single no-load sample does not include host Node/Medusa process RSS, database query load, Redis key growth, service p95/p99, queue depth or storage growth rate. No business query or DB/API request was issued.

## Scope and limits

- Inspected only the two existing Commerce dependencies in Compose project `infra`; they remain shared and were not changed, restarted or stopped.
- No new container, network, volume, process, benchmark load, credential, CI run or deployment was created.
- Host swap is more constrained than the prior preflight snapshot (now 12.27/13 GiB used). Do not start the isolated G02/G11 stack while this condition and the user-reported G03 activity remain unresolved.
- NFR-14 remains **PARTIAL** pending per-service process profiles under a controlled workload and a disk/RAM budget. G08/NFR-10 end-to-end latency/error/queue observability and NFR-16 edge proxy/502-recovery evidence also remain incomplete.

## Host-only refresh (2026-12-21 17:04 UTC)

Read-only `sysctl vm.swapusage hw.memsize hw.ncpu`, `vm_stat` and `df -h .` reported 16 GiB physical RAM, 8 logical CPUs, swap 7,921.94 MiB used of 9,216 MiB (1,294.06 MiB free; about 86% used), and 222 GiB available on the filesystem containing the repo. No Docker command, process launch, service query or load was performed. This host-only snapshot is distinct from the earlier Docker daemon/container snapshot and cannot be used to infer container capacity or application resource usage. The high swap use remains a reason not to start an additional stack under the current constraints.

## Isolated Commerce stack preflight recheck (2026-12-21)

- User authorized creating a separate stack only after preflight. This was a read-only preflight; no container, network, volume, database or service was created, changed, stopped or removed.
- Host snapshot: 16 GiB physical RAM, 8 logical CPUs; swap 17,982.69 MiB used of 18,432 MiB (449.31 MiB free, about 97.6% used). Docker daemon reports 8,321,798,144 bytes (~7.75 GiB). Filesystem has 213 GiB free. Docker 29.6.1 is reachable.
- Existing workloads were active across CommerceX (`infra-postgres-1`, `infra-redis-1`), NexusAI/RAGFlow, DataForge and ClamAV. Commerce DB/Redis are mapped to `0.0.0.0:55432` and `0.0.0.0:6379`; shared workload isolation and port exposure are not acceptable targets for a drill. Existing Nexus/DataForge containers mean Docker capacity is shared.
- **Decision: preflight failed; do not create the isolated stack now.** Near-saturated swap and concurrent workloads make resource contention likely, and G03 completion was not established. User authorization was conditional on passing preflight. Recheck only after G03 owner confirms the drill has ended and host swap/shared workload capacity is safe. Then enumerate the exact Compose project name, loopback-only ports, unique network/volume labels, synthetic-only DB seed, image availability, resource caps, and ID/label-scoped cleanup plan before creating anything.
- This snapshot is a host-only observation, not G02/G11 evidence or a recovery test. No cleanup was required because nothing was created.

## Current read-only host recheck (2026-12-21)

- `sysctl`: physical memory 16 GiB, 8 CPUs; swap total 4 GiB, used 2,605.44 MiB, free 1,490.56 MiB. Docker 29.6.1 daemon memory 8,321,798,144 bytes; filesystem 228 GiB free.
- Docker still has 14 active containers across ClamAV, DataForge, NexusAI/RAGFlow and CommerceX. Commerce Postgres and Redis remain published on all interfaces at `0.0.0.0:55432` and `0.0.0.0:6379`; all other listed services are loopback bound.
- Although swap headroom has improved compared with the earlier snapshot, multiple shared stacks remain active and G03 completion is still unconfirmed. Conditional G02/G11 authorization is not exercised: do not create a stack while shared service contention/drill overlap remains unresolved. This read-only check changed no services or files other than this report.

## Latest preflight snapshot (2026-12-22)

- Read-only host check: Docker reports 13 running containers; swap 4 GiB total with 1,634.62 MiB free; filesystem has 228 GiB available. Active containers still span the portfolio per the container list; this count alone does not identify G03 ownership or completion.
- G03 completion remains unverified, so conditional authorization to create the isolated G02/G11 stack is not exercised. No container was created or changed.

## Host preflight recheck (2026-12-22, later)

- Read-only host measurements: 16 GiB RAM, 8 CPUs, Docker daemon reachable; 13 containers running; swap 4 GiB total, 2,397.38 MiB used and 1,698.62 MiB free; filesystem has 228 GiB available.
- Compose labels identify active projects `infrastructure`, `dataforge`, `docker`, and `infra`; this does not establish whether the separate G03 drill is complete. Commerce Postgres and Redis remain published on `0.0.0.0:55432` and `0.0.0.0:6379`.
- Shared portfolio workloads remain active and G03 completion is still unverified. This read-only snapshot does not satisfy the conditional authorization; no resources, ports, volumes or services were created or changed.

## NFR-10 / OBS-A observability source boundary (2026-12-22)

- The spec requires request/trace/run IDs and latency/error/queue/data-freshness metrics, with one core scenario traced end-to-end (`specifications/Enterprise_Portfolio_Spec/02_SRS.md`, NFR-10; `08_TEST_PLAN.md`, OBS-A/B/C). This is broader than isolated route fields.
- Read-only source inspection found no shared request-correlation middleware in `app/apps/backend/src/api/middlewares.ts`. `api/store/recommendations/route.ts` creates a route-local UUID and returns one latency observation; `api/internal/mcp-audit/route.ts` validates and persists a supplied request ID/tool latency. These are selected-path observations, not proof of propagation across checkout → payment → reconciliation or service/queue metrics.
- No application process or service was started and no endpoint was queried. This source inventory sharpens the NFR-10 blocker only; it does not establish runtime behavior or close G08/G09.

## Commerce dependency idle resource recheck (2026-12-22, later)

- One read-only `docker stats --no-stream` sample: `infra-postgres-1` 1.85% CPU and 82.39 MiB resident; `infra-redis-1` 1.11% CPU and 7.684 MiB resident. Docker reports 7.75 GiB available to each; `docker inspect` shows no explicit per-container memory or CPU quota. Both restart policies are `no`.
- Docker Net I/O and Block I/O fields are cumulative counters, not rate or latency evidence. This idle sample excludes the host Medusa process and application/service behavior under a controlled workload. No DB query, API call, container restart, or load was issued.
- These observations improve the current idle resource inventory only. NFR-14 still lacks per-repo controlled-workload profiles and a justified budget; G02/G11 preflight remains blocked by active shared stacks and unverified G03 completion.

## Shared HTTP correlation telemetry source change (2026-12-22, later)

- Added `app/apps/backend/src/lib/request-telemetry.ts` and registered it as `ALL` methods on slash-prefixed paths in `app/apps/backend/src/api/middlewares.ts`. It preserves only a UUID-shaped `x-request-id` or generates a UUID, returns it in the response header and `res.locals.requestId` for route handlers, and logs request ID, method, status code, elapsed milliseconds and `completed`/`aborted` outcome once when the response finishes or closes. Non-UUID values are replaced so arbitrary client identifiers are not copied into logs.
- The log record excludes URL/path, query, body, authorization, customer identity and headers. Logger resolution/logging errors are swallowed so telemetry cannot change the request response path. This adds common HTTP correlation and timing at the backend boundary; it does not create distributed trace spans, persist metrics, measure queue lag, capture application errors beyond response status, or prove an end-to-end checkout/payment/reconciliation trace.
- Focused in-process test `src/lib/__tests__/request-telemetry.unit.spec.ts` passed **5/5**, including matcher registration for all methods, safe/unsafe correlation IDs, finish/abort single logging, and logger-failure isolation. Targeted TypeScript check using the backend config and the changed middleware/helper/test files passed. No HTTP server, DB/API, external logger, load, or shared service was started or queried. Runtime log format/collection and G08/NFR-10 acceptance remain unverified; this change is implementation evidence only, not gate closure.
- Independent current-worktree recheck: ran only `npm run test:unit -- --runTestsByPath src/lib/__tests__/request-telemetry.unit.spec.ts` from `app/apps/backend/`; **1 suite / 5 tests passed**. Targeted `tsc --ignoreConfig` over the helper, middleware registration and this test also exited 0. No service or server was started; this reconfirms local implementation/type evidence only.

## 2026-12-22 focused verification

- Ran exactly `../../node_modules/.bin/jest --config jest.config.js --runInBand --runTestsByPath src/lib/__tests__/request-telemetry.unit.spec.ts` from `app/apps/backend/`: 1 suite, 5 tests passed. This is an in-process test; no server, DB, network, or shared service was used.
- Targeted TypeScript check `tsc --ignoreConfig --noEmit --target ES2022 --module NodeNext --moduleResolution NodeNext --esModuleInterop --skipLibCheck` over `request-telemetry.ts`, middleware registration, and the unit test exited 0.
- A broader backend-config typecheck was also attempted without running tests: it exited 2 because the installed workspace has no `vitest` type/module for several existing Vitest suites and reports a nullable argument mismatch in `com12-com13-adversarial.unit.spec.ts`. These are outside this telemetry test; no dependency was installed and no unrelated file was changed. Therefore the focused result does not imply whole-backend typecheck success or close G08.

## HTTP status-class metric field (2026-12-22, latest session)

- The shared middleware previously emitted `outcome: completed` for every finished response and included the raw status code, but did not provide a directly groupable HTTP status class. Added `http_status_class` (`1xx` through `5xx`, otherwise `other`) to the safe completion event while retaining `outcome` to represent response/connection completion.
- Added synthetic middleware cases for 404 and 503, verifying the 4xx/5xx class remains distinct from `outcome: completed`. Ran `npm --prefix app/apps/backend run test:unit -- --runTestsByPath src/lib/__tests__/request-telemetry.unit.spec.ts --runInBand`: **1 suite / 7 tests passed**. Whole backend `tsc --noEmit -p app/apps/backend/tsconfig.json` and `git diff --check` passed. No server, DB, API, logger service or network was used.
- This makes HTTP status grouping explicit in emitted local log records only. Runtime collection/aggregation, queue and data-freshness metrics, alert drill and end-to-end trace evidence remain open; G08/NFR-10 stays **PARTIAL**.

## Local request-event summary helper (2026-12-22)

- Added `summarizeRequestTelemetry` for already-parsed `http_request_finished` events. It rejects malformed records and status-class mismatches; reports completed/aborted totals, completed 4xx/5xx counts, completed status-class counts, and p50/p95/p99 from completed raw durations. Aborted responses are counted separately and excluded from latency percentiles; percentiles are `null` when there are no completed events.
- The unit test uses four synthetic events and verifies a valid summary, aborted-only behavior, invalid status-class rejection, and invalid duration rejection. Ran `npm --prefix app/apps/backend run test:unit -- --runTestsByPath src/lib/__tests__/request-telemetry.unit.spec.ts --runInBand`: **1 suite / 9 tests passed**. Whole backend `tsc --noEmit -p app/apps/backend/tsconfig.json` and `git diff --check` passed. No server, DB, API, external logger, or network was used.
- This helper consumes events supplied by a caller; it does not persist, collect, schedule, or expose summaries. There is no runtime metric pipeline, alert drill, queue/data-freshness evidence, or end-to-end trace evidence. G08/NFR-10 remains **PARTIAL**.
- Follow-up boundary check: server errors count standard HTTP 500–599 only; a synthetic status 600 is `other`, not a 5xx. The targeted telemetry test now passes **1 suite / 10 tests**; backend `tsc --noEmit -p app/apps/backend/tsconfig.json` and `git diff --check` pass. This tightens summary semantics and does not add runtime collection or change G08 status.
- Current whole-backend typecheck recheck (2026-12-22): `./app/node_modules/.bin/tsc --noEmit -p app/apps/backend/tsconfig.json` exited 0 against the current CommerceX working tree. This is compile evidence only; no test suite, server, DB/API, external logger or runtime trace was used. G08/NFR-10 remains **PARTIAL**.

## Duplicate request-event integrity (2026-12-22, current continuation)

- A focused review found `summarizeRequestTelemetry` accepted duplicate `request_id` values, so duplicated/replayed log records could inflate request counts and latency percentiles. Added a unique-ID check across the supplied event batch; duplicate IDs now fail with `invalid_http_request_telemetry_events`.
- RED was confirmed by running only `src/lib/__tests__/request-telemetry.unit.spec.ts`: 10 passed, 1 failed on the duplicate-ID case. After the change, the same target passed **1 suite / 11 tests**. `./app/node_modules/.bin/tsc --noEmit -p app/apps/backend/tsconfig.json` and `git diff --check` also passed.
- Tests use in-memory synthetic records. No server, DB/API, logger service, network, persistence or load was used. The helper still has no runtime event collection/deduplication pipeline; this check protects only its supplied batch. G08/NFR-10 remains **PARTIAL** pending runtime collection, queue/data-freshness metrics, alert drill and end-to-end trace evidence.

## Latest read-only idle resource refresh

- `docker stats --no-stream` observed 13 active portfolio containers. Commerce Postgres/Redis remain running; Elasticsearch was 2.188 GiB / 3 GiB and Kafka 789.1 MiB / 1 GiB. Host Docker capacity was 8 CPUs / 8,321,798,144 bytes; `memory_pressure` reported 70% free pages and `vm.swapusage` reported 3,183.56 MiB used / 912.44 MiB free of 4 GiB. Root volume has 224 GiB available.
- This is one idle snapshot, not per-service load profiling or reserved headroom. No stack, process, DB/API, service, volume, network or workload was started. G08/NFR-14 remains **PARTIAL**, and G02/G11 remains NO-GO until G03 terminal status and a safe resource window are confirmed.

## Telemetry status-code input validation (2026-12-22, current continuation)

- The pure telemetry summarizer checked the derived status class but did not require `status_code` itself to be an integer. A synthetic event with `NaN`, `Infinity`, or `200.5` and `http_status_class: other` was accepted, allowing malformed records into request/error aggregates. Added an integer check; valid integer status `600` retains its existing `other` classification and is not counted as a 5xx.
- RED was reproduced in `src/lib/__tests__/request-telemetry.unit.spec.ts`; after the change the exact Jest target passed **1 suite / 12 tests**. `../../node_modules/.bin/tsc --noEmit -p tsconfig.json` exited 0 from `app/apps/backend/`; `git diff --check` passed.
- Tests use an in-memory event emitter and synthetic records only. No server, DB/API, logger service, network, persistence or load was used. This validates input handling in the summary helper, not a runtime collection pipeline, end-to-end trace, queue/data-freshness metrics or alert drill. G08/NFR-10 remains **PARTIAL**.

## Later read-only host snapshot (2026-12-22 11:47 UTC)

- Docker reports 8 CPUs / 8,321,798,144 bytes; host RAM is 16 GiB. With 13 portfolio containers active, `memory_pressure` reports 63% free pages and macOS encrypted swap is 1,965.06 MiB used / 1,106.94 MiB free of 3 GiB. Root volume has 225 GiB available. Elasticsearch and Commerce/Postgres/Redis remain among active services.
- This is an idle host snapshot and not a per-service or workload resource profile. No workload or service was started. NFR-14/G08 remains **PARTIAL**; it does not establish spare capacity for G02/G11 stack provisioning.
