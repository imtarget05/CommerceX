import type { AuthenticatedMedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { Pool } from 'pg'

const pool = new Pool({ connectionString: process.env.DATABASE_URL })
const decisions = new Set(['matched', 'mismatch', 'unresolved'])

export const POST = async (req: AuthenticatedMedusaRequest, res: MedusaResponse) => {
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body)
    ? req.body as { decision?: unknown; expected_revision?: unknown; note?: unknown }
    : {}
  if (Object.keys(body).some((key) => !['decision', 'expected_revision', 'note'].includes(key))) {
    return res.status(422).json({ message: 'Unknown reconciliation review fields are not allowed' })
  }
  if (typeof body.decision !== 'string' || !decisions.has(body.decision)) return res.status(422).json({ message: 'decision must be matched, mismatch, or unresolved' })
  if (!Number.isSafeInteger(body.expected_revision) || Number(body.expected_revision) < 0) return res.status(422).json({ message: 'expected_revision must be a non-negative integer' })
  if (body.note !== undefined && (typeof body.note !== 'string' || body.note.length > 500)) return res.status(422).json({ message: 'note must be at most 500 characters' })
  const actor = req.auth_context?.actor_id
  if (!actor) return res.status(401).json({ message: 'Authenticated finance actor is required' })
  const result = await pool.query(
    `UPDATE payment_webhook_inbox
        SET review_revision=review_revision+1,reviewed_at=now(),reviewed_by=$4,review_decision=$3,review_note=$5
      WHERE event_id=$1 AND review_revision=$2
      RETURNING event_id,review_revision,reviewed_at,reviewed_by,review_decision,review_note`,
    [req.params.id, body.expected_revision, body.decision, actor, body.note ?? null],
  )
  if (!result.rowCount) {
    const exists = await pool.query('SELECT 1 FROM payment_webhook_inbox WHERE event_id=$1', [req.params.id])
    return exists.rowCount ? res.status(409).json({ message: 'Review revision is stale' }) : res.status(404).json({ message: 'Reconciliation case not found' })
  }
  return res.status(200).json({ case: result.rows[0] })
}
