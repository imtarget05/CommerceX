import { randomUUID } from 'node:crypto'
import pg from '../app/node_modules/pg/lib/index.js'

const baseUrl = process.env.COMMERCE_API_URL ?? 'http://127.0.0.1:9000'
const email = process.env.MEDUSA_ADMIN_EMAIL
const password = process.env.MEDUSA_ADMIN_PASSWORD
const databaseUrl = process.env.DATABASE_URL
if (!email || !password || !databaseUrl) throw new Error('Set MEDUSA_ADMIN_EMAIL, MEDUSA_ADMIN_PASSWORD and DATABASE_URL')

const eventId = `reconciliation-e2e-${randomUUID().replaceAll('-', '')}`
const pool = new pg.Pool({ connectionString: databaseUrl })
try {
  await pool.query(
    `INSERT INTO payment_webhook_inbox(event_id,payload_hash,event_type,payload)
     VALUES ($1,'e2e-synthetic-hash','payment.captured',$2::jsonb)`,
    [eventId, JSON.stringify({ payment_id: 'synthetic-payment', amount_minor: 12345, currency: 'VND' })],
  )
  const login = await fetch(`${baseUrl}/auth/user/emailpass`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }),
  })
  if (!login.ok) throw new Error(`Admin login failed: ${login.status}`)
  const { token } = await login.json()
  const unauth = await fetch(`${baseUrl}/admin/reconciliation`)
  const list = await fetch(`${baseUrl}/admin/reconciliation?state=open`, { headers: { authorization: `Bearer ${token}` } })
  const listed = await list.json()
  if (!listed.cases?.some((item) => item.event_id === eventId)) throw new Error('Synthetic pending case missing from finance list')

  const review = await fetch(`${baseUrl}/admin/reconciliation/${eventId}/review`, {
    method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ decision: 'matched', expected_revision: 0, note: 'synthetic provider reconciliation' }),
  })
  const stale = await fetch(`${baseUrl}/admin/reconciliation/${eventId}/review`, {
    method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ decision: 'mismatch', expected_revision: 0 }),
  })
  const audit = await pool.query(
    'SELECT review_revision,review_decision,reviewed_by,reviewed_at FROM payment_webhook_inbox WHERE event_id=$1', [eventId],
  )
  const row = audit.rows[0]
  const result = { result: 'PASS', unauthenticated_status: unauth.status, list_status: list.status,
    review_status: review.status, stale_revision_status: stale.status, revision: row?.review_revision,
    decision: row?.review_decision, audit_actor_present: Boolean(row?.reviewed_by), audit_timestamp_present: Boolean(row?.reviewed_at) }
  if (unauth.status !== 401 || list.status !== 200 || review.status !== 200 || stale.status !== 409 ||
      row?.review_revision !== 1 || row?.review_decision !== 'matched' || !row?.reviewed_by || !row?.reviewed_at) {
    throw new Error(`Reconciliation assertion failed: ${JSON.stringify(result)}`)
  }
  console.log(JSON.stringify(result))
} finally {
  await pool.end()
}
