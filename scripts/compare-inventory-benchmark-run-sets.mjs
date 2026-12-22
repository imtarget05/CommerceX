import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { validateMatchedBenchmarkReportSets } from '../app/apps/backend/src/lib/benchmark-statistics.mjs'

const paths = process.argv.slice(2)
if (paths.length < 6 || paths.length % 2 !== 0) {
  console.error('usage: node scripts/compare-inventory-benchmark-run-sets.mjs <baseline-1.json> <baseline-2.json> <baseline-3.json> <candidate-1.json> <candidate-2.json> <candidate-3.json> [additional matched pairs]')
  process.exitCode = 2
} else {
  try {
    const reports = await Promise.all(paths.map(async (file) => JSON.parse(await readFile(resolve(file), 'utf8'))))
    const half = reports.length / 2
    const baselineReports = reports.slice(0, half)
    const candidateReports = reports.slice(half)
    const matched = validateMatchedBenchmarkReportSets(baselineReports, candidateReports, 3)
    const summarize = (report) => ({
      run_id: report.run_id,
      resource_profile: report.resource_profile,
      rounds: report.rounds.map((round) => ({
        round: round.round,
        latency_ms: round.latency_ms,
        duration_ms: round.duration_ms,
        throughput_rps: round.throughput_rps,
        outcomes: round.outcomes,
      })),
    })
    console.log(JSON.stringify({
      result: 'VALID_MATCHED_BENCHMARK_RUN_SETS',
      scenario: matched.baseline.scenario,
      fixture_version: matched.baseline.fixtureVersion,
      concurrency: matched.baseline.concurrency,
      measured_requests: matched.baseline.measuredRequests,
      independent_runs_per_variant: baselineReports.length,
      baseline_runs: baselineReports.map(summarize),
      candidate_runs: candidateReports.map(summarize),
    }, null, 2))
  } catch (error) {
    console.error(`benchmark run-set comparison rejected: ${error instanceof Error ? error.message : 'invalid_reports'}`)
    process.exitCode = 1
  }
}
