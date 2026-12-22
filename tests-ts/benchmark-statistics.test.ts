import { describe, expect, it } from 'vitest'
import { assertMatchedBenchmarkWorkloads, validateBenchmarkResourceProfile, validateBenchmarkSamples,
  validateBenchmarkWorkload, type BenchmarkResourceProfile, type BenchmarkWorkload }
  from '../app/apps/backend/src/lib/benchmark-statistics.mjs'

describe('benchmark evidence validation', () => {
  const workload: BenchmarkWorkload = {
    scenario: 'synthetic-reservation', fixtureVersion: 'fixture-v1', concurrency: 4,
    durationMs: 1000, warmupRequests: 2, measuredRequests: 5,
    hostProfile: {
      platform: 'darwin', release: 'synthetic-release', architecture: 'arm64', runtime: 'v26.0.0',
      cpuModel: 'synthetic-cpu', logicalCpus: 8, totalMemoryBytes: 16_000_000_000,
    },
  }

  it('validates raw sample count and reports ordered nearest-rank percentiles', () => {
    const samples = [10, 50, 20, 40, 30].map((latencyMs, index) => ({
      requestId: `request-${index}`, latencyMs, outcome: 'success',
    }))
    expect(validateBenchmarkSamples(samples, 5)).toEqual({ samples: 5, p50_ms: 30, p95_ms: 50, p99_ms: 50 })
  })

  it('rejects missing, duplicate, non-finite and negative samples', () => {
    expect(() => validateBenchmarkSamples([], 1)).toThrow('invalid_benchmark_sample_count')
    expect(() => validateBenchmarkSamples([
      { requestId: 'same', latencyMs: 1, outcome: 'ok' }, { requestId: 'same', latencyMs: 2, outcome: 'ok' },
    ], 2)).toThrow('invalid_benchmark_sample')
    expect(() => validateBenchmarkSamples([{ requestId: 'x', latencyMs: Number.NaN, outcome: 'ok' }], 1))
      .toThrow('invalid_benchmark_sample')
    expect(() => validateBenchmarkSamples([{ requestId: 'x', latencyMs: -1, outcome: 'ok' }], 1))
      .toThrow('invalid_benchmark_sample')
  })

  it('requires identical baseline and candidate workload definitions', () => {
    assertMatchedBenchmarkWorkloads(workload, { ...workload })
    expect(() => assertMatchedBenchmarkWorkloads(workload, { ...workload, concurrency: 8 }))
      .toThrow('unmatched_benchmark_workload')
    expect(() => assertMatchedBenchmarkWorkloads(workload, { ...workload, stockPerRound: 11 }))
      .toThrow('unmatched_benchmark_workload')
    expect(() => assertMatchedBenchmarkWorkloads(workload, {
      ...workload, hostProfile: { ...workload.hostProfile, logicalCpus: 10 },
    })).toThrow('unmatched_benchmark_workload')
  })

  it('rejects identical workloads with invalid metadata', () => {
    expect(() => assertMatchedBenchmarkWorkloads({ ...workload, concurrency: 0 }, { ...workload, concurrency: 0 }))
      .toThrow('invalid_benchmark_workload')
    expect(() => assertMatchedBenchmarkWorkloads({ ...workload, measuredRequests: 0 }, { ...workload, measuredRequests: 0 }))
      .toThrow('invalid_benchmark_workload')
    expect(() => assertMatchedBenchmarkWorkloads({ ...workload, fixtureVersion: '  ' }, { ...workload, fixtureVersion: '  ' }))
      .toThrow('invalid_benchmark_workload')
    expect(() => assertMatchedBenchmarkWorkloads({ ...workload, rounds: 0 }, { ...workload, rounds: 0 }))
      .toThrow('invalid_benchmark_workload')
    expect(() => assertMatchedBenchmarkWorkloads({ ...workload, hostProfile: { ...workload.hostProfile, totalMemoryBytes: 0 } },
      { ...workload, hostProfile: { ...workload.hostProfile, totalMemoryBytes: 0 } })).toThrow('invalid_benchmark_workload')
    expect(() => validateBenchmarkWorkload({ ...workload, hostProfile: undefined })).toThrow('invalid_benchmark_workload')
    expect(() => validateBenchmarkWorkload(workload)).not.toThrow()
  })

  it('requires finite, ordered harness resource evidence', () => {
    const profile: BenchmarkResourceProfile = {
      harness_rounds_interval_ms: 100, host_free_memory_start_bytes: 2_000_000_000,
      host_free_memory_end_bytes: 1_900_000_000, host_load_average_start: [0.5, 0.4, 0.3],
      host_load_average_end: [0.6, 0.5, 0.4], process_rss_start_bytes: 100_000_000,
      process_rss_peak_observed_bytes: 110_000_000, process_rss_end_bytes: 105_000_000,
      process_cpu_user_ms: 50, process_cpu_system_ms: 10, scope: 'harness only',
    }
    expect(() => validateBenchmarkResourceProfile(profile)).not.toThrow()
    expect(() => validateBenchmarkResourceProfile({ ...profile, process_rss_peak_observed_bytes: 99_000_000 }))
      .toThrow('invalid_benchmark_resource_profile')
  })
})
