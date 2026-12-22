import {Kafka,logLevel} from 'kafkajs'
import {execFileSync} from 'node:child_process'
import {createServer} from 'node:net'
import {once} from 'node:events'
import {setTimeout as sleep} from 'node:timers/promises'
import assert from 'node:assert/strict'
import {publishOne} from './publish.js'
import {receive} from './receive.js'

export async function verifyKafka(db,order) {
  const probe=createServer().listen(0,'127.0.0.1')
  await once(probe,'listening')
  const port=probe.address().port
  await new Promise(resolve=>probe.close(resolve))
  const broker='127.0.0.1:'+port
  const docker=(...args)=>execFileSync('docker',args,{encoding:'utf8'}).trim()
  const id=docker('run','--pull=never','--rm','-d','-p',broker+':9092',
    '-e','KAFKA_NODE_ID=1','-e','KAFKA_PROCESS_ROLES=broker,controller',
    '-e','KAFKA_LISTENERS=PLAINTEXT://:9092,CONTROLLER://:9093',
    '-e','KAFKA_ADVERTISED_LISTENERS=PLAINTEXT://'+broker,
    '-e','KAFKA_CONTROLLER_LISTENER_NAMES=CONTROLLER',
    '-e','KAFKA_CONTROLLER_QUORUM_VOTERS=1@localhost:9093',
    '-e','KAFKA_OFFSETS_TOPIC_REPLICATION_FACTOR=1',
    '-e','KAFKA_GROUP_INITIAL_REBALANCE_DELAY_MS=0',
    '-e','KAFKA_HEAP_OPTS=-Xms128m -Xmx256m','apache/kafka:4.1.2')
  const kafka=new Kafka({brokers:[broker],logLevel:logLevel.NOTHING})
  const admin=kafka.admin(), producer=kafka.producer({allowAutoTopicCreation:false})
  const groupId='checkout-recovery',topic='commerce.orders.v1'
  const consumer=kafka.consumer({groupId})
  let timer
  try {
    for(let n=0;n<60;n++){
      if(docker('logs','--tail','40',id).includes('Kafka Server started')) break
      await sleep(500)
    }
    await admin.connect()
    await admin.createTopics({topics:[{topic,numPartitions:1,replicationFactor:1}],waitForLeaders:true})
    await producer.connect()
    await assert.rejects(publishOne(db,producer,()=>{throw Error('after ack')}),/after ack/)
    assert.equal((await db.query("UPDATE commerce_outbox SET available_at=now() WHERE published_at IS NULL AND attempts=1")).rowCount,1)
    assert(await publishOne(db,producer))
    assert.equal(await publishOne(db,producer),false)
    await consumer.connect()
    await consumer.subscribe({topic,fromBeginning:true})
    const results=[]
    await new Promise((resolve,reject)=>{
      timer=setTimeout(()=>reject(Error('consumer timeout')),40000)
      consumer.run({autoCommit:false,eachMessage:async record=>{
        try {
          const body=JSON.parse(record.message.value.toString())
          assert.equal(body.aggregate_id,order)
          results.push(await receive(db,record))
          await consumer.commitOffsets([{topic,partition:record.partition,offset:String(BigInt(record.message.offset)+1n)}])
          if(results.length===2)resolve()
        } catch(e){reject(e)}
      }}).catch(reject)
    })
    await consumer.stop()
    assert.deepEqual(results,['accepted','duplicate'])
    assert.equal((await db.query('SELECT * FROM commerce_inbox JOIN commerce_outbox USING(event_id) WHERE published_at IS NOT NULL')).rowCount,1)
    const offsets=await admin.fetchOffsets({groupId,topics:[topic]})
    assert.equal(offsets[0].partitions[0].offset,'2')
    console.log('PASS Kafka acknowledged replay, 2 deliveries, 1 inbox row, committed offset 2')
  } finally {
    clearTimeout(timer)
    await Promise.allSettled([consumer.disconnect(),producer.disconnect(),admin.disconnect()])
    docker('rm','-f',id)
  }
}
