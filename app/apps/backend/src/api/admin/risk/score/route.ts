import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { scoreFraudRisk } from "../../../../lib/fraud-risk"

export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const body = req.body as Record<string, unknown>
  if (!body || Object.keys(body).sort().join(",") !== "account_age_days,amount_minor,attempts_24h,currency_code") {
    return res.status(422).json({ message: "exactly amount_minor, currency_code, account_age_days and attempts_24h are required" })
  }
  try {
    return res.status(200).json(scoreFraudRisk(body as Parameters<typeof scoreFraudRisk>[0]))
  } catch {
    return res.status(422).json({ message: "invalid_fraud_features" })
  }
}
