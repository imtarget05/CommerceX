import { processPaymentWorkflow } from '@medusajs/medusa/core-flows'
import type { AuthenticatedMedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { Pool } from 'pg'

const pool = new Pool({ connectionString: process.env.DATABASE_URL })
const eventActions: Record<string, 'authorized' | 'captured'> = {
  'payment.authorized': 'authorized',
  'payment.captured': 'captured',
}

export const POST = async (req: AuthenticatedMedusaRequest, res: MedusaResponse) => {
  const actor = req.auth_context?.actor_id
  if (!actor) return res.status(401).json({ message: 'Authenticated finance actor is required' })
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body)
    ? req.body as { lease_token?: unknown }
    : {}
  if (Object.keys(body).some((key) => key !== 'lease_token')) {
    return res.status(422).json({ message: 'Unknown reconciliation process fields are not allowed' })
  }
  if (typeof body.lease_token !== 'string' || !body.lease_token.trim() || body.lease_token.length > 100) {
    return res.status(422).json({ message: 'lease_token is required' })
  }
  const claimed = await pool.query(
    `SELECT event_type,payload FROM payment_webhook_inbox
      WHERE event_id=$1 AND lease_token=$2 AND lease_expires_at>now() AND processed_at IS NULL`,
    [req.params.id, body.lease_token],
  )
  if (!claimed.rowCount) return res.status(409).json({ message: 'Lease is stale, expired, or event is already processed' })
  const event = claimed.rows[0]
  const action = eventActions[event.event_type]
  if (!action) return res.status(422).json({ message: 'Only payment.authorized and payment.captured events are supported for automatic processing' })
  const data = event.payload?.data
  if (!data || typeof data.session_id !== 'string' || !/^payses_[A-Za-z0-9]+$/.test(data.session_id) ||
      !(typeof data.amount === 'number' && Number.isFinite(data.amount) && data.amount > 0)) {
    return res.status(422).json({ message: 'Payment action requires a valid session_id and positive amount' })
  }
  const session = await pool.query(
    `SELECT ps.amount,ps.currency_code,p.id AS payment_id,p.captured_at
       FROM payment_session ps
       LEFT JOIN payment p ON p.payment_session_id=ps.id
      WHERE ps.id=$1`, [data.session_id],
  )
  if (!session.rowCount) return res.status(422).json({ message: 'Payment session does not exist' })
  const paymentState = session.rows[0]
  const sessionAmount = Number(paymentState.amount)
  if (Math.abs(sessionAmount - data.amount) > 0.000001 ||
      (data.currency_code !== undefined && (typeof data.currency_code !== 'string' || data.currency_code.toLowerCase() !== paymentState.currency_code))) {
    return res.status(409).json({ message: 'Webhook amount or currency does not match the Medusa payment session; manual reconciliation required' })
  }
  if ((action === 'authorized' && paymentState.payment_id) || (action === 'captured' && paymentState.captured_at)) {
    const idempotent = await pool.query(
      `UPDATE payment_webhook_inbox SET processed_at=now(),processing_error=NULL,lease_token=NULL,lease_expires_at=NULL
        WHERE event_id=$1 AND lease_token=$2 AND lease_expires_at>now() AND processed_at IS NULL
        RETURNING event_id,processed_at,delivery_attempts`, [req.params.id, body.lease_token],
    )
    if (!idempotent.rowCount) return res.status(409).json({ message: 'Lease is stale, expired, or event is already processed' })
    return res.status(200).json({ actor, event: idempotent.rows[0], payment_action: action, idempotent: true })
  }
  try {
    await processPaymentWorkflow(req.scope).run({
      input: { action, data: { session_id: data.session_id, amount: data.amount } },
    })
  } catch (error) {
    const reason = error instanceof Error ? error.message.slice(0, 500) : 'Payment workflow failed'
    await pool.query(
      `UPDATE payment_webhook_inbox
          SET processing_error=$3,delivery_attempts=8,lease_token=NULL,lease_expires_at=NULL
        WHERE event_id=$1 AND lease_token=$2 AND processed_at IS NULL`,
      [req.params.id, body.lease_token, `workflow_outcome_uncertain: ${reason}`],
    )
    return res.status(502).json({ message: 'Payment workflow failed with an uncertain provider outcome; event parked for manual reconciliation' })
  }
  const completed = await pool.query(
    `UPDATE payment_webhook_inbox
        SET processed_at=now(),processing_error=NULL,lease_token=NULL,lease_expires_at=NULL
      WHERE event_id=$1 AND lease_token=$2 AND lease_expires_at>now() AND processed_at IS NULL
      RETURNING event_id,processed_at,delivery_attempts`, [req.params.id, body.lease_token],
  )
  if (!completed.rowCount) {
    await pool.query(
      `UPDATE payment_webhook_inbox SET processing_error='workflow_applied_ack_uncertain',
              delivery_attempts=8,lease_token=NULL,lease_expires_at=NULL
        WHERE event_id=$1 AND processed_at IS NULL`, [req.params.id],
    )
    return res.status(409).json({ message: 'Payment workflow ran but acknowledgement lost its lease; event parked for manual reconciliation' })
  }
  return res.status(200).json({ actor, event: completed.rows[0], payment_action: action })
}
