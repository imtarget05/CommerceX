import { MedusaError } from '@medusajs/framework/utils'
import fixture from './recommendation-interactions.json'
import { performance } from 'node:perf_hooks'

export type RankingModel = { popularity: Record<string, number>; cooccurrence: Record<string, Record<string, number>> }

export function hasRecommendationConsent(metadata: Record<string, unknown> | null | undefined): boolean {
  return metadata?.recommendations_consent === true
}

function hasOwnRecordValue(record: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key)
}

export function trainRecommendationModel(baskets: string[][]): RankingModel {
  const popularity = Object.create(null) as Record<string, number>
  const cooccurrence = Object.create(null) as Record<string, Record<string, number>>
  for (const basket of baskets) {
    const items = [...new Set(basket.filter((item) => typeof item === 'string' && item.length > 0))]
    for (const item of items) {
      popularity[item] = (popularity[item] ?? 0) + 1
      cooccurrence[item] ??= Object.create(null) as Record<string, number>
      for (const other of items) {
        if (item !== other) cooccurrence[item][other] = (cooccurrence[item][other] ?? 0) + 1
      }
    }
  }
  return { popularity, cooccurrence }
}

export function rankProducts(model: RankingModel, visibleHandles: string[], historyHandles: string[], limit = 10) {
  if (!Number.isSafeInteger(limit) || limit < 1) throw new MedusaError(MedusaError.Types.INVALID_DATA, 'invalid_recommendation_limit')
  const history = [...new Set(historyHandles)]
  const seen = new Set(history)
  const personalized = Object.create(null) as Record<string, number>
  for (const item of history) {
    const itemCooccurrence = hasOwnRecordValue(model.cooccurrence, item) ? model.cooccurrence[item] : undefined
    for (const [candidate, count] of Object.entries(itemCooccurrence ?? {})) {
      personalized[candidate] = (hasOwnRecordValue(personalized, candidate) ? personalized[candidate] : 0) + count
    }
  }
  let usePersonalized = Object.keys(personalized).length > 0
  const rank = (scoresByHandle: Record<string, number>) => [...new Set(visibleHandles)].filter((handle) => !seen.has(handle)).map((handle) => ({
    handle,
    score: hasOwnRecordValue(scoresByHandle, handle) ? scoresByHandle[handle] : 0,
  })).filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score || a.handle.localeCompare(b.handle)).slice(0, limit)
  let scores = rank(usePersonalized ? personalized : model.popularity)
  if (usePersonalized && scores.length === 0) {
    usePersonalized = false
    scores = rank(model.popularity)
  }
  return { model_version: usePersonalized ? 'item-cooccurrence-v1' : 'synthetic-popularity-v1',
    ranking_mode: usePersonalized ? 'consented_order_history' : 'cold_start_popularity', recommendations: scores }
}


export function percentile(values: number[], p: number): number {
  if (!Array.isArray(values) || values.length === 0 || !Number.isFinite(p) || p < 0 || p > 100 ||
      values.some((value) => !Number.isFinite(value) || value < 0)) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, 'invalid_percentile_samples')
  }
  const copy = [...values].sort((a, b) => a - b)
  const rank = Math.ceil((p / 100) * copy.length) - 1
  return copy[Math.max(0, Math.min(rank, copy.length - 1))]
}

export function summarizeLatencySamples(values: number[]) {
  // Let percentile apply the same input contract before calculating any statistic.
  percentile(values, 50)
  const mean = values.reduce((current, value, index) => current + (value - current) / (index + 1), 0)
  return {
    mean_ms: Number(mean.toFixed(4)),
    p50_ms: Number(percentile(values, 50).toFixed(4)),
    p95_ms: Number(percentile(values, 95).toFixed(4)),
    p99_ms: Number(percentile(values, 99).toFixed(4)),
  }
}

export function ndcgAtK(ranked: string[], relevant: string[], k = 5): number {
  if (!Array.isArray(ranked) || !Array.isArray(relevant) || !Number.isInteger(k) || k < 1 ||
      ranked.some((item) => typeof item !== 'string' || !item.trim()) ||
      relevant.some((item) => typeof item !== 'string' || !item.trim())) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, 'invalid_ndcg_inputs')
  }
  const uniqueRanked = [...new Set(ranked)]
  const relevance = new Set(relevant)
  if (!relevance.size) return 0
  const dcg = uniqueRanked.slice(0, k).reduce((sum, item, index) => sum + (relevance.has(item) ? 1 / Math.log2(index + 2) : 0), 0)
  const ideal = Array.from({ length: Math.min(relevance.size, k) }, (_item, index) => index)
    .reduce((sum, _item, index) => sum + 1 / Math.log2(index + 2), 0)
  return ideal ? dcg / ideal : 0
}

export function evaluateRecommendationModel(visibleHandles: string[] = Object.keys(trainRecommendationModel(fixture.training_baskets).popularity)) {
  const model = trainRecommendationModel(fixture.training_baskets)
  const personalizedLatencies: number[] = []
  const baselineLatencies: number[] = []
  const repeats = 100
  const cases = fixture.evaluation_cases.map((item) => {
    let personalized: string[] = []
    let popularity: string[] = []
    for (let index = 0; index < repeats; index += 1) {
      let start = performance.now()
      personalized = rankProducts(model, visibleHandles, item.history, 5).recommendations.map((row) => row.handle)
      personalizedLatencies.push(performance.now() - start)
      start = performance.now()
      popularity = rankProducts({ ...model, cooccurrence: {} }, visibleHandles, [], 5).recommendations.map((row) => row.handle)
      baselineLatencies.push(performance.now() - start)
    }
    return { history: item.history, relevant: item.relevant,
      personalized_ndcg_at_5: ndcgAtK(personalized, item.relevant),
      popularity_ndcg_at_5: ndcgAtK(popularity, item.relevant) }
  })
  const mean = (key: 'personalized_ndcg_at_5' | 'popularity_ndcg_at_5') =>
    Number((cases.reduce((sum, item) => sum + item[key], 0) / cases.length).toFixed(4))
  const personalizedLatency = summarizeLatencySamples(personalizedLatencies)
  const popularityLatency = summarizeLatencySamples(baselineLatencies)
  return { dataset_version: fixture.version, model_version: 'item-cooccurrence-v1', total_cases: cases.length,
    repetitions_per_case: repeats, latency_scope: 'ranking helper only; excludes database reads and training',
    personalized_mean_ndcg_at_5: mean('personalized_ndcg_at_5'), popularity_mean_ndcg_at_5: mean('popularity_ndcg_at_5'),
    personalized_mean_latency_ms: personalizedLatency.mean_ms,
    popularity_mean_latency_ms: popularityLatency.mean_ms,
    personalized_p50_latency_ms: personalizedLatency.p50_ms,
    personalized_p95_latency_ms: personalizedLatency.p95_ms,
    personalized_p99_latency_ms: personalizedLatency.p99_ms,
    popularity_p50_latency_ms: popularityLatency.p50_ms,
    popularity_p95_latency_ms: popularityLatency.p95_ms,
    popularity_p99_latency_ms: popularityLatency.p99_ms, cases }
}
