# CommerceX G07 local implementation review

Status: **PARTIAL / NOT BENCHMARK-VERIFIED**.

## Focused pure-Node recheck (2026-12-22)

- Inspected `tests-node/benchmark-statistics.test.mjs`, `tests-node/benchmark-run-set-cli.test.mjs`, and `tests-node/inventory-contention-cleanup.test.mjs` plus the run-set CLI source. These execute validator logic, temporary JSON files, child Node processes, and fake query clients only; they do not start the benchmark harness or connect to a DB/API.
- Ran `node --test tests-node/benchmark-statistics.test.mjs tests-node/benchmark-run-set-cli.test.mjs tests-node/inventory-contention-cleanup.test.mjs`: **14/14 passed**. This verifies synthetic sample/percentile/workload checks, report-run-set rejection behavior, explicit local-target validation, and cleanup helper contract. It produces no measured benchmark evidence; G07 remains **PARTIAL / NOT BENCHMARK-VERIFIED**.

## Existing evidence and gap

- `scripts/e2e-inventory-contention.mjs` sends a fixed number of concurrent synthetic reservation requests per round. It verifies capacity, replay and changed-payload conflict, then removes only its own fixtures in `finally`.
- Before this change, the harness printed per-round p50/p95/max but discarded raw request timings from its JSON output. The consolidated historical report records p99 lower than p95 and cannot be reconstructed from retained samples.
- The harness is DB/API-backed. It was not run in this review because the shared G03 drill is active and host memory is under pressure.

## Local code change

- The harness now reports workload metadata: scenario, fixture version, concurrency, warm-up count, measured request count, rounds and stock per round.
- Each measured reservation request is emitted as a raw sample with a synthetic request ID, observed latency in milliseconds and HTTP outcome only. No request payload, auth token or idempotency key is emitted.
- Workload metadata now includes the host OS/release, architecture, Node runtime, CPU model/logical core count and total RAM. The harness also prepares start/end free-RAM and process RSS/CPU snapshots, with the scope labeled as the harness process only; service-side Medusa/PostgreSQL/Redis resource use is not measured.
- The report boundary calls pure validators for raw samples and workload/host metadata before opening a DB connection; resource snapshots are validated before a PASS report is emitted. It rejects missing host fields, invalid resource metadata, missing/duplicate sample IDs, invalid latency/outcome, wrong sample count, and invalid workload metadata. p50/p95/p99 use nearest-rank percentiles from the same rounded-to-microsecond samples that are emitted in the JSON report.
- Baseline/candidate matching now requires equal workload fields and an identical host profile. This makes cross-host comparisons invalid rather than silently comparable.
- This is a single contention scenario, not a baseline/candidate pair. Matched-workload comparison is supported by the helper and unit cases, but no candidate comparison or performance claim is produced by this harness.

## Verification performed

- `node --check scripts/e2e-inventory-contention.mjs` — passed without executing the harness.
- `node --check app/apps/backend/src/lib/benchmark-statistics.mjs` — passed.
- TypeScript 6 no-emit check of `benchmark-statistics.d.mts` — passed.
- `node --test tests-node/benchmark-statistics.test.mjs` — passed 5/5 Node built-in tests for valid samples, invalid/missing samples, ordered percentiles, workload mismatch, required host profile, invalid metadata, and missing/inconsistent resource evidence. This needs no package installation and does not load DB/API clients.
- `./app/node_modules/.bin/tsc --ignoreConfig --noEmit --target ES2021 --module NodeNext --moduleResolution NodeNext --skipLibCheck /tmp/commercex-vitest-shim.d.ts app/apps/backend/src/lib/benchmark-statistics.d.mts tests-ts/benchmark-statistics.test.ts` — passed using a temporary local shim because Vitest is not installed in this workspace. The shim uses `any` for Vitest globals, so this checks test/helper type integration but not Vitest's real API types; the shim is under `/tmp` and is not project evidence or a dependency.
- `git diff --check` — passed.

## Remaining gate evidence

- No contention harness, DB or API was run. No new measured benchmark samples or actual resource snapshots exist.
- The harness is prepared to report and validate its host profile and own-process resource snapshots, but no service-side CPU/RAM profile, isolated stack, throughput measurement or matched baseline/candidate run exists.
- Historical benchmark numbers remain descriptive and should not be reused as current evidence.

G07 remains **PARTIAL**.

## Outcome summary integration correction (2026-12-22)

- Read the current contention harness against `validateMatchedBenchmarkReports`. Raw samples use outcome labels such as `http_201` / `http_400`, while the harness had summarized the same responses under bare numeric keys `201` / `400`. The report validator correctly rejects that internally inconsistent shape, so a fresh harness report would not have been consumable by the comparison CLI.
- Added pure `countHttpOutcomes` in `app/apps/backend/src/lib/benchmark-statistics.mjs` and wired the harness to use it. The helper test confirms `[201, 201, 400]` produces `{http_201: 2, http_400: 1}` and rejects invalid status values.
- `node --test tests-node/benchmark-statistics.test.mjs` passed **7/7**. `node --check scripts/e2e-inventory-contention.mjs`, `node --check scripts/compare-inventory-benchmark-reports.mjs`, and `git diff --check` passed.
- The DB/API benchmark harness was not run. This fixes report-schema interoperability only; no actual measured baseline/candidate report exists, and G07 remains **PARTIAL / NOT BENCHMARK-VERIFIED**.
- Follow-up focused verification also ran `node --test tests-node/inventory-contention-cleanup.test.mjs tests-node/benchmark-statistics.test.mjs`: **12/12 passed**. Both harness/cleanup modules passed `node --check`; `git diff --check` passed. The cleanup tests use a fake query client and do not execute SQL against a database.

## Distinct baseline/candidate run identity (2026-12-22, latest session)

- Review found the pair validator accepted two copies of the same structurally valid report as a baseline/candidate pair, which could yield a false zero-delta comparison. Added a harness-generated UUID `run_id`, included it in each raw sample ID, required a non-empty run ID in every report, and reject matched reports sharing one run ID. The comparison output now includes both run IDs so reviewers can see the independent run identities.
- Synthetic validator assertions accept distinct IDs and reject a copied/same-ID pair plus a report missing its run ID. Ran `node --test tests-node/benchmark-statistics.test.mjs tests-node/inventory-contention-cleanup.test.mjs`: **13/13 passed**. Harness and CLI syntax checks and `git diff --check` passed.
- No harness or DB/API was run; distinct UUIDs are schema/integrity evidence, not measured performance evidence. G07 remains **PARTIAL / NOT BENCHMARK-VERIFIED** pending independently measured, isolated baseline and candidate reports.

## Minimum independent matched run-set comparison (2026-12-22, latest session)

- The benchmark plan requires at least three independent runs when feasible; the harness's multiple rounds within one process are not counted as independent runs. Added `validateMatchedBenchmarkReportSets` and `scripts/compare-inventory-benchmark-run-sets.mjs`, which require at least three baseline and three candidate reports, equal set sizes, valid individual reports, globally unique run IDs, and identical workload/host metadata across all reports. The existing pair comparator remains available for single-report diagnostics and cannot be used as the 3-run acceptance comparison.
- Added synthetic unit assertions for a valid 3+3 set, too few runs, duplicate run identity across variants, and workload mismatch. The targeted Node test command (`node --test tests-node/benchmark-statistics.test.mjs tests-node/inventory-contention-cleanup.test.mjs`) passed **13/13**; run-set CLI and harness syntax checks plus `git diff --check` passed.
- Exercised the new CLI end-to-end with six synthetic JSON reports under `/tmp/commercex-g07-runset-synthetic`; it emitted `VALID_MATCHED_BENCHMARK_RUN_SETS`, reported 3 independent runs per variant and showed all six synthetic IDs. These reports contain fabricated test values only and are not benchmark evidence. No harness, DB, API or load ran. G07 remains **PARTIAL / NOT BENCHMARK-VERIFIED** pending real isolated three-run sets for baseline and candidate.
- Follow-up CLI rejection checks used only those synthetic files plus malformed copies under `/tmp`: a missing path, malformed JSON, a duplicated run ID across variants and a candidate workload with changed concurrency each exited 1; none emitted the valid marker. This verifies fail-closed CLI handling for these input errors, not real benchmark evidence.
- Promoted those CLI checks into `tests-node/benchmark-run-set-cli.test.mjs`, which writes six synthetic report files in an OS temp directory, checks valid 3+3 acceptance and missing/malformed/duplicate-ID/workload-mismatch rejection, then removes only its own temp directory. `node --test tests-node/benchmark-run-set-cli.test.mjs tests-node/benchmark-statistics.test.mjs` passed **8/8**. CLI/test syntax checks and `git diff --check` passed; no benchmark harness, DB or API was started.

## Isolated target preflight guard (2026-12-22)

- The harness previously defaulted to `http://127.0.0.1:9000` and accepted any `DATABASE_URL`; that could direct a future load/fixture run at the existing Commerce service or a non-dedicated database. Added a pure preflight requiring an explicit loopback HTTP `MEDUSA_URL`, a loopback PostgreSQL URL whose database name starts `commercex_g07_`, and an explicit publishable key. It returns only API origin and database name and does not print URL credentials or key values.
- Added synthetic target tests for valid explicit local targets, absent API URL, remote API, remote DB, non-G07 database name and missing key. `node --test tests-node/inventory-contention-cleanup.test.mjs tests-node/benchmark-statistics.test.mjs` passed **13/13**; syntax checks and `git diff --check` passed.
- This is an accidental-target guard, not proof that a stack with those names is actually isolated or safe to run. The live harness, DB/API and stack were not started; G07 remains **PARTIAL / NOT BENCHMARK-VERIFIED**. A real run still requires confirmed isolated service ownership and dedicated DB provisioning.
- Cross-checked cleanup table/column names and foreign-key order against the Commerce migration `20261231-reservation-batch-idempotency.ts` and reservation route. The declared child request table is removed before its parent; this is source/migration evidence only, not SQL execution against a database. The validated API URL is normalized to its origin before appending `/store/reservations`, including when the supplied local URL has a trailing slash.
- Re-ran the focused two-file Node command: **13/13 passed**; harness and target helper syntax checks plus `git diff --check` passed. No database/API was opened and no benchmark fixture was created.

## Current validator and harness-source recheck (2026-12-22)

- Re-read the current pure validator, report-comparison CLI, unit tests and live inventory contention harness. The actual report consumer revalidates both reports' raw sample counts/IDs/latencies/outcomes, derives p50/p95/p99 from those raw samples, checks round/reservation/replay/conflict invariants, validates resource metadata, and requires matching workload and host profile before emitting its valid-pair marker.
- Re-ran only `node --test tests-node/benchmark-statistics.test.mjs`: **6/6 passed**. `node --check scripts/compare-inventory-benchmark-reports.mjs` and `node --check scripts/e2e-inventory-contention.mjs` passed. `git diff --check` on these G07 files passed.
- Did not execute the DB/API contention harness or create benchmark fixtures. No new measured samples, isolated resource profile, baseline/candidate artifact pair, or service-side resource data exists. G07 remains **PARTIAL / NOT BENCHMARK-VERIFIED**.

## Targeted synthetic G07 validator tests (2026-12-21)

- Reviewed `tests-node/benchmark-statistics.test.mjs` and its imported `benchmark-statistics.mjs` before execution. The test imports only Node's built-in `node:test`/`assert` and the pure helper; source contains no fetch/network, database, Docker, process spawn or server calls.
- Ran only `node --test tests-node/benchmark-statistics.test.mjs`: **5/5 passed**. Cases cover nearest-rank percentile ordering from supplied samples, missing/duplicate/invalid samples, matching vs mismatched workload fields, invalid metadata, and missing/inconsistent resource profile evidence. No benchmark load or real fixture was created.
- This verifies validator logic with synthetic inputs only. It does not prove the live harness is connected to capture/validate production-equivalent baseline/candidate runs, and does not close G07; measured benchmark evidence remains outstanding.

## Rechecked comparison integration boundary (2026-12-21)

- Read `scripts/e2e-inventory-contention.mjs` and all repository references to `assertMatchedBenchmarkWorkloads`. The live harness emits one `workload`, one set of rounds/raw samples and one resource profile. It calls sample/workload/resource validators, but does **not** call `assertMatchedBenchmarkWorkloads`; that helper is exercised only in unit tests.
- Therefore single-run reports reject malformed metadata and produce internally consistent percentiles, but there is no current baseline/candidate report merger or comparison boundary that enforces pairwise workload equality. A future benchmark comparison must either add a pure pair-report validator at its actual consumer or supply a documented external comparison artifact that invokes this helper. This integration gap is separate from needing actual isolated measurements. No harness was run and no code was changed in this recheck.

## Baseline/candidate report comparison boundary (2026-12-21)

- Added `validateMatchedBenchmarkReports` to the pure statistics helper. It validates both report status/workload/resource metadata, requires the declared round count, revalidates every round's raw samples, recomputes p50/p95/p99 from those exact samples and rejects stale/forged reported percentile fields, then enforces baseline/candidate workload + host-profile equality.
- Added `scripts/compare-inventory-benchmark-reports.mjs` as the report consumer boundary. It reads two JSON report paths, invokes the pair validator before emitting a `VALID_MATCHED_BENCHMARK_REPORTS` summary, and exits nonzero on invalid JSON/schema/workload/sample/percentile mismatch. It does not run the harness or contact DB/API.
- Added a pure synthetic unit case covering valid pair, workload mismatch and percentile mismatch. `node --check scripts/compare-inventory-benchmark-reports.mjs` passed; `node --test tests-node/benchmark-statistics.test.mjs` passed **6/6**; targeted `git diff --check` passed.
- The CLI has syntax validation but was not exercised end-to-end with report files. No real baseline/candidate reports or load measurements exist; G07 remains PARTIAL pending isolated benchmark runs and CLI/report artifact verification.

## Synthetic CLI comparison integration check (2026-12-21)

- Exercised `scripts/compare-inventory-benchmark-reports.mjs` end-to-end with two synthetic JSON reports created in a temporary directory. A matched pair exited 0 and emitted `VALID_MATCHED_BENCHMARK_REPORTS`; changing candidate concurrency exited 1 with `unmatched_benchmark_workload`; changing its reported p50 without changing raw samples exited 1 with `benchmark_report_percentile_mismatch`.
- The temporary files contain only synthetic metadata and samples. No DB/API/harness was invoked. This verifies the CLI boundary only; measured benchmark evidence remains NOT_RUN/PARTIAL.

## Report PASS invariant hardening (2026-12-21)

- Compared validator against the actual harness JSON schema. Pair validation now also requires `no_oversell: true`, matching `stock_per_round`/`requests_per_round`, millisecond latency units, non-empty scope, sequential round numbers, per-round reserved quantity equal to the declared stock, replay status 200 and changed-payload conflict status 409.
- Synthetic unit cases reject a false no-oversell flag and incorrect reserved quantity in addition to workload/percentile mismatches. Targeted Node tests remain **6/6 passed**; CLI syntax check and targeted diff check pass. The previously recorded CLI end-to-end synthetic check was run before these newly required fields; end-to-end CLI success should be rerun with updated schema before using it for artifacts.
- Still no real measured benchmark or baseline/candidate artifacts. G07 remains PARTIAL.

## CLI verification after report invariant hardening (2026-12-21)

- Re-ran the comparison CLI with complete synthetic reports matching the live harness schema. Valid pair exited 0 and was accepted; changed candidate concurrency exited 1 with `unmatched_benchmark_workload`; `no_oversell:false` exited 1 with `invalid_benchmark_report`.
- These files were created under a temporary system directory and contain synthetic values only. No load, DB, API, or shared fixture was used. This verifies current CLI/report-schema integration, not benchmark performance evidence.

## Outcome-count consistency check (2026-12-21)

- Pair validation now recomputes per-round outcome counts from raw sample `outcome` values and rejects absent or mismatched `round.outcomes` (`benchmark_report_outcome_mismatch`). This prevents a report from pairing valid latency samples with a contradictory status summary.
- Added a synthetic mismatch assertion. Targeted test remains **6/6 passed** and targeted diff check passes. No harness/DB/API was run. Benchmark measurements remain outstanding.

## Outcome-count CLI recheck (2026-12-21)

- Re-exercised the report CLI after adding outcome-count validation with two complete synthetic reports. Matching raw samples/outcome counts were accepted (exit 0); a candidate summary claiming three `http_201` outcomes while raw samples contained two `http_201` and one `http_400` was rejected (exit 1, `benchmark_report_outcome_mismatch`). No real load/DB/API was used.

## Pair-report missing-field and host mismatch coverage (2026-12-21)

- Extended the synthetic pair-validator test with missing rounds, wrong raw-sample count, and host-profile mismatch cases. The targeted Node test file passed **6/6** (all assertions, including prior outcome/no-oversell/percentile failures) and `git diff --check` passed for the four G07 implementation/test files.
- This remains pure validation coverage. It provides no load measurement and does not change NOT_RUN/PARTIAL benchmark acceptance.

## Harness-allowed HTTP outcome enforcement (2026-12-22)

- Tightened pair validation to the actual inventory harness contract: raw outcomes may only be `http_201` or `http_400`; 201 count must equal `stockPerRound`, and 400 count must equal `measuredRequests - stockPerRound`. Unexpected status classes are rejected even when their summary count matches raw samples.
- Added a synthetic `http_500` rejection case. The first targeted run exposed an inconsistent synthetic fixture (`measuredRequests=3` but inherited `stockPerRound=10`); corrected the fixture to stock 3 and reran. Final `node --test tests-node/benchmark-statistics.test.mjs` passed **6/6**, targeted diff check passed. This is test-fixture correction, not measured result. No DB/API/load harness run.

## Valid contention-outcome pair coverage (2026-12-22)

- Added a positive synthetic pair with 3 measured requests and stock 2: two HTTP 201 reservations plus one expected HTTP 400 contention rejection, two reserved units, matching outcome counts and recomputed percentiles. The paired validator accepts it.
- Targeted Node file still passes **6/6**, with both all-success and mixed contention report shapes covered; targeted `git diff --check` passes. No load, DB or API used.

## Comparison delta output (2026-12-22)

- The validated comparison CLI now emits per-round candidate-minus-baseline p50/p95/p99 latency deltas in milliseconds, alongside each original series. It computes deltas only after both reports pass structural, sample, workload, resource and outcome validation.
- End-to-end synthetic CLI check with baseline `[10,20]` ms and candidate `[12,24]` ms produced expected p50 delta +2 ms and p95/p99 deltas +4 ms. CLI syntax and targeted diff check pass. These are synthetic arithmetic checks, not measured benchmark findings.

## Targeted verification recheck (2026-12-22, later)

- Re-read the harness report boundary and confirmed raw latencies are rounded to three decimal milliseconds before both percentile computation and JSON emission; the validator recomputes percentiles from those same serialized samples. The comparison CLI invokes paired-report validation before emitting deltas.
- Ran only `node --test tests-node/benchmark-statistics.test.mjs`: 6/6 passed. `node --check scripts/compare-inventory-benchmark-reports.mjs` and `node --check scripts/e2e-inventory-contention.mjs` passed. These commands do not start the harness or connect to DB/API.
- G07 remains PARTIAL: no benchmark report from a fresh isolated run or matched measured baseline/candidate exists.

## Validator-only recheck (2026-12-22)

- Re-ran `node --test tests-node/benchmark-statistics.test.mjs`: 6 tests passed, 0 failed. The cases validate nearest-rank ordering, raw sample rejection, workload mismatch, host/resource metadata, and report percentile consistency using synthetic data.
- `node --check scripts/compare-inventory-benchmark-reports.mjs` and `node --check scripts/e2e-inventory-contention.mjs` both exited 0. No harness execution, DB/API request, load, or fixture creation occurred.
- This reconfirms validator and syntax behavior only. There is still no fresh isolated measured baseline/candidate pair, so G07 remains **PARTIAL / NOT BENCHMARK-VERIFIED**.

## Harness fixture cleanup and PASS gating (2026-12-22)

- Source review found that the harness emitted JSON `result: PASS` before its `finally` block, swallowed every fixture-delete error, and omitted the reservation request idempotency rows written by `/store/reservations`. This could leave request-key metadata behind while producing a passing report.
- The harness now records each unique synthetic request key, calls a dedicated cleanup helper in dependency order (`reservation_request_items`, `reservation_request_idempotency`, `reservation_item`, `inventory_level`, `inventory_item`), and checks each exact ID/key set is absent after deletion. Reservation rows are selected by both returned IDs and the run's `request:<key>` descriptions, covering a lost/malformed response before the harness captures an ID. A failed delete, failed verification, client release or pool shutdown becomes a non-zero harness error; JSON PASS is emitted only after cleanup and resource finalization succeed. Cleanup continues across tables after an individual table failure.
- Added Node built-in in-process tests for cleanup order and exact parameter scope, request-label cleanup without captured IDs, remaining-row rejection, best-effort continuation after a failed table, and the empty-fixture path. Ran `node --test tests-node/inventory-contention-cleanup.test.mjs tests-node/benchmark-statistics.test.mjs`: **11/11 passed**. `node --check scripts/e2e-inventory-contention.mjs` and `git diff --check` passed.
- Cleanup runs for caught errors and ordinary exit from the harness body; an uncatchable termination such as SIGKILL can still bypass JavaScript cleanup. No real DB execution was used to verify the SQL against the live schema, and no measured report was produced.
- No benchmark harness, DB/API, service or fixture was started. Unit tests use a fake query client and synthetic IDs. This strengthens cleanup/report integrity only; G07 remains **PARTIAL / NOT BENCHMARK-VERIFIED** until a fresh isolated measured run and matched baseline/candidate evidence exist.

## Host load profile and comparison output (2026-12-22)

- Added start/end host load-average snapshots (`os.loadavg()`) to the live contention harness resource profile, alongside free memory and process RSS/CPU. The pure resource validator now requires exactly three finite, non-negative load averages in each snapshot; TypeScript declarations and the standalone synthetic TypeScript fixture match the schema.
- Updated the matched-report CLI output to retain both baseline and candidate resource profiles. Previously it validated each profile, then omitted them from the comparison output, hiding resource-condition differences from the reviewer.
- Added synthetic validator cases for malformed-length and negative load averages. Ran only `node --test tests-node/benchmark-statistics.test.mjs`: **6/6 passed**. Both live harness and comparison CLI passed `node --check`. A synthetic baseline/candidate report pair passed through the CLI, and a local assertion confirmed the distinct resource snapshots were preserved in its output. `git diff --check` passed.
- Targeted `tsc --ignoreConfig` checks passed for the declaration file and the TypeScript fixture with the existing temporary Vitest shim; the shim uses `any` for Vitest globals, so this checks fixture/declaration compatibility but does not validate Vitest API typings. No package was installed.
- The report boundary also rejects start/end free-memory readings larger than the report's declared host RAM. A synthetic negative case initially exposed that the test builder shared its resource object between reports; the fixture now clones that object before mutation. The final targeted `node --test tests-node/benchmark-statistics.test.mjs` run passed **6/6**; all three changed JS modules pass `node --check`, and `git diff --check` passes.
- No live benchmark, database, API, service or fixture was run. Host load average is coarse host context, not per-service resource usage or a condition-matching threshold. No performance number was generated; G07 remains **PARTIAL / NOT BENCHMARK-VERIFIED** pending isolated measured runs and accepted baseline/candidate comparison.

## Per-round measured request throughput (2026-12-22)

- Acceptance NFR-05 requires throughput in addition to p50/p95/p99, errors and CPU/RAM. The existing contention report retained per-request latency and outcomes but no throughput measurement. Added `duration_ms` around only each concurrent reservation POST batch and `throughput_rps = measuredRequests / duration_ms`. Fixture setup, idempotent replay, changed-payload conflict and DB state check are excluded from that timed window; they remain separate integrity checks.
- The report validator now requires a positive finite duration and throughput equal to the rounded rate recomputed from the workload's `measuredRequests`; missing or forged rate values are rejected. The comparison CLI emits both reports' measured durations/rates and candidate-minus-baseline throughput per round.
- Added a synthetic report test for missing and forged throughput. It failed before the validator change. `node --test tests-node/benchmark-statistics.test.mjs` then passed **6/6**; `node --check scripts/e2e-inventory-contention.mjs`, `node --check scripts/compare-inventory-benchmark-reports.mjs` and `git diff --check` passed. No harness, DB/API, load or fixture was run.
- Ran the comparison CLI against a synthetic `/tmp` report pair (3 measured requests in 100 ms vs 75 ms); output contained 30 vs 40 requests/second and a +10 requests/second candidate delta. This validates output formatting/math only, not measured Commerce performance.
- This makes future harness output auditable for one bounded batch rate only. It is not whole-service throughput, a production-like resource profile, or measured baseline/candidate evidence. G07 remains **PARTIAL / NOT BENCHMARK-VERIFIED**.

## Request identity uniqueness across rounds (2026-12-22, current session)

- Added a synthetic two-round report case and confirmed RED: the matched-report validator accepted one request ID reused in both rounds because uniqueness was previously checked only inside each round.
- The report validator now rejects duplicate raw request IDs across all rounds within one report (`duplicate_benchmark_request_id`), while preserving the existing per-round count and field checks.
- `node --test tests-node/benchmark-statistics.test.mjs tests-node/benchmark-run-set-cli.test.mjs` — **9/9 passed**. `node --check app/apps/backend/src/lib/benchmark-statistics.mjs` and `node --check scripts/compare-inventory-benchmark-run-sets.mjs` passed. Tests use synthetic reports/temp files only; no harness, DB/API or load ran.
- This closes an evidence-integrity validation gap only. There are still no fresh isolated measured reports or baseline/candidate run sets; G07 remains **PARTIAL / NOT BENCHMARK-VERIFIED**.

## Expected contention error classification (2026-12-22, current session)

- Source review of installed Medusa `@medusajs/inventory` 2.25.0 confirms insufficient stock throws `NOT_ALLOWED` with `Not enough stock available for item <id> at location <id>`; the framework error handler serializes the error type and message. The route itself can also return unrelated 400 responses for invalid/malformed/idempotency requests. The old harness retained only `http_400`, so an unrelated 400 could be counted as expected contention.
- The harness now classifies only a 201 response as `http_201` and a 400 with the exact pinned Medusa `not_allowed`/insufficient-stock shape as `inventory_insufficient`. Other statuses or 400 shapes become `unexpected_http_<status>` and prevent report emission. Only the bounded label and latency are saved; the response message and item/location IDs are not written to benchmark artifacts. The report validator now requires exactly `stockPerRound` successes and `measuredRequests - stockPerRound` classified inventory-insufficient rejections; generic `http_400` is rejected.
- The RED fixture confirmed the old validator lacked the classifier export and accepted the generic-400 synthetic run-set shape. After implementation, `node --test tests-node/benchmark-statistics.test.mjs tests-node/benchmark-run-set-cli.test.mjs` passed **9/9**. `node --check` passed for the statistics helper, contention harness and both comparison CLIs. No harness, DB/API, fixture, server or load was run.
- This is source-backed schema validation, not live response evidence. If Medusa changes its error type/message shape, a future benchmark fails closed until the classifier and contract test are deliberately updated. G07 remains **PARTIAL / NOT BENCHMARK-VERIFIED** pending isolated measured baseline/candidate runs.

## Current G07 validator and cleanup recheck (2026-12-22, current continuation)

- Re-ran only `node --test tests-node/benchmark-statistics.test.mjs tests-node/benchmark-run-set-cli.test.mjs tests-node/inventory-contention-cleanup.test.mjs`: **15/15 passed**. Cases cover three-independent-run set validation, workload/sample/resource integrity, expected contention classification and fixture cleanup failure handling.
- `node --check scripts/e2e-inventory-contention.mjs`, `node --check scripts/compare-inventory-benchmark-run-sets.mjs` and `git diff --check` exited 0. No contention harness, DB/API, service or benchmark fixture ran.
- This reconfirms local evidence-validation code only. No fresh measured isolated reports exist; G07 remains **PARTIAL / NOT BENCHMARK-VERIFIED**.

## Current G07 matched run-set verification (2026-12-22)

- Re-read `scripts/e2e-inventory-contention.mjs`, `app/apps/backend/src/lib/benchmark-statistics.mjs`, and both comparison CLIs. The harness captures per-request `performance.now()` latency, bounded outcome labels, measured batch duration, and resource snapshots; the validator recomputes nearest-rank p50/p95/p99 from raw samples, checks outcome totals and throughput, and the run-set CLI requires at least three distinct matched reports per variant.
- Ran only `node --test tests-node/benchmark-statistics.test.mjs tests-node/benchmark-run-set-cli.test.mjs`: **9/9 passed**, including valid/missing/malformed/duplicate/mismatched synthetic report cases. No live harness, DB/API, service, or load was run.
- This verifies evidence validation and report formatting with synthetic inputs only. G07 remains **PARTIAL / NOT BENCHMARK-VERIFIED** until isolated measured baseline/candidate runs exist and are reviewed.

## Focused cross-gate evidence validator recheck (2026-12-22, current continuation)

- Before running, inspected the five targeted Node test files: benchmark and CLI cases use synthetic report objects and temporary files; audit/SBOM/license-evidence cases use in-memory fixtures or temporary directories. None starts a server, opens a socket, calls a database/API, or invokes the benchmark harness.
- Ran exactly `node --test tests-node/benchmark-statistics.test.mjs tests-node/benchmark-run-set-cli.test.mjs tests-node/verify-commerce-sbom.test.mjs tests-node/validate-npm-audit-report.test.mjs tests-node/verify-optional-platform-license-evidence.test.mjs`: **29/29 passed**. `git diff --check` also passed.
- This reconfirms local evidence validators only. The harness resource profile does not measure Medusa/PostgreSQL/Redis service consumption, and no fresh isolated measured baseline/candidate report exists. G07 remains **PARTIAL / NOT BENCHMARK-VERIFIED**; no benchmark or fixture was run.
