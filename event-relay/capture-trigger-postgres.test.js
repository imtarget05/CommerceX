import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {readFileSync} from 'node:fs'
import test from 'node:test'
import pg from 'pg'
import {valid,reconcileSimulatorPayments} from './publish.js'

test('linked Medusa capture and outbox share one PostgreSQL transaction',async()=>{
  const url=new URL(process.env.DATABASE_URL)
  assert.equal(url.hostname,'127.0.0.1')
  const schema='relay_test_'+randomUUID().replaceAll('-','')
  const db=new pg.Client({connectionString:url.href})
  const observer=new pg.Client({connectionString:url.href})
  await db.connect()
  await observer.connect()
  try {
    await db.query(`CREATE SCHEMA ${schema}`)
    await db.query(`SET search_path TO ${schema}`)
    await observer.query(`SET search_path TO ${schema}`)
    await db.query(`
      CREATE TABLE payment(id text PRIMARY KEY,payment_collection_id text,
        payment_session_id text,currency_code text,provider_id text,deleted_at timestamptz);
      CREATE TABLE order_payment_collection(payment_collection_id text,
        order_id text,deleted_at timestamptz);
      CREATE TABLE capture(id text PRIMARY KEY,payment_id text,amount numeric,
        created_at timestamptz DEFAULT now(),deleted_at timestamptz);
      CREATE TABLE refund(id text PRIMARY KEY,payment_id text,amount numeric,
        created_at timestamptz,status text,deleted_at timestamptz,idempotency_key text);
      CREATE TABLE commerce_refund_approval(id text,request_key text,payment_id text,
        order_id text,amount_minor numeric,currency_code text,status text,response jsonb);
      CREATE TABLE commerce_refund_execution(approval_id text,request_key text);
    `)
    const install=readFileSync(new URL('./install.sql',import.meta.url),'utf8')
    const outbox=install.match(/CREATE TABLE IF NOT EXISTS commerce_outbox \([\s\S]*?\);/)
    assert(outbox)
    await db.query(outbox[0])
    const captureInstall=readFileSync(new URL('./install-payment-capture.sql',import.meta.url),'utf8')
    await db.query(captureInstall)
    await db.query(captureInstall)
    await db.query(`INSERT INTO payment VALUES
      ('p1','pc1','attempt-1','eur','pp_payment-simulator_payment-simulator',NULL),
      ('p2','pc2','attempt-2','eur','pp_payment-simulator_payment-simulator',NULL);
      INSERT INTO order_payment_collection VALUES ('pc1','order-1',NULL);
    `)
    await db.query('BEGIN')
    await db.query("INSERT INTO capture(id,payment_id,amount) VALUES('cap-rollback','p1',12.50)")
    assert.equal((await db.query('SELECT count(*)::int AS n FROM commerce_outbox')).rows[0].n,1)
    assert.equal((await observer.query('SELECT count(*)::int AS n FROM commerce_outbox')).rows[0].n,0)
    await db.query('ROLLBACK')
    assert.equal((await observer.query('SELECT count(*)::int AS n FROM capture')).rows[0].n,0)
    assert.equal((await observer.query('SELECT count(*)::int AS n FROM commerce_outbox')).rows[0].n,0)

    await db.query("INSERT INTO capture(id,payment_id,amount) VALUES('cap-linked','p1',12.50)")
    const {rows:[event]}=await observer.query('SELECT event_id,body FROM commerce_outbox')
    assert(valid({...event.body,event_id:event.event_id}))
    assert.deepEqual(event.body.payload,{order_ref:'order-1',attempt_id:'attempt-1',
      provider_ref:'cap-linked',currency:'EUR',amount_minor:1250})
    assert.equal(await reconcileSimulatorPayments(db),0)

    await db.query("INSERT INTO capture(id,payment_id,amount) VALUES('cap-late','p2',2.00)")
    assert.equal((await db.query('SELECT count(*)::int AS n FROM commerce_outbox')).rows[0].n,1)
    await db.query('BEGIN')
    await db.query("INSERT INTO order_payment_collection VALUES('pc2','order-2',NULL)")
    assert.equal((await db.query('SELECT count(*)::int AS n FROM commerce_outbox')).rows[0].n,2)
    assert.equal((await observer.query('SELECT count(*)::int AS n FROM commerce_outbox')).rows[0].n,1)
    await db.query('ROLLBACK')
    assert.equal((await observer.query('SELECT count(*)::int AS n FROM commerce_outbox')).rows[0].n,1)
    await db.query("INSERT INTO order_payment_collection VALUES('pc2','order-2',NULL)")
    assert.equal((await observer.query('SELECT count(*)::int AS n FROM commerce_outbox')).rows[0].n,2)
    assert.equal(await reconcileSimulatorPayments(db),0)
  } finally {
    await db.query('RESET search_path')
    await observer.query('RESET search_path')
    await db.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
    await observer.end()
    await db.end()
  }
})
