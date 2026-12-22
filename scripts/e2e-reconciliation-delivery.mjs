import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'

const backendRequire = createRequire(new URL('../app/apps/backend/package.json', import.meta.url))
const pg = backendRequire('pg')
const baseUrl = process.env.MEDUSA_URL ?? 'http://127.0.0.1:9000'
const databaseUrl = process.env.DATABASE_URL
const email = process.env.MEDUSA_ADMIN_EMAIL
const password = process.env.MEDUSA_ADMIN_PASSWORD
if (!databaseUrl || !email || !password) throw new Error('Set DATABASE_URL, MEDUSA_ADMIN_EMAIL and MEDUSA_ADMIN_PASSWORD')
const pool = new pg.Pool({ connectionString: databaseUrl })
const eventId = `delivery-e2e-${randomUUID().replaceAll('-', '')}`

async function post(path, token, body) {
  const response = await fetch(`${baseUrl}${path}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  return { status: response.status, body: await response.json().catch(() => ({})) }
}

try {
  await pool.query(
    `INSERT INTO payment_webhook_inbox(event_id,payload_hash,event_type,payload)
     VALUES ($1,'delivery-e2e-hash','payment.captured',$2::jsonb)`,
    [eventId, JSON.stringify({ payment_id: 'synthetic-payment', amount_minor: 12345 })],
  )
  const login = await fetch(`${baseUrl}/auth/user/emailpass`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) })
  if (!login.ok) throw new Error(`Admin login failed: ${login.status}`)
  const { token } = await login.json()
  const unauthenticated = await post('/admin/reconciliation/claim', '', { limit: 1 })
  const first = await post('/admin/reconciliation/claim', token, { limit: 1, event_id: eventId })
  const firstEvent = first.body.events?.find((event) => event.event_id === eventId)
  if (!firstEvent) throw new Error('First claim did not return inserted event')
  const retry = await post(`/admin/reconciliation/${eventId}/delivery`, token, { lease_token: firstEvent.lease_token, outcome: 'retry', error: 'synthetic transient processor error' })
  await pool.query('UPDATE payment_webhook_inbox SET next_attempt_at=now() WHERE event_id=$1', [eventId])
  const staleLease = await post(`/admin/reconciliation/${eventId}/delivery`, token, { lease_token: firstEvent.lease_token, outcome: 'processed' })
  const second = await post('/admin/reconciliation/claim', token, { limit: 1, event_id: eventId })
  const secondEvent = second.body.events?.find((event) => event.event_id === eventId)
  if (!secondEvent) throw new Error('Retry event was not claimable')
  const processed = await post(`/admin/reconciliation/${eventId}/delivery`, token, { lease_token: secondEvent.lease_token, outcome: 'processed' })
  const row = await pool.query('SELECT processed_at,delivery_attempts,processing_error,lease_token FROM payment_webhook_inbox WHERE event_id=$1', [eventId])
  const result = { result: 'PASS', unauthenticated_status: unauthenticated.status, first_claim_status: first.status,
    retry_status: retry.status, stale_lease_status: staleLease.status, second_claim_status: second.status,
    processed_status: processed.status, delivery_attempts: row.rows[0].delivery_attempts,
    processed: Boolean(row.rows[0].processed_at), lease_cleared: row.rows[0].lease_token === null }
  if (unauthenticated.status !== 401 || first.status !== 200 || retry.status !== 200 || staleLease.status !== 409 ||
      second.status !== 200 || processed.status !== 200 || row.rows[0].delivery_attempts !== 2 || !row.rows[0].processed_at || row.rows[0].lease_token !== null) {
    throw new Error(`Delivery assertion failed: ${JSON.stringify(result)}`)
  }
  console.log(JSON.stringify(result))
} finally {
  await pool.end()
}
