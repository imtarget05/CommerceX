import { describe, expect, it } from 'vitest'
import { evaluateRecommendationModel, hasRecommendationConsent, percentile, rankProducts, trainRecommendationModel } from '../app/apps/backend/src/lib/recommendation-ranking.js'
import fixture from '../app/apps/backend/src/lib/recommendation-interactions.json'

describe('consented recommendation ranking', () => {
  const model = trainRecommendationModel(fixture.training_baskets)

  it('beats popularity baseline on held-out synthetic NDCG@5 cases and reports latency', () => {
    const report = evaluateRecommendationModel()
    expect(report.total_cases).toBe(7)
    expect(report.repetitions_per_case).toBe(100)
    expect(report.personalized_mean_ndcg_at_5).toBeGreaterThan(report.popularity_mean_ndcg_at_5)
    expect(report.personalized_mean_latency_ms).toBeGreaterThanOrEqual(0)
    expect(report.popularity_mean_latency_ms).toBeGreaterThanOrEqual(0)
    for (const field of [
      'personalized_p50_latency_ms', 'personalized_p95_latency_ms', 'personalized_p99_latency_ms',
      'popularity_p50_latency_ms', 'popularity_p95_latency_ms', 'popularity_p99_latency_ms',
    ]) {
      expect(typeof report[field as keyof typeof report]).toBe('number')
    }
  })

  it('uses a popularity fallback for cold start and returns only visible unseen products', () => {
    const ranking = rankProducts(model, ['t-shirt', 'sweatshirt'], [], 10)
    expect(ranking.ranking_mode).toBe('cold_start_popularity')
    expect(ranking.recommendations.map((item) => item.handle)).toEqual(['t-shirt', 'sweatshirt'])
    const scoped = rankProducts(model, ['shorts', 'sweatpants'], ['sweatpants'], 10)
    expect(scoped.ranking_mode).toBe('consented_order_history')
    expect(scoped.recommendations.map((item) => item.handle)).toEqual(['shorts'])
  })

  it('requires explicit true consent and denies missing or revoked consent', () => {
    expect(hasRecommendationConsent({ recommendations_consent: true })).toBe(true)
    expect(hasRecommendationConsent({ recommendations_consent: false })).toBe(false)
    expect(hasRecommendationConsent(null)).toBe(false)
  })

  it('rejects malformed latency observations instead of returning a percentile', () => {
    expect(percentile([50, 10, 30, 20, 40], 95)).toBe(50)
    expect(() => percentile([], 95)).toThrow('invalid_percentile_samples')
    expect(() => percentile([1, Number.NaN], 95)).toThrow('invalid_percentile_samples')
    expect(() => percentile([-1], 95)).toThrow('invalid_percentile_samples')
  })
})
