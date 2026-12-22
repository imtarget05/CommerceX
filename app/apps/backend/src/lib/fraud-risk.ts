import { MedusaError } from '@medusajs/framework/utils'
import fraudModel from './fraud-risk-model.json'

export type FraudFeatures = { amount_minor: number; currency_code: string; account_age_days: number; attempts_24h: number }

/** Synthetic-label logistic screening model; downstream policy requires human review. */
export function scoreFraudRisk(features: FraudFeatures) {
  if (!Number.isSafeInteger(features.amount_minor) || features.amount_minor < 0 || features.amount_minor > 10 ** 12 ||
      !["USD", "EUR", "VND"].includes(features.currency_code) ||
      !Number.isInteger(features.account_age_days) || features.account_age_days < 0 || features.account_age_days > 36500 ||
      !Number.isInteger(features.attempts_24h) || features.attempts_24h < 0 || features.attempts_24h > 10000) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "invalid_fraud_features")
  }
  const values: Record<string, number> = {
    amount_minor: features.amount_minor, account_age_days: features.account_age_days,
    attempts_24h: features.attempts_24h, high_amount: Number(features.amount_minor >= 200_000),
    new_account: Number(features.account_age_days < 14), repeat_attempts: Number(features.attempts_24h >= 4),
    amount_attempt_interaction: Number(features.amount_minor >= 500_000 && features.attempts_24h >= 3),
  }
  const contributions = fraudModel.features.map((name, index) =>
    (values[name] - fraudModel.mean[index]) / fraudModel.scale[index] * fraudModel.weights[index])
  const logit = fraudModel.bias + contributions.reduce((sum, value) => sum + value, 0)
  const probability = 1 / (1 + Math.exp(-logit))
  const risk_score = Math.round(probability * 100)
  const reason_codes = fraudModel.features.flatMap((name, index) => contributions[index] >= 0.35 ? [name] : [])
  const review = probability >= fraudModel.threshold
  return { risk_score, risk_probability: Number(probability.toFixed(6)), risk_band: probability >= 0.6 ? "high" : review ? "review" : "low",
    reason_codes, decision: review ? "manual_review" : "allow", automated_block: false,
    decision_threshold: fraudModel.threshold, model_version: fraudModel.model_version,
    feature_version: fraudModel.feature_version, training_labels_available: true,
    label_source: "synthetic", evaluation: fraudModel.training }
}
