import { processPaymentWorkflow } from '@medusajs/medusa/core-flows'
import type { MedusaContainer } from '@medusajs/framework'
import { ContainerRegistrationKeys, MedusaError } from '@medusajs/framework/utils'
import { Pool } from 'pg'
import { PaymentSimulatorProvider } from '../modules/payment-simulator'

const pool = new Pool({ connectionString: process.env.DATABASE_URL })
const advisoryNamespace = 913704

/** Reconcile durable provider captures that have not yet reached Medusa payment state. */
export default async function reconcileCapturedPayments(container: MedusaContainer) {
  const candidates = await pool.query<{ session_id: string }>(
    `SELECT s.session_id
       FROM commerce_payment_simulator s
       JOIN payment_session ps ON ps.id=s.session_id
       LEFT JOIN payment p ON p.payment_session_id=s.session_id
      WHERE s.status='captured' AND s.reconciled_at IS NULL
        AND s.reconciliation_next_at<=now() AND p.captured_at IS NULL
      ORDER BY s.captured_at,s.session_id LIMIT 25`,
  )
  const provider = new PaymentSimulatorProvider({}, { databaseUrl: process.env.DATABASE_URL })
  try {
    for (const { session_id: sessionId } of candidates.rows) {
      const client = await pool.connect()
      let locked = false
      try {
        const lock = await client.query<{ acquired: boolean }>(
          'SELECT pg_try_advisory_lock($1, hashtext($2)) AS acquired', [advisoryNamespace, sessionId],
        )
        locked = lock.rows[0]?.acquired === true
        if (!locked) continue
        const state = await provider.getPaymentStatus({ data: { session_id: sessionId } })
        if (state.status !== 'captured') {
          throw new MedusaError(MedusaError.Types.UNEXPECTED_STATE, `Provider status is ${state.status}, expected captured`)
        }
        const paymentSession = await pool.query<{ amount: string }>(
          'SELECT amount FROM payment_session WHERE id=$1', [sessionId],
        )
        if (!paymentSession.rowCount) throw new MedusaError(MedusaError.Types.NOT_FOUND, 'Medusa payment session disappeared')
        await processPaymentWorkflow(container).run({
          input: { action: 'captured', data: { session_id: sessionId, amount: Number(paymentSession.rows[0].amount) } },
        })
        await pool.query(
          `UPDATE commerce_payment_simulator SET reconciled_at=now(),reconciliation_error=NULL,updated_at=now()
            WHERE session_id=$1 AND status='captured'`, [sessionId],
        )
      } catch (error) {
        const message = error instanceof Error ? error.message.slice(0, 500) : 'Unknown provider reconciliation error'
        await pool.query(
          `UPDATE commerce_payment_simulator
              SET reconciliation_attempts=reconciliation_attempts+1,
                  reconciliation_error=$2,
                  reconciliation_next_at=now()+(LEAST(3600, 15*power(2,LEAST(reconciliation_attempts,8))) * interval '1 second'),
                  updated_at=now()
            WHERE session_id=$1 AND reconciled_at IS NULL`, [sessionId, message],
        )
        const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
        logger.warn(`Payment reconciliation deferred for ${sessionId}: ${message}`)
      } finally {
        if (locked) await client.query('SELECT pg_advisory_unlock($1, hashtext($2))', [advisoryNamespace, sessionId])
        client.release()
      }
    }
  } finally {
    await provider.shutdown()
  }
}

export const config = {
  name: 'payment-provider-reconciliation',
  schedule: '* * * * *',
}
