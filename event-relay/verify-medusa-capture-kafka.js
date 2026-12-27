import assert from 'node:assert/strict'
import {execFileSync,spawn} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {once} from 'node:events'
import {readFileSync} from 'node:fs'
import {createServer} from 'node:net'
import {setTimeout as sleep} from 'node:timers/promises'
import {Kafka,logLevel} from 'kafkajs'
import pg from 'pg'
import {publishOne} from './publish.js'
import {receive} from './receive.js'

const url=new URL(process.env.DATABASE_URL)
assert.equal(url.hostname,'127.0.0.1')
assert.equal(url.port,'55432')
assert.match(url.pathname,/^\/commerce_capture_api_[a-f0-9]{12}$/)
const captureId=process.env.EXPECTED_CAPTURE_ID
assert.match(captureId,/^[A-Za-z0-9_-]+$/)
const refundId=process.env.EXPECTED_REFUND_ID
assert.match(refundId,/^[A-Za-z0-9_-]+$/)
const db=new pg.Client({connectionString:url.href})
await db.connect()
const probe=createServer().listen(0,'127.0.0.1')
await once(probe,'listening')
const broker='127.0.0.1:'+probe.address().port
await new Promise(resolve=>probe.close(resolve))
const docker=(...args)=>execFileSync('docker',args,{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim()
let container,admin,producer,consumer,financeDb,financeProcess,timer,event
const verifySpring=process.env.VERIFY_SPRING_FINANCE==='1'
const financeSchema='finance_clone_'+randomUUID().replaceAll('-','')
const financeGroup='medusa-capture-finance-'+randomUUID()
const jar=new URL('../finance/target/finance-0.1.0.jar',import.meta.url)
async function startFinance() {
  financeProcess=spawn('java',['-jar',jar.pathname],{env:{...process.env,
    SPRING_DATASOURCE_URL:`jdbc:postgresql://${url.host}${url.pathname}?currentSchema=${financeSchema}`,
    SPRING_DATASOURCE_USERNAME:decodeURIComponent(url.username),
    SPRING_DATASOURCE_PASSWORD:decodeURIComponent(url.password),
    SPRING_KAFKA_BOOTSTRAP_SERVERS:broker,
    SPRING_MAIN_WEB_APPLICATION_TYPE:'none',FINANCE_CONSUME:'true',
    FINANCE_TOPIC:'commerce.payments.v1',FINANCE_GROUP:financeGroup},
    stdio:'ignore'})
}
async function stopFinance() {
  if(financeProcess && financeProcess.exitCode===null && financeProcess.signalCode===null){
    financeProcess.kill('SIGTERM')
    await once(financeProcess,'exit')
  }
  financeProcess=null
}
async function waitForFinance(targetEvent,expectedOffset,expectedCount) {
  for(let n=0;n<80;n++){
    if(financeProcess?.exitCode!==null || financeProcess?.signalCode!==null)throw Error('finance_jvm_exited')
    const rows=await financeDb.query(`SELECT j.id,j.minor_amount,j.currency,j.provider_ref
      FROM finance_inbox i JOIN finance_journal j ON j.source_event=i.event_id
      WHERE i.event_id=$1`,[targetEvent.event_id])
    let offset=null
    try {
      const offsets=await admin.fetchOffsets({groupId:financeGroup,topics:['commerce.payments.v1']})
      offset=offsets[0].partitions[0].offset
    } catch { /* the consumer group may not exist until Spring starts */ }
    if(rows.rowCount===1 && offset===String(expectedOffset)){
      assert.equal(Number(rows.rows[0].minor_amount),Number(targetEvent.body.payload.amount_minor))
      assert.equal(rows.rows[0].currency,targetEvent.body.payload.currency)
      assert.equal(rows.rows[0].provider_ref,targetEvent.body.aggregate_id)
      const {rows:[balance]}=await financeDb.query(`SELECT
        count(*)::int AS legs,
        sum(minor_amount) FILTER (WHERE side='DEBIT') AS debit,
        sum(minor_amount) FILTER (WHERE side='CREDIT') AS credit
        FROM finance_journal_line WHERE journal_id=$1`,[rows.rows[0].id])
      assert.equal(balance.legs,2)
      assert.equal(balance.debit,balance.credit)
      assert.equal((await financeDb.query('SELECT count(*)::int AS n FROM finance_journal')).rows[0].n,expectedCount)
      assert.equal((await financeDb.query('SELECT count(*)::int AS n FROM finance_inbox')).rows[0].n,expectedCount)
      assert.equal((await financeDb.query('SELECT count(*)::int AS n FROM finance_reject')).rows[0].n,0)
      return
    }
    await sleep(500)
  }
  throw Error('finance_journal_timeout')
}
try {
  const {rows:[capturedEvent]}=await db.query(`SELECT event_id,body FROM commerce_outbox
    WHERE business_key=$1 AND topic='commerce.payments.v1'`,['payment.captured:'+captureId])
  const {rows:[refundEvent]}=await db.query(`SELECT event_id,body FROM commerce_outbox
    WHERE business_key=$1 AND topic='commerce.payments.v1'`,['payment.refunded:'+refundId])
  event=capturedEvent
  assert(event && refundEvent)
  assert.equal(event.body.aggregate_id,captureId)
  assert.equal(refundEvent.body.aggregate_id,refundId)
  assert.equal(refundEvent.body.event_type,'payment.refunded')
  if(verifySpring){
    await db.query(`CREATE SCHEMA ${financeSchema}`)
    financeDb=new pg.Client({connectionString:url.href})
    await financeDb.connect()
    await financeDb.query(`SET search_path TO ${financeSchema}`)
    await financeDb.query(readFileSync(new URL('../finance/src/main/resources/finance.sql',import.meta.url),'utf8'))
  }
  // The clone also contains order and refund events. Hold every other row
  // while proving this exact capture event and its replay semantics.
  await db.query("UPDATE commerce_outbox SET available_at=now()+interval '1 hour' WHERE event_id<>$1 AND published_at IS NULL",[event.event_id])
  container=docker('run','--pull=never','--rm','-d','-p',broker+':9092',
    '-e','KAFKA_NODE_ID=1','-e','KAFKA_PROCESS_ROLES=broker,controller',
    '-e','KAFKA_LISTENERS=PLAINTEXT://:9092,CONTROLLER://:9093',
    '-e','KAFKA_ADVERTISED_LISTENERS=PLAINTEXT://'+broker,
    '-e','KAFKA_CONTROLLER_LISTENER_NAMES=CONTROLLER',
    '-e','KAFKA_CONTROLLER_QUORUM_VOTERS=1@localhost:9093',
    '-e','KAFKA_OFFSETS_TOPIC_REPLICATION_FACTOR=1',
    '-e','KAFKA_GROUP_INITIAL_REBALANCE_DELAY_MS=0',
    '-e','KAFKA_HEAP_OPTS=-Xms128m -Xmx256m','apache/kafka:4.1.2')
  for(let n=0;n<60;n++){
    if(docker('logs','--tail','40',container).includes('Kafka Server started'))break
    await sleep(500)
  }
  const kafka=new Kafka({brokers:[broker],logLevel:logLevel.NOTHING})
  admin=kafka.admin()
  producer=kafka.producer({allowAutoTopicCreation:false})
  consumer=kafka.consumer({groupId:'medusa-capture-clone'})
  await admin.connect()
  await admin.createTopics({topics:[{topic:'commerce.payments.v1',numPartitions:1,replicationFactor:1}],waitForLeaders:true})
  await producer.connect()
  if(verifySpring)await startFinance()
  await assert.rejects(publishOne(db,producer,()=>{throw Error('after_ack')}),/after_ack/)
  const pending=await db.query('SELECT attempts,published_at FROM commerce_outbox WHERE event_id=$1',[event.event_id])
  assert.equal(pending.rows[0].attempts,1)
  assert.equal(pending.rows[0].published_at,null)
  await db.query('UPDATE commerce_outbox SET available_at=now() WHERE event_id=$1',[event.event_id])
  assert(await publishOne(db,producer))
  assert.equal(await publishOne(db,producer),false)
  await consumer.connect()
  await consumer.subscribe({topic:'commerce.payments.v1',fromBeginning:true})
  const results=[]
  await new Promise((resolve,reject)=>{
    timer=setTimeout(()=>reject(Error('consumer_timeout')),40000)
    consumer.run({autoCommit:false,eachMessage:async record=>{
      try {
        const body=JSON.parse(record.message.value.toString())
        assert.equal(body.event_id,event.event_id)
        assert.equal(body.aggregate_id,captureId)
        results.push(await receive(db,record))
        await consumer.commitOffsets([{topic:record.topic,partition:record.partition,
          offset:String(BigInt(record.message.offset)+1n)}])
        if(results.length===2)resolve()
      } catch(error){reject(error)}
    }}).catch(reject)
  })
  await consumer.stop()
  assert.deepEqual(results,['accepted','duplicate'])
  assert.equal((await db.query('SELECT count(*)::int AS n FROM commerce_inbox WHERE event_id=$1',[event.event_id])).rows[0].n,1)
  const offsets=await admin.fetchOffsets({groupId:'medusa-capture-clone',topics:['commerce.payments.v1']})
  assert.equal(offsets[0].partitions[0].offset,'2')
  if(verifySpring){
    await waitForFinance(event,2,1)
    await stopFinance()
    await startFinance()
    const body={...event.body,event_id:event.event_id}
    await producer.send({topic:'commerce.payments.v1',acks:-1,messages:[{
      key:JSON.stringify([body.tenant_id,body.aggregate_id]),value:JSON.stringify(body)}]})
    await waitForFinance(event,3,1)
    await db.query("UPDATE commerce_outbox SET available_at=now() WHERE event_id=$1",[refundEvent.event_id])
    await assert.rejects(publishOne(db,producer,()=>{throw Error('refund_after_ack')}),/refund_after_ack/)
    const pendingRefund=await db.query('SELECT attempts,published_at FROM commerce_outbox WHERE event_id=$1',[refundEvent.event_id])
    assert.equal(pendingRefund.rows[0].attempts,1)
    assert.equal(pendingRefund.rows[0].published_at,null)
    await db.query('UPDATE commerce_outbox SET available_at=now() WHERE event_id=$1',[refundEvent.event_id])
    assert(await publishOne(db,producer))
    await waitForFinance(refundEvent,5,2)
  }
  console.log(JSON.stringify({result:'PASS',medusa_capture_to_kafka:true,
    broker_ack_replayed:true,inbox_rows:1,consumer_offset:2,
    spring_journal_balanced:verifySpring,spring_restart_replay_offset:verifySpring?3:null,
    spring_refund_journal_balanced:verifySpring,spring_refund_replay_offset:verifySpring?5:null}))
} finally {
  clearTimeout(timer)
  await stopFinance()
  await Promise.allSettled([consumer?.disconnect(),producer?.disconnect(),admin?.disconnect()])
  if(container)docker('rm','-f',container)
  if(financeDb)await financeDb.end()
  await db.end()
}
