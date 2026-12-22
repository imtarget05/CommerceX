import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { validateMatchedBenchmarkReports } from '../app/apps/backend/src/lib/benchmark-statistics.mjs'

const [baselinePath, candidatePath] = process.argv.slice(2)
if (!baselinePath || !candidatePath || process.argv.length !== 4) {
  console.error('usage: node scripts/compare-inventory-benchmark-reports.mjs <baseline.json> <candidate.json>')
  process.exitCode = 2
} else {
  try {
    const [baselineText, candidateText] = await Promise.all([
      readFile(resolve(baselinePath), 'utf8'),
      readFile(resolve(candidatePath), 'utf8'),
    ])
    const baseline = JSON.parse(baselineText)
    const candidate = JSON.parse(candidateText)
    const matched = validateMatchedBenchmarkReports(baseline, candidate)
    console.log(JSON.stringify({
      result: 'VALID_MATCHED_BENCHMARK_REPORTS',
      baseline_run_id: baseline.run_id,
      candidate_run_id: candidate.run_id,
      scenario: matched.baseline.scenario,
      fixture_version: matched.baseline.fixtureVersion,
      concurrency: matched.baseline.concurrency,
      measured_requests: matched.baseline.measuredRequests,
      rounds: matched.baseline.rounds,
      baseline_resource_profile: baseline.resource_profile,
      candidate_resource_profile: candidate.resource_profile,
      baseline_percentiles_ms: baseline.rounds.map((round) => round.latency_ms),
      candidate_percentiles_ms: candidate.rounds.map((round) => round.latency_ms),
      baseline_throughput: baseline.rounds.map((round) => ({
        round: round.round,
        measured_duration_ms: round.duration_ms,
        requests_per_second: round.throughput_rps,
      })),
      candidate_throughput: candidate.rounds.map((round) => ({
        round: round.round,
        measured_duration_ms: round.duration_ms,
        requests_per_second: round.throughput_rps,
      })),
      candidate_minus_baseline_ms: baseline.rounds.map((round, index) => ({
        round: index + 1,
        p50: Number((candidate.rounds[index].latency_ms.p50 - round.latency_ms.p50).toFixed(3)),
        p95: Number((candidate.rounds[index].latency_ms.p95 - round.latency_ms.p95).toFixed(3)),
        p99: Number((candidate.rounds[index].latency_ms.p99 - round.latency_ms.p99).toFixed(3)),
      })),
      candidate_minus_baseline_throughput_rps: baseline.rounds.map((round, index) => ({
        round: round.round,
        rps: Number((candidate.rounds[index].throughput_rps - round.throughput_rps).toFixed(3)),
      })),
    }, null, 2))
  } catch (error) {
    console.error(`benchmark comparison rejected: ${error instanceof Error ? error.message : 'invalid_report'}`)
    process.exitCode = 1
  }
}
