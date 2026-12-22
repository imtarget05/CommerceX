import { randomUUID } from 'node:crypto'
import { createHash } from 'node:crypto'
import type { AuthenticatedMedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { Pool } from 'pg'
import { capturedSimulatorPayments, remainingCapturedMinorUnits, validIdempotencyKey } from './shared'

const pool = new Pool({ connectionString: process.env.DATABASE_URL })

export const POST = async (req: AuthenticatedMedusaRequest, res: MedusaResponse) => {
  const actor = req.auth_context?.actor_id
  if (!actor) return res.status(401).json({ message: 'Authenticated finance actor is required' })
  const requestKey = req.get('Idempotency-Key')?.trim()
  if (!validIdempotencyKey(requestKey)) return res.status(400).json({ message: 'A valid Idempotency-Key header is required' })
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body)
    ? req.body as { order_id?: unknown; amount_minor?: unknown; reason?: unknown }
    : {}
  if (Object.keys(body).some((key) => !['order_id', 'amount_minor', 'reason'].includes(key))) {
    return res.status(422).json({ message: 'Unknown refund request fields are not allowed' })
  }
  if (typeof body.order_id !== 'string' || !/^order_[A-Za-z0-9_-]{1,120}$/.test(body.order_id)) {
    return res.status(422).json({ message: 'A valid order_id is required' })
  }
  if (!Number.isSafeInteger(body.amount_minor) || Number(body.amount_minor) <= 0) {
    return res.status(422).json({ message: 'amount_minor must be a positive safe integer' })
  }
  if (typeof body.reason !== 'string' || body.reason.trim().length < 3 || body.reason.length > 500) {
    return res.status(422).json({ message: 'reason must contain 3 to 500 characters' })
  }

  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const financeActor = await client.query(
      "SELECT 1 FROM commerce_finance_actor WHERE actor_id=$1 AND role='refund_requester'",
      [actor],
    )
    if (!financeActor.rowCount) {
      await client.query('COMMIT')
      return res.status(403).json({ message: 'Refund requester role is required' })
    }
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`refund-request-key:${actor}:${requestKey}`])
    const requestHash = createHash('sha256').update(JSON.stringify({
      order_id: body.order_id, amount_minor: body.amount_minor, reason: body.reason.trim(),
    })).digest('hex')
    const replay = await client.query(
      `SELECT id,order_id,amount_minor,currency_code,reason,status,revision,requested_by,approved_by,created_at
         FROM commerce_refund_approval WHERE requested_by=$1 AND request_key=$2 FOR UPDATE`, [actor, requestKey],
    )
    if (replay.rowCount) {
      const currentHash = await client.query<{ request_hash: string | null }>(
        'SELECT request_hash FROM commerce_refund_approval WHERE id=$1', [replay.rows[0].id],
      )
      if (currentHash.rows[0]?.request_hash !== requestHash) {
        await client.query('COMMIT')
        return res.status(409).json({ message: 'Idempotency-Key was used with a different refund request' })
      }
      await client.query('COMMIT')
      return res.status(200).json({ approval: replay.rows[0], payment_mode: 'local_simulator_only', replayed: true })
    }
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`refund-request:${body.order_id}`])
    const candidates = await capturedSimulatorPayments(client, body.order_id)
    if (candidates.length !== 1) {
      await client.query('COMMIT')
      return res.status(409).json({ message: candidates.length ? 'Order has ambiguous captured simulator payments' : 'Order has no captured local-simulator payment' })
    }
    const payment = candidates[0]
    const remainingMinor = remainingCapturedMinorUnits(payment)
    if (remainingMinor === undefined || Number(body.amount_minor) > remainingMinor) {
      await client.query('COMMIT')
      return res.status(422).json({ message: 'Requested refund exceeds the remaining captured amount or uses an unsupported currency' })
    }
    const existing = await client.query(
      `SELECT id FROM commerce_refund_approval
        WHERE payment_id=$1 AND status IN ('pending','approved','executing','uncertain') FOR UPDATE`, [payment.payment_id],
    )
    if (existing.rowCount) {
      await client.query('COMMIT')
      return res.status(409).json({ message: 'An active refund approval already exists for this payment' })
    }
    const id = `refund_${randomUUID().replaceAll('-', '')}`
    const inserted = await client.query(
      `INSERT INTO commerce_refund_approval
        (id,order_id,payment_id,amount_minor,currency_code,reason,requested_by,status,request_key,request_hash)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'pending',$8,$9)
       RETURNING id,order_id,amount_minor,currency_code,reason,status,revision,requested_by,created_at`,
      [id, body.order_id, payment.payment_id, body.amount_minor, payment.currency_code, body.reason.trim(), actor,
        requestKey, requestHash],
    )
    await client.query('COMMIT')
    return res.status(201).json({ approval: inserted.rows[0], payment_mode: 'local_simulator_only' })
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined)
    throw error
  } finally {
    client.release()
  }
}

// A lost acknowledgement must be recoverable without creating another approval.
export const GET = async (req: AuthenticatedMedusaRequest, res: MedusaResponse) => {
  res.setHeader('Cache-Control', 'no-store')
  const actor = req.auth_context?.actor_id
  if (!actor) return res.status(401).json({ message: 'Authentication required' })
  const key = req.get('Idempotency-Key')?.trim()
  if (!validIdempotencyKey(key)) return res.status(400).json({ message: 'Missing operation key' })
  const { rows } = await pool.query(
    `SELECT a.id,a.order_id,a.amount_minor,a.currency_code,a.reason,a.status
       FROM commerce_refund_approval a
       JOIN commerce_finance_actor f ON f.actor_id=a.requested_by AND f.role='refund_requester'
      WHERE a.requested_by=$1 AND a.request_key=$2`, [actor, key],
  )
  if (rows.length !== 1) return res.status(404).json({ message: 'Approval not found' })
  return res.json({ approval: rows[0], payment_mode: 'local_simulator_only' })
}
