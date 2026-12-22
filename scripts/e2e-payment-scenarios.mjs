import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'

const backendRequire = createRequire(new URL('../app/apps/backend/package.json', import.meta.url))
const pg = backendRequire('pg')
const baseUrl = process.env.MEDUSA_URL ?? 'http://127.0.0.1:9000'
const apiKey = process.env.PUBLISHABLE_API_KEY
const databaseUrl = process.env.DATABASE_URL
if (!apiKey || !databaseUrl) throw new Error('Set PUBLISHABLE_API_KEY and DATABASE_URL')
const pool = new pg.Pool({ connectionString: databaseUrl })
const headers = { 'x-publishable-api-key': apiKey }

async function request(path, { method = 'GET', body } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { ...headers, ...(body ? { 'content-type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(`${method} ${path} returned ${response.status}: ${data.message ?? data.type}`)
  return data
}

try {
  const { regions } = await request('/store/regions')
  const { products } = await request('/store/products?limit=10')
  const region = regions[0]
  const product = products.find((item) => item.variants?.length)
  if (!region || !product) throw new Error('No seeded region or product variant')
  const scenarios = []
  for (const scenario of ['decline', 'timeout']) {
    const cart = (await request('/store/carts', { method: 'POST', body: {
      region_id: region.id, email: `payment-${scenario}-${randomUUID()}@example.test`,
    } })).cart
    await request(`/store/carts/${cart.id}/line-items`, { method: 'POST', body: {
      variant_id: product.variants[0].id, quantity: 1,
    } })
    const country = region.countries?.[0]?.iso_2 ?? 'us'
    const address = { first_name: 'Synthetic', last_name: scenario, address_1: '1 Demo Street',
      city: 'Demo City', country_code: country, postal_code: '10000' }
    await request(`/store/carts/${cart.id}`, { method: 'POST', body: { shipping_address: address, billing_address: address } })
    const { shipping_options: options } = await request(`/store/shipping-options?cart_id=${cart.id}`)
    if (!options.length) throw new Error('No shipping option available')
    await request(`/store/carts/${cart.id}/shipping-methods`, { method: 'POST', body: { option_id: options[0].id } })
    const collection = (await request('/store/payment-collections', { method: 'POST', body: { cart_id: cart.id } })).payment_collection
    const updated = await request(`/store/payment-collections/${collection.id}/payment-sessions`, { method: 'POST', body: {
      provider_id: 'pp_payment-simulator_payment-simulator', data: { scenario },
    } })
    const session = updated.payment_collection.payment_sessions.find((item) => item.provider_id === 'pp_payment-simulator_payment-simulator')
    if (!session?.id) throw new Error(`No payment session returned for ${scenario}`)
    const persisted = await pool.query(`SELECT s.status,p.captured_at,o.id AS order_id
      FROM commerce_payment_simulator s
      LEFT JOIN payment p ON p.payment_session_id=s.session_id
      LEFT JOIN order_payment_collection opc ON opc.payment_collection_id=p.payment_collection_id
      LEFT JOIN "order" o ON o.id=opc.order_id
      WHERE s.session_id=$1`, [session.id])
    const row = persisted.rows[0]
    const expectedStatus = scenario === 'decline' ? 'declined' : 'timed_out'
    if (row?.status !== expectedStatus || row.captured_at || row.order_id) {
      throw new Error(`${scenario} outcome diverged from persisted payment state: ${JSON.stringify(row)}`)
    }
    scenarios.push({ scenario, payment_session_status: session.status, provider_status: row.status,
      captured: Boolean(row.captured_at), order_created: Boolean(row.order_id) })
  }
  if (scenarios[0].payment_session_status !== 'error' || scenarios[1].payment_session_status !== 'pending') {
    throw new Error(`Unexpected Medusa payment session statuses: ${JSON.stringify(scenarios)}`)
  }
  console.log(JSON.stringify({ result: 'PASS', scenarios, external_provider_called: false }))
} finally {
  await pool.end()
}
