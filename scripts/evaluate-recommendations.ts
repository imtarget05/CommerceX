import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
type RankingModule = { evaluateRecommendationModel?: () => unknown; default?: RankingModule }
const rankingModule = await import('../app/apps/backend/src/lib/recommendation-ranking.ts') as unknown as RankingModule
const evaluateRecommendationModel = rankingModule.default?.evaluateRecommendationModel ?? rankingModule.evaluateRecommendationModel
if (!evaluateRecommendationModel) throw new Error('recommendation evaluator export is missing')

const report = evaluateRecommendationModel()
const output = resolve('artifacts/recommendation-evaluation.json')
mkdirSync(resolve('artifacts'), { recursive: true })
writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`)
process.stdout.write(`${JSON.stringify({ ...report, artifact: output }, null, 2)}\n`)
