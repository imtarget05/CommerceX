import assert from 'node:assert/strict'
import {fork} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {once} from 'node:events'
import {readFileSync} from 'node:fs'
import test from 'node:test'
import pg from 'pg'
import {publishOne} from './publish.js'
import {receive} from './receive.js'

const schemaArg=process.argv.find(value=>value.startsWith('--crash-child='))

if(schemaArg){
  const schema=schemaArg.split('=')[1]
  assert.match(schema,/^relay_test_[a-f0-9]{32}$/)
  const db=new pg.Client({connectionString:process.env.DATABASE_URL})
  await db.connect()
  try {
    await db.query(`SET search_path TO ${schema}`)
    await publishOne(db,{send:record=>new Promise((resolve,reject)=>
      process.send({record},error=>error?reject(error):resolve()))},()=>process.exit(73))
    process.exitCode=1
  } finally { await db.end() }
} else {
  test('a post-send process exit replays once into the durable inbox',async()=>{
    assert(process.env.DATABASE_URL?.includes('127.0.0.1'))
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
      const eventId=randomUUID(), ref='synthetic-'+randomUUID()
      const order='synthetic-'+randomUUID()
      const body={schema_version:1,source:'commercex',tenant_id:'commerce-demo',
        event_type:'payment.captured',event_time:new Date().toISOString(),
        aggregate_version:1,aggregate_id:ref,correlation_id:order,
        payload:{attempt_id:'synthetic-attempt',provider_ref:ref,order_ref:order,
          currency:'EUR',amount_minor:1250}}
      await db.query(`INSERT INTO commerce_outbox(event_id,business_key,topic,body)
        VALUES($1,$2,'commerce.payments.v1',$3::jsonb)`,[eventId,ref,JSON.stringify(body)])
      const child=fork(new URL(import.meta.url),[`--crash-child=${schema}`],
        {execArgv:[],stdio:['ignore','ignore','ignore','ipc']})
      const messagePromise=once(child,'message')
      const exitPromise=once(child,'exit')
      const [message]=await messagePromise
      const [code]=await exitPromise
      assert.equal(code,73)
      const first=message.record
      assert.equal(first.messages[0].key,JSON.stringify(['commerce-demo',ref]))
      let state=(await db.query('SELECT attempts,published_at,lease FROM commerce_outbox')).rows[0]
      assert.equal(state.attempts,1)
      assert.equal(state.published_at,null)
      assert(state.lease)
      await db.query('UPDATE commerce_outbox SET available_at=now()')
      const sent=[]
      assert.equal(await publishOne(db,{send:async record=>sent.push(record)}),true)
      assert.equal(await publishOne(db,{send:async record=>sent.push(record)}),false)
      state=(await db.query('SELECT attempts,published_at,lease FROM commerce_outbox')).rows[0]
      assert.equal(state.attempts,2)
      assert(state.published_at)
      assert.equal(state.lease,null)
      assert.equal(sent.length,1)
      const incoming=(record,offset)=>({topic:record.topic,partition:0,
        message:{offset:String(offset),value:Buffer.from(record.messages[0].value)}})
      assert.equal(await receive(db,incoming(first,0)),'accepted')
      assert.equal(await receive(db,incoming(sent[0],1)),'duplicate')
      const conflict={...sent[0],messages:[{...sent[0].messages[0],
        value:JSON.stringify({...JSON.parse(sent[0].messages[0].value),correlation_id:'different'})}]}
      assert.equal(await receive(db,incoming(conflict,2)),'conflict')
      assert.equal((await db.query('SELECT count(*)::int AS n FROM commerce_inbox')).rows[0].n,1)
      assert.equal((await db.query('SELECT count(*)::int AS n FROM commerce_event_conflicts')).rows[0].n,1)
    } finally {
      await db.query('RESET search_path')
      await db.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
      await db.end()
    }
  })
}
