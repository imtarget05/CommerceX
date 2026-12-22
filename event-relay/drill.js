import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {fork,spawnSync} from 'node:child_process'
import {once} from 'node:events'
import {Kafka,logLevel} from 'kafkajs'
import pg from 'pg'
import {publishOne,reconcileCancellations,reconcileSimulatorPayments} from './publish.js'
import {receive} from './receive.js'
import {getGapReport} from './gap-check.js'

const url=new URL(process.env.DATABASE_URL)
assert.equal(url.hostname,'127.0.0.1')
assert.equal(url.port,'55432')
assert.equal(url.pathname,'/medusa')
const schema=process.argv[2] || 'relay_'+randomUUID().replaceAll('-','')
assert.match(schema,/^relay_[a-f0-9]{32}$/)
const topic=schema+'.orders'
const paymentTopic=schema+'.payments'
const kafka=new Kafka({brokers:['127.0.0.1:29092'],logLevel:logLevel.ERROR})
const db=new pg.Client({connectionString:url.href})
await db.connect()
const producer=kafka.producer({allowAutoTopicCreation:false})
const send={send: record=>producer.send({...record,topic:record.topic==='commerce.payments.v1'?paymentTopic:topic})}
if(process.argv[2]){
  await db.query('SET search_path TO '+schema)
  await producer.connect()
  await publishOne(db,send,()=>process.exit(73))
  throw new Error('no event')
}
const admin=kafka.admin()
const consumer=kafka.consumer({groupId:schema})
let created=false
try {
  await admin.connect()
  created=await admin.createTopics({topics:[topic,paymentTopic].map(topic=>({topic,numPartitions:1,replicationFactor:1}))})
  assert(created)
  await db.query('CREATE SCHEMA '+schema)
  await db.query('SET search_path TO '+schema)
  await db.query('CREATE TABLE commerce_idempotency (LIKE public.commerce_idempotency INCLUDING ALL)')
  for(const table of ['"order"','order_item','order_line_item','order_cart'])
    await db.query('CREATE VIEW '+table+' AS SELECT * FROM public.'+table)
  for(const file of ['install.sql','inbox.sql']) await db.query(readFileSync(new URL(file,import.meta.url),'utf8'))
  const seed=`INSERT INTO commerce_idempotency(scope,request_key,status,response,response_status)
    SELECT 'cart-complete:fixture','test','completed',jsonb_build_object('order_id',o.id),200
    FROM "order" o JOIN order_item i ON i.order_id=o.id AND i.version=o.version
    JOIN order_line_item l ON l.id=i.item_id WHERE i.deleted_at IS NULL AND l.deleted_at IS NULL
    AND o.status='canceled' AND o.canceled_at IS NOT NULL AND o.deleted_at IS NULL AND l.variant_id IS NOT NULL GROUP BY o.id HAVING count(*)=1 LIMIT 1`
  await db.query('BEGIN')
  await db.query(seed)
  await db.query('ROLLBACK')
  assert.equal((await db.query('SELECT * FROM commerce_outbox')).rowCount,0)
  assert.equal((await db.query(seed)).rowCount,1)
  assert.equal(await reconcileCancellations(db),0)
  const child=fork(new URL('./drill.js',import.meta.url),[schema],{execArgv:[]})
  assert.equal((await once(child,'exit'))[0],73)
  assert.equal((await db.query('UPDATE commerce_outbox SET available_at=now() WHERE published_at IS NULL AND attempts=1')).rowCount,1)
  await producer.connect()
  assert(await publishOne(db,send))
  assert.equal(await publishOne(db,send),false)
  const {rows:[row]}=await db.query('SELECT * FROM commerce_outbox')
  const changed={...row.body,event_id:row.event_id,correlation_id:'different'}
  await producer.send({topic,messages:[{value:JSON.stringify(changed)}]})
  await db.query('BEGIN')
  // Exercise two different lines without mutating Medusa's order history.
  await db.query(`INSERT INTO commerce_outbox(business_key,topic,body,published_at)
    SELECT business_key||':extra',topic,jsonb_set(body,'{payload,line_id}',to_jsonb('extra'::text)),published_at
    FROM commerce_outbox WHERE body->>'event_type'='order.completed'`)
  assert.equal(await reconcileCancellations(db),2)
  assert.equal(await reconcileCancellations(db),0)
  await db.query('ROLLBACK')
  const peer=new pg.Client({connectionString:url.href})
  await peer.connect()
  try {
    await peer.query('SET search_path TO '+schema)
    const writes=await Promise.all([reconcileCancellations(db),reconcileCancellations(peer)])
    assert.deepEqual(writes.sort(),[0,1])
    console.log('PASS two-line rollback and concurrent cancellation sweeps',writes)
  } finally {
    await peer.end()
  }
  assert.equal(await reconcileCancellations(db),0)
  assert(await publishOne(db,send))
  for(const table of ['payment','order_payment_collection','capture','commerce_refund_approval','commerce_refund_execution'])
    await db.query('CREATE VIEW '+table+' AS SELECT * FROM public.'+table)
  // Existing failed simulator refunds are soft deleted. Exercise status independently.
  await db.query(`CREATE VIEW refund AS
    SELECT id,payment_id,amount,created_at,status,deleted_at,idempotency_key FROM public.refund
    UNION ALL SELECT 'failed-fixture-'||id,payment_id,amount,created_at,'failed',NULL,NULL
    FROM public.refund WHERE status='succeeded' AND deleted_at IS NULL`)
  await db.query('BEGIN')
  const count=await reconcileSimulatorPayments(db)
  await db.query('ROLLBACK')
  assert(count>1)
  // Recreate the interval after a successful refund but before the approval response.
  // Only the drill schema is changed. Rollback restores the live read-only view.
  await db.query('BEGIN')
  await db.query(`CREATE TABLE late_approval AS SELECT a.id,r.id AS refund_id
    FROM commerce_refund_approval a JOIN commerce_refund_execution e ON e.approval_id=a.id
    JOIN refund r ON r.idempotency_key=e.request_key AND r.payment_id=a.payment_id
    JOIN payment p ON p.id=r.payment_id WHERE a.status='completed' AND r.status='succeeded'
    AND a.response->>'refund_id'=r.id AND p.provider_id='pp_payment-simulator_payment-simulator'
    AND r.deleted_at IS NULL LIMIT 1`)
  assert.equal((await db.query('SELECT * FROM late_approval')).rowCount,1)
  await db.query('DROP VIEW commerce_refund_approval')
  await db.query('CREATE TABLE commerce_refund_approval AS SELECT * FROM public.commerce_refund_approval')
  await db.query("UPDATE commerce_refund_approval SET status='executing',response=NULL WHERE id IN (SELECT id FROM late_approval)")
  assert.equal(await reconcileSimulatorPayments(db),count-1)
  assert.equal((await db.query(`SELECT 1 FROM commerce_outbox b JOIN late_approval l
    ON b.business_key='payment.refunded:'||l.refund_id`)).rowCount,0)
  await db.query(`UPDATE commerce_refund_approval a SET status='completed',
    response=jsonb_build_object('refund_id',l.refund_id) FROM late_approval l WHERE a.id=l.id`)
  assert.equal(await reconcileSimulatorPayments(db),1)
  assert.equal(await reconcileSimulatorPayments(db),0)
  assert.equal((await db.query(`SELECT 1 FROM commerce_outbox b JOIN late_approval l
    ON b.business_key='payment.refunded:'||l.refund_id AND b.body#>>'{payload,approval_id}'=l.id`)).rowCount,1)
  await db.query('ROLLBACK')
  console.log('PASS deferred refund until approval linked, one correlated event on replay')
  assert.equal(await reconcileSimulatorPayments(db),count)
  assert.equal(await reconcileSimulatorPayments(db),0)
  const check=await db.query(`SELECT r.status, count(*)::int AS n,
    count(b.event_id)::int AS emitted FROM refund r JOIN payment p ON p.id=r.payment_id
    JOIN order_payment_collection o USING(payment_collection_id)
    LEFT JOIN commerce_outbox b ON b.business_key='payment.refunded:'||r.id
      AND (b.body->'payload'->>'amount_minor')::numeric=r.amount*100
      AND b.body->'payload'->>'order_ref'=o.order_id
    WHERE p.provider_id='pp_payment-simulator_payment-simulator' AND p.currency_code='eur'
      AND r.deleted_at IS NULL AND o.deleted_at IS NULL GROUP BY r.status`)
  const success=check.rows.find(x=>x.status==='succeeded')
  assert(success.n>0 && success.emitted===success.n && success.n<count)
  assert(check.rows.some(x=>x.status==='failed' && x.n>0))
  assert.equal((await db.query(`SELECT 1 FROM refund r JOIN commerce_outbox b
    ON b.business_key='payment.refunded:'||r.id WHERE r.status IS DISTINCT FROM 'succeeded'`)).rowCount,0)
  for(let i=0;i<count;i++) assert(await publishOne(db,send))
  assert.equal(await publishOne(db,send),false)
  await consumer.connect()
  await consumer.subscribe({topics:[topic,paymentTopic],fromBeginning:true})
  const results=[], payments=[]
  await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(new Error('consumer timeout')),30000)
    consumer.run({autoCommit:false,eachMessage:async record=>{
      try{
        const bucket=record.topic===topic?results:payments
        bucket.push(await receive(db,record))
        await consumer.commitOffsets([{topic:record.topic,partition:record.partition,offset:String(BigInt(record.message.offset)+1n)}])
        if(results.length===4 && payments.length===count){clearTimeout(timer);resolve()}
      }catch(error){clearTimeout(timer);reject(error)}
    }}).catch(reject)
  })
  assert.deepEqual(results,['accepted','duplicate','conflict','accepted'])
  const {rows:[cancel]}=await db.query("SELECT body FROM commerce_inbox WHERE body->>'event_type'='order.cancelled'")
  assert.equal(cancel.body.aggregate_id,row.body.aggregate_id)
  assert.notEqual(cancel.body.event_id,row.event_id)
  assert(cancel.body.aggregate_version>row.body.aggregate_version)
  assert.deepEqual(cancel.body.payload,{...row.body.payload,revision:cancel.body.aggregate_version})
  assert(payments.every(value=>value==='accepted'))
  assert.equal((await db.query('SELECT * FROM commerce_inbox')).rowCount,2+count)
  console.log('PASS payment sweep rollback, replay and Kafka delivery',count,check.rows)
  assert.equal((await db.query('SELECT * FROM commerce_event_conflicts')).rowCount,1)
  console.log('PASS rollback, post-send crash, replay, durable inbox and conflict',results)

  // Gap detection: every completed idempotency must have a corresponding outbox event
  const report = await getGapReport(db)
  assert.equal(report.gap.length, 0, 'checkout-outbox gap detected')
  assert.equal(report.stuck.length, 0, 'stuck outbox events detected')
  assert.equal(report.conflicts.length, 1)
  console.log('PASS no gaps or stuck events, one expected quarantined conflict')
  if (process.env.VERIFY_FINANCE === '1') {
    await consumer.stop()
    const {rows:[{body}]}=await db.query("SELECT body FROM commerce_inbox WHERE body->>'event_type'='payment.captured' LIMIT 1")
    await producer.send({topic:paymentTopic,messages:[
      body,{...body,payload:{...body.payload,attempt_id:'changed'}},{...body,tenant_id:'wrong'}
    ].map(value=>({value:JSON.stringify(value)}))})
    const test=spawnSync('bash',['finance/verify.sh'],{stdio:'inherit',env:{...process.env,
      FINANCE_CONSUME:'true',FINANCE_TOPIC:paymentTopic,EXPECTED_PAYMENTS:String(count)}})
    assert.equal(test.status,0)
    console.log('PASS Spring Kafka journal delivery and conflict quarantine',count)
  }
} finally {
  await consumer.disconnect()
  await producer.disconnect()
  if(created) await admin.deleteTopics({topics:[topic,paymentTopic]})
  await admin.disconnect()
  await db.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE')
  await db.end()
}
