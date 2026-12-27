import { completeCartWorkflowId } from '@medusajs/core-flows'
import { Modules } from '@medusajs/framework/utils'
import { Pool } from 'pg'
import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'

const pool = new Pool({ connectionString: process.env.DATABASE_URL })

// This route supports checkout recovery for an authorized payment. Medusa
// creates the order/cart link before authorization, so the link alone is not
// proof that an order.completed event is safe to publish.
const confirmedCompletion = `
  UPDATE commerce_idempotency i
     SET status = 'completed', response = $3, response_status = 200, updated_at = now()
   WHERE i.scope = $1 AND i.request_key = $2 AND i.status = 'processing'
     AND (NOT $5::boolean OR (i.updated_at < now() - interval '5 minutes' AND i.attempt < 3))
     AND EXISTS (
       SELECT 1 FROM order_payment_collection opc
       JOIN payment_session ps ON ps.payment_collection_id = opc.payment_collection_id
       JOIN payment p ON p.payment_session_id = ps.id
         AND p.payment_collection_id = ps.payment_collection_id
       WHERE opc.order_id = $4 AND opc.deleted_at IS NULL
         AND ps.status = 'authorized' AND ps.deleted_at IS NULL
         AND p.deleted_at IS NULL AND p.canceled_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM refund r
                          WHERE r.payment_id = p.id AND r.deleted_at IS NULL)
     )
   RETURNING i.request_key`

/** Complete a Medusa cart once per principal and Idempotency-Key. */
export const POST = async (req: MedusaRequest, res: MedusaResponse) => {
  const key = req.get('Idempotency-Key')?.trim()
  if (!key || key.length > 200) {
    return res.status(400).json({ message: 'A valid Idempotency-Key header is required' })
  }

  const cartId = req.params.id
  // Store authentication and cart ownership are enforced by Medusa's route middleware.
  const scope = `cart-complete:${cartId}`
  const db = await pool.connect()
  try {
    await db.query('BEGIN')
    const claimed = await db.query(
      `INSERT INTO commerce_idempotency(scope, request_key, status)
       VALUES ($1, $2, 'processing') ON CONFLICT DO NOTHING RETURNING request_key`,
      [scope, key],
    )
    if (!claimed.rowCount) {
      const existing = await db.query(
        'SELECT status, response, response_status, updated_at FROM commerce_idempotency WHERE scope = $1 AND request_key = $2',
        [scope, key],
      )
      await db.query('COMMIT')
      if (existing.rows[0]?.status === 'completed') {
        return res.status(existing.rows[0].response_status ?? 200).json(existing.rows[0].response)
      }
      const stale = existing.rows[0]?.status === 'processing' && existing.rows[0]?.updated_at &&
        Date.now() - new Date(existing.rows[0].updated_at).getTime() > 5 * 60 * 1000
      if (!stale) {
        return res.status(409).json({ message: 'This operation is already processing or requires reconciliation' })
      }
      // Recover a crash after Medusa created the order but before this route
      // persisted its response. An order/cart link can predate authorization;
      // the completion update below also requires a non-canceled payment.
      const linkedOrder = await db.query(
        'SELECT order_id FROM order_cart WHERE cart_id = $1 AND deleted_at IS NULL LIMIT 1',
        [cartId],
      )
      if (linkedOrder.rows[0]?.order_id) {
        const recovered = { type: 'order', order_id: linkedOrder.rows[0].order_id }
        const completed = await db.query(confirmedCompletion,
          [scope, key, JSON.stringify(recovered), recovered.order_id, true])
        if (!completed.rowCount) {
          return res.status(409).json({ message: 'Order payment is unconfirmed; reconcile before replay' })
        }
        return res.status(200).json(recovered)
      }
      const reclaimed = await db.query(
        `UPDATE commerce_idempotency SET status = 'processing', response = NULL,
           response_status = NULL, attempt = attempt + 1, updated_at = now()
         WHERE scope = $1 AND request_key = $2 AND status = 'processing'
           AND updated_at < now() - interval '5 minutes' AND attempt < 3
         RETURNING request_key`,
        [scope, key],
      )
      if (!reclaimed.rowCount) {
        return res.status(409).json({ message: 'Checkout claim changed during recovery; retry with the same key' })
      }
    }
    await db.query('COMMIT')

    const workflowEngine = req.scope.resolve(Modules.WORKFLOW_ENGINE)
    const { errors, result, transaction } = await workflowEngine.run(completeCartWorkflowId, {
      input: { id: cartId },
      throwOnError: false,
    })
    if (errors?.length) {
      const message = errors[0].error?.message ?? 'Checkout failed'
      // Cart/inventory/payment validation errors are deterministic. Other
      // workflow errors are released for same-key retry after reconciliation.
      const permanent = /not found|invalid|insufficient|cannot be completed|already completed/i.test(message)
      if (permanent) {
        await db.query(
          `UPDATE commerce_idempotency SET status = 'completed', response = $3, response_status = 400, updated_at = now()
           WHERE scope = $1 AND request_key = $2`,
          [scope, key, JSON.stringify({ type: 'error', message })],
        )
      } else {
        await db.query(
          `DELETE FROM commerce_idempotency WHERE scope = $1 AND request_key = $2 AND status = 'processing'`,
          [scope, key],
        )
      }
      return res.status(permanent ? 400 : 503).json({ message, retryable: !permanent })
    }
    if (!transaction.hasFinished()) {
      return res.status(409).json({ message: 'Cart completion is still running; retry with the same key' })
    }
    const response = { type: 'order', order_id: result.id }
    const completed = await db.query(confirmedCompletion,
      [scope, key, JSON.stringify(response), response.order_id, false])
    if (!completed.rowCount) {
      return res.status(409).json({ message: 'Order payment is unconfirmed; reconcile before replay' })
    }
    return res.status(200).json(response)
  } catch (error) {
    await db.query('ROLLBACK').catch(() => undefined)
    throw error
  } finally {
    db.release()
  }
}
