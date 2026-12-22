import test from 'node:test'
import assert from 'node:assert/strict'
import {
  assertMatchedBenchmarkWorkloads,
  classifyReservationOutcome,
  countOutcomeLabels,
  validateBenchmarkResourceProfile,
  validateBenchmarkSamples,
  validateBenchmarkWorkload,
  validateMatchedBenchmarkReports,
  validateMatchedBenchmarkReportSets,
} from '../app/apps/backend/src/lib/benchmark-statistics.mjs'

test('classifies expected inventory contention separately from other HTTP 400 responses', () => {
  const insufficient = {
    type: 'not_allowed',
    message: 'Not enough stock available for item iitem_synthetic at location sloc_synthetic',
  }
  assert.equal(classifyReservationOutcome(201, { reservations: [] }), 'http_201')
  assert.equal(classifyReservationOutcome(400, insufficient), 'inventory_insufficient')
  assert.equal(classifyReservationOutcome(400, { type: 'invalid_data', message: 'Invalid request' }), 'unexpected_http_400')
  assert.deepEqual(countOutcomeLabels(['http_201', 'http_201', 'inventory_insufficient']), {
    http_201: 2,
    inventory_insufficient: 1,
  })
  assert.throws(() => countOutcomeLabels(['']), /invalid_benchmark_outcomes/)
})

const workload = {
  scenario: 'inventory-reservation-contention',
  fixtureVersion: 'inventory-contention-v1',
  concurrency: 20,
  warmupRequests: 0,
  measuredRequests: 20,
  rounds: 3,
  stockPerRound: 10,
  hostProfile: {
    platform: 'darwin',
    release: 'synthetic-release',
    architecture: 'arm64',
    runtime: 'v26.0.0',
    cpuModel: 'synthetic-cpu',
    logicalCpus: 8,
    totalMemoryBytes: 16_000_000_000,
  },
}

test('computes ordered nearest-rank percentiles from the supplied samples', () => {
  const samples = [10, 50, 20, 40, 30].map((latencyMs, index) => ({
    requestId: `request-${index}`,
    latencyMs,
    outcome: 'http_201',
  }))
  assert.deepEqual(validateBenchmarkSamples(samples, 5), {
    samples: 5,
    p50_ms: 30,
    p95_ms: 50,
    p99_ms: 50,
  })
})

test('rejects incomplete, duplicate and invalid raw samples', () => {
  assert.throws(() => validateBenchmarkSamples(null, 1), /invalid_benchmark_sample_count/)
  assert.throws(() => validateBenchmarkSamples([], 1), /invalid_benchmark_sample_count/)
  assert.throws(() => validateBenchmarkSamples([null], 1), /invalid_benchmark_sample/)
  assert.throws(() => validateBenchmarkSamples([
    { requestId: 'same', latencyMs: 1, outcome: 'http_201' },
    { requestId: 'same', latencyMs: 2, outcome: 'http_400' },
  ], 2), /invalid_benchmark_sample/)
  assert.throws(() => validateBenchmarkSamples([
    { requestId: 'bad', latencyMs: Number.NaN, outcome: 'http_201' },
  ], 1), /invalid_benchmark_sample/)
  assert.throws(() => validateBenchmarkSamples([
    { requestId: 'bad', latencyMs: -1, outcome: 'http_201' },
  ], 1), /invalid_benchmark_sample/)
  assert.throws(() => validateBenchmarkSamples([
    { requestId: 'valid-id', latencyMs: 1, outcome: '  ' },
  ], 1), /invalid_benchmark_sample/)
})

test('accepts identical valid workloads and rejects mismatched workload parameters', () => {
  assert.doesNotThrow(() => assertMatchedBenchmarkWorkloads(workload, { ...workload }))
  assert.throws(() => assertMatchedBenchmarkWorkloads(workload, { ...workload, concurrency: 21 }), /unmatched_benchmark_workload/)
  assert.throws(() => assertMatchedBenchmarkWorkloads(workload, { ...workload, stockPerRound: 9 }), /unmatched_benchmark_workload/)
  assert.throws(() => assertMatchedBenchmarkWorkloads(workload, {
    ...workload,
    hostProfile: { ...workload.hostProfile, logicalCpus: 10 },
  }), /unmatched_benchmark_workload/)
})

test('rejects identical workloads with invalid metadata', () => {
  assert.throws(() => assertMatchedBenchmarkWorkloads({ ...workload, concurrency: 0 }, { ...workload, concurrency: 0 }), /invalid_benchmark_workload/)
  assert.throws(() => assertMatchedBenchmarkWorkloads({ ...workload, rounds: 0 }, { ...workload, rounds: 0 }), /invalid_benchmark_workload/)
  assert.throws(() => assertMatchedBenchmarkWorkloads({ ...workload, fixtureVersion: '  ' }, { ...workload, fixtureVersion: '  ' }), /invalid_benchmark_workload/)
  assert.throws(() => assertMatchedBenchmarkWorkloads({ ...workload, durationMs: Number.NaN }, { ...workload, durationMs: Number.NaN }), /invalid_benchmark_workload/)
  assert.throws(() => assertMatchedBenchmarkWorkloads({ ...workload, stockPerRound: 0 }, { ...workload, stockPerRound: 0 }), /invalid_benchmark_workload/)
  assert.throws(() => assertMatchedBenchmarkWorkloads({ ...workload,
    hostProfile: { ...workload.hostProfile, totalMemoryBytes: 0 },
  }, { ...workload, hostProfile: { ...workload.hostProfile, totalMemoryBytes: 0 } }), /invalid_benchmark_workload/)
  assert.throws(() => validateBenchmarkWorkload({ ...workload, hostProfile: undefined }), /invalid_benchmark_workload/)
  assert.doesNotThrow(() => validateBenchmarkWorkload(workload))
})

test('rejects missing or inconsistent process resource evidence', () => {
  const profile = {
    harness_rounds_interval_ms: 100,
    host_free_memory_start_bytes: 2_000_000_000,
    host_free_memory_end_bytes: 1_900_000_000,
    host_load_average_start: [0.5, 0.4, 0.3],
    host_load_average_end: [0.6, 0.5, 0.4],
    process_rss_start_bytes: 100_000_000,
    process_rss_peak_observed_bytes: 110_000_000,
    process_rss_end_bytes: 105_000_000,
    process_cpu_user_ms: 50,
    process_cpu_system_ms: 10,
    scope: 'harness only',
  }
  assert.doesNotThrow(() => validateBenchmarkResourceProfile(profile))
  assert.throws(() => validateBenchmarkResourceProfile(undefined), /invalid_benchmark_resource_profile/)
  assert.throws(() => validateBenchmarkResourceProfile({ ...profile, process_rss_peak_observed_bytes: 99_000_000 }),
    /invalid_benchmark_resource_profile/)
  assert.throws(() => validateBenchmarkResourceProfile({ ...profile, process_cpu_user_ms: Number.NaN }),
    /invalid_benchmark_resource_profile/)
  assert.throws(() => validateBenchmarkResourceProfile({ ...profile, host_load_average_end: [0.5, 0.4] }),
    /invalid_benchmark_resource_profile/)
  assert.throws(() => validateBenchmarkResourceProfile({ ...profile, host_load_average_start: [0.5, -1, 0.3] }),
    /invalid_benchmark_resource_profile/)
})

test('accepts matched reports only when percentiles match their raw samples', () => {
  const pairWorkload = { ...workload, measuredRequests: 3, rounds: 1, stockPerRound: 3 }
  const profile = {
    harness_rounds_interval_ms: 100,
    host_free_memory_start_bytes: 2_000_000_000,
    host_free_memory_end_bytes: 1_900_000_000,
    host_load_average_start: [0.5, 0.4, 0.3],
    host_load_average_end: [0.6, 0.5, 0.4],
    process_rss_start_bytes: 100_000_000,
    process_rss_peak_observed_bytes: 110_000_000,
    process_rss_end_bytes: 105_000_000,
    process_cpu_user_ms: 50,
    process_cpu_system_ms: 10,
    scope: 'synthetic harness evidence',
  }
  const makeReport = (prefix) => ({
    run_id: `synthetic-${prefix}`, result: 'PASS', workload: pairWorkload, resource_profile: profile,
    stock_per_round: pairWorkload.stockPerRound, requests_per_round: pairWorkload.measuredRequests,
    no_oversell: true, latency_unit: 'ms', scope: 'local synthetic inventory only',
    rounds: [{ round: 1, duration_ms: 100, throughput_rps: 30,
      reserved: pairWorkload.stockPerRound, replay_status: 200, changed_payload_status: 409,
      outcomes: { http_201: 3 },
      raw_samples: [10, 20, 30].map((latencyMs, i) => ({
      requestId: `${prefix}-${i}`, latencyMs, outcome: 'http_201',
      })), latency_ms: { p50: 20, p95: 30, p99: 30 } }],
  })
  assert.doesNotThrow(() => validateMatchedBenchmarkReports(makeReport('baseline'), makeReport('candidate')))
  assert.throws(() => validateMatchedBenchmarkReports(makeReport('same-run'), makeReport('same-run')),
    /benchmark_reports_must_be_distinct_runs/)
  const missingRunId = makeReport('candidate')
  delete missingRunId.run_id
  assert.throws(() => validateMatchedBenchmarkReports(makeReport('baseline'), missingRunId), /invalid_benchmark_report/)
  const missingThroughput = makeReport('candidate')
  delete missingThroughput.rounds[0].throughput_rps
  assert.throws(() => validateMatchedBenchmarkReports(makeReport('baseline'), missingThroughput),
    /benchmark_report_throughput_mismatch/)
  const forgedThroughput = makeReport('candidate')
  forgedThroughput.rounds[0].throughput_rps = 300
  assert.throws(() => validateMatchedBenchmarkReports(makeReport('baseline'), forgedThroughput),
    /benchmark_report_throughput_mismatch/)
  const contentionWorkload = { ...pairWorkload, stockPerRound: 2 }
  const contentionReport = (prefix) => ({
    ...makeReport(prefix), workload: contentionWorkload, stock_per_round: 2,
    rounds: [{ ...makeReport(prefix).rounds[0], reserved: 2, outcomes: { http_201: 2, inventory_insufficient: 1 },
      raw_samples: [
        { requestId: `${prefix}-0`, latencyMs: 10, outcome: 'http_201' },
        { requestId: `${prefix}-1`, latencyMs: 20, outcome: 'http_201' },
        { requestId: `${prefix}-2`, latencyMs: 30, outcome: 'inventory_insufficient' },
      ] }],
  })
  assert.doesNotThrow(() => validateMatchedBenchmarkReports(contentionReport('baseline'), contentionReport('candidate')))
  const genericBadRequest = contentionReport('generic-400')
  genericBadRequest.rounds[0].raw_samples[2].outcome = 'http_400'
  genericBadRequest.rounds[0].outcomes = { http_201: 2, http_400: 1 }
  assert.throws(() => validateMatchedBenchmarkReports(contentionReport('baseline-valid'), genericBadRequest),
    /benchmark_report_unexpected_outcomes/)
  assert.throws(() => validateMatchedBenchmarkReports(makeReport('baseline'), {
    ...makeReport('candidate'), workload: { ...pairWorkload, concurrency: 21 },
  }), /unmatched_benchmark_workload/)
  assert.throws(() => validateMatchedBenchmarkReports(makeReport('baseline'), {
    ...makeReport('candidate'), rounds: [{ ...makeReport('candidate').rounds[0], latency_ms: { p50: 1, p95: 1, p99: 1 } }],
  }), /benchmark_report_percentile_mismatch/)
  assert.throws(() => validateMatchedBenchmarkReports(makeReport('baseline'), {
    ...makeReport('candidate'), no_oversell: false,
  }), /invalid_benchmark_report/)
  const impossibleMemory = makeReport('candidate')
  impossibleMemory.resource_profile = {
    ...impossibleMemory.resource_profile,
    host_free_memory_end_bytes: pairWorkload.hostProfile.totalMemoryBytes + 1,
  }
  assert.throws(() => validateMatchedBenchmarkReports(makeReport('baseline'), impossibleMemory),
    /invalid_benchmark_resource_profile/)
  assert.throws(() => validateMatchedBenchmarkReports(makeReport('baseline'), {
    ...makeReport('candidate'), rounds: [{ ...makeReport('candidate').rounds[0], reserved: 2 }],
  }), /invalid_benchmark_report_round/)
  assert.throws(() => validateMatchedBenchmarkReports(makeReport('baseline'), {
    ...makeReport('candidate'), rounds: [{ ...makeReport('candidate').rounds[0], outcomes: { http_201: 2, http_400: 1 } }],
  }), /benchmark_report_outcome_mismatch/)
  const unexpectedOutcome = makeReport('candidate')
  unexpectedOutcome.rounds[0].raw_samples[0].outcome = 'http_500'
  unexpectedOutcome.rounds[0].outcomes = { http_500: 1, http_201: 2 }
  assert.throws(() => validateMatchedBenchmarkReports(makeReport('baseline'), unexpectedOutcome),
    /benchmark_report_unexpected_outcomes/)
  assert.throws(() => validateMatchedBenchmarkReports(makeReport('baseline'), {
    ...makeReport('candidate'), rounds: [],
  }), /invalid_benchmark_report_round_count/)
  assert.throws(() => validateMatchedBenchmarkReports(makeReport('baseline'), {
    ...makeReport('candidate'), rounds: [{ ...makeReport('candidate').rounds[0], raw_samples: [] }],
  }), /invalid_benchmark_sample_count/)
  assert.throws(() => validateMatchedBenchmarkReports(makeReport('baseline'), {
    ...makeReport('candidate'), workload: {
      ...pairWorkload, hostProfile: { ...pairWorkload.hostProfile, logicalCpus: 9 },
    },
  }), /unmatched_benchmark_workload/)

  const baselineRuns = ['b1', 'b2', 'b3'].map((id) => makeReport(id))
  const candidateRuns = ['c1', 'c2', 'c3'].map((id) => makeReport(id))
  assert.doesNotThrow(() => validateMatchedBenchmarkReportSets(baselineRuns, candidateRuns))
  assert.throws(() => validateMatchedBenchmarkReportSets(baselineRuns.slice(0, 2), candidateRuns.slice(0, 2)),
    /insufficient_matched_benchmark_runs/)
  assert.throws(() => validateMatchedBenchmarkReportSets(baselineRuns, [candidateRuns[0], candidateRuns[1], baselineRuns[0]]),
    /benchmark_reports_must_be_distinct_runs/)
  assert.throws(() => validateMatchedBenchmarkReportSets(baselineRuns, [candidateRuns[0], candidateRuns[1], {
    ...candidateRuns[2], workload: { ...pairWorkload, concurrency: pairWorkload.concurrency + 1 },
  }]), /unmatched_benchmark_workload/)
})

test('rejects raw request IDs reused across rounds of one report', () => {
  const multiRoundWorkload = { ...workload, measuredRequests: 3, rounds: 2, stockPerRound: 3 }
  const makeRound = (round, requestIds) => ({
    round,
    duration_ms: 100,
    throughput_rps: 30,
    reserved: 3,
    replay_status: 200,
    changed_payload_status: 409,
    outcomes: { http_201: 3 },
    raw_samples: requestIds.map((requestId, index) => ({
      requestId,
      latencyMs: (index + 1) * 10,
      outcome: 'http_201',
    })),
    latency_ms: { p50: 20, p95: 30, p99: 30 },
  })
  const resourceProfile = {
    harness_rounds_interval_ms: 100,
    host_free_memory_start_bytes: 2_000_000_000,
    host_free_memory_end_bytes: 1_900_000_000,
    host_load_average_start: [0.5, 0.4, 0.3],
    host_load_average_end: [0.6, 0.5, 0.4],
    process_rss_start_bytes: 100_000_000,
    process_rss_peak_observed_bytes: 110_000_000,
    process_rss_end_bytes: 105_000_000,
    process_cpu_user_ms: 50,
    process_cpu_system_ms: 10,
    scope: 'synthetic harness evidence',
  }
  const makeReport = (runId, secondRoundIds) => ({
    run_id: runId,
    result: 'PASS',
    workload: multiRoundWorkload,
    resource_profile: resourceProfile,
    stock_per_round: 3,
    requests_per_round: 3,
    no_oversell: true,
    latency_unit: 'ms',
    scope: 'synthetic local test only',
    rounds: [makeRound(1, [`${runId}-1`, `${runId}-2`, `${runId}-3`]), makeRound(2, secondRoundIds)],
  })
  const baseline = makeReport('baseline-multi', ['baseline-multi-4', 'baseline-multi-5', 'baseline-multi-6'])
  const candidate = makeReport('candidate-multi', ['candidate-multi-4', 'candidate-multi-5', 'candidate-multi-6'])
  assert.doesNotThrow(() => validateMatchedBenchmarkReports(baseline, candidate))

  const duplicatedAcrossRounds = makeReport('duplicate-multi', ['duplicate-multi-1', 'duplicate-multi-5', 'duplicate-multi-6'])
  assert.throws(() => validateMatchedBenchmarkReports(duplicatedAcrossRounds, candidate), /duplicate_benchmark_request_id/)
})
