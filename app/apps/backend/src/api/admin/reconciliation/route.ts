import type { AuthenticatedMedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { Pool } from 'pg'

const pool = new Pool({ connectionString: process.env.DATABASE_URL })

export const GET = async (req: AuthenticatedMedusaRequest, res: MedusaResponse) => {
  const state = String(req.query.state ?? 'open')
  if (!['open', 'reviewed', 'all'].includes(state)) return res.status(400).json({ message: 'state must be open, reviewed, or all' })
  const rawLimit = req.query.limit === undefined ? 50 : Number(req.query.limit)
  if (!Number.isSafeInteger(rawLimit) || rawLimit < 1) {
    return res.status(400).json({ message: 'limit must be a positive integer' })
  }
  const limit = Math.min(rawLimit, 100)
  const result = await pool.query(
    `SELECT event_id,event_type,payload,received_at,processed_at,processing_error,
            review_revision,reviewed_at,reviewed_by,review_decision,review_note
       FROM payment_webhook_inbox
      WHERE ($1='all' OR ($1='open' AND reviewed_at IS NULL) OR ($1='reviewed' AND reviewed_at IS NOT NULL))
      ORDER BY received_at DESC,event_id DESC LIMIT $2`, [state, limit],
  )
  return res.status(200).json({ cases: result.rows })
}
