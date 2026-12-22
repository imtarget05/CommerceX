import pg from '../app/node_modules/pg/lib/index.js'

const baseUrl = process.env.MEDUSA_URL ?? 'http://127.0.0.1:9000'
const { DATABASE_URL: databaseUrl, MEDUSA_ADMIN_EMAIL: email, MEDUSA_ADMIN_PASSWORD: password,
  ORDER_ID: orderId, CANCEL_IDEMPOTENCY_KEY: key } = process.env
if (!databaseUrl || !email || !password || !orderId || !key) {
  throw new Error('Set DATABASE_URL, MEDUSA_ADMIN_EMAIL, MEDUSA_ADMIN_PASSWORD, ORDER_ID and CANCEL_IDEMPOTENCY_KEY')
}
const pool = new pg.Pool({ connectionString: databaseUrl })
try {
  const login = await fetch(`${baseUrl}/auth/user/emailpass`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }),
  })
  if (!login.ok) throw new Error(`Admin login failed: ${login.status}`)
  const { token } = await login.json()
  const replay = await fetch(`${baseUrl}/admin/orders/${orderId}/idempotent-cancel`, {
    method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'Idempotency-Key': key },
    body: JSON.stringify({ reason: 'Synthetic E2E cancellation' }),
  })
  const response = await replay.json()
  const rows = await pool.query(
    `SELECT count(DISTINCT c.request_key)::int AS cancellation_keys,
            count(DISTINCT r.id)::int AS refund_rows,
            max(pc.refunded_amount) AS refunded_amount,
            max(p.amount) AS payment_amount
       FROM order_cancel_idempotency c
       JOIN order_payment_collection opc ON opc.order_id=c.order_id
       JOIN payment p ON p.payment_collection_id=opc.payment_collection_id
       JOIN payment_collection pc ON pc.id=p.payment_collection_id
       LEFT JOIN refund r ON r.payment_id=p.id AND r.deleted_at IS NULL
      WHERE c.order_id=$1`, [orderId],
  )
  const row = rows.rows[0]
  const passed = replay.status === 200 && response.status === 'canceled' && row.cancellation_keys === 1 &&
    row.refund_rows === 1 && Number(row.refunded_amount) === Number(row.payment_amount)
  const result = { result: passed ? 'PASS' : 'FAIL', replay_status: replay.status,
    durable_cancel_keys: row.cancellation_keys, refund_rows: row.refund_rows,
    refund_equals_capture: Number(row.refunded_amount) === Number(row.payment_amount) }
  console.log(JSON.stringify(result))
  if (!passed) process.exitCode = 1
} finally {
  await pool.end()
}
