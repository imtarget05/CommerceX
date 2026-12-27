import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'

const base = (process.env.EDGE_DEMO_URL || 'http://127.0.0.1:8797').replace(/\/$/, '')
const session = randomUUID(), key = randomUUID()
async function call(path, method = 'GET', body, origin = base) {
  const response = await fetch(base + path, {method,
    headers: body ? {'Content-Type': 'application/json', Origin: origin,
      'User-Agent': 'CommerceX-e2e/1.0 (+https://github.com/imtarget05/CommerceX)'} :
      {'User-Agent': 'CommerceX-e2e/1.0 (+https://github.com/imtarget05/CommerceX)'},
    body: body ? JSON.stringify(body) : undefined})
  const contentType = response.headers.get('content-type') || ''
  return {status: response.status, body: contentType.includes('application/json') ? await response.json() : null}
}
assert.equal((await call('/api/orders?session=bad')).status, 400)
assert.equal((await call('/api/admin')).status, 404)
assert.equal((await call('/api/finance')).status, 404)
const initial = await call('/api/orders?session=' + session)
assert.equal(initial.status, 200)
assert.equal(initial.body.orders.length, 8)
assert(initial.body.orders.every(order => order.fixture))
const checkout = {session,key,client:0,route:0,qty:2,status:'pending'}
assert.equal((await call('/api/orders','POST',checkout,'https://example.invalid')).status, 403)
const concurrent = await Promise.all([call('/api/orders','POST',checkout),call('/api/orders','POST',checkout)])
assert.deepEqual(concurrent.map(result => result.status).sort(), [200,201])
assert.equal(concurrent[0].body.order.id, concurrent[1].body.order.id)
const id = concurrent[0].body.order.id
assert.equal(concurrent[0].body.order.amount_vnd, 900000)
assert.equal((await call('/api/orders','POST',{...checkout,qty:3})).status, 409)
assert.equal((await call('/api/orders?session=' + session)).body.orders.length, 9)
const foreign = randomUUID()
assert.equal((await call('/api/orders?session=' + foreign)).body.orders.length, 8)
assert.equal((await call('/api/orders/confirm','POST',{session:foreign,id,qty:2})).status, 404)
assert.equal((await call('/api/orders/confirm','POST',{session,id,qty:1})).status, 409)
assert.deepEqual((await call('/api/orders/confirm','POST',{session,id,qty:2})).body,
  {id,status:'paid',replayed:false})
assert.deepEqual((await call('/api/orders/confirm','POST',{session,id,qty:2})).body,
  {id,status:'paid',replayed:true})
assert.equal((await call('/api/orders?session=' + session)).body.orders[0].status, 'paid')
assert.equal((await call('/api/orders','DELETE',{session})).body.deleted, 1)
assert.equal((await call('/api/orders?session=' + session)).body.orders.length, 8)
console.log('PASS CommerceX D1 checkout: concurrent idempotency, scope denial, replay, persistence, reset')
