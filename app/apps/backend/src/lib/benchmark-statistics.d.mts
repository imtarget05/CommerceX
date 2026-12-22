export type BenchmarkHostProfile = {
  platform: string
  release: string
  architecture: string
  runtime: string
  cpuModel: string
  logicalCpus: number
  totalMemoryBytes: number
}

export type BenchmarkWorkload = {
  scenario: string
  fixtureVersion: string
  concurrency: number
  durationMs?: number
  warmupRequests: number
  measuredRequests: number
  rounds?: number
  stockPerRound?: number
  hostProfile: BenchmarkHostProfile
}

export type BenchmarkSample = {
  requestId: string
  latencyMs: number
  outcome: string
}

export type BenchmarkPercentiles = {
  samples: number
  p50_ms: number
  p95_ms: number
  p99_ms: number
}

export type BenchmarkResourceProfile = {
  harness_rounds_interval_ms: number
  host_free_memory_start_bytes: number
  host_free_memory_end_bytes: number
  host_load_average_start: [number, number, number]
  host_load_average_end: [number, number, number]
  process_rss_start_bytes: number
  process_rss_peak_observed_bytes: number
  process_rss_end_bytes: number
  process_cpu_user_ms: number
  process_cpu_system_ms: number
  scope: string
}

export function validateBenchmarkSamples(samples: BenchmarkSample[], expectedCount: number): BenchmarkPercentiles
export function validateBenchmarkWorkload(workload: unknown): asserts workload is BenchmarkWorkload
export function validateBenchmarkResourceProfile(profile: unknown): asserts profile is BenchmarkResourceProfile
export function assertMatchedBenchmarkWorkloads(baseline: BenchmarkWorkload, candidate: BenchmarkWorkload): void
export function validateMatchedBenchmarkReports(baseline: unknown, candidate: unknown): {
  baseline: BenchmarkWorkload
  candidate: BenchmarkWorkload
}
