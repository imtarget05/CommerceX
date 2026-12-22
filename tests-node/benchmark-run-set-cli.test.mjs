import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const cli = resolve('scripts/compare-inventory-benchmark-run-sets.mjs')

function report(runId) {
  const workload = {
    scenario: 'inventory-reservation-contention', fixtureVersion: 'synthetic-v1',
    concurrency: 3, warmupRequests: 0, measuredRequests: 3, rounds: 1, stockPerRound: 2,
    hostProfile: {
      platform: 'synthetic', release: 'synthetic', architecture: 'synthetic', runtime: 'synthetic',
      cpuModel: 'synthetic', logicalCpus: 2, totalMemoryBytes: 1_000_000_000,
    },
  }
  return {
    run_id: runId, result: 'PASS', workload,
    resource_profile: {
      harness_rounds_interval_ms: 100,
      host_free_memory_start_bytes: 500_000_000,
      host_free_memory_end_bytes: 490_000_000,
      host_load_average_start: [0, 0, 0], host_load_average_end: [0, 0, 0],
      process_rss_start_bytes: 1_000_000, process_rss_peak_observed_bytes: 1_100_000,
      process_rss_end_bytes: 1_050_000, process_cpu_user_ms: 1, process_cpu_system_ms: 1,
      scope: 'synthetic test only',
    },
    stock_per_round: 2, requests_per_round: 3, no_oversell: true,
    latency_unit: 'ms', scope: 'synthetic test only',
    rounds: [{
      round: 1, duration_ms: 100, throughput_rps: 30, reserved: 2,
      replay_status: 200, changed_payload_status: 409,
      outcomes: { http_201: 2, inventory_insufficient: 1 },
      raw_samples: [
        { requestId: `${runId}:1`, latencyMs: 10, outcome: 'http_201' },
        { requestId: `${runId}:2`, latencyMs: 20, outcome: 'http_201' },
        { requestId: `${runId}:3`, latencyMs: 30, outcome: 'inventory_insufficient' },
      ],
      latency_ms: { p50: 20, p95: 30, p99: 30 },
    }],
  }
}

test('run-set CLI accepts three independent matched runs per variant and rejects incomplete or mismatched artifacts', async (context) => {
  const directory = await mkdtemp(join(tmpdir(), 'commercex-benchmark-run-set-'))
  context.after(async () => rm(directory, { recursive: true, force: true }))

  const baseline = []
  const candidate = []
  for (let index = 1; index <= 3; index += 1) {
    const baselinePath = join(directory, `baseline-${index}.json`)
    const candidatePath = join(directory, `candidate-${index}.json`)
    await writeFile(baselinePath, JSON.stringify(report(`baseline-${index}`)))
    await writeFile(candidatePath, JSON.stringify(report(`candidate-${index}`)))
    baseline.push(baselinePath)
    candidate.push(candidatePath)
  }

  const invoke = (left = baseline, right = candidate) => spawnSync(process.execPath, [cli, ...left, ...right], { encoding: 'utf8' })
  const valid = invoke()
  assert.equal(valid.status, 0, valid.stderr)
  const validOutput = JSON.parse(valid.stdout)
  assert.equal(validOutput.result, 'VALID_MATCHED_BENCHMARK_RUN_SETS')
  assert.equal(validOutput.independent_runs_per_variant, 3)
  assert.equal(validOutput.baseline_runs.length, 3)
  assert.equal(validOutput.candidate_runs.length, 3)

  const missing = invoke(baseline, [...candidate.slice(0, 2), join(directory, 'missing.json')])
  assert.equal(missing.status, 1)
  assert.doesNotMatch(missing.stdout, /VALID_MATCHED/)

  const malformedPath = join(directory, 'malformed.json')
  await writeFile(malformedPath, '{')
  const malformed = invoke(baseline, [...candidate.slice(0, 2), malformedPath])
  assert.equal(malformed.status, 1)
  assert.doesNotMatch(malformed.stdout, /VALID_MATCHED/)

  const duplicatePath = join(directory, 'duplicate.json')
  await writeFile(duplicatePath, await readFile(baseline[0], 'utf8'))
  const duplicate = invoke(baseline, [...candidate.slice(0, 2), duplicatePath])
  assert.equal(duplicate.status, 1)
  assert.match(duplicate.stderr, /benchmark_reports_must_be_distinct_runs/)

  const mismatchPath = join(directory, 'mismatch.json')
  const mismatchReport = report('candidate-mismatch')
  mismatchReport.workload.concurrency += 1
  await writeFile(mismatchPath, JSON.stringify(mismatchReport))
  const mismatch = invoke(baseline, [...candidate.slice(0, 2), mismatchPath])
  assert.equal(mismatch.status, 1)
  assert.match(mismatch.stderr, /unmatched_benchmark_workload/)
})
