import type { AuthenticatedMedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { Pool } from 'pg'

const pool = new Pool({ connectionString: process.env.DATABASE_URL })
const maxBackoffSeconds = 3600

export const POST = async (req: AuthenticatedMedusaRequest, res: MedusaResponse) => {
  const actor = req.auth_context?.actor_id
  if (!actor) return res.status(401).json({ message: 'Authenticated finance actor is required' })
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body)
    ? req.body as { lease_token?: unknown; outcome?: unknown; error?: unknown }
    : {}
  if (Object.keys(body).some((key) => !['lease_token', 'outcome', 'error'].includes(key))) {
    return res.status(422).json({ message: 'Unknown reconciliation delivery fields are not allowed' })
  }
  if (typeof body.lease_token !== 'string' || !body.lease_token.trim() || body.lease_token.length > 100) {
    return res.status(422).json({ message: 'lease_token is required' })
  }
  if (body.outcome !== 'processed' && body.outcome !== 'retry') {
    return res.status(422).json({ message: 'outcome must be processed or retry' })
  }
  if (body.error !== undefined && (typeof body.error !== 'string' || body.error.length > 500)) {
    return res.status(422).json({ message: 'error must be at most 500 characters' })
  }
  const result = body.outcome === 'processed'
    ? await pool.query(
      `UPDATE payment_webhook_inbox
          SET processed_at=now(),processing_error=NULL,lease_token=NULL,lease_expires_at=NULL
        WHERE event_id=$1 AND lease_token=$2 AND lease_expires_at>now() AND processed_at IS NULL
        RETURNING event_id,processed_at,delivery_attempts`, [req.params.id, body.lease_token],
    )
    : await pool.query(
      `UPDATE payment_webhook_inbox
          SET processing_error=$3,
              next_attempt_at=now()+(LEAST($4, $5 * power(2, GREATEST(delivery_attempts-1,0))) * interval '1 second'),
              lease_token=NULL,lease_expires_at=NULL
        WHERE event_id=$1 AND lease_token=$2 AND lease_expires_at>now() AND processed_at IS NULL
        RETURNING event_id,next_attempt_at,delivery_attempts`,
      [req.params.id, body.lease_token, body.error ?? 'Processor requested retry', maxBackoffSeconds, 5],
    )
  if (!result.rowCount) {
    const exists = await pool.query('SELECT 1 FROM payment_webhook_inbox WHERE event_id=$1', [req.params.id])
    return exists.rowCount ? res.status(409).json({ message: 'Lease is stale, expired, or already completed' }) : res.status(404).json({ message: 'Webhook event not found' })
  }
  return res.status(200).json({ actor, event: result.rows[0] })
}
