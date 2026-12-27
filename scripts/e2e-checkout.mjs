const baseUrl = process.env.MEDUSA_URL ?? 'http://127.0.0.1:9000'
const apiKey = process.env.PUBLISHABLE_API_KEY
if (!apiKey) throw new Error('Set PUBLISHABLE_API_KEY to a local Medusa publishable key')

async function request(path, { method = 'GET', body, idempotencyKey } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      'x-publishable-api-key': apiKey,
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
  const payload = await response.json()
  if (!response.ok) throw new Error(`${method} ${path} returned ${response.status}: ${payload.message ?? payload.type}`)
  return payload
}

const { regions } = await request('/store/regions')
if (!regions.length) throw new Error('No seeded region found')
const region = regions[0]
const { products } = await request('/store/products?limit=10')
const product = products.find((item) => item.variants?.length)
if (!product) throw new Error('No seeded product variant found')
const cart = (await request('/store/carts', {
  method: 'POST',
  body: { region_id: region.id, email: `demo-${Date.now()}@example.test` },
})).cart
await request(`/store/carts/${cart.id}/line-items`, {
  method: 'POST',
  body: { variant_id: product.variants[0].id, quantity: 1 },
})
const country = region.countries?.[0]?.iso_2 ?? 'us'
const address = {
  first_name: 'Synthetic', last_name: 'Demo', address_1: '1 Demo Street',
  city: 'Demo City', country_code: country, postal_code: '10000',
}
await request(`/store/carts/${cart.id}`, { method: 'POST', body: { shipping_address: address, billing_address: address } })
const { shipping_options: shippingOptions } = await request(`/store/shipping-options?cart_id=${cart.id}`)
if (!shippingOptions.length) throw new Error('No shipping option for seeded cart')
await request(`/store/carts/${cart.id}/shipping-methods`, {
  method: 'POST', body: { option_id: shippingOptions[0].id },
})
const { payment_collection: collection } = await request('/store/payment-collections', {
  method: 'POST', body: { cart_id: cart.id },
})
await request(`/store/payment-collections/${collection.id}/payment-sessions`, {
  method: 'POST', body: { provider_id: 'pp_system_default' },
})
const idempotencyKey = process.env.IDEMPOTENCY_KEY ?? `checkout-${crypto.randomUUID()}`
const complete = async () => {
  const response = await fetch(`${baseUrl}/store/idempotent-carts/${cart.id}/complete`, {
    method: 'POST', headers: { 'x-publishable-api-key': apiKey, 'Idempotency-Key': idempotencyKey },
  })
  return { status: response.status, payload: await response.json() }
}
const concurrent = await Promise.all([complete(), complete()])
if (concurrent.some(({ status }) => ![200, 409].includes(status))) {
  throw new Error(`Unexpected concurrent idempotency statuses: ${JSON.stringify(concurrent.map(({ status }) => status))}`)
}
const winner = concurrent.find(({ status }) => status === 200)
if (!winner?.payload.order_id) throw new Error('Concurrent checkout did not produce an order')
const { createRequire } = await import('node:module')
const backendRequire = createRequire(new URL('../app/apps/backend/package.json', import.meta.url))
const pg = backendRequire('pg')
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL })
const simulatedCrash = await pool.query(`UPDATE commerce_idempotency SET status='processing',response=NULL,
  response_status=NULL,updated_at=now() WHERE scope=$1 AND request_key=$2 AND status='completed'`,
  [`cart-complete:${cart.id}`, idempotencyKey])
if (simulatedCrash.rowCount !== 1) throw new Error('Could not inject the post-order/pre-ack idempotency recovery state')
const premature = await complete()
if (premature.status !== 409) throw new Error('Fresh processing claim returned a completed order')
await pool.query(`UPDATE commerce_idempotency SET updated_at=now()-interval '6 minutes'
  WHERE scope=$1 AND request_key=$2 AND status='processing'`,
  [`cart-complete:${cart.id}`, idempotencyKey])
const replay = await request(`/store/idempotent-carts/${cart.id}/complete`, {
  method: 'POST', idempotencyKey,
})
if (winner.payload.order_id !== replay.order_id || concurrent.some(({ status, payload }) => status === 200 && payload.order_id !== winner.payload.order_id)) {
  throw new Error('Idempotent replay did not return the original order')
}
const links = await pool.query('SELECT count(*)::int AS count FROM order_cart WHERE cart_id=$1 AND deleted_at IS NULL', [cart.id])
const idempotency = await pool.query('SELECT status,response->>\'order_id\' AS order_id FROM commerce_idempotency WHERE scope=$1 AND request_key=$2',
  [`cart-complete:${cart.id}`, idempotencyKey])
await pool.end()
if (links.rows[0]?.count !== 1 || idempotency.rows[0]?.status !== 'completed' || idempotency.rows[0]?.order_id !== winner.payload.order_id) {
  throw new Error(`Crash-window recovery was not durable: ${JSON.stringify({ links: links.rows[0]?.count, idempotency: idempotency.rows[0] })}`)
}
console.log(JSON.stringify({
  result: 'PASS', cart_id: cart.id, order_id: winner.payload.order_id, idempotency_key: idempotencyKey,
  concurrent_statuses: concurrent.map(({ status }) => status), durable_order_links: links.rows[0].count,
  idempotent_replay_same_order: true, fresh_claim_denied: true,
  post_order_pre_ack_recovery: true, payment_provider: 'pp_system_default',
}, null, 2))
