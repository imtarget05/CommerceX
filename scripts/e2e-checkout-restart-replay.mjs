import { createRequire } from 'node:module'

const backendRequire = createRequire(new URL('../app/apps/backend/package.json', import.meta.url))
const pg = backendRequire('pg')
const baseUrl = process.env.MEDUSA_URL ?? 'http://127.0.0.1:9000'
const { DATABASE_URL: databaseUrl, PUBLISHABLE_API_KEY: apiKey, CART_ID: cartId,
  IDEMPOTENCY_KEY: key, ORDER_ID: orderId } = process.env
if (!databaseUrl || !apiKey || !cartId || !key || !orderId) {
  throw new Error('Set DATABASE_URL, PUBLISHABLE_API_KEY, CART_ID, IDEMPOTENCY_KEY and ORDER_ID')
}
const pool = new pg.Pool({ connectionString: databaseUrl })
try {
  const response = await fetch(`${baseUrl}/store/idempotent-carts/${cartId}/complete`, {
    method: 'POST', headers: { 'x-publishable-api-key': apiKey, 'Idempotency-Key': key },
  })
  const payload = await response.json()
  const ledger = await pool.query(`SELECT status,response->>'order_id' AS order_id FROM commerce_idempotency
    WHERE scope=$1 AND request_key=$2`, [`cart-complete:${cartId}`, key])
  const links = await pool.query('SELECT count(*)::int AS count FROM order_cart WHERE cart_id=$1 AND deleted_at IS NULL', [cartId])
  const result = { result: 'PASS', replay_status: response.status, original_order_returned: payload.order_id === orderId,
    durable_ledger_status: ledger.rows[0]?.status, durable_ledger_order_match: ledger.rows[0]?.order_id === orderId,
    order_links: links.rows[0]?.count }
  if (response.status !== 200 || !result.original_order_returned || ledger.rows[0]?.status !== 'completed' ||
      !result.durable_ledger_order_match || result.order_links !== 1) {
    result.result = 'FAIL'
    console.log(JSON.stringify(result))
    process.exitCode = 1
  } else {
    console.log(JSON.stringify(result))
  }
} finally {
  await pool.end()
}
