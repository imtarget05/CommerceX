import { createHmac, randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import pg from '../app/node_modules/pg/lib/index.js'

const baseUrl = process.env.COMMERCE_API_URL ?? 'http://127.0.0.1:9000'
const publishableKeyInput = process.env.PUBLISHABLE_API_KEY
const secret = process.env.PAYMENT_WEBHOOK_SECRET
const databaseUrl = process.env.DATABASE_URL
if (!publishableKeyInput || !secret || !databaseUrl) throw new Error('Set PUBLISHABLE_API_KEY, PAYMENT_WEBHOOK_SECRET, and DATABASE_URL')
const pool = new pg.Pool({ connectionString: databaseUrl })
const publishableKeyResult = publishableKeyInput.startsWith('pk_')
  ? { rows: [{ token: publishableKeyInput }] }
  : await pool.query('SELECT token FROM api_key WHERE id=$1 AND type=\'publishable\' AND revoked_at IS NULL', [publishableKeyInput])
const publishableKey = publishableKeyResult.rows[0]?.token
if (!publishableKey) throw new Error('A valid local publishable key was not found')

const credentialFile = process.env.MEDUSA_E2E_USER_FILE ?? new URL('../.codex-local/medusa-reconciliation-user.json', import.meta.url)
const credentials = JSON.parse(await readFile(credentialFile, 'utf8'))
async function jsonRequest(path, { method = 'GET', body, token, publishable = false, headers = {} } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(publishable ? { 'x-publishable-api-key': publishableKey } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  const payload = await response.json().catch(() => ({}))
  return { status: response.status, payload }
}
async function store(path, options = {}) {
  const result = await jsonRequest(path, { ...options, publishable: true })
  if (result.status < 200 || result.status >= 300) throw new Error(`${options.method ?? 'GET'} ${path} returned ${result.status}: ${result.payload.message ?? 'request failed'}`)
  return result.payload
}

const auth = await jsonRequest('/auth/user/emailpass', { method: 'POST', body: { email: credentials.email, password: credentials.password } })
if (auth.status !== 200 || typeof auth.payload.token !== 'string') throw new Error(`Admin auth failed (${auth.status})`)
const adminToken = auth.payload.token
const { regions } = await store('/store/regions')
const region = regions[0]
const { products } = await store('/store/products?limit=10')
const product = products.find((item) => item.variants?.length)
if (!region || !product) throw new Error('No seeded region or product variant is available')
const cart = (await store('/store/carts', { method: 'POST', body: { region_id: region.id, email: `processor-${randomUUID()}@example.test` } })).cart
await store(`/store/carts/${cart.id}/line-items`, { method: 'POST', body: { variant_id: product.variants[0].id, quantity: 1 } })
const country = region.countries?.[0]?.iso_2 ?? 'us'
const address = { first_name: 'Synthetic', last_name: 'Processor', address_1: '1 Test Street', city: 'Test City', country_code: country, postal_code: '10000' }
await store(`/store/carts/${cart.id}`, { method: 'POST', body: { shipping_address: address, billing_address: address } })
const { shipping_options: options } = await store(`/store/shipping-options?cart_id=${cart.id}`)
if (!options.length) throw new Error('No shipping option is available for synthetic cart')
await store(`/store/carts/${cart.id}/shipping-methods`, { method: 'POST', body: { option_id: options[0].id } })
const collection = (await store('/store/payment-collections', { method: 'POST', body: { cart_id: cart.id } })).payment_collection
const paymentProviderId = process.env.PAYMENT_PROVIDER_ID ?? 'pp_system_default'
const session = (await store(`/store/payment-collections/${collection.id}/payment-sessions`, { method: 'POST', body: { provider_id: paymentProviderId } })).payment_collection.payment_sessions[0]
if (!session?.id || !(Number(session.amount) > 0)) throw new Error('Payment session was not created with a positive amount')

// Pre-populate the durable simulator as if an external capture completed immediately
// before the worker lost its response. The provider must report captured on replay.
let simulatedProviderCaptureRecovered = true
let providerCaptureProcessKilled = false
if (paymentProviderId === 'pp_payment-simulator_payment-simulator') {
  const crashedProvider = spawnSync(process.execPath, ['scripts/e2e-provider-capture-crash.mjs'], {
    cwd: process.cwd(), env: { ...process.env, PAYMENT_SESSION_ID: session.id }, encoding: 'utf8', stdio: 'ignore',
  })
  const providerState = await pool.query('SELECT status,captured_at FROM commerce_payment_simulator WHERE session_id=$1', [session.id])
  const medusaPayment = await pool.query('SELECT captured_at FROM payment WHERE payment_session_id=$1', [session.id])
  providerCaptureProcessKilled = crashedProvider.signal === 'SIGKILL' || crashedProvider.status === 137
  if (!providerCaptureProcessKilled) throw new Error(`Provider crash fixture did not die by SIGKILL: signal=${crashedProvider.signal}, status=${crashedProvider.status}, error=${crashedProvider.error?.message ?? 'none'}`)
  simulatedProviderCaptureRecovered = providerCaptureProcessKilled && providerState.rows[0]?.status === 'captured' &&
    Boolean(providerState.rows[0]?.captured_at) && medusaPayment.rowCount === 0
}
let scheduledReconciliationRecovered = null
if (process.env.WAIT_FOR_PROVIDER_RECONCILIATION === '1' && paymentProviderId === 'pp_payment-simulator_payment-simulator') {
  const deadline = Date.now() + Number(process.env.PROVIDER_RECONCILIATION_TIMEOUT_MS ?? 125000)
  while (Date.now() < deadline) {
    const result = await pool.query(`SELECT s.reconciled_at,p.captured_at
      FROM commerce_payment_simulator s LEFT JOIN payment p ON p.payment_session_id=s.session_id
      WHERE s.session_id=$1`, [session.id])
    if (result.rows[0]?.reconciled_at && result.rows[0]?.captured_at) {
      scheduledReconciliationRecovered = true
      break
    }
    await new Promise((resolve) => setTimeout(resolve, 2000))
  }
  if (scheduledReconciliationRecovered !== true) throw new Error('Scheduled provider reconciliation did not recover the seeded capture before timeout')
}

const eventId = `processor-e2e-${randomUUID().replaceAll('-', '')}`
const raw = Buffer.from(JSON.stringify({ event_id: eventId, type: 'payment.captured', data: {
  session_id: session.id, amount: Number(session.amount), currency_code: session.currency_code,
} }))
const stamp = String(Math.floor(Date.now() / 1000))
const signature = `sha256=${createHmac('sha256', secret).update(`${stamp}.`).update(raw).digest('hex')}`
const accepted = await fetch(`${baseUrl}/hooks/payment-events`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-payment-timestamp': stamp, 'x-payment-signature': signature }, body: raw })
if (accepted.status !== 202) throw new Error(`Signed event was not accepted (${accepted.status})`)
const claimed = await jsonRequest('/admin/reconciliation/claim', { method: 'POST', token: adminToken, body: { event_id: eventId, limit: 1 } })
const item = claimed.payload.events?.[0]
if (claimed.status !== 200 || !item?.lease_token) throw new Error(`Event was not claimed (${claimed.status})`)
const processed = await jsonRequest(`/admin/reconciliation/${eventId}/process`, { method: 'POST', token: adminToken, body: { lease_token: item.lease_token } })

async function processAdditionalEvent(type, amount, suffix) {
  const id = `processor-e2e-${suffix}-${randomUUID().replaceAll('-', '')}`
  const body = Buffer.from(JSON.stringify({ event_id: id, type, data: {
    session_id: session.id, amount, currency_code: session.currency_code,
  } }))
  const ts = String(Math.floor(Date.now() / 1000))
  const sig = `sha256=${createHmac('sha256', secret).update(`${ts}.`).update(body).digest('hex')}`
  const response = await fetch(`${baseUrl}/hooks/payment-events`, { method: 'POST', headers: {
    'content-type': 'application/json', 'x-payment-timestamp': ts, 'x-payment-signature': sig,
  }, body })
  const claim = await jsonRequest('/admin/reconciliation/claim', { method: 'POST', token: adminToken, body: { event_id: id, limit: 1 } })
  const claimedEvent = claim.payload.events?.[0]
  const process = claimedEvent
    ? await jsonRequest(`/admin/reconciliation/${id}/process`, { method: 'POST', token: adminToken, body: { lease_token: claimedEvent.lease_token } })
    : { status: claim.status, payload: claim.payload }
  return { id, accepted: response.status, process, lease: claimedEvent?.lease_token }
}

const duplicateCapture = await processAdditionalEvent('payment.captured', Number(session.amount), 'duplicate')
const outOfOrderAuthorization = await processAdditionalEvent('payment.authorized', Number(session.amount), 'late-authorization')
const mismatchAmount = await processAdditionalEvent('payment.captured', Number(session.amount) + 1, 'mismatch')
let mismatchReviewStatus = null
if (mismatchAmount.process.status === 409 && mismatchAmount.lease) {
  const review = await jsonRequest(`/admin/reconciliation/${mismatchAmount.id}/review`, { method: 'POST', token: adminToken,
    body: { decision: 'mismatch', expected_revision: 0, note: 'Synthetic E2E amount mismatch' } })
  mismatchReviewStatus = review.status
}

try {
  const db = await pool.query(`
    SELECT i.processed_at, i.processing_error, p.id AS payment_id, p.captured_at, o.id AS order_id
      FROM payment_webhook_inbox i
      LEFT JOIN payment p ON p.payment_session_id=$2
      LEFT JOIN order_payment_collection opc ON opc.payment_collection_id=$3
      LEFT JOIN "order" o ON o.id=opc.order_id
     WHERE i.event_id=$1`, [eventId, session.id, collection.id])
  const row = db.rows[0]
  let captureOutbox = null
  let projectedCaptureId = null
  if (process.env.VERIFY_CAPTURE_OUTBOX === '1') {
    const projected = await pool.query(`SELECT c.id AS capture_id,b.body
      FROM capture c JOIN payment p ON p.id=c.payment_id
      JOIN commerce_outbox b ON b.business_key='payment.captured:'||c.id
      WHERE p.payment_session_id=$1 AND c.deleted_at IS NULL`, [session.id])
    captureOutbox = projected.rowCount === 1 &&
      projected.rows[0].body.aggregate_id === projected.rows[0].capture_id &&
      projected.rows[0].body.payload.order_ref === row?.order_id &&
      projected.rows[0].body.payload.amount_minor === Number(session.amount) *
        (session.currency_code?.toUpperCase() === 'VND' ? 1 : 100)
    if (captureOutbox) projectedCaptureId = projected.rows[0].capture_id
  }
  const result = { result: 'PASS', accepted_status: accepted.status, claimed_status: claimed.status,
    process_status: processed.status, inbox_processed: Boolean(row?.processed_at),
    payment_created: Boolean(row?.payment_id), payment_captured: Boolean(row?.captured_at), order_created: Boolean(row?.order_id),
    duplicate_capture_idempotent: duplicateCapture.accepted === 202 && duplicateCapture.process.status === 200 && duplicateCapture.process.payload.idempotent === true,
    late_authorization_after_capture_idempotent: outOfOrderAuthorization.accepted === 202 && outOfOrderAuthorization.process.status === 200 && outOfOrderAuthorization.process.payload.idempotent === true,
    provider_capture_process_killed_after_commit: providerCaptureProcessKilled,
    provider_success_before_processor_recovery: simulatedProviderCaptureRecovered,
    scheduled_reconciliation_recovered: scheduledReconciliationRecovered,
    amount_mismatch_denied: mismatchAmount.accepted === 202 && mismatchAmount.process.status === 409,
    mismatch_review_status: mismatchReviewStatus, capture_outbox_atomic_projection: captureOutbox,
    projected_capture_id: projectedCaptureId }
  if (processed.status !== 200 || !row?.processed_at || !row?.payment_id || !row?.captured_at || !row?.order_id ||
      !result.duplicate_capture_idempotent || !result.late_authorization_after_capture_idempotent || !result.provider_success_before_processor_recovery ||
      scheduledReconciliationRecovered === false || !result.amount_mismatch_denied || mismatchReviewStatus !== 200 ||
      captureOutbox === false) {
    result.result = 'FAIL'
    result.error_code = processed.payload.message ?? row?.processing_error ?? 'processor did not persist expected payment/order state'
    console.log(JSON.stringify(result))
    process.exitCode = 1
  } else {
    console.log(JSON.stringify(result))
  }
} finally {
  await pool.end()
}
