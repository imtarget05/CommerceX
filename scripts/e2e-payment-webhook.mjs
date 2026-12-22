import { createHmac, randomUUID } from 'node:crypto'
import pg from '../app/node_modules/pg/lib/index.js'

const baseUrl = process.env.COMMERCE_API_URL ?? 'http://127.0.0.1:9000'
const secret = process.env.PAYMENT_WEBHOOK_SECRET
const databaseUrl = process.env.DATABASE_URL
if (!secret || !databaseUrl) throw new Error('Set PAYMENT_WEBHOOK_SECRET and DATABASE_URL')
const eventId = `webhook-e2e-${randomUUID().replaceAll('-', '')}`

function sign(raw, timestamp = Math.floor(Date.now() / 1000)) {
  const stamp = String(timestamp)
  const digest = createHmac('sha256', secret).update(`${stamp}.`).update(raw).digest('hex')
  return { stamp, signature: `sha256=${digest}` }
}

async function post(raw, { timestamp, signature } = {}) {
  const signed = sign(raw, timestamp)
  const response = await fetch(`${baseUrl}/hooks/payment-events`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-payment-timestamp': signed.stamp, 'x-payment-signature': signature ?? signed.signature },
    body: raw,
  })
  return response.status
}

const raw = Buffer.from(JSON.stringify({ event_id: eventId, type: 'payment.captured', data: { payment_id: 'synthetic-payment', amount_minor: 12345 } }))
const first = await post(raw)
const replay = await post(raw)
const conflict = await post(Buffer.from(JSON.stringify({ event_id: eventId, type: 'payment.failed', data: {} })))
const invalidSignature = await post(raw, { signature: `sha256=${'0'.repeat(64)}` })
const stale = await post(raw, { timestamp: Math.floor(Date.now() / 1000) - 600 })

const pool = new pg.Pool({ connectionString: databaseUrl })
try {
  const result = await pool.query('SELECT count(*)::int AS count FROM payment_webhook_inbox WHERE event_id=$1', [eventId])
  const rowCount = result.rows[0].count
  const statuses = [first, replay, conflict, invalidSignature, stale]
  if (statuses.join(',') !== '202,200,409,401,401' || rowCount !== 1) throw new Error(`Webhook assertion failed: statuses=${statuses}; inbox_rows=${rowCount}`)
  console.log(JSON.stringify({ result: 'PASS', statuses, durable_inbox_records: rowCount }))
} finally {
  await pool.end()
}
