import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {once} from 'node:events'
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
const db=new pg.Client({connectionString:url.href})
await db.connect()
const probe=createServer().listen(0,'127.0.0.1')
await once(probe,'listening')
const broker='127.0.0.1:'+probe.address().port
await new Promise(resolve=>probe.close(resolve))
const docker=(...args)=>execFileSync('docker',args,{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim()
let container,admin,producer,consumer,timer
try {
  const {rows:[event]}=await db.query(`SELECT event_id,body FROM commerce_outbox
    WHERE business_key=$1 AND topic='commerce.payments.v1'`,['payment.captured:'+captureId])
  assert(event)
  assert.equal(event.body.aggregate_id,captureId)
  // The clone may also contain order events from this API scenario. Hold them
  // while proving the capture event through its own Kafka topic and inbox.
  await db.query("UPDATE commerce_outbox SET available_at=now()+interval '1 hour' WHERE topic<>'commerce.payments.v1' AND published_at IS NULL")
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
  console.log(JSON.stringify({result:'PASS',medusa_capture_to_kafka:true,
    broker_ack_replayed:true,inbox_rows:1,consumer_offset:2}))
} finally {
  clearTimeout(timer)
  await Promise.allSettled([consumer?.disconnect(),producer?.disconnect(),admin?.disconnect()])
  if(container)docker('rm','-f',container)
  await db.end()
}
