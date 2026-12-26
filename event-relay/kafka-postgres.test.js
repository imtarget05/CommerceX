import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {readFileSync} from 'node:fs'
import test from 'node:test'
import pg from 'pg'
import {verifyKafka} from './isolated-kafka.js'

test('acknowledged Kafka replay reaches one durable inbox row',async()=>{
  const url=new URL(process.env.DATABASE_URL)
  assert.equal(url.hostname,'127.0.0.1')
  assert(['finance_ci','relay_kafka'].includes(url.pathname.slice(1)))
  const schema='relay_test_'+randomUUID().replaceAll('-','')
  const db=new pg.Client({connectionString:process.env.DATABASE_URL})
  await db.connect()
  try {
    await db.query(`CREATE SCHEMA ${schema}`)
    await db.query(`SET search_path TO ${schema}`)
    const install=readFileSync(new URL('./install.sql',import.meta.url),'utf8')
    const outbox=install.match(/CREATE TABLE IF NOT EXISTS commerce_outbox \([\s\S]*?\);/)
    assert(outbox,'production outbox table definition missing')
    await db.query(outbox[0])
    await db.query(readFileSync(new URL('./inbox.sql',import.meta.url),'utf8'))
    const order='synthetic-'+randomUUID()
    const body={schema_version:1,source:'commercex',tenant_id:'commerce-demo',
      event_type:'order.completed',event_time:new Date().toISOString(),
      aggregate_version:1,aggregate_id:order,correlation_id:order,
      payload:{order_id:order,line_id:'synthetic-line',sku_id:'synthetic-sku',
        quantity:1,amount_minor:1250,currency:'EUR'}}
    await db.query(`INSERT INTO commerce_outbox(event_id,business_key,topic,body)
      VALUES($1,$2,'commerce.orders.v1',$3::jsonb)`,
      [randomUUID(),order,JSON.stringify(body)])
    await verifyKafka(db,order)
  } finally {
    await db.query('RESET search_path')
    await db.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
    await db.end()
  }
})
