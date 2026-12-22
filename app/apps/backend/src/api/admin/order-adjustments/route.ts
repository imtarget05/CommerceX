import { createHash } from 'node:crypto'
import { randomUUID } from 'node:crypto'
import { Pool } from 'pg'
import type { AuthenticatedMedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import {
  validAdjustmentAmount,
  validAdjustmentType,
  validIdempotencyKey,
  validLineItemId,
  validReason,
  validRequesterId,
} from './shared'

const pool = new Pool({ connectionString: process.env.DATABASE_URL })

export const POST = async (req: AuthenticatedMedusaRequest, res: MedusaResponse) => {
  const actor = req.auth_context?.actor_id
  if (!actor) return res.status(401).json({ message: 'Authenticated finance actor is required' })
  const requestKey = req.get('Idempotency-Key')?.trim()
  if (!validIdempotencyKey(requestKey)) return res.status(400).json({ message: 'A valid Idempotency-Key header is required' })
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body)
    ? req.body as { order_id?: unknown; adjustment_type?: unknown; adjustment_amount?: unknown; reason?: unknown; requester_id?: unknown; line_item_id?: unknown }
    : {}
  if (Object.keys(body).some((key) => ![
    'order_id', 'adjustment_type', 'adjustment_amount', 'reason', 'requester_id', 'line_item_id',
  ].includes(key))) {
    return res.status(422).json({ message: 'Unknown order adjustment fields are not allowed' })
  }
  if (typeof body.order_id !== 'string' || !/^order_[A-Za-z0-9_-]{1,120}$/.test(body.order_id)) {
    return res.status(422).json({ message: 'A valid order_id is required' })
  }
  if (!validAdjustmentType(body.adjustment_type)) {
    return res.status(422).json({ message: "adjustment_type must be 'price' or 'line_item'" })
  }
  if (!validAdjustmentAmount(body.adjustment_amount)) {
    return res.status(422).json({ message: 'adjustment_amount must be a positive safe integer' })
  }
  if (!validReason(body.reason)) {
    return res.status(422).json({ message: 'reason must contain 3 to 500 characters' })
  }
  if (!validRequesterId(body.requester_id)) {
    return res.status(422).json({ message: 'A valid requester_id is required' })
  }
  if ((body.adjustment_type === 'line_item' && !validLineItemId(body.line_item_id)) ||
      (body.adjustment_type === 'price' && body.line_item_id !== undefined && body.line_item_id !== null)) {
    return res.status(422).json({ message: 'line_item_id is required only for line_item adjustments' })
  }
  if (body.requester_id !== actor) {
    return res.status(403).json({ message: 'requester_id must match the authenticated actor' })
  }
  const reason = body.reason.trim()
  const requestHash = createHash('sha256').update(JSON.stringify({
    order_id: body.order_id, adjustment_type: body.adjustment_type, adjustment_amount: body.adjustment_amount,
    reason, requester_id: body.requester_id, line_item_id: body.line_item_id ?? null,
  })).digest('hex')
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const financeActor = await client.query(
      "SELECT 1 FROM commerce_finance_actor WHERE actor_id=$1 AND role IN ('refund_requester','refund_approver')",
      [actor],
    )
    if (!financeActor.rowCount) {
      await client.query('COMMIT')
      return res.status(403).json({ message: 'Finance actor role is required' })
    }
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`adjust-order:${body.order_id}:${requestKey}`])
    const replay = await client.query<{ request_hash: string | null }>(
      `SELECT id,order_id,adjustment_type,adjustment_amount,currency_code,line_item_id,reason,status,requester_id,request_key,request_hash,response,created_at
         FROM commerce_order_adjustment WHERE order_id=$1 AND request_key=$2 FOR UPDATE`,
      [body.order_id, requestKey],
    )
    if (replay.rowCount) {
      if (replay.rows[0].request_hash !== requestHash) {
        await client.query('COMMIT')
        return res.status(409).json({ message: 'Idempotency-Key was used with a different adjustment request' })
      }
      await client.query('COMMIT')
      return res.status(200).json({ adjustment: replay.rows[0], replayed: true })
    }
    const order = await client.query<{ id: string; currency_code: string }>(
      `SELECT o.id,pc.currency_code FROM "order" o
         JOIN order_payment_collection opc ON opc.order_id=o.id
         JOIN payment_collection pc ON pc.id=opc.payment_collection_id
        WHERE o.id=$1 AND o.deleted_at IS NULL ORDER BY opc.created_at DESC LIMIT 1`, [body.order_id],
    )
    if (!order.rowCount) {
      await client.query('COMMIT')
      return res.status(404).json({ message: 'Order not found' })
    }
    if (body.adjustment_type === 'line_item') {
      const lineItem = await client.query(
        'SELECT 1 FROM order_item WHERE order_id=$1 AND item_id=$2 AND deleted_at IS NULL',
        [body.order_id, body.line_item_id],
      )
      if (!lineItem.rowCount) {
        await client.query('COMMIT')
        return res.status(422).json({ message: 'line_item_id does not belong to this order' })
      }
    }
    const id = `adjust_${randomUUID().replaceAll('-', '')}`
    const inserted = await client.query(
      `INSERT INTO commerce_order_adjustment
        (id,order_id,adjustment_type,adjustment_amount,currency_code,line_item_id,reason,requester_id,status,request_key,request_hash)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'requested',$9,$10)
       RETURNING id,order_id,adjustment_type,adjustment_amount,currency_code,line_item_id,reason,requester_id,status,request_key,created_at`,
      [id, body.order_id, body.adjustment_type, body.adjustment_amount, order.rows[0].currency_code,
        body.line_item_id ?? null, reason, body.requester_id, requestKey, requestHash],
    )
    await client.query('COMMIT')
    return res.status(201).json({ adjustment: inserted.rows[0] })
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined)
    throw error
  } finally {
    client.release()
  }
}
