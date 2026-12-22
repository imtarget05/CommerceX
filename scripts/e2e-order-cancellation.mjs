import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'

const backendRequire = createRequire(new URL('../app/apps/backend/package.json', import.meta.url))
const pg = backendRequire('pg')
const baseUrl = process.env.MEDUSA_URL ?? 'http://127.0.0.1:9000'
const databaseUrl = process.env.DATABASE_URL
const adminEmail = process.env.MEDUSA_ADMIN_EMAIL
const adminPassword = process.env.MEDUSA_ADMIN_PASSWORD
if (!databaseUrl || !adminEmail || !adminPassword) throw new Error('Set DATABASE_URL, MEDUSA_ADMIN_EMAIL and MEDUSA_ADMIN_PASSWORD')
const pool = new pg.Pool({ connectionString: databaseUrl })

async function jsonRequest(path, { method = 'GET', headers = {}, body } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
  const data = await response.json().catch(() => ({}))
  return { status: response.status, data }
}

try {
  const keyResult = await pool.query("SELECT token FROM api_key WHERE type='publishable' AND revoked_at IS NULL AND deleted_at IS NULL LIMIT 1")
  if (!keyResult.rowCount) throw new Error('No active Medusa publishable key is seeded')
  const publishableKey = keyResult.rows[0].token
  const storeHeaders = { 'x-publishable-api-key': publishableKey }
  const regionsResponse = await jsonRequest('/store/regions', { headers: storeHeaders })
  const region = regionsResponse.data.regions?.[0]
  if (regionsResponse.status !== 200 || !region) throw new Error('Could not read seeded region')
  const productsResponse = await jsonRequest('/store/products?limit=20', { headers: storeHeaders })
  const product = productsResponse.data.products?.find((candidate) => candidate.variants?.length)
  if (!product) throw new Error('No seeded product variant')
  const inventoryBefore = await pool.query(
    `SELECT il.id,il.reserved_quantity FROM inventory_level il
       JOIN product_variant_inventory_item pvi ON pvi.inventory_item_id=il.inventory_item_id AND pvi.deleted_at IS NULL
      WHERE pvi.variant_id=$1 AND il.deleted_at IS NULL ORDER BY il.id`, [product.variants[0].id],
  )
  const cartResponse = await jsonRequest('/store/carts', { method: 'POST', headers: storeHeaders, body: { region_id: region.id, email: `cancel-${randomUUID()}@example.test` } })
  const cart = cartResponse.data.cart
  const headers = { ...storeHeaders }
  for (const [path, body] of [
    [`/store/carts/${cart.id}/line-items`, { variant_id: product.variants[0].id, quantity: 1 }],
  ]) {
    const response = await jsonRequest(path, { method: 'POST', headers, body })
    if (response.status >= 300) throw new Error(`Cart line setup failed: ${response.status}`)
  }
  const country = region.countries?.[0]?.iso_2 ?? 'us'
  const address = { first_name: 'Synthetic', last_name: 'Cancel', address_1: '1 Demo Street', city: 'Demo City', country_code: country, postal_code: '10000' }
  await jsonRequest(`/store/carts/${cart.id}`, { method: 'POST', headers, body: { shipping_address: address, billing_address: address } })
  const shipping = await jsonRequest(`/store/shipping-options?cart_id=${cart.id}`, { headers })
  const option = shipping.data.shipping_options?.[0]
  if (!option) throw new Error('No shipping option available')
  await jsonRequest(`/store/carts/${cart.id}/shipping-methods`, { method: 'POST', headers, body: { option_id: option.id } })
  const collection = await jsonRequest('/store/payment-collections', { method: 'POST', headers, body: { cart_id: cart.id } })
  await jsonRequest(`/store/payment-collections/${collection.data.payment_collection.id}/payment-sessions`, { method: 'POST', headers, body: { provider_id: 'pp_payment-simulator_payment-simulator' } })
  const completed = await jsonRequest(`/store/idempotent-carts/${cart.id}/complete`, { method: 'POST', headers: { ...headers, 'Idempotency-Key': `cancel-setup-${randomUUID()}` } })
  if (completed.status !== 200 || !completed.data.order_id) throw new Error(`Checkout setup failed: ${completed.status}`)
  const orderId = completed.data.order_id

  const login = await jsonRequest('/auth/user/emailpass', { method: 'POST', body: { email: adminEmail, password: adminPassword } })
  if (login.status !== 200 || !login.data.token) throw new Error(`Admin test login failed: ${login.status}`)
  const adminHeaders = { authorization: `Bearer ${login.data.token}`, 'Idempotency-Key': `cancel-${randomUUID()}` }
  const payment = await pool.query(
    `SELECT p.id,p.amount FROM payment p
       JOIN order_payment_collection opc ON opc.payment_collection_id=p.payment_collection_id
      WHERE opc.order_id=$1 AND p.deleted_at IS NULL ORDER BY p.created_at DESC LIMIT 1`, [orderId],
  )
  if (!payment.rowCount) throw new Error('Checkout order has no linked synthetic payment')
  const captured = await jsonRequest(`/admin/payments/${payment.rows[0].id}/capture`, {
    method: 'POST', headers: { authorization: adminHeaders.authorization }, body: { amount: Number(payment.rows[0].amount) },
  })
  if (captured.status !== 200) throw new Error(`Synthetic capture failed: ${captured.status}`)
  const request = (reason, key = adminHeaders['Idempotency-Key']) => jsonRequest(`/admin/orders/${orderId}/idempotent-cancel`, {
    method: 'POST', headers: { authorization: adminHeaders.authorization, 'Idempotency-Key': key }, body: { reason },
  })
  const unauthenticated = await jsonRequest(`/admin/orders/${orderId}/idempotent-cancel`, { method: 'POST', headers: { 'Idempotency-Key': adminHeaders['Idempotency-Key'] }, body: { reason: 'Unauthorized test' } })
  const first = await request('Synthetic E2E cancellation')
  const replay = await request('Synthetic E2E cancellation')
  const conflict = await request('Changed reason after initial cancellation')
  const state = await pool.query('SELECT status FROM "order" WHERE id=$1', [orderId])
  const paymentState = await pool.query(
    `SELECT p.captured_at,p.amount,pc.refunded_amount,pc.status AS collection_status,
            simulator.status AS simulator_status,simulator.amount AS simulator_amount,
            simulator.refunded_amount AS simulator_refunded_amount,
            (SELECT count(*)::int FROM refund r WHERE r.payment_id=p.id AND r.deleted_at IS NULL) AS refunds
       FROM payment p JOIN order_payment_collection opc ON opc.payment_collection_id=p.payment_collection_id
       JOIN payment_collection pc ON pc.id=p.payment_collection_id
       JOIN payment_session ps ON ps.id=p.payment_session_id
       JOIN commerce_payment_simulator simulator ON simulator.session_id=ps.id
      WHERE opc.order_id=$1`, [orderId],
  )
  const inventoryAfter = await pool.query(
    `SELECT il.id,il.reserved_quantity FROM inventory_level il
       JOIN product_variant_inventory_item pvi ON pvi.inventory_item_id=il.inventory_item_id AND pvi.deleted_at IS NULL
      WHERE pvi.variant_id=$1 AND il.deleted_at IS NULL ORDER BY il.id`, [product.variants[0].id],
  )
  const remainingOrderReservations = await pool.query(
    `SELECT count(*)::int AS count FROM reservation_item ri
       JOIN order_item oi ON oi.item_id=ri.line_item_id AND oi.deleted_at IS NULL
      WHERE oi.order_id=$1 AND ri.deleted_at IS NULL`, [orderId],
  )
  const idempotency = await pool.query('SELECT count(*)::int AS count,status FROM order_cancel_idempotency WHERE order_id=$1 GROUP BY status', [orderId])
  const inventoryRestored = JSON.stringify(inventoryAfter.rows) === JSON.stringify(inventoryBefore.rows)
  if (unauthenticated.status !== 401 || first.status !== 200 || replay.status !== 200 || conflict.status !== 409 || state.rows[0]?.status !== 'canceled' || idempotency.rows[0]?.count !== 1 || idempotency.rows[0]?.status !== 'completed' || !paymentState.rows[0]?.captured_at || Number(paymentState.rows[0]?.refunded_amount) !== Number(paymentState.rows[0]?.amount) || paymentState.rows[0]?.simulator_status !== 'refunded' || Number(paymentState.rows[0]?.simulator_refunded_amount) !== Number(paymentState.rows[0]?.simulator_amount) || Number(paymentState.rows[0]?.refunds) !== 1 || !inventoryRestored || remainingOrderReservations.rows[0]?.count !== 0) {
    throw new Error(JSON.stringify({ unauthenticated, first, replay, conflict, order: state.rows[0], payment: paymentState.rows[0], inventory_before: inventoryBefore.rows, inventory_after: inventoryAfter.rows, remaining_reservations: remainingOrderReservations.rows[0], ledger: idempotency.rows }))
  }
  console.log(JSON.stringify({ result: 'PASS', order_id: orderId, idempotency_key: adminHeaders['Idempotency-Key'], cancel_reason: 'Synthetic E2E cancellation', unauthenticated_status: unauthenticated.status, capture_status: captured.status, order_status: state.rows[0].status, first_status: first.status, replay_status: replay.status, changed_payload_status: conflict.status, cancellation_records: 1, payment_captured: Boolean(paymentState.rows[0].captured_at), refund_records: paymentState.rows[0].refunds, simulator_status: paymentState.rows[0].simulator_status, simulator_refunded_amount: paymentState.rows[0].simulator_refunded_amount, inventory_restored: inventoryRestored, remaining_order_reservations: remainingOrderReservations.rows[0].count, payment_mode: 'local payment simulator, no external money movement' }))
} finally {
  await pool.end()
}
