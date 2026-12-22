import { MedusaError } from '@medusajs/framework/utils'
import { createHmac, timingSafeEqual } from 'node:crypto'
import { Pool } from 'pg'
import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'

const pool = new Pool({ connectionString: process.env.DATABASE_URL })
const MAX_SKEW_SECONDS = 300
const MAX_STORED_PAYLOAD_DEPTH = 64

type RawRequest = MedusaRequest & { rawBody?: Buffer }

const SENSITIVE_CARD_FIELDS = new Set([
  'card', 'carddata', 'carddetails', 'cardinfo', 'creditcard', 'paymentcard',
  'cardnumber', 'cardholdername', 'cardexpiry', 'cardexpirymonth',
  'paymentmethod', 'pan', 'primaryaccountnumber', 'cvv', 'cvv2', 'cvc', 'cvc2',
  'cardno', 'cardpan', 'cvvnum', 'cvvnumber', 'cvcnum', 'cvcnumber', 'cardverificationvalue',
  'verificationvalue',
  'securitycode', 'cryptogram', 'expirationdate', 'expirationmonth', 'expirationyear',
])

function normalizedFieldName(key: string) {
  return key.normalize('NFKC').toLowerCase().replace(/[^a-z0-9]/g, '')
}

function removeSensitiveCardFields(value: unknown, depth = 0): unknown {
  if (depth > MAX_STORED_PAYLOAD_DEPTH) throw new MedusaError(MedusaError.Types.INVALID_DATA, 'Webhook payload nesting exceeds storage limit')
  if (Array.isArray(value)) return value.map((item) => removeSensitiveCardFields(item, depth + 1))
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value).flatMap(([key, nested]) =>
    SENSITIVE_CARD_FIELDS.has(normalizedFieldName(key))
      ? []
      : [[key, removeSensitiveCardFields(nested, depth + 1)]]))
}

export const POST = async (req: RawRequest, res: MedusaResponse) => {
  const secret = process.env.PAYMENT_WEBHOOK_SECRET
  if (!secret) return res.status(503).json({ message: 'Webhook verifier is not configured' })
  if (!Buffer.isBuffer(req.rawBody) || req.rawBody.length === 0 || req.rawBody.length > 256 * 1024) {
    return res.status(400).json({ message: 'Raw webhook body is missing or too large' })
  }
  const timestampText = req.get('x-payment-timestamp') ?? ''
  const timestamp = Number(timestampText)
  if (!/^\d{10}$/.test(timestampText) || !Number.isSafeInteger(timestamp) ||
      Math.abs(Math.floor(Date.now() / 1000) - timestamp) > MAX_SKEW_SECONDS) {
    return res.status(401).json({ message: 'Invalid or expired webhook timestamp' })
  }
  const signature = req.get('x-payment-signature') ?? ''
  const suppliedHex = signature.startsWith('sha256=') ? signature.slice(7) : ''
  const expected = createHmac('sha256', secret).update(`${timestampText}.`).update(req.rawBody).digest()
  let supplied: Buffer
  try { supplied = Buffer.from(suppliedHex, 'hex') } catch { supplied = Buffer.alloc(0) }
  if (!/^[a-f0-9]{64}$/i.test(suppliedHex) || supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
    return res.status(401).json({ message: 'Invalid webhook signature' })
  }
  let payload: unknown
  try { payload = JSON.parse(req.rawBody.toString('utf8')) } catch {
    return res.status(400).json({ message: 'Malformed JSON' })
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return res.status(400).json({ message: 'Invalid event envelope' })
  const event = payload as Record<string, unknown>
  if (typeof event.event_id !== 'string' || !/^[A-Za-z0-9_-]{1,200}$/.test(event.event_id) ||
      typeof event.type !== 'string' || event.type.length < 1 || event.type.length > 120) {
    return res.status(422).json({ message: 'event_id and type are required' })
  }
  const payloadHash = createHmac('sha256', 'commerce-webhook-payload-v1').update(req.rawBody).digest('hex')
  let storedEvent: unknown
  try { storedEvent = removeSensitiveCardFields(event) } catch {
    return res.status(400).json({ message: 'Webhook payload nesting exceeds storage limit' })
  }
  const db = await pool.connect()
  try {
    await db.query('BEGIN')
    const inserted = await db.query(
      `INSERT INTO payment_webhook_inbox(event_id, payload_hash, event_type, payload)
       VALUES ($1, $2, $3, $4::jsonb) ON CONFLICT (event_id) DO NOTHING RETURNING event_id`,
      [event.event_id, payloadHash, event.type, JSON.stringify(storedEvent)],
    )
    if (inserted.rowCount) {
      await db.query('COMMIT')
      return res.status(202).json({ event_id: event.event_id, status: 'accepted' })
    }
    const existing = await db.query('SELECT payload_hash FROM payment_webhook_inbox WHERE event_id=$1 FOR SHARE', [event.event_id])
    await db.query('COMMIT')
    if (existing.rows[0]?.payload_hash !== payloadHash) return res.status(409).json({ message: 'event_id was already used with a different payload' })
    return res.status(200).json({ event_id: event.event_id, status: 'duplicate' })
  } catch (error) {
    await db.query('ROLLBACK').catch(() => undefined)
    throw error
  } finally {
    db.release()
  }
}
