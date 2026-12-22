import { createReservationsWorkflow } from '@medusajs/core-flows'
import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { MedusaError } from '@medusajs/framework/utils'
import { createHash } from 'node:crypto'
import { Pool } from 'pg'

const pool = new Pool({ connectionString: process.env.DATABASE_URL })

/** Create inventory reservations under Medusa's configured distributed lock. */
export const POST = async (req: MedusaRequest, res: MedusaResponse) => {
  const key = req.get('Idempotency-Key')?.trim()
  if (!key || key.length > 200) return res.status(400).json({ message: 'A valid Idempotency-Key header is required' })
  const body = req.body as { reservations?: Array<{ inventory_item_id?: string; location_id?: string; quantity?: number; line_item_id?: string }> } | null | undefined
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return res.status(400).json({ message: 'A JSON object body is required' })
  }
  if (!Array.isArray(body.reservations) || body.reservations.length < 1 || body.reservations.length > 100) {
    return res.status(400).json({ message: 'Between 1 and 100 reservations are required' })
  }
  const reservations = body.reservations
  for (const reservation of reservations) {
    if (!reservation || typeof reservation !== 'object' || Array.isArray(reservation) ||
        !reservation.inventory_item_id || !reservation.location_id || !Number.isSafeInteger(reservation.quantity) || reservation.quantity! <= 0 ||
        (reservation.line_item_id !== undefined && typeof reservation.line_item_id !== 'string')) {
      return res.status(400).json({ message: 'Each reservation requires inventory_item_id, location_id and a positive integer quantity' })
    }
  }
  const identities = reservations.map(({ inventory_item_id, location_id, line_item_id }) => `${inventory_item_id}\0${location_id}\0${line_item_id ?? ''}`)
  if (new Set(identities).size !== identities.length) {
    return res.status(400).json({ message: 'Duplicate inventory/location/line item reservations are not allowed' })
  }
  const normalized: Array<{ inventory_item_id: string; location_id: string; quantity: number; line_item_id: string | null }> =
    reservations.map(({ inventory_item_id, location_id, quantity, line_item_id }) => ({
      inventory_item_id: inventory_item_id!, location_id: location_id!, quantity: quantity!, line_item_id: line_item_id ?? null,
    }))
  const requestHash = createHash('sha256').update(JSON.stringify(normalized)).digest('hex')
  const legacySingleHash = normalized.length === 1
    ? createHash('sha256').update(JSON.stringify(normalized[0])).digest('hex') : null
  const db = await pool.connect()
  try {
    await db.query('BEGIN')
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [key])
    const existing = await db.query(`SELECT request_hash FROM reservation_request_idempotency WHERE request_key = $1 FOR UPDATE`, [key])
    if (existing.rowCount) {
      if (existing.rows[0].request_hash !== requestHash) {
        await db.query('ROLLBACK')
        return res.status(409).json({ message: 'Idempotency-Key was already used with a different reservation request' })
      }
      const rows = await db.query(`SELECT reservation_id FROM reservation_request_items WHERE request_key = $1 ORDER BY ordinal`, [key])
      await db.query('COMMIT')
      return res.status(200).json({ reservations: rows.rows.map((row, index) => ({ id: row.reservation_id, ...normalized[index] })) })
    }
    // Preserve replay compatibility for keys written by the original single-item schema.
    const legacy = await db.query('SELECT request_hash, reservation_id FROM reservation_idempotency WHERE request_key = $1 FOR UPDATE', [key])
    if (legacy.rowCount) {
      if (normalized.length !== 1 || legacy.rows[0].request_hash !== legacySingleHash) {
        await db.query('ROLLBACK')
        return res.status(409).json({ message: 'Idempotency-Key was already used with a different reservation request' })
      }
      await db.query('COMMIT')
      return res.status(200).json({ reservations: [{ id: legacy.rows[0].reservation_id, ...normalized[0] }] })
    }
    // Recover the crash window after the Medusa workflow committed but before
    // this idempotency row did. The workflow records this request key as the
    // reservation description.
    const recovered = await db.query(
      `SELECT id, inventory_item_id, location_id, quantity, line_item_id FROM reservation_item
       WHERE description = $1 AND deleted_at IS NULL ORDER BY created_at, id`, [`request:${key}`],
    )
    if (recovered.rowCount) {
      const recoveredByIdentity = new Map(recovered.rows.map((row) => [
        `${row.inventory_item_id}\0${row.location_id}\0${row.line_item_id ?? ''}\0${Number(row.quantity)}`, row.id,
      ]))
      const recoveredIds = normalized.map((item) => recoveredByIdentity.get(
        `${item.inventory_item_id}\0${item.location_id}\0${item.line_item_id ?? ''}\0${item.quantity}`,
      ))
      if (recoveredIds.some((id) => !id) || recoveredIds.length !== recovered.rowCount) {
        await db.query('ROLLBACK')
        return res.status(409).json({ message: 'An incomplete reservation request requires operator review' })
      }
      await db.query('INSERT INTO reservation_request_idempotency(request_key, request_hash) VALUES ($1, $2)', [key, requestHash])
      for (const [ordinal, id] of recoveredIds.entries()) {
        await db.query('INSERT INTO reservation_request_items(request_key, ordinal, reservation_id) VALUES ($1, $2, $3)', [key, ordinal, id])
      }
      await db.query('COMMIT')
      return res.status(200).json({ reservations: recoveredIds.map((id, index) => ({ id, ...normalized[index] })) })
    }

  // One Medusa workflow handles the complete plan, using its lock and inventory
  // validation for every location before acknowledging the idempotency key.
  const { result } = await createReservationsWorkflow(req.scope).run({
    input: { reservations: normalized.map((item) => ({ ...item, description: `request:${key}` })) },
  })
  if (result.length !== normalized.length) {
    throw new MedusaError(MedusaError.Types.UNEXPECTED_STATE, 'Medusa returned an incomplete reservation batch')
  }
  await db.query('INSERT INTO reservation_request_idempotency(request_key, request_hash) VALUES ($1, $2)', [key, requestHash])
  for (const [ordinal, reservation] of result.entries()) {
    await db.query('INSERT INTO reservation_request_items(request_key, ordinal, reservation_id) VALUES ($1, $2, $3)', [key, ordinal, reservation.id])
  }
  await db.query('COMMIT')
  return res.status(201).json({ reservations: result })
  } catch (error) {
    await db.query('ROLLBACK').catch(() => undefined)
    throw error
  } finally {
    db.release()
  }
}
