import {test} from 'node:test'
import assert from 'node:assert/strict'
import {checkHealth,runWorker} from './worker.js'

test('health routes gaps, overdue deliveries and conflicts independently',async()=>{
  const db={query:async(sql,args)=>{
    if(sql.includes('commerce_checkout_snapshot'))return {rows:[{item_id:'line'}]}
    if(sql.includes('make_interval')){
      assert.deepEqual(args,[7])
      return {rows:[{event_id:'stuck'}]}
    }
    assert.match(sql,/commerce_event_conflicts/)
    return {rows:[{reason:'payload_mismatch'}]}
  }}
  const health=await checkHealth(db,7)
  assert.deepEqual(health.gap,[{item_id:'line'}])
  assert.deepEqual(health.stuck,[{event_id:'stuck'}])
  assert.deepEqual(health.conflicts,[{reason:'payload_mismatch'}])
  assert(Number.isFinite(Date.parse(health.checkedAt)))
})
test('worker alerts once per iteration and stops at its limit',async()=>{
  const alerts=[]
  const db={query:async sql=>({rows:sql.includes('commerce_checkout_snapshot')?[{scope:'cart'}]:[]})}
  const result=await runWorker(db,{}, {maxIterations:2,pollInterval:1,onAlert:a=>alerts.push(a)})
  assert.equal(result.iterations,2)
  assert.deepEqual(alerts.map(a=>[a.gapCount,a.stuckCount,a.conflictCount]),[[1,0,0],[1,0,0]])
})
test('configured continuous worker sweeps new payment and cancellation movements each poll',async()=>{
  let payments=0, cancellations=0
  const db={query:async sql=>{
    if(sql.includes("'payment.captured' AS kind")){payments++;return {rowCount:0}}
    if(sql.includes('INSERT INTO commerce_outbox') && sql.includes('order.cancelled')){
      cancellations++;return {rowCount:0}
    }
    return {rows:[]}
  }}
  const result=await runWorker(db,{}, {maxIterations:2,pollInterval:1,
    reconcilePayments:true,reconcileCancelledOrders:true})
  assert.equal(result.iterations,2)
  assert.deepEqual([payments,cancellations],[2,2])
})
test('backlog yields to health and shutdown finishes the in-flight lease',async()=>{
  const shutdown=new AbortController()
  let claimed=0, sent=0, marked=0, checks=0
  const db={query:async sql=>{
    if(sql.includes('SET lease=')){
      claimed++
      assert(claimed<=4)
      return {rows:[{event_id:'event-'+claimed,topic:'commerce.orders.v1',lease:'lease',
        body:{event_type:'order.completed',source:'commercex',schema_version:1,
          aggregate_id:'o',aggregate_version:1,tenant_id:'demo',correlation_id:'c',
          event_time:new Date().toISOString(),payload:{order_id:'o',line_id:'l',sku_id:'s',
            quantity:1,amount_minor:10,currency:'EUR'}}}]}
    }
    if(sql.includes('SET published_at=')){marked++;return {rowCount:1}}
    if(sql.includes('commerce_checkout_snapshot'))checks++
    return {rows:[]}
  }}
  const producer={send:async()=>{if(++sent===4)shutdown.abort()}}
  await runWorker(db,producer,{batchSize:3,signal:shutdown.signal,onPublish:()=>assert.equal(marked,sent)})
  assert.deepEqual([claimed,sent,marked,checks],[4,4,4,1])
})
test('invalid CLI limit cannot silently skip work',async()=>{
  for(const maxIterations of [0,-1,NaN,1.5])await assert.rejects(runWorker({}, {}, {maxIterations}),RangeError)
})
