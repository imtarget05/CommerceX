import type { AuthenticatedMedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { Pool } from 'pg'

const pool = new Pool({ connectionString: process.env.DATABASE_URL })

export const POST = async (req: AuthenticatedMedusaRequest, res: MedusaResponse) => {
  const actor = req.auth_context?.actor_id
  if (!actor) return res.status(401).json({ message: 'Authenticated finance actor is required' })
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body)
    ? req.body as { expected_revision?: unknown }
    : {}
  if (Object.keys(body).some((key) => key !== 'expected_revision')) {
    return res.status(422).json({ message: 'Unknown refund approval fields are not allowed' })
  }
  if (!Number.isSafeInteger(body.expected_revision) || Number(body.expected_revision) < 0) {
    return res.status(422).json({ message: 'expected_revision must be a non-negative integer' })
  }
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const financeActor = await client.query(
      "SELECT 1 FROM commerce_finance_actor WHERE actor_id=$1 AND role='refund_approver'",
      [actor],
    )
    if (!financeActor.rowCount) {
      await client.query('COMMIT')
      return res.status(403).json({ message: 'Refund approver role is required' })
    }
    const approval = await client.query<{ requested_by: string }>(
      'SELECT requested_by FROM commerce_refund_approval WHERE id=$1 FOR UPDATE', [req.params.id],
    )
    if (!approval.rowCount) {
      await client.query('COMMIT')
      return res.status(404).json({ message: 'Refund approval not found' })
    }
    if (approval.rows[0].requested_by === actor) {
      await client.query('COMMIT')
      return res.status(403).json({ message: 'Refund requester and approver must be distinct authenticated actors' })
    }
    const updated = await client.query(
      `UPDATE commerce_refund_approval
          SET status='approved',approved_by=$3,approved_at=now(),revision=revision+1,updated_at=now()
        WHERE id=$1 AND status='pending' AND revision=$2
      RETURNING id,order_id,amount_minor,currency_code,reason,status,revision,requested_by,approved_by,approved_at`,
      [req.params.id, body.expected_revision, actor],
    )
    await client.query('COMMIT')
    if (!updated.rowCount) return res.status(409).json({ message: 'Refund approval is no longer pending or its revision is stale' })
    return res.status(200).json({ approval: updated.rows[0] })
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined)
    throw error
  } finally {
    client.release()
  }
}
