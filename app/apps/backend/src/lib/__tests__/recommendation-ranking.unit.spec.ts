import { describe, expect, it } from '@jest/globals'
import { ndcgAtK, percentile, rankProducts, summarizeLatencySamples, trainRecommendationModel } from '../recommendation-ranking'

describe('recommendation NDCG input integrity', () => {
  it('treats duplicate ranked and relevant handles as one item and keeps NDCG at or below one', () => {
    expect(ndcgAtK(['a', 'a'], ['a'], 5)).toBe(1)
    expect(ndcgAtK(['a'], ['a', 'a'], 5)).toBe(1)
    expect(ndcgAtK(['a', 'b'], ['a', 'b'], 2)).toBe(1)
  })

  it('rejects invalid cutoffs and malformed handle lists', () => {
    expect(() => ndcgAtK(['a'], ['a'], 0)).toThrow('invalid_ndcg_inputs')
    expect(() => ndcgAtK(['a'], ['a'], 1.5)).toThrow('invalid_ndcg_inputs')
    expect(() => ndcgAtK(['a'], ['a'], Number.NaN)).toThrow('invalid_ndcg_inputs')
    expect(() => ndcgAtK(['a', null] as unknown as string[], ['a'], 5)).toThrow('invalid_ndcg_inputs')
  })

  it('returns each visible product handle at most once', () => {
    const model = trainRecommendationModel([['popular']])
    expect(rankProducts(model, ['popular', 'popular'], [], 5).recommendations.map((item) => item.handle)).toEqual(['popular'])
  })

  it('rejects recommendation limits that cannot mean a positive maximum result count', () => {
    const model = trainRecommendationModel([['a'], ['b'], ['c']])
    expect(() => rankProducts(model, ['a', 'b', 'c'], [], -1)).toThrow('invalid_recommendation_limit')
    expect(() => rankProducts(model, ['a', 'b', 'c'], [], 1.5)).toThrow('invalid_recommendation_limit')
    expect(() => rankProducts(model, ['a', 'b', 'c'], [], Number.NaN)).toThrow('invalid_recommendation_limit')
    expect(rankProducts(model, ['a', 'b', 'c'], [], 2).recommendations).toHaveLength(2)
  })
})

describe('recommendation latency percentile evidence', () => {
  it('computes nearest-rank percentiles from valid synthetic observations', () => {
    expect(percentile([50, 10, 30, 20, 40], 50)).toBe(30)
    expect(percentile([50, 10, 30, 20, 40], 95)).toBe(50)
    expect(percentile([50, 10, 30, 20, 40], 99)).toBe(50)
  })

  it('rejects empty, non-finite, negative and out-of-range percentile inputs', () => {
    expect(() => percentile([], 95)).toThrow('invalid_percentile_samples')
    expect(() => percentile([1, Number.NaN], 95)).toThrow('invalid_percentile_samples')
    expect(() => percentile([1, Number.POSITIVE_INFINITY], 95)).toThrow('invalid_percentile_samples')
    expect(() => percentile([-1], 95)).toThrow('invalid_percentile_samples')
    expect(() => percentile([1], -1)).toThrow('invalid_percentile_samples')
    expect(() => percentile([1], 101)).toThrow('invalid_percentile_samples')
  })

  it('computes the mean and percentiles from the same observed latency samples', () => {
    expect(summarizeLatencySamples([50, 10, 30, 20, 40])).toEqual({
      mean_ms: 30, p50_ms: 30, p95_ms: 50, p99_ms: 50,
    })
    expect(() => summarizeLatencySamples([])).toThrow('invalid_percentile_samples')
  })

  it('keeps the mean finite when finite high-magnitude samples would overflow a direct sum', () => {
    const summary = summarizeLatencySamples([Number.MAX_VALUE, Number.MAX_VALUE])

    expect(Number.isFinite(summary.mean_ms)).toBe(true)
    expect(summary.mean_ms).toBe(Number.MAX_VALUE)
  })
})

describe('recommendation handle dictionary safety', () => {
  it('keeps prototype-shaped product handles as own data without mutating Object.prototype', () => {
    const probe = '__commercex_recommendation_probe__'
    try {
      const model = trainRecommendationModel([['__proto__', probe]])
      expect(Object.prototype.hasOwnProperty.call(Object.prototype, probe)).toBe(false)
      expect(Object.prototype.hasOwnProperty.call(model.popularity, '__proto__')).toBe(true)
      expect(model.popularity['__proto__']).toBe(1)
      expect(Object.prototype.hasOwnProperty.call(model.cooccurrence, '__proto__')).toBe(true)
      expect(model.cooccurrence['__proto__'][probe]).toBe(1)
    } finally {
      delete (Object.prototype as Record<string, unknown>)[probe]
    }
  })

  it('ranks prototype-shaped visible handles only from own model data', () => {
    const model = trainRecommendationModel([
      ['history', '__proto__'],
      ['history', 'constructor'],
    ])
    const result = rankProducts(model, ['__proto__', 'constructor'], ['history'], 2)
    expect(result.recommendations.map((item) => item.handle)).toEqual(['__proto__', 'constructor'])
  })
})

describe('recommendation fallback for scoped catalogs', () => {
  it('uses popularity when no personalized candidate is visible in the current channel', () => {
    const model = trainRecommendationModel([
      ['purchased', 'channel_hidden_related'],
      ['channel_visible_popular'],
    ])

    const result = rankProducts(model, ['channel_visible_popular'], ['purchased'], 5)

    expect(result).toMatchObject({
      model_version: 'synthetic-popularity-v1',
      ranking_mode: 'cold_start_popularity',
      recommendations: [{ handle: 'channel_visible_popular', score: 1 }],
    })
  })

  it('keeps visible personalized results when unrelated popular products are also visible', () => {
    const model = trainRecommendationModel([
      ['purchased', 'channel_visible_related'],
      ['unrelated_popular'],
      ['unrelated_popular'],
    ])

    const result = rankProducts(model, ['channel_visible_related', 'unrelated_popular'], ['purchased'], 5)

    expect(result).toMatchObject({
      model_version: 'item-cooccurrence-v1',
      ranking_mode: 'consented_order_history',
      recommendations: [{ handle: 'channel_visible_related', score: 1 }],
    })
  })
})
