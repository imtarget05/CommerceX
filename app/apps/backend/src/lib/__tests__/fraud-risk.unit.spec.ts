import { describe, expect, it } from '@jest/globals'
import { scoreFraudRisk } from '../fraud-risk'

describe("scoreFraudRisk", () => {
  it("returns transparent low and manual-review bands", () => {
    expect(scoreFraudRisk({ amount_minor: 1000, currency_code: "USD", account_age_days: 90, attempts_24h: 0 })).toMatchObject({ risk_band: "low", decision: "allow", automated_block: false })
    const high = scoreFraudRisk({ amount_minor: 800_000, currency_code: "USD", account_age_days: 1, attempts_24h: 12 })
    expect(high).toMatchObject({ risk_band: "high", decision: "manual_review", automated_block: false,
      model_version: "logistic-baseline_logistic-v1", label_source: "synthetic" })
    expect(high.risk_score).toBeGreaterThanOrEqual(60)
  })

  it("rejects unsafe feature values", () => {
    expect(() => scoreFraudRisk({ amount_minor: -1, currency_code: "USD", account_age_days: 3, attempts_24h: 0 })).toThrow("invalid_fraud_features")
    expect(() => scoreFraudRisk({ amount_minor: 10, currency_code: "BAD", account_age_days: 3, attempts_24h: 0 })).toThrow("invalid_fraud_features")
  })
})
