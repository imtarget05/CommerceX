# CommerceX G02/G11 local preflight

Status: **READ-ONLY PREFLIGHT ONLY**. No container, network, volume, database or app service was created, changed, stopped or removed. This is not deployment, restore evidence, browser evidence, RTO/RPO evidence or gate closure.

## Observed host state

- Host has 16 GiB RAM; Docker reports 8 CPUs and about 7.75 GiB available to the daemon. At inspection, macOS swap was 9.72 GiB used of 11 GiB, with about 1.54 GiB free.
- The local Compose profile `infra/docker-compose.yml` currently runs Commerce Postgres and Redis as project `infra` on network `infra_default`, with existing named data volumes. Both services are in use; their containers and volumes are out of scope for this drill. The current profile publishes ports 55432 and 6379 on all interfaces, so it must not be reused or edited for an isolated demo.
- Docker already has `postgres:16-alpine` and `redis:7-alpine` images. No CommerceX/Medusa application image is present; backend processes are running directly on the host.
- Read-only `docker ps` showed active NexusAI/RAGFlow/TEI/ClamAV, DataForge PostgreSQL/Kafka/Connect, and other portfolio services. Host listeners include native PostgreSQL 5432, current Commerce ports 55432/6379, and Node listeners 9000/9001/9002. No available free port was reserved or claimed.
- Existing Docker Compose projects include `infra`, `dataforge`, `docker`, and `infrastructure`; many volumes are present, including anonymous/hash-named volumes. Never infer ownership from a volume name alone.

## Isolated stack that would be needed

For a later authorized G02/UI verification, create a new uniquely named Compose project such as `commercex-g02-<run-id>` with only:

1. A disposable PostgreSQL 16 container and its project-scoped named volume, populated only through the app migrations and synthetic test data.
2. A disposable Redis 7 container and project-scoped named volume for the Medusa locking/event-bus profile.
3. The existing host Node/Medusa application, pointed only at those two disposable services and bound to loopback on a confirmed free dynamically allocated port. No application image is available locally, so a containerized app would require an image that is not currently present.
4. A dedicated project-scoped network. Existing `infra_default`, `dataforge_default`, `docker_ragflow`, all other networks, and all currently running services stay untouched.

Use no customer or production data. A synthetic product, customer, cart/order and payment-simulator case are sufficient for a UI/API smoke walkthrough. A browser/UI requirement remains unmet until the actual customer/admin UI is shown; the official DTC storefront was not scaffolded in this workspace.

## Blockers and safety conditions

- Current swap pressure is high and multiple portfolio services are active. The user-reported G03 work is ongoing; this read-only process inspection did not identify its exact container or database, so none is assumed safe to use. Do not start the isolated DB/Redis or app until the active service owners confirm the drill window and host resources are available.
- No credentials should be generated or copied for this preflight. A future run needs an explicitly approved isolated test configuration; never reuse or print existing `.env` values.
- No free ports were reserved. Recheck immediately before any future authorized run; choose loopback-only dynamically assigned ports and verify the actual mappings by container ID.
- A restore drill would need a separately named disposable source/target DB and a documented synthetic snapshot. Do not use or alter project `infra`, existing PostgreSQL/Redis containers or their volumes.

## Cleanup verification plan (not executed)

- Record the unique Compose project name, every created container ID, network ID and volume name before starting anything.
- Verify all created resources carry `com.docker.compose.project=commercex-g02-<run-id>` and match that exact recorded project/ID list. Do not use broad `docker system prune`, wildcard volume removal, or name-only deletion.
- After the approved run, stop/remove only the exact new project and its disposable volumes. Then verify those recorded IDs/labels are absent while all pre-existing `infra`, `dataforge`, `docker`, and `infrastructure` resources remain present and running.

## Acceptance still required

- G02: clean independent provisioning plus browser/API evidence, with isolation and service ownership demonstrated.
- G11: a real restore/failover drill with preserved data validation and measured elapsed recovery. Current lab observations or historic timings are not production RTO/RPO evidence.
- G12: personal user walkthrough and sign-off remain separate from this preflight.

## Recheck update (2026-12-21)

- Read-only `docker ps` still shows CommerceX Postgres/Redis and DataForge Postgres running; no container name/label proves that the G03 restore owner has completed or released the host. G03 completion remains **unverified**.
- Current swap snapshot: 4 GiB total, 2,581.44 MiB used, 1,514.56 MiB free. The host still has active CommerceX, NexusAI/RAGFlow, DataForge and ClamAV containers (14 total at the preceding inventory). Although the swap margin is better than earlier, shared workload overlap and unconfirmed G03 continue to fail the conditional preflight.
- No Compose stack was created, and no shared service, database, network or volume was touched. Re-run the full resource/port/container snapshot only after explicit confirmation that G03 is finished; then decide whether the host has sufficient isolated capacity.

## Host preflight recheck (2026-12-22, later)

- Read-only `docker ps`, Compose labels, `sysctl vm.swapusage hw.memsize hw.ncpu`, and `df -h .`: 13 running containers across `infrastructure`, `dataforge`, `docker`, and `infra`; 16 GiB RAM, 8 CPUs, Docker 29.6.1 reachable; swap 4 GiB total with 1,698.62 MiB free; 228 GiB filesystem space free.
- Commerce `infra-postgres-1` and `infra-redis-1` remain published on all interfaces (ports 55432 and 6379). Existing portfolio stacks are active. The container inventory does not identify G03 ownership/completion.
- G03 completion remains unverified, so conditional permission to create an isolated Commerce stack is not exercised. No stack, port reservation, service, DB, network or volume was created or changed.

## Current read-only resource and image recheck (2026-12-22, later)

- `docker ps` and `docker compose ls` show 13 running containers across the same four existing projects: `infrastructure` (ClamAV), `dataforge` (Connect/PostgreSQL/Kafka), `docker` (RAGFlow/TEI and dependencies), and `infra` (Commerce PostgreSQL/Redis). The Compose inventory still does not establish whether the separate G03 drill is complete.
- `docker info` reports 8 CPUs and `8321798144` bytes total memory (about 7.75 GiB). Host RAM is 16 GiB; `memory_pressure` reported 51% system-wide free. `df -h .` showed 229 GiB available. This is a point-in-time capacity snapshot while those services are running, not a safe-window confirmation.
- Commerce's existing `infra-postgres-1` and `infra-redis-1` still publish ports 55432 and 6379 on `0.0.0.0` and IPv6 any-address. They remain out of scope and were not changed. Docker image inventory contains PostgreSQL 16 and Redis 7, but no local `node:*` or Commerce/Medusa app image, so a fully containerized app stack cannot be assembled from existing images without obtaining another image. No image was pulled or built.
- No stack, port reservation, service, database, network or volume was created, modified, stopped or removed. G02/G11 remain open; do not infer G03 completion from this inventory.

## Current read-only resource recheck (2026-12-22, later)

- Host: 16 GiB RAM, 8 CPUs, swap 3 GiB total with 1,469.06 MiB free; filesystem 229 GiB available. Docker 29.6.1 reports 8 CPUs and 8,321,798,144 bytes available to its Linux VM.
- 13 containers remain active across `infrastructure`, `dataforge`, `docker` and `infra`. Commerce PostgreSQL and Redis remain published on `0.0.0.0:55432` and `0.0.0.0:6379`; RAGFlow, DataForge and ClamAV workloads are still running. No local Compose project/container for a separate Commerce drill is present in this listing.
- This reduces concern relative to near-full swap snapshots but does not prove an isolated stack budget or that the G03 restore drill ended. Existing portfolio contention remains, Commerce shared ports are broadly bound, and G03 owner/status is unconfirmed. Conditional authorization to create the separate stack is therefore still not actionable. No service, DB, image, network or volume was changed or queried beyond Docker host inventory.
# Current read-only host recheck (2026-12-22 04:34 UTC)

- `docker ps` reports 13 running containers out of 14 total: Commerce `infra-postgres-1` and `infra-redis-1`; DataForge Postgres/Kafka/Connect; NexusAI RAGFlow, Elasticsearch, MySQL, Kvrocks, NATS, MinIO, TEI; and ClamAV. No container was started/stopped/recreated.
- Commerce Postgres is currently published on `0.0.0.0:55432` and Redis on `0.0.0.0:6379`, so these are live shared-profile services and cannot be borrowed by an independent drill. Cross-repo services are active too; this read-only review cannot establish whether the other session's G03 drill is terminal.
- Docker reports 29 images (29.32 GB), 16 active volumes (3.451 GB total), 13 active containers and 138 build-cache records. The image list has Postgres and Redis but no Node/Commerce/Medusa image. Existing networks are generic `bridge`, `host`, `none`, `kind`, `dataforge_default`, `docker_ragflow`, `infra_default`, and `infrastructure_default`; none is an isolated Commerce drill network. No Commerce-named volume was present in the filtered listing.
- Host has 16 GiB RAM. `vm_stat` reported 11,732 free pages at 16 KiB/page (about 183 MiB), 758,923 pages stored in compressor (about 11.6 GiB logical pages, 6.0 GiB occupied), and 81,433,426 cumulative pageouts. These are a point-in-time pressure signal, not a container-specific memory limit or available-RAM guarantee. Disk has 229 GiB free.
- Preflight remains **NO-GO for creating a stack now**: source profile services and multiple other project stacks are running, G03 completion is not established, host memory pressure is high, and no Commerce/Node image is locally available. Permission to create the stack was conditional on a safe preflight; that condition has not been met. A later safe attempt needs confirmation that shared G03 work is terminal, a resource window with substantially lower memory pressure, an agreed local Node image/build source already present, and a unique Compose project/network/volume/port namespace with cleanup scoped to IDs/labels created by that run. No resources were created or cleaned up.
# Current host recheck (2026-12-22 05:17 UTC)

- Read-only `sysctl`, `vm_stat`, `docker info`, `docker ps` and `docker stats --no-stream`: 16 GiB host RAM, 8 CPUs, Docker daemon 8,321,798,144 bytes (~7.75 GiB), macOS swap 3 GiB total with 1,586.94 MiB used / 1,485.06 MiB free. The listed active Docker workloads include Commerce Postgres/Redis plus DataForge, RAGFlow/Elasticsearch/TEI and ClamAV; Elasticsearch alone reports ~2.17 GiB of its 3 GiB limit. No container name matched restore/backup/drill/G03. Process names (without command arguments) include active Node processes, so this cannot establish that the cross-repo G03 work has stopped.
- **Decision remains NO-GO for stack creation.** Current daemon usage is already about 6.6 GiB resident by the no-stream container snapshot, leaving limited headroom in the 7.75 GiB daemon, with a concurrently active multi-repo Docker workload. G03 completion is not proven by the absence of a matching container name. No Compose stack, network, volume, DB, service or test data was created or changed.

# Current conditional-stack preflight recheck (2026-12-22, current session)

- Read-only `docker info`, `docker ps`, `docker stats --no-stream`, `sysctl vm.swapusage`, `memory_pressure` and `df -h /` observed Docker 29.6.1, 8 CPUs, 8,321,798,144 bytes daemon memory, 13 running containers across `infra`, `dataforge`, `docker` and `infrastructure`, and 228 GiB filesystem free. Swap was 2,970.62 MiB used of 4,096 MiB, with 1,125.38 MiB free. The instantaneous `memory_pressure` sample reported 7,712 free pages (about 120.5 MiB at 16 KiB/page); this is a host snapshot, not a stack budget.
- Current containers include shared Commerce Postgres/Redis published on `0.0.0.0:55432` and `0.0.0.0:6379`, DataForge Postgres/Kafka/Connect, and NexusAI/RAGFlow/Elasticsearch/TEI/ClamAV. `docker stats --no-stream` reported Elasticsearch at 2.166 GiB / 3 GiB and Kafka at 785.7 MiB / 1 GiB at this sample. These are independent snapshots and must not be summed as a precise daemon budget.
- No matching restore/drill container name was found, but this cannot prove the other session's G03 work is terminal. Existing Commerce images include Postgres and Redis; no Commerce/Node app image was found in the prior image inventory, so the app would need to run from existing host Node rather than a new image.
- **Decision: conditional authorization was not exercised; keep NO-GO.** Shared workloads remain active, host pressure is material, shared Commerce DB/Redis are broadly published, and G03 completion is unconfirmed. No stack, image, container, network, volume, port binding, database, process or test data was created or changed. Recheck only after G03 is confirmed terminal and the host has a lower-contention window; retain unique Compose project/resource labels, loopback-only dynamically selected ports, synthetic data and ID-scoped cleanup.

# Current host preflight recheck (2026-12-22, latest)

- Read-only `docker ps`, `docker system df`, `docker compose ls`, `docker image ls`, `sysctl`, `df`, and `lsof` observed 13 running containers across `infra`, `dataforge`, `docker`, and `infrastructure`; 29 images, 16 active volumes, 3.45 GB active-volume usage and 228 GiB free disk. Host RAM is 16 GiB; swap was 2,946.62 MiB used of 4,096 MiB with 1,149.38 MiB free.
- Commerce's existing `infra-postgres-1` and `infra-redis-1` remain healthy and exposed on all interfaces at 55432/6379. DataForge and NexusAI workloads are active. No container name or Compose project proves G03 is finished. Existing local Postgres 16 and Redis 7 images are present; no Node or Commerce app image was verified in this recheck. `docker compose ... config --services` only parsed the existing Commerce file and listed `postgres`, `redis`.
- **Decision remains NO-GO.** Shared portfolio load and low swap headroom remain; G03 terminal status is unknown; the local stack does not include an independently provisioned Medusa/UI app. Do not create the authorized separate stack until a safe resource window and G03 completion are established. No container, network, volume, service, DB or fixture was created or modified.

# Current-session read-only recheck (2026-12-22)

- `docker ps`, `docker system df`, `sysctl vm.swapusage`, and `vm_stat` observed 13 running containers across `infra`, `dataforge`, `docker`, and `infrastructure`, including the shared Commerce Postgres/Redis on `0.0.0.0:55432` and `0.0.0.0:6379`. Docker reports 29 images, 16 active volumes, and 5.001 GB build cache; macOS swap was 2,786.62 MiB used / 1,309.38 MiB free. These point-in-time values do not show spare stack capacity or establish G03 completion.
- No container inventory evidence identifies the other session's G03 as terminal. The conditional authorization to create a unique stack therefore remains unexercised. **NO-GO**: do not start app/DB/Redis or create network/volume/fixture in this snapshot.
- This was read-only. No existing or new service, DB, container, image, network, volume, port binding, process, or test data was changed.

# Current read-only preflight refresh (2026-12-22, later continuation)

- `docker ps`/`docker compose ls` show 13 running containers in projects `infra` (Commerce Postgres/Redis), `dataforge` (Postgres/Kafka/Connect), `docker` (RAGFlow, Elasticsearch, MySQL, Kvrocks, NATS, MinIO, TEI), and `infrastructure` (ClamAV). No separate Commerce G02 project or host Medusa process was confirmed by this Docker-only check. The Compose inventory cannot establish whether the other session's G03 drill has finished.
- Docker reports 8 CPUs and 8,321,798,144 bytes daemon memory. Host RAM is 16 GiB; swap is 6 GiB total with **860.69 MiB free**. `memory_pressure` reports 58% system-wide free pages; `docker stats --no-stream` shows Elasticsearch at 2.19 GiB/3 GiB and Kafka at 793.6 MiB/1 GiB. These are point-in-time measurements, not a guaranteed stack budget. Disk has 224 GiB available.
- Existing Commerce Postgres and Redis remain published on all interfaces at 55432 and 6379. No stack, process, port, database, container, image, network, volume or fixture was created or modified.
- **Conditional stack authorization remains unexercised.** Despite the current free-page percentage, only 860.69 MiB swap remains and multiple portfolio workloads are active; most importantly, G03 terminal status is unknown. Keep G02/G11 open and do not start the isolated stack until G03 is confirmed complete and a safe service-owner/resource window is established.

# Read-only host refresh (2026-12-22, later)

- Refreshed with read-only `docker ps`, `docker info`, `memory_pressure`, and `sysctl vm.swapusage`. Docker reports 8 CPUs and 8,321,798,144 bytes total memory. Host free memory was 71%; swap was 4,747.19 MiB used / 1,396.81 MiB free.
- 13 containers were still running, including the Commerce `infra-postgres-1` and `infra-redis-1`, plus DataForge and NexusAI services. Commerce Postgres 55432 and Redis 6379 remain published on `0.0.0.0` and IPv6 wildcard. Existing G03/drill completion could not be inferred from this inventory.
- No stack, container, DB, or network was created, changed, stopped, or removed. Although host free memory has improved from the earlier snapshot, the live shared stacks and unresolved G03 status mean a Commerce isolated-stack start is still **NO-GO** until G03 is explicitly confirmed finished and the proposed dedicated ports, volumes, network, test data, and label-scoped cleanup are reviewed.

## Follow-up read-only snapshot (same day)

- `docker ps` still shows 13 running containers, including the active Commerce Postgres/Redis and NexusAI/DataForge services. Commerce ports 55432/6379 remain wildcard-published; no container name or status proves the G03 restore drill is terminal.
- Docker still reports 8 CPUs / 8,321,798,144 bytes. `memory_pressure` reports 73% system-wide free pages; swap reports 4,715.19 MiB used / 1,428.81 MiB free. These are momentary host figures only. No stack or fixture was created. G02/G11 provisioning remains deferred pending positive G03 completion evidence and a dedicated resource/port plan.

## Latest read-only host snapshot

- `docker ps` shows the same 13 portfolio containers, including shared Commerce Postgres/Redis. Their host ports remain wildcard-published at 55432 and 6379; no container identifies a terminal G03 drill. `docker info` reports 8 CPUs and 8,321,798,144 bytes daemon memory; `memory_pressure` reports 70% free pages; encrypted macOS swap is 3,183.56 MiB used / 912.44 MiB free; root filesystem has 224 GiB available.
- `docker stats --no-stream` shows Elasticsearch at 2.188 GiB / 3 GiB and Kafka at 789.1 MiB / 1 GiB; other active workloads include RAGFlow, TEI, MySQL, Connect, ClamAV, MinIO, NATS and Kvrocks. This idle sample is not a workload profile or guaranteed capacity.
- **NO-GO remains:** G03 completion is unknown, shared services are active, and swap headroom is low. No stack, port, network, volume, process or fixture was created or changed.

## Later read-only host snapshot (2026-12-22 11:47 UTC)

- `docker ps` again showed 13 running portfolio containers. Commerce Postgres/Redis remain active and published on all interfaces at 55432/6379. DataForge PostgreSQL/Kafka/Connect and NexusAI RAGFlow/Elasticsearch/TEI/MySQL/Kvrocks/NATS/MinIO/ClamAV also remain running. No container name identifies the G03 restore owner or terminal state.
- Docker reports 8 CPUs and 8,321,798,144 bytes. Host RAM is 16 GiB; `memory_pressure` reports 63% free pages. macOS encrypted swap is 3,072 MiB total, 1,965.06 MiB used / 1,106.94 MiB free. Root volume has 225 GiB available. Process-name-only inspection shows active Node/Python and native PostgreSQL processes but exposes no command arguments; this cannot attribute the G03 work or establish completion.
- **NO-GO remains:** shared services are active, swap headroom is still limited for an additional stack, and G03 terminal status is unconfirmed. No container, process, port, network, volume, database or fixture was created, modified, stopped or removed.

## Current preflight against the later portfolio checkpoint (2026-12-22, 12:09 UTC)

- The current workspace-level `G_GATE_EVIDENCE_SUMMARY.md` records Commerce component restores (PostgreSQL 166 tables, ~29.9 s; Redis four keys, ~2.3 s) and a full stacked lab restore (~35.4 s) as completed. These are local restore observations only; they do not measure production RTO/RPO.
- A fresh read-only host snapshot shows 13 existing containers across the four portfolio projects. Docker has 8 CPUs and 8,321,798,144 bytes (~7.75 GiB) total; current `docker stats` usage sums to about 6.61 GiB, leaving about 1.14 GiB in the daemon. Host memory free percentage is 65%; encrypted swap has 1,347.25 MiB free of 3 GiB; root disk has 225 GiB free. Elasticsearch uses 2.142 GiB of its 3 GiB limit. These are point-in-time idle observations, not a reserved workload budget.
- Existing shared Commerce PostgreSQL/Redis remain wildcard-published at 55432/6379. Postgres 16 and Redis 7 images are already local. Loopback ports 55434, 6381, 9001 and 8081 were free at this snapshot; RAGFlow already owns loopback port 8080.
- A constrained plan, if later authorized, is a unique Compose project and network with `postgres:16-alpine` capped at 512 MiB on `127.0.0.1:55434`, `redis:7-alpine` capped at 128 MiB on `127.0.0.1:6381`, and the already-installed host Node backend on 9001 (Finance uses loopback 8081). Cleanup must name only the new Compose project/container/network/volume IDs and keep synthetic-only state. No image pull or install is needed for this proposal.
- **NO-GO under current authorization:** app boot requires database authentication, and no disposable credential may be created or transmitted under the current user boundary. Reusing shared credentials or enabling trust authentication would cross that boundary. The limited Docker headroom and active stacks also do not guarantee space for a complete isolated app/browser path. No stack, credential, process, database, volume, network, or fixture was created or changed.

## Post-checkpoint conditional-stack recheck (2026-12-22)

- Read-only `docker ps`, Compose labels, `docker stats --no-stream`, `sysctl vm.swapusage`, and `memory_pressure` observed 16 running containers. Two recently started containers (`de0c1efe2ba9…`, `e3e3928cfe0c…`) have no Compose project/service labels; their purpose and ownership are unknown. They may not be stopped, inspected for data, or treated as evidence that G03 ended.
- Existing Commerce Postgres/Redis and the other portfolio workloads remain active. Docker reports 8 CPUs / about 7.75 GiB daemon memory; current snapshots show Elasticsearch about 2.06 GiB, ClamAV about 1.01 GiB, Kafka about 783 MiB, and swap with about 1.43 GiB free. This is not a reserved budget. No ports or resources were claimed.
- **Decision remains NO-GO for creating another Commerce stack.** The new unlabeled containers make ownership less clear, not more; G03 terminal status remains unverified and resource contention persists. Conditional permission to create a unique isolated stack is therefore not exercised. No container, process, port, network, volume, DB, credential, or test fixture was created or changed.
