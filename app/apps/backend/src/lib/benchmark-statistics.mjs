export function validateBenchmarkSamples(samples, expectedCount) {
  if (!Array.isArray(samples) || !Number.isInteger(expectedCount) || expectedCount < 1 || samples.length !== expectedCount) {
    throw new Error('invalid_benchmark_sample_count')
  }
  const ids = new Set()
  for (const sample of samples) {
    if (!sample || typeof sample.requestId !== 'string' || !sample.requestId.trim() || ids.has(sample.requestId) ||
        !Number.isFinite(sample.latencyMs) || sample.latencyMs < 0 || typeof sample.outcome !== 'string' || !sample.outcome.trim()) {
      throw new Error('invalid_benchmark_sample')
    }
    ids.add(sample.requestId)
  }
  const sorted = samples.map((sample) => sample.latencyMs).sort((a, b) => a - b)
  const nearestRank = (p) => sorted[Math.ceil(p * sorted.length) - 1]
  const result = {
    samples: sorted.length,
    p50_ms: nearestRank(0.5),
    p95_ms: nearestRank(0.95),
    p99_ms: nearestRank(0.99),
  }
  if (!(result.p50_ms <= result.p95_ms && result.p95_ms <= result.p99_ms)) {
    throw new Error('invalid_benchmark_percentile_order')
  }
  return result
}

export function classifyReservationOutcome(status, body) {
  if (status === 201) return 'http_201'
  if (status === 400 && body?.type === 'not_allowed' &&
      typeof body.message === 'string' &&
      /^Not enough stock available for item \S+ at location \S+$/.test(body.message)) {
    return 'inventory_insufficient'
  }
  return `unexpected_http_${Number.isInteger(status) ? status : 'invalid'}`
}

export function countOutcomeLabels(outcomes) {
  if (!Array.isArray(outcomes) || outcomes.some((outcome) => typeof outcome !== 'string' || !outcome.trim())) {
    throw new Error('invalid_benchmark_outcomes')
  }
  return outcomes.reduce((counts, outcome) => {
    counts[outcome] = (counts[outcome] ?? 0) + 1
    return counts
  }, {})
}

export function validateBenchmarkWorkload(workload) {
  if (
    !workload || typeof workload.scenario !== 'string' || !workload.scenario.trim() ||
    typeof workload.fixtureVersion !== 'string' || !workload.fixtureVersion.trim() ||
    !Number.isInteger(workload.concurrency) || workload.concurrency < 1 ||
    !workload.hostProfile || typeof workload.hostProfile !== 'object' ||
    typeof workload.hostProfile.platform !== 'string' || !workload.hostProfile.platform.trim() ||
    typeof workload.hostProfile.release !== 'string' || !workload.hostProfile.release.trim() ||
    typeof workload.hostProfile.architecture !== 'string' || !workload.hostProfile.architecture.trim() ||
    typeof workload.hostProfile.runtime !== 'string' || !workload.hostProfile.runtime.trim() ||
    typeof workload.hostProfile.cpuModel !== 'string' || !workload.hostProfile.cpuModel.trim() ||
    !Number.isInteger(workload.hostProfile.logicalCpus) || workload.hostProfile.logicalCpus < 1 ||
    !Number.isSafeInteger(workload.hostProfile.totalMemoryBytes) || workload.hostProfile.totalMemoryBytes < 1 ||
    (workload.durationMs !== undefined && (!Number.isInteger(workload.durationMs) || workload.durationMs < 1)) ||
    !Number.isInteger(workload.warmupRequests) || workload.warmupRequests < 0 ||
    !Number.isInteger(workload.measuredRequests) || workload.measuredRequests < 1 ||
    (workload.rounds !== undefined && (!Number.isInteger(workload.rounds) || workload.rounds < 1)) ||
    (workload.stockPerRound !== undefined && (!Number.isInteger(workload.stockPerRound) || workload.stockPerRound < 1))
  ) {
    throw new Error('invalid_benchmark_workload')
  }
}

export function validateBenchmarkResourceProfile(profile) {
  if (
    !profile || typeof profile !== 'object' ||
    !Number.isFinite(profile.harness_rounds_interval_ms) || profile.harness_rounds_interval_ms <= 0 ||
    !Number.isFinite(profile.host_free_memory_start_bytes) || profile.host_free_memory_start_bytes < 0 ||
    !Number.isFinite(profile.host_free_memory_end_bytes) || profile.host_free_memory_end_bytes < 0 ||
    !isValidLoadAverage(profile.host_load_average_start) || !isValidLoadAverage(profile.host_load_average_end) ||
    !Number.isSafeInteger(profile.process_rss_start_bytes) || profile.process_rss_start_bytes < 1 ||
    !Number.isSafeInteger(profile.process_rss_peak_observed_bytes) || profile.process_rss_peak_observed_bytes < profile.process_rss_start_bytes ||
    !Number.isSafeInteger(profile.process_rss_end_bytes) || profile.process_rss_end_bytes < 1 ||
    profile.process_rss_peak_observed_bytes < profile.process_rss_end_bytes ||
    !Number.isFinite(profile.process_cpu_user_ms) || profile.process_cpu_user_ms < 0 ||
    !Number.isFinite(profile.process_cpu_system_ms) || profile.process_cpu_system_ms < 0 ||
    typeof profile.scope !== 'string' || !profile.scope.trim()
  ) {
    throw new Error('invalid_benchmark_resource_profile')
  }
}

function isValidLoadAverage(value) {
  return Array.isArray(value) && value.length === 3 && value.every((item) => Number.isFinite(item) && item >= 0)
}

export function assertMatchedBenchmarkWorkloads(baseline, candidate) {
  validateBenchmarkWorkload(baseline)
  validateBenchmarkWorkload(candidate)
  const keys = ['scenario', 'fixtureVersion', 'concurrency', 'durationMs', 'warmupRequests', 'measuredRequests', 'rounds', 'stockPerRound']
  if (keys.some((key) => baseline[key] !== candidate[key]) ||
      JSON.stringify(baseline.hostProfile) !== JSON.stringify(candidate.hostProfile)) {
    throw new Error('unmatched_benchmark_workload')
  }
}

function validateBenchmarkReport(report) {
  if (!report || typeof report.run_id !== 'string' || !report.run_id.trim() ||
      report.result !== 'PASS' || !Array.isArray(report.rounds) ||
      report.no_oversell !== true || report.stock_per_round !== report.workload?.stockPerRound ||
      report.requests_per_round !== report.workload?.measuredRequests || report.latency_unit !== 'ms' ||
      typeof report.scope !== 'string' || !report.scope.trim()) {
    throw new Error('invalid_benchmark_report')
  }
  validateBenchmarkWorkload(report.workload)
  validateBenchmarkResourceProfile(report.resource_profile)
  if (report.resource_profile.host_free_memory_start_bytes > report.workload.hostProfile.totalMemoryBytes ||
      report.resource_profile.host_free_memory_end_bytes > report.workload.hostProfile.totalMemoryBytes) {
    throw new Error('invalid_benchmark_resource_profile')
  }
  if (report.rounds.length !== report.workload.rounds) {
    throw new Error('invalid_benchmark_report_round_count')
  }
  const requestIds = new Set()
  for (const [index, round] of report.rounds.entries()) {
    if (!round || round.round !== index + 1 || round.reserved !== report.workload.stockPerRound ||
        round.replay_status !== 200 || round.changed_payload_status !== 409 ||
        !round.latency_ms || typeof round.latency_ms !== 'object') {
      throw new Error('invalid_benchmark_report_round')
    }
    const expectedThroughputRps = Number((report.workload.measuredRequests / (round.duration_ms / 1000)).toFixed(3))
    if (!Number.isFinite(round.duration_ms) || round.duration_ms <= 0 ||
        !Number.isFinite(round.throughput_rps) || round.throughput_rps <= 0 ||
        !Number.isFinite(expectedThroughputRps) || round.throughput_rps !== expectedThroughputRps) {
      throw new Error('benchmark_report_throughput_mismatch')
    }
    const measured = validateBenchmarkSamples(round.raw_samples, report.workload.measuredRequests)
    for (const sample of round.raw_samples) {
      if (requestIds.has(sample.requestId)) throw new Error('duplicate_benchmark_request_id')
      requestIds.add(sample.requestId)
    }
    const observedOutcomes = round.raw_samples.reduce((counts, sample) => {
      counts[sample.outcome] = (counts[sample.outcome] ?? 0) + 1
      return counts
    }, {})
    if (!round.outcomes || typeof round.outcomes !== 'object' || Array.isArray(round.outcomes) ||
        Object.keys(observedOutcomes).length !== Object.keys(round.outcomes).length ||
        Object.entries(observedOutcomes).some(([outcome, count]) => round.outcomes[outcome] !== count)) {
      throw new Error('benchmark_report_outcome_mismatch')
    }
    const unexpectedOutcomes = Object.keys(observedOutcomes).filter((outcome) =>
      !['http_201', 'inventory_insufficient'].includes(outcome))
    if (unexpectedOutcomes.length || observedOutcomes.http_201 !== report.workload.stockPerRound ||
        (observedOutcomes.inventory_insufficient ?? 0) !== report.workload.measuredRequests - report.workload.stockPerRound) {
      throw new Error('benchmark_report_unexpected_outcomes')
    }
    for (const key of ['p50', 'p95', 'p99']) {
      const expected = Number(measured[`${key}_ms`].toFixed(3))
      if (round.latency_ms[key] !== expected) {
        throw new Error('benchmark_report_percentile_mismatch')
      }
    }
  }
}

export function validateMatchedBenchmarkReports(baseline, candidate) {
  validateBenchmarkReport(baseline)
  validateBenchmarkReport(candidate)
  if (baseline.run_id === candidate.run_id) throw new Error('benchmark_reports_must_be_distinct_runs')
  assertMatchedBenchmarkWorkloads(baseline.workload, candidate.workload)
  return { baseline: baseline.workload, candidate: candidate.workload }
}

export function validateMatchedBenchmarkReportSets(baselineReports, candidateReports, minimumRuns = 3) {
  if (!Array.isArray(baselineReports) || !Array.isArray(candidateReports) ||
      !Number.isInteger(minimumRuns) || minimumRuns < 1 ||
      baselineReports.length < minimumRuns || candidateReports.length < minimumRuns ||
      baselineReports.length !== candidateReports.length) {
    throw new Error('insufficient_matched_benchmark_runs')
  }
  const allReports = [...baselineReports, ...candidateReports]
  for (const report of allReports) validateBenchmarkReport(report)
  const runIds = allReports.map((report) => report.run_id)
  if (new Set(runIds).size !== runIds.length) throw new Error('benchmark_reports_must_be_distinct_runs')
  const reference = baselineReports[0].workload
  for (const report of allReports.slice(1)) assertMatchedBenchmarkWorkloads(reference, report.workload)
  return {
    baseline: reference,
    candidate: candidateReports[0].workload,
    baselineRunIds: baselineReports.map((report) => report.run_id),
    candidateRunIds: candidateReports.map((report) => report.run_id),
  }
}
