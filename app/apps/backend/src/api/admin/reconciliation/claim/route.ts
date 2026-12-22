import { randomUUID } from 'node:crypto'
import type { AuthenticatedMedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { Pool } from 'pg'

const pool = new Pool({ connectionString: process.env.DATABASE_URL })
const leaseSeconds = 60
const maxAttempts = 8

export const POST = async (req: AuthenticatedMedusaRequest, res: MedusaResponse) => {
  const actor = req.auth_context?.actor_id
  if (!actor) return res.status(401).json({ message: 'Authenticated finance actor is required' })
  if (req.body !== undefined && (!req.body || typeof req.body !== 'object' || Array.isArray(req.body))) {
    return res.status(422).json({ message: 'request body must be an object' })
  }
  const body = (req.body as { limit?: unknown; event_id?: unknown } | undefined) ?? {}
  if (Object.keys(body).some((key) => !['limit', 'event_id'].includes(key))) {
    return res.status(422).json({ message: 'Unknown reconciliation claim fields are not allowed' })
  }
  const rawLimit = body.limit === undefined ? 10 : body.limit
  if (typeof rawLimit !== 'number' || !Number.isSafeInteger(rawLimit) || rawLimit < 1 || rawLimit > 50) {
    return res.status(422).json({ message: 'limit must be an integer between 1 and 50' })
  }
  if (body.event_id !== undefined && (typeof body.event_id !== 'string' || !/^[A-Za-z0-9_-]{1,200}$/.test(body.event_id))) {
    return res.status(422).json({ message: 'event_id is invalid' })
  }
  const token = randomUUID()
  const result = await pool.query(
    `WITH candidates AS (
       SELECT event_id FROM payment_webhook_inbox
        WHERE processed_at IS NULL AND delivery_attempts < $1
          AND next_attempt_at <= now()
          AND (lease_expires_at IS NULL OR lease_expires_at <= now())
          AND ($3::text IS NULL OR event_id=$3)
        ORDER BY received_at,event_id
        FOR UPDATE SKIP LOCKED LIMIT $2
     )
     UPDATE payment_webhook_inbox AS inbox
        SET lease_token=$4,lease_expires_at=now()+($5 * interval '1 second'),
            delivery_attempts=delivery_attempts+1,last_attempt_at=now()
       FROM candidates WHERE inbox.event_id=candidates.event_id
       RETURNING inbox.event_id,inbox.event_type,inbox.payload,inbox.delivery_attempts,
                 inbox.lease_token,inbox.lease_expires_at`,
    [maxAttempts, rawLimit, body.event_id ?? null, token, leaseSeconds],
  )
  return res.status(200).json({ actor, events: result.rows })
}
