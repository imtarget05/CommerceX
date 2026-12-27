import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {readFileSync} from 'node:fs'
import test from 'node:test'
import pg from 'pg'
import {publishOne} from './publish.js'

test('two independent database clients cannot publish the same pending event concurrently', async () => {
  const url = new URL(process.env.DATABASE_URL)
  assert.equal(url.hostname, '127.0.0.1')
  assert(['finance_ci', 'relay_kafka', 'relay_local'].includes(url.pathname.slice(1)))
  const schema = 'relay_test_' + randomUUID().replaceAll('-', '')
  const clients = Array.from({length: 2}, () => new pg.Client({connectionString: process.env.DATABASE_URL}))
  await Promise.all(clients.map(client => client.connect()))
  try {
    await clients[0].query(`CREATE SCHEMA ${schema}`)
    await Promise.all(clients.map(client => client.query(`SET search_path TO ${schema}`)))
    const install = readFileSync(new URL('./install.sql', import.meta.url), 'utf8')
    const outbox = install.match(/CREATE TABLE IF NOT EXISTS commerce_outbox \([\s\S]*?\);/)
    assert(outbox, 'production outbox table definition missing')
    await clients[0].query(outbox[0])
    const eventId = randomUUID()
    const order = 'synthetic-' + randomUUID()
    const body = {schema_version: 1, source: 'commercex', tenant_id: 'commerce-demo',
      event_type: 'order.completed', event_time: new Date().toISOString(),
      aggregate_version: 1, aggregate_id: order, correlation_id: order,
      payload: {order_id: order, line_id: 'line-1', sku_id: 'sku-1',
        quantity: 1, amount_minor: 1250, currency: 'EUR'}}
    await clients[0].query(`INSERT INTO commerce_outbox(event_id,business_key,topic,body)
      VALUES($1,$2,'commerce.orders.v1',$3::jsonb)`, [eventId, order, JSON.stringify(body)])

    let releaseSend
    const sendHeld = new Promise(resolve => { releaseSend = resolve })
    let claimObserved
    const claimed = new Promise(resolve => { claimObserved = resolve })
    const sent = []
    const first = publishOne(clients[0], {send: async record => {
      sent.push(record)
      claimObserved()
      await sendHeld
    }})
    await claimed
    try {
      assert.equal(await publishOne(clients[1], {send: async record => sent.push(record)}), false)
    } finally {
      releaseSend()
    }
    assert.equal(await first, true)
    assert.equal(sent.length, 1)
    assert.equal(JSON.parse(sent[0].messages[0].value).event_id, eventId)
    const {rows: [row]} = await clients[1].query(
      'SELECT attempts,published_at,lease FROM commerce_outbox WHERE event_id=$1', [eventId])
    assert.equal(row.attempts, 1)
    assert(row.published_at)
    assert.equal(row.lease, null)
  } finally {
    await Promise.allSettled(clients.map(client => client.query('RESET search_path')))
    await clients[0].query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
    await Promise.all(clients.map(client => client.end()))
  }
})
