// Invoked by DeliveryTest only, against a one-cent synthetic approval.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {Kafka} from 'kafkajs'
import pg from 'pg'
import {publishOne,reconcileSimulatorPayments} from './publish.js'
const {DATABASE_URL,CORE_TEST_TOKEN,CORE_TEST_REASON,CORE_TEST_ORDER,FINANCE_TOPIC}=process.env
assert.equal(process.env.EXECUTE_SIMULATOR,'1')
assert.match(FINANCE_TOPIC,/^relay_[a-f0-9]{32}\.payments$/)
assert.match(CORE_TEST_REASON,/^finance-drill-[a-f0-9-]{36}$/)
assert.equal(new URL(DATABASE_URL).host,'127.0.0.1:55432')
const db=new pg.Client({connectionString:DATABASE_URL})
await db.connect()
const producer=new Kafka({brokers:['127.0.0.1:29092']}).producer({allowAutoTopicCreation:false})
async function call(path,body,token=CORE_TEST_TOKEN,key=randomUUID(),method='POST'){
  const response=await fetch('http://127.0.0.1:9001'+path,{redirect:'error',method,
    headers:{'Content-Type':'application/json',Authorization:'Bearer '+token,'Idempotency-Key':key},
    body:body?JSON.stringify(body):undefined})
  assert(response.ok,'Medusa '+path.split('?')[0]+' returned '+response.status)
  return response.json()
}
let actor
try {
  const {rows:[a]}=await db.query(`SELECT id,revision,requested_by FROM commerce_refund_approval
    WHERE reason=$1 AND order_id=$2 AND amount_minor=1 AND currency_code='eur' AND status='pending'`,
    [CORE_TEST_REASON,CORE_TEST_ORDER])
  assert(a)
  const email='checker-'+randomUUID()+'@example.invalid'
  const password='Check-'+randomUUID()+'A1!'
  const {invite}=await call('/admin/invites',{email})
  const {rows:[inv]}=await db.query('SELECT token FROM invite WHERE id=$1',[invite.id])
  const reg=await call('/auth/user/emailpass/register',{email,password})
  const {user}=await call('/admin/invites/accept?token='+encodeURIComponent(inv.token),
    {email,first_name:'Simulator',last_name:'Checker'},reg.token)
  actor=user.id
  assert.notEqual(actor,a.requested_by)
  const {token}=await call('/auth/user/emailpass',{email,password})
  await db.query("INSERT INTO commerce_finance_actor(actor_id,role,granted_by) VALUES($1,'refund_approver',$2)",[actor,a.requested_by])
  const base='/admin/refund-approvals/'+a.id
  await call(base+'/approve',{expected_revision:a.revision},token)
  const key='execute-'+a.id
  const first=await call(base+'/execute',{},token,key)
  const replay=await call(base+'/execute',{},token,key)
  assert.equal(first.payment_mode,'local_simulator_only')
  assert(first.refund_id && first.refund_id===replay.refund_id)
  assert.equal((await db.query("SELECT id FROM refund WHERE idempotency_key=$1 AND status='succeeded'",[key])).rowCount,1)
  await db.query('SET search_path TO '+FINANCE_TOPIC.split('.')[0])
  assert.equal(await reconcileSimulatorPayments(db),1)
  assert.equal(await reconcileSimulatorPayments(db),0)
  await producer.connect()
  assert(await publishOne(db,{send:record=>producer.send({...record,topic:FINANCE_TOPIC})}))
  console.log('PASS independent core approval, one simulator refund, execution replay and publication')
} finally {
  await producer.disconnect()
  await db.query('SET search_path TO public')
  if(actor){
    await db.query("DELETE FROM commerce_finance_actor WHERE actor_id=$1 AND role='refund_approver'",[actor])
    await call('/admin/users/'+encodeURIComponent(actor),null,CORE_TEST_TOKEN,randomUUID(),'DELETE')
  }
  await db.end()
}
