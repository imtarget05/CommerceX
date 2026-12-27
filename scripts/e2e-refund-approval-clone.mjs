// Execute a synthetic two-person refund through the live Medusa API on a
// disposable database clone. The caller owns clone creation and cleanup.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import pg from '../app/node_modules/pg/lib/index.js'

const {DATABASE_URL,COMMERCE_API_URL,MEDUSA_E2E_USER_FILE,EXPECTED_CAPTURE_ID}=process.env
assert.equal(new URL(DATABASE_URL).hostname,'127.0.0.1')
assert(EXPECTED_CAPTURE_ID && MEDUSA_E2E_USER_FILE)
const db=new pg.Client({connectionString:DATABASE_URL})
await db.connect()
async function call(path,body,token,key){
  const response=await fetch(COMMERCE_API_URL+path,{method:'POST',headers:{
    'content-type':'application/json',...(token?{authorization:`Bearer ${token}`}:{ }),
    ...(key?{'Idempotency-Key':key}:{})},body:JSON.stringify(body)})
  const data=await response.json()
  assert(response.ok,`${path} returned ${response.status}: ${data.message??'request failed'}`)
  return data
}
try {
  const credentials=JSON.parse(await readFile(MEDUSA_E2E_USER_FILE,'utf8'))
  const admin=(await call('/auth/user/emailpass',credentials)).token
  const {rows:[movement]}=await db.query(`SELECT p.id AS payment_id,opc.order_id,
    b.body->'payload'->>'currency' AS currency,b.body->'payload'->>'amount_minor' AS amount_minor
    FROM capture c JOIN payment p ON p.id=c.payment_id
    JOIN order_payment_collection opc ON opc.payment_collection_id=p.payment_collection_id
    JOIN commerce_outbox b ON b.business_key='payment.captured:'||c.id
    WHERE c.id=$1 AND opc.deleted_at IS NULL`,[EXPECTED_CAPTURE_ID])
  assert(movement && Number(movement.amount_minor)>=1)
  // Medusa auth actors are user IDs; resolve from the API rather than assuming
  // an internal auth table relationship.
  const meResponse=await fetch(COMMERCE_API_URL+'/admin/users/me',{headers:{authorization:`Bearer ${admin}`}})
  assert.equal(meResponse.status,200)
  const requester=(await meResponse.json()).user.id
  await db.query(`INSERT INTO commerce_finance_actor(actor_id,role,granted_by)
    VALUES($1,'refund_requester',$1) ON CONFLICT DO NOTHING`,[requester])
  const email=`refund-clone-${randomUUID()}@example.invalid`
  const password=`Check-${randomUUID()}A1!`
  const {invite}=await call('/admin/invites',{email},admin)
  const {rows:[inv]}=await db.query('SELECT token FROM invite WHERE id=$1',[invite.id])
  const registration=await call('/auth/user/emailpass/register',{email,password})
  const accepted=await call('/admin/invites/accept?token='+encodeURIComponent(inv.token),
    {email,first_name:'Synthetic',last_name:'Reviewer'},registration.token)
  const approver=accepted.user.id
  assert.notEqual(approver,requester)
  const approverToken=(await call('/auth/user/emailpass',{email,password})).token
  await db.query(`INSERT INTO commerce_finance_actor(actor_id,role,granted_by)
    VALUES($1,'refund_approver',$2)`, [approver,requester])
  const requested=await call('/admin/refund-approvals',{
    order_id:movement.order_id,amount_minor:1,reason:'Synthetic clone refund',
  },admin,`request-${randomUUID()}`)
  const id=requested.approval.id
  await call(`/admin/refund-approvals/${id}/approve`,{
    expected_revision:requested.approval.revision},approverToken)
  const key=`execute-${randomUUID()}`
  const first=await call(`/admin/refund-approvals/${id}/execute`,{},approverToken,key)
  const replay=await call(`/admin/refund-approvals/${id}/execute`,{},approverToken,key)
  assert.equal(first.refund_id,replay.refund_id)
  const {rows:[result]}=await db.query(`SELECT a.status AS approval_status,e.status AS execution_status,
    r.status AS refund_status,b.body,count(*) OVER()::int AS event_count
    FROM commerce_refund_approval a JOIN commerce_refund_execution e ON e.approval_id=a.id
    JOIN refund r ON r.id=a.response->>'refund_id'
    JOIN commerce_outbox b ON b.business_key='payment.refunded:'||r.id
    WHERE a.id=$1`,[id])
  assert(result)
  assert.equal(result.approval_status,'completed')
  assert.equal(result.execution_status,'completed')
  assert.equal(result.refund_status,'succeeded')
  assert.equal(result.event_count,1)
  assert.equal(result.body.payload.approval_id,id)
  assert.equal(result.body.payload.order_ref,movement.order_id)
  assert.equal(result.body.payload.amount_minor,1)
  console.log(JSON.stringify({result:'PASS',real_api_refund_outbox:true,
    approval_completed:true,execution_completed:true,replay_idempotent:true,
    projected_refund_id:first.refund_id}))
} finally {
  await db.end()
}
