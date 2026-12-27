import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import test from 'node:test'
import pg from 'pg'
import {detectPaymentOutboxGap} from './gap-check.js'

test('real PostgreSQL payment gap scan distinguishes missing outbox and unresolved links',async()=>{
  const url=new URL(process.env.DATABASE_URL)
  assert.equal(url.hostname,'127.0.0.1')
  const schema='relay_test_'+randomUUID().replaceAll('-','')
  const db=new pg.Client({connectionString:url.href})
  await db.connect()
  try {
    await db.query(`CREATE SCHEMA ${schema}`)
    await db.query(`SET search_path TO ${schema}`)
    await db.query(`
      CREATE TABLE payment(id text PRIMARY KEY,payment_collection_id text,
        provider_id text NOT NULL,deleted_at timestamptz);
      CREATE TABLE capture(id text PRIMARY KEY,payment_id text NOT NULL,
        created_at timestamptz NOT NULL,deleted_at timestamptz);
      CREATE TABLE refund(id text PRIMARY KEY,payment_id text NOT NULL,
        created_at timestamptz NOT NULL,status text NOT NULL,
        deleted_at timestamptz,idempotency_key text);
      CREATE TABLE commerce_refund_approval(id text PRIMARY KEY,payment_id text NOT NULL,
        status text NOT NULL,response jsonb);
      CREATE TABLE commerce_refund_execution(request_key text,approval_id text);
      CREATE TABLE order_payment_collection(payment_collection_id text,
        order_id text,deleted_at timestamptz);
      CREATE TABLE commerce_outbox(event_id text PRIMARY KEY,business_key text UNIQUE);
    `)
    await db.query(`INSERT INTO payment VALUES
      ('p1','pc1','pp_payment-simulator_payment-simulator',NULL),
      ('p2','pc2','pp_payment-simulator_payment-simulator',NULL),
      ('p3','pc3','pp_payment-simulator_payment-simulator',NULL),
      ('p4','pc4','pp_payment-simulator_payment-simulator',NULL),
      ('p5','pc5','pp_payment-simulator_payment-simulator',NULL);
      INSERT INTO order_payment_collection VALUES ('pc1','o1',NULL),('pc3','o3',NULL),('pc4','o4',NULL);
      INSERT INTO capture VALUES
        ('c1','p1',now()-interval '15 minutes',NULL),
        ('c2','p2',now()-interval '15 minutes',NULL),
        ('c5','p5',now(),NULL);
      INSERT INTO refund VALUES
        ('r3','p3',now()-interval '15 minutes','succeeded',NULL,'key3'),
        ('r4','p4',now()-interval '15 minutes','succeeded',NULL,'key4');
      INSERT INTO commerce_refund_approval VALUES
        ('a3','p3','completed','{"refund_id":"r3"}'),
        ('a4','p4','pending',NULL);
      INSERT INTO commerce_refund_execution VALUES ('key3','a3'),('key4','a4');
      INSERT INTO commerce_outbox VALUES ('event1','payment.captured:c1');
    `)
    let gaps=await detectPaymentOutboxGap(db,5)
    assert.deepEqual(gaps.map(({kind,movement_id,reason})=>[kind,movement_id,reason]),[
      ['payment.captured','c2','missing_or_ambiguous_order_link'],
      ['payment.refunded','r3','ready_unprojected']
    ])
    await db.query("INSERT INTO commerce_outbox VALUES ('event3','payment.refunded:r3')")
    gaps=await detectPaymentOutboxGap(db,5)
    assert.deepEqual(gaps.map(({movement_id})=>movement_id),['c2'])
  } finally {
    await db.query('RESET search_path')
    await db.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
    await db.end()
  }
})
