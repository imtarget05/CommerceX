import { createHash } from 'node:crypto'
import { refundPaymentWorkflow } from '@medusajs/core-flows'
import type { AuthenticatedMedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { MedusaError } from '@medusajs/framework/utils'
import { Pool } from 'pg'
import { capturedSimulatorPayments, majorAmountDecimalFromMinorStorage, minorAmountFromMajorStorage,
  positiveSafeMinorAmountFromStorage, remainingCapturedMinorUnits, validIdempotencyKey } from '../../shared'

const pool = new Pool({ connectionString: process.env.DATABASE_URL })
type Approval = {
  id: string
  order_id: string
  payment_id: string
  amount_minor: string
  currency_code: string
  reason: string
  approved_by: string | null
  status: string
}

export const POST = async (req: AuthenticatedMedusaRequest, res: MedusaResponse) => {
  const actor = req.auth_context?.actor_id
  if (!actor) return res.status(401).json({ message: 'Authenticated finance actor is required' })
  const key = req.get('Idempotency-Key')?.trim()
  if (!validIdempotencyKey(key)) return res.status(400).json({ message: 'A valid Idempotency-Key header is required' })
  const requestHash = createHash('sha256').update(JSON.stringify({ approval_id: req.params.id })).digest('hex')
  const client = await pool.connect()
  let approval: Approval | undefined
  let amountMinor: number | undefined
  let amountMajor: string | undefined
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
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`refund-execute:${req.params.id}:${key}`])
    const found = await client.query<Approval>('SELECT * FROM commerce_refund_approval WHERE id=$1 FOR UPDATE', [req.params.id])
    approval = found.rows[0]
    if (!approval) {
      await client.query('COMMIT')
      return res.status(404).json({ message: 'Refund approval not found' })
    }
    amountMinor = positiveSafeMinorAmountFromStorage(approval.amount_minor)
    amountMajor = majorAmountDecimalFromMinorStorage(approval.amount_minor, approval.currency_code)
    if (amountMinor === undefined || amountMajor === undefined) {
      await client.query('COMMIT')
      return res.status(409).json({ message: 'Refund approval amount or currency is invalid' })
    }
    const execution = await client.query<{ request_hash: string; status: string; response: Record<string, unknown> | null }>(
      `SELECT request_hash,status,response FROM commerce_refund_execution
        WHERE approval_id=$1 AND request_key=$2 FOR UPDATE`, [approval.id, key],
    )
    if (execution.rowCount) {
      if (execution.rows[0].request_hash !== requestHash) {
        await client.query('COMMIT')
        return res.status(409).json({ message: 'Idempotency-Key was used with a different refund request' })
      }
      if (execution.rows[0].status === 'completed' && execution.rows[0].response) {
        await client.query('COMMIT')
        return res.status(200).json(execution.rows[0].response)
      }
      const recovered = await client.query<{ id: string; amount: string }>(
        `SELECT id,amount FROM refund
          WHERE payment_id=$1 AND idempotency_key=$2 AND deleted_at IS NULL
          ORDER BY created_at DESC LIMIT 1`, [approval.payment_id, key],
      )
      const recoveredAmountMinor = recovered.rowCount
        ? minorAmountFromMajorStorage(recovered.rows[0].amount, approval.currency_code)
        : undefined
      if (recovered.rowCount && recoveredAmountMinor === amountMinor) {
        const response = { approval_id: approval.id, order_id: approval.order_id, payment_id: approval.payment_id,
          refund_id: recovered.rows[0].id, amount_minor: Number(approval.amount_minor), recovered: true,
          payment_mode: 'local_simulator_only' }
        await client.query(`UPDATE commerce_refund_execution SET status='completed',response=$3,updated_at=now()
                              WHERE approval_id=$1 AND request_key=$2`, [approval.id, key, response])
        await client.query(`UPDATE commerce_refund_approval SET status='completed',response=$2,completed_at=now(),updated_at=now()
                              WHERE id=$1`, [approval.id, response])
        await client.query('COMMIT')
        return res.status(200).json(response)
      }
      await client.query(`UPDATE commerce_refund_execution SET status='uncertain',updated_at=now()
                            WHERE approval_id=$1 AND request_key=$2`, [approval.id, key])
      await client.query(`UPDATE commerce_refund_approval SET status='uncertain',updated_at=now() WHERE id=$1`, [approval.id])
      await client.query('COMMIT')
      return res.status(503).json({ message: 'Refund outcome requires reconciliation; do not retry with a new key', retryable: false })
    }
    if (approval.status !== 'approved') {
      await client.query('COMMIT')
      return res.status(409).json({ message: 'Refund approval is not executable' })
    }
    if (approval.approved_by !== actor) {
      await client.query('COMMIT')
      return res.status(403).json({ message: 'Only the approving finance actor may execute this refund' })
    }
    const candidates = await capturedSimulatorPayments(client, approval.order_id)
    const candidate = candidates.length === 1 ? candidates[0] : undefined
    const remainingMinor = candidate ? remainingCapturedMinorUnits(candidate) : undefined
    if (!candidate || candidate.payment_id !== approval.payment_id || remainingMinor === undefined ||
        amountMinor > remainingMinor) {
      await client.query('COMMIT')
      return res.status(409).json({ message: 'Refund payment state changed; create a new approval after reconciliation' })
    }
    await client.query(`INSERT INTO commerce_refund_execution(approval_id,request_key,request_hash,status)
                        VALUES ($1,$2,$3,'processing')`, [approval.id, key, requestHash])
    await client.query(`UPDATE commerce_refund_approval SET status='executing',updated_at=now() WHERE id=$1`, [approval.id])
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined)
    throw error
  } finally {
    client.release()
  }

  try {
    const { errors, transaction } = await refundPaymentWorkflow(req.scope).run({
      input: { payment_id: approval!.payment_id,
        amount: amountMajor!, note: approval!.reason,
        created_by: actor, idempotency_key: key },
      throwOnError: false,
    })
    if (errors?.length || !transaction.hasFinished()) {
      throw new MedusaError(MedusaError.Types.UNEXPECTED_STATE, 'Refund workflow did not finish')
    }
    const refund = await pool.query<{ id: string; amount: string }>(
      `SELECT id,amount FROM refund WHERE payment_id=$1 AND idempotency_key=$2 AND deleted_at IS NULL
        ORDER BY created_at DESC LIMIT 1`, [approval!.payment_id, key],
    )
    const refundAmountMinor = refund.rowCount
      ? minorAmountFromMajorStorage(refund.rows[0].amount, approval!.currency_code)
      : undefined
    if (refundAmountMinor !== amountMinor) {
      throw new MedusaError(MedusaError.Types.UNEXPECTED_STATE, 'Refund workflow finished without a matching durable refund record')
    }
    const response = { approval_id: approval!.id, order_id: approval!.order_id, payment_id: approval!.payment_id,
      refund_id: refund.rows[0].id, amount_minor: amountMinor, payment_mode: 'local_simulator_only' }
    const completion = await pool.connect()
    try {
      await completion.query('BEGIN')
      const execution = await completion.query(
        `UPDATE commerce_refund_execution SET status='completed',response=$3,updated_at=now()
          WHERE approval_id=$1 AND request_key=$2 AND status='processing'`, [approval!.id, key, response])
      if (execution.rowCount !== 1) throw new Error('Refund execution changed before completion')
      const finalized = await completion.query(
        `UPDATE commerce_refund_approval SET status='completed',response=$2,completed_at=now(),updated_at=now()
          WHERE id=$1 AND status='executing'`, [approval!.id, response])
      if (finalized.rowCount !== 1) throw new Error('Refund approval changed before completion')
      await completion.query('COMMIT')
    } catch (error) {
      await completion.query('ROLLBACK').catch(() => undefined)
      throw error
    } finally {
      completion.release()
    }
    return res.status(200).json(response)
  } catch (_error) {
    await pool.query(`UPDATE commerce_refund_execution SET status='uncertain',updated_at=now()
                      WHERE approval_id=$1 AND request_key=$2 AND status<>'completed'`, [approval!.id, key]).catch(() => undefined)
    await pool.query(`UPDATE commerce_refund_approval SET status='uncertain',updated_at=now()
                      WHERE id=$1 AND status<>'completed'`, [approval!.id]).catch(() => undefined)
    return res.status(503).json({ message: 'Refund outcome requires reconciliation; do not retry with a new key', retryable: false })
  }
}
