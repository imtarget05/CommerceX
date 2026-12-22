import { cancelOrderWorkflow, refundPaymentWorkflow } from '@medusajs/core-flows'
import { createHash } from 'node:crypto'
import { Pool } from 'pg'
import type { PoolClient } from 'pg'
import type { AuthenticatedMedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { ContainerRegistrationKeys } from '@medusajs/framework/utils'

const pool = new Pool({ connectionString: process.env.DATABASE_URL })
const SIMULATOR_PROVIDER_ID = 'pp_payment-simulator_payment-simulator'
const AMOUNT_EPSILON = 0.000001

type CapturedPayment = {
  payment_id: string
  payment_provider_id: string
  session_provider_id: string
  captured_amount: string
  refunded_amount: string
  simulator_status: string | null
  simulator_amount: string | null
  simulator_refunded_amount: string | null
}

async function capturedPayments(client: PoolClient, orderId: string): Promise<CapturedPayment[]> {
  const result = await client.query<CapturedPayment>(
    `SELECT p.id AS payment_id,p.provider_id AS payment_provider_id,ps.provider_id AS session_provider_id,
            COALESCE(c.amount,0)::text AS captured_amount,COALESCE(r.amount,0)::text AS refunded_amount,
            s.status AS simulator_status,s.amount::text AS simulator_amount,
            s.refunded_amount::text AS simulator_refunded_amount
       FROM "order" o
       JOIN order_payment_collection opc ON opc.order_id=o.id
       JOIN payment p ON p.payment_collection_id=opc.payment_collection_id AND p.deleted_at IS NULL
       JOIN payment_session ps ON ps.id=p.payment_session_id AND ps.deleted_at IS NULL
       LEFT JOIN LATERAL (
         SELECT sum(amount) AS amount FROM capture WHERE payment_id=p.id AND deleted_at IS NULL
       ) c ON true
       LEFT JOIN LATERAL (
         SELECT sum(amount) AS amount FROM refund WHERE payment_id=p.id AND deleted_at IS NULL
       ) r ON true
       LEFT JOIN commerce_payment_simulator s ON s.session_id=ps.id
      WHERE o.id=$1 AND o.deleted_at IS NULL AND p.captured_at IS NOT NULL
      ORDER BY p.created_at,p.id`,
    [orderId],
  )
  return result.rows
}

function paymentRefundState(payment: CapturedPayment): { remaining: number; consistent: boolean } {
  const captured = Number(payment.captured_amount)
  const refunded = Number(payment.refunded_amount)
  const simulatorAmount = Number(payment.simulator_amount)
  const simulatorRefunded = Number(payment.simulator_refunded_amount)
  if ([captured, refunded, simulatorAmount, simulatorRefunded].some((value) => !Number.isFinite(value)) ||
      captured <= 0 || refunded < 0 || simulatorRefunded < 0 ||
      captured > simulatorAmount + AMOUNT_EPSILON ||
      refunded > captured + AMOUNT_EPSILON || simulatorRefunded > captured + AMOUNT_EPSILON) {
    return { remaining: 0, consistent: false }
  }
  const expectedSimulatorStatus = simulatorRefunded >= simulatorAmount - AMOUNT_EPSILON
    ? 'refunded'
    : simulatorRefunded > AMOUNT_EPSILON ? 'partially_refunded' : 'captured'
  const consistent = payment.payment_provider_id === SIMULATOR_PROVIDER_ID &&
    payment.session_provider_id === SIMULATOR_PROVIDER_ID &&
    payment.simulator_status === expectedSimulatorStatus &&
    Math.abs(refunded - simulatorRefunded) <= AMOUNT_EPSILON
  return { remaining: Math.max(0, captured - refunded), consistent }
}

async function markUncertain(client: PoolClient, orderId: string, key: string): Promise<void> {
  await client.query(
    "UPDATE order_cancel_idempotency SET status='uncertain',updated_at=now() WHERE order_id=$1 AND request_key=$2",
    [orderId, key],
  )
}

function workflowErrorMessage(error: unknown): string {
  if (typeof error !== 'object' || error === null) return 'Refund workflow step failed'
  const detail = 'error' in error ? error.error : error
  if (typeof detail === 'object' && detail !== null && 'message' in detail && typeof detail.message === 'string') {
    return detail.message.slice(0, 300)
  }
  return 'Refund workflow step failed'
}

export const POST = async (req: AuthenticatedMedusaRequest, res: MedusaResponse) => {
  const key = req.get('Idempotency-Key')?.trim()
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body)
    ? req.body as { reason?: unknown }
    : {}
  if (!key || key.length > 200 || [...key].some((char) => char < '!' || char > '~')) {
    return res.status(400).json({ message: 'A valid Idempotency-Key header is required' })
  }
  if (typeof body.reason !== 'string' || body.reason.trim().length < 3 || body.reason.length > 500) {
    return res.status(422).json({ message: 'reason must contain 3 to 500 characters' })
  }
  const actor = req.auth_context?.actor_id
  if (!actor) return res.status(401).json({ message: 'Authenticated admin actor is required' })
  const orderId = req.params.id
  if (!/^order_[A-Za-z0-9_-]{1,120}$/.test(orderId)) {
    return res.status(400).json({ message: 'A valid order ID is required' })
  }
  const reason = body.reason.trim()
  const requestHash = createHash('sha256').update(JSON.stringify({ reason })).digest('hex')
  const client = await pool.connect()
  let orderLockHeld = false
  let transactionOpen = false
  try {
    await client.query('SELECT pg_advisory_lock(hashtext($1))', [`cancel-order:${orderId}`])
    orderLockHeld = true
    await client.query('BEGIN')
    transactionOpen = true
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`cancel:${orderId}:${key}`])

    const order = await client.query<{ status: string }>(
      'SELECT status FROM "order" WHERE id=$1 AND deleted_at IS NULL',
      [orderId],
    )
    if (!order.rowCount) {
      await client.query('COMMIT')
      transactionOpen = false
      return res.status(404).json({ message: 'Order not found' })
    }

    const payments = await capturedPayments(client, orderId)
    const paymentStates = payments.map(paymentRefundState)
    if (payments.some((payment, index) => !paymentStates[index].consistent)) {
      await client.query('COMMIT')
      transactionOpen = false
      return res.status(409).json({ message: 'Captured payment is not in a consistent local-simulator state' })
    }

    const existing = await client.query<{ request_hash: string; status: string; response: Record<string, unknown> | null }>(
      'SELECT request_hash,status,response FROM order_cancel_idempotency WHERE order_id=$1 AND request_key=$2 FOR UPDATE',
      [orderId, key],
    )
    if (existing.rowCount) {
      const record = existing.rows[0]
      if (record.request_hash !== requestHash) {
        await client.query('COMMIT')
        transactionOpen = false
        return res.status(409).json({ message: 'Idempotency-Key was used with a different cancellation request' })
      }
      if (record.status === 'completed') {
        const fullyRefunded = paymentStates.every((state) => state.remaining <= AMOUNT_EPSILON)
        if (order.rows[0].status !== 'canceled' || !fullyRefunded || !record.response) {
          await markUncertain(client, orderId, key)
          await client.query('COMMIT')
          transactionOpen = false
          return res.status(503).json({ message: 'Cancellation requires reconciliation; do not retry with a new key', retryable: false })
        }
        await client.query('COMMIT')
        transactionOpen = false
        return res.status(200).json(record.response)
      }
      if (order.rows[0].status === 'canceled') {
        const fullyRefunded = paymentStates.every((state) => state.remaining <= AMOUNT_EPSILON)
        if (!fullyRefunded) {
          await markUncertain(client, orderId, key)
          await client.query('COMMIT')
          transactionOpen = false
          return res.status(503).json({ message: 'Cancellation requires reconciliation; do not retry with a new key', retryable: false })
        }
        const recovered = { order_id: orderId, status: 'canceled', recovered: true, payment_mode: 'local_simulator_only' }
        await client.query(
          "UPDATE order_cancel_idempotency SET status='completed',response=$3,updated_at=now() WHERE order_id=$1 AND request_key=$2",
          [orderId, key, recovered],
        )
        await client.query('COMMIT')
        transactionOpen = false
        return res.status(200).json(recovered)
      }
    } else {
      await client.query(
        "INSERT INTO order_cancel_idempotency(order_id,request_key,request_hash,status) VALUES ($1,$2,$3,'processing')",
        [orderId, key, requestHash],
      )
    }
    await client.query('COMMIT')
    transactionOpen = false

    for (const [index, payment] of payments.entries()) {
      const { remaining } = paymentStates[index]
      if (remaining <= AMOUNT_EPSILON) continue
      const paymentIdempotencyKey = `cancel-${createHash('sha256')
        .update(`${orderId}\u0000${key}\u0000${payment.payment_id}`).digest('hex').slice(0, 40)}`
      const refund = await refundPaymentWorkflow(req.scope).run({
        input: {
          payment_id: payment.payment_id,
          amount: remaining,
          note: `Order cancellation: ${reason}`,
          created_by: actor,
          idempotency_key: paymentIdempotencyKey,
        },
        throwOnError: false,
      })
      if (refund.errors?.length || !refund.transaction.hasFinished()) {
        const messages = refund.errors?.map(workflowErrorMessage).join('; ') || 'Refund workflow did not finish'
        req.scope.resolve(ContainerRegistrationKeys.LOGGER).error(
          `Order cancellation refund failed for ${orderId}/${payment.payment_id}: ${messages}`,
        )
        await markUncertain(client, orderId, key)
        return res.status(503).json({ message: 'Cancellation refund requires reconciliation; do not retry with a new key', retryable: false })
      }
      const afterRefund = await capturedPayments(client, orderId)
      const refundedPayment = afterRefund.find((candidate) => candidate.payment_id === payment.payment_id)
      if (!refundedPayment || !paymentRefundState(refundedPayment).consistent ||
          paymentRefundState(refundedPayment).remaining > AMOUNT_EPSILON) {
        await markUncertain(client, orderId, key)
        return res.status(503).json({ message: 'Cancellation refund requires reconciliation; do not retry with a new key', retryable: false })
      }
    }

    const cancellation = await cancelOrderWorkflow(req.scope).run({
      input: { order_id: orderId, canceled_by: actor },
      throwOnError: false,
    })
    if (cancellation.errors?.length || !cancellation.transaction.hasFinished()) {
      await markUncertain(client, orderId, key)
      return res.status(503).json({ message: 'Cancellation outcome requires reconciliation; do not retry with a new key', retryable: false })
    }
    const [finalOrder, finalPayments] = await Promise.all([
      pool.query<{ status: string }>('SELECT status FROM "order" WHERE id=$1 AND deleted_at IS NULL', [orderId]),
      capturedPayments(client, orderId),
    ])
    if (finalOrder.rows[0]?.status !== 'canceled' ||
        finalPayments.some((payment) => !paymentRefundState(payment).consistent ||
          paymentRefundState(payment).remaining > AMOUNT_EPSILON)) {
      await markUncertain(client, orderId, key)
      return res.status(503).json({ message: 'Cancellation outcome requires reconciliation; do not retry with a new key', retryable: false })
    }
    const response = { order_id: orderId, status: 'canceled', payment_mode: 'local_simulator_only' }
    await client.query(
      "UPDATE order_cancel_idempotency SET status='completed',response=$3,updated_at=now() WHERE order_id=$1 AND request_key=$2",
      [orderId, key, response],
    )
    return res.status(200).json(response)
  } catch (error) {
    if (transactionOpen) await client.query('ROLLBACK')
    await markUncertain(client, orderId, key)
    throw error
  } finally {
    try {
      if (orderLockHeld) {
        await client.query('SELECT pg_advisory_unlock(hashtext($1))', [`cancel-order:${orderId}`])
      }
    } finally {
      client.release()
    }
  }
}
