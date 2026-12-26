import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {readFileSync} from 'node:fs'
import test from 'node:test'
import pg from 'pg'
import {valid} from './publish.js'

test('checkout receipt and projected events commit or roll back together',async()=>{
  assert(process.env.DATABASE_URL?.includes('127.0.0.1'))
  const schema='relay_test_'+randomUUID().replaceAll('-','')
  const db=new pg.Client({connectionString:process.env.DATABASE_URL})
  await db.connect()
  try {
    await db.query(`CREATE SCHEMA ${schema}`)
    await db.query(`SET search_path TO ${schema}`)
    await db.query(`
      CREATE TABLE commerce_idempotency(scope text NOT NULL,request_key text NOT NULL,
        status text NOT NULL,response jsonb,response_status integer);
      CREATE TABLE "order"(id text PRIMARY KEY,created_at timestamptz NOT NULL,currency_code text NOT NULL);
      CREATE TABLE order_item(order_id text NOT NULL,item_id text NOT NULL,version integer NOT NULL,
        quantity numeric NOT NULL,unit_price numeric,deleted_at timestamptz);
      CREATE TABLE order_line_item(id text PRIMARY KEY,unit_price numeric,variant_sku text,
        variant_id text,deleted_at timestamptz);
    `)
    await db.query('BEGIN')
    await db.query(readFileSync(new URL('./install.sql',import.meta.url),'utf8'))
    await db.query('COMMIT')

    async function seed(order,amount){
      await db.query(`INSERT INTO "order"(id,created_at,currency_code)
        VALUES($1,now(),'eur')`,[order])
      await db.query(`INSERT INTO order_line_item(id,variant_sku)
        VALUES($1,$2)`,[order+'-line','SKU-SYNTHETIC'])
      await db.query(`INSERT INTO order_item(order_id,item_id,version,quantity,unit_price)
        VALUES($1,$2,1,2,$3)`,[order,order+'-line',amount])
    }
    async function checkout(order,key){
      await db.query(`INSERT INTO commerce_idempotency(scope,request_key,status,response,response_status)
        VALUES('cart-complete:synthetic',$1,'completed',jsonb_build_object('order_id',$2::text),200)`, [key,order])
    }
    const committed='synthetic-'+randomUUID()
    await seed(committed,12.5)
    await checkout(committed,'commit')
    const peer=new pg.Client({connectionString:process.env.DATABASE_URL})
    await peer.connect()
    try {
      await peer.query(`SET search_path TO ${schema}`)
      const receipts=await peer.query(`SELECT count(*)::int AS n FROM commerce_idempotency
        WHERE response->>'order_id'=$1`,[committed])
      const events=await peer.query(`SELECT body,event_id FROM commerce_outbox
        WHERE business_key=$1`,[`completed:${committed}:${committed}-line`])
      assert.equal(receipts.rows[0].n,1)
      assert.equal(events.rowCount,1)
      assert.equal(events.rows[0].body.payload.amount_minor,2500)
      assert(valid({...events.rows[0].body,event_id:events.rows[0].event_id}))
      await db.query(`UPDATE commerce_idempotency SET status='completed'
        WHERE response->>'order_id'=$1`,[committed])
      assert.equal((await peer.query('SELECT count(*)::int AS n FROM commerce_outbox')).rows[0].n,1)

      const rolledBack='synthetic-'+randomUUID()
      await db.query('BEGIN')
      await seed(rolledBack,7)
      await checkout(rolledBack,'rollback')
      assert.equal((await db.query(`SELECT count(*)::int AS n FROM commerce_outbox
        WHERE body->>'aggregate_id'=$1`,[rolledBack])).rows[0].n,1)
      await db.query('ROLLBACK')
      assert.equal((await peer.query(`SELECT count(*)::int AS n FROM commerce_idempotency
        WHERE response->>'order_id'=$1`,[rolledBack])).rows[0].n,0)
      assert.equal((await peer.query(`SELECT count(*)::int AS n FROM commerce_outbox
        WHERE body->>'aggregate_id'=$1`,[rolledBack])).rows[0].n,0)

      const invalid='synthetic-'+randomUUID()
      await seed(invalid,-1)
      await assert.rejects(checkout(invalid,'invalid'),/unsupported checkout line/)
      assert.equal((await peer.query(`SELECT count(*)::int AS n FROM commerce_idempotency
        WHERE response->>'order_id'=$1`,[invalid])).rows[0].n,0)
      assert.equal((await peer.query('SELECT count(*)::int AS n FROM commerce_outbox')).rows[0].n,1)
    } finally { await peer.end() }
  } finally {
    await db.query('RESET search_path')
    await db.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
    await db.end()
  }
})
