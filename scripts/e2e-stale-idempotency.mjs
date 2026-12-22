import { createRequire } from 'node:module'
const backendRequire = createRequire(new URL('../app/apps/backend/package.json', import.meta.url))
const pg = backendRequire('pg')

const baseUrl = process.env.MEDUSA_URL ?? 'http://127.0.0.1:9000'
const apiKey = process.env.PUBLISHABLE_API_KEY
const databaseUrl = process.env.DATABASE_URL
if (!apiKey || !databaseUrl) throw new Error('Set PUBLISHABLE_API_KEY and DATABASE_URL for local stale-claim recovery test')
const { Pool } = pg
const pool = new Pool({ connectionString: databaseUrl })
async function request(path, options = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    ...options,
    headers: {
      'x-publishable-api-key': apiKey,
      ...(options.body ? { 'content-type': 'application/json' } : {}),
      ...(options.headers ?? {}),
    },
  })
  const payload = await response.json()
  if (!response.ok) throw new Error(`${options.method ?? 'GET'} ${path}: ${response.status} ${payload.message ?? ''}`)
  return payload
}

try {
  const { regions } = await request('/store/regions')
  const region = regions[0]
  const { products } = await request('/store/products?limit=10')
  const product = products.find((item) => item.variants?.length)
  const cart = (await request('/store/carts', {
    method: 'POST', body: JSON.stringify({ region_id: region.id, email: `stale-${Date.now()}@example.test` }),
  })).cart
  await request(`/store/carts/${cart.id}/line-items`, {
    method: 'POST', body: JSON.stringify({ variant_id: product.variants[0].id, quantity: 1 }),
  })
  const country = region.countries?.[0]?.iso_2 ?? 'us'
  const address = { first_name: 'Stale', last_name: 'Recovery', address_1: '1 Demo Street', city: 'Demo', country_code: country, postal_code: '10000' }
  await request(`/store/carts/${cart.id}`, { method: 'POST', body: JSON.stringify({ shipping_address: address, billing_address: address }) })
  const { shipping_options: shippingOptions } = await request(`/store/shipping-options?cart_id=${cart.id}`)
  await request(`/store/carts/${cart.id}/shipping-methods`, { method: 'POST', body: JSON.stringify({ option_id: shippingOptions[0].id }) })
  const { payment_collection: collection } = await request('/store/payment-collections', {
    method: 'POST', body: JSON.stringify({ cart_id: cart.id }),
  })
  await request(`/store/payment-collections/${collection.id}/payment-sessions`, {
    method: 'POST', body: JSON.stringify({ provider_id: 'pp_system_default' }),
  })

  const key = `stale-${crypto.randomUUID()}`
  const scope = `cart-complete:${cart.id}`
  await pool.query(
    `INSERT INTO commerce_idempotency(scope, request_key, status, created_at, updated_at)
     VALUES ($1, $2, 'processing', now() - interval '10 minutes', now() - interval '10 minutes')`,
    [scope, key],
  )
  const result = await request(`/store/idempotent-carts/${cart.id}/complete`, {
    method: 'POST', headers: { 'Idempotency-Key': key },
  })
  const { rows } = await pool.query(
    `SELECT i.status, i.attempt, i.response_status, i.response->>'order_id' AS order_id,
            (SELECT count(*)::int FROM order_cart oc WHERE oc.cart_id = $1 AND oc.deleted_at IS NULL) AS order_links
     FROM commerce_idempotency i WHERE i.scope = $2 AND i.request_key = $3`,
    [cart.id, scope, key],
  )
  const row = rows[0]
  if (row.status !== 'completed' || row.attempt !== 2 || row.response_status !== 200 || row.order_id !== result.order_id || row.order_links !== 1) {
    throw new Error(`Unexpected recovery state: ${JSON.stringify(row)}`)
  }
  console.log(JSON.stringify({ result: 'PASS', cart_id: cart.id, order_id: row.order_id, attempt: row.attempt, order_links: row.order_links }))
} finally {
  await pool.end()
}
