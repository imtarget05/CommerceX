import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {readFileSync} from 'node:fs'
import test from 'node:test'
import pg from 'pg'
import {publishOne} from './publish.js'
import {receive} from './receive.js'

test('independent workers exclude active claims and deduplicate expired-lease replay', async () => {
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
    await clients[0].query(readFileSync(new URL('./inbox.sql', import.meta.url), 'utf8'))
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

    const replayId = randomUUID()
    const replayOrder = 'synthetic-' + randomUUID()
    const replayBody = {...body, aggregate_id: replayOrder, correlation_id: replayOrder,
      payload: {...body.payload, order_id: replayOrder}}
    await clients[0].query(`INSERT INTO commerce_outbox(event_id,business_key,topic,body)
      VALUES($1,$2,'commerce.orders.v1',$3::jsonb)`,
    [replayId, replayOrder, JSON.stringify(replayBody)])
    let releaseSlowSend
    const slowSend = new Promise(resolve => { releaseSlowSend = resolve })
    let slowClaimObserved
    const slowClaim = new Promise(resolve => { slowClaimObserved = resolve })
    const replayed = []
    const staleWorker = publishOne(clients[0], {send: async record => {
      replayed.push(record)
      slowClaimObserved()
      await slowSend
    }})
    await slowClaim
    try {
      // Simulate the 60-second retry deadline without a wall-clock wait.
      await clients[1].query('UPDATE commerce_outbox SET available_at=now() WHERE event_id=$1', [replayId])
      assert.equal(await publishOne(clients[1], {send: async record => replayed.push(record)}), true)
    } finally {
      releaseSlowSend()
    }
    await assert.rejects(staleWorker, /lost outbox lease/)
    assert.equal(replayed.length, 2)
    assert.equal(JSON.parse(replayed[0].messages[0].value).event_id, replayId)
    assert.equal(replayed[0].messages[0].value, replayed[1].messages[0].value)
    const incoming = (record, offset) => ({topic: record.topic, partition: 0,
      message: {offset: String(offset), value: Buffer.from(record.messages[0].value)}})
    assert.equal(await receive(clients[0], incoming(replayed[0], 0)), 'accepted')
    assert.equal(await receive(clients[1], incoming(replayed[1], 1)), 'duplicate')
    assert.equal((await clients[0].query('SELECT count(*)::int AS n FROM commerce_inbox')).rows[0].n, 1)
    const {rows: [replayRow]} = await clients[1].query(
      'SELECT attempts,published_at,lease FROM commerce_outbox WHERE event_id=$1', [replayId])
    assert.equal(replayRow.attempts, 2)
    assert(replayRow.published_at)
    assert.equal(replayRow.lease, null)
  } finally {
    await Promise.allSettled(clients.map(client => client.query('RESET search_path')))
    await clients[0].query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
    await Promise.all(clients.map(client => client.end()))
  }
})
