import {readFileSync} from 'node:fs'
import {spawnSync} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import assert from 'node:assert/strict'
import pg from 'pg'

const url=new URL(process.env.DATABASE_URL)
assert.equal(url.host,'127.0.0.1:55432')
assert.equal(url.pathname,'/medusa')
const db=new pg.Client({connectionString:url.href})
await db.connect()
const marker='finance-drill-'+randomUUID()
let actor,granted=false
try {
  const {email,password}=JSON.parse(readFileSync('.codex-local/medusa-reconciliation-user.json'))
  const login=await fetch('http://127.0.0.1:9001/auth/user/emailpass',{method:'POST',redirect:'error',
    headers:{'Content-Type':'application/json'},body:JSON.stringify({email,password})})
  assert.equal(login.status,200)
  const {token}=await login.json()
  assert(token)
  actor=(await db.query('SELECT id FROM "user" WHERE email=$1 AND deleted_at IS NULL',[email])).rows[0].id
  const {rows:[order]}=await db.query(`SELECT opc.order_id FROM payment p
    JOIN order_payment_collection opc USING(payment_collection_id)
    JOIN commerce_payment_simulator s ON s.session_id=p.payment_session_id
    JOIN "order" o ON o.id=opc.order_id
    WHERE p.provider_id='pp_payment-simulator_payment-simulator' AND s.status='captured'
    AND p.currency_code='eur' AND p.captured_at IS NOT NULL AND p.deleted_at IS NULL
    AND o.deleted_at IS NULL AND o.canceled_at IS NULL AND opc.deleted_at IS NULL
    AND NOT EXISTS(SELECT 1 FROM commerce_refund_approval a WHERE a.payment_id=p.id)
    ORDER BY p.created_at DESC LIMIT 1`)
  assert(order)
  granted=(await db.query(`INSERT INTO commerce_finance_actor(actor_id,role,granted_by)
    VALUES($1,'refund_requester',$1) ON CONFLICT DO NOTHING`,[actor])).rowCount===1
  const run=spawnSync(process.execPath,['event-relay/drill.js'],{stdio:'inherit',env:{...process.env,
    VERIFY_FINANCE:'1',FINANCE_LOOKUP_TOKEN:token,CORE_TEST_TOKEN:token,CORE_TEST_ORDER:order.order_id,CORE_TEST_REASON:marker}})
  assert.equal(run.status,0)
  const results=await db.query(`SELECT status FROM commerce_refund_approval
    WHERE requested_by=$1 AND reason=$2 AND order_id=$3`,[actor,marker,order.order_id])
  assert.deepEqual(results.rows,[{status:process.env.EXECUTE_SIMULATOR==='1'?'completed':'pending'}])
  console.log('PASS one Medusa simulator request across response loss and retry')
} finally {
  try {
    await db.query("DELETE FROM commerce_refund_approval WHERE reason=$1 AND requested_by=$2 AND status='pending' AND request_key LIKE 'finance-%'",[marker,actor])
  } finally {
    if(granted) await db.query("DELETE FROM commerce_finance_actor WHERE actor_id=$1 AND role='refund_requester' AND granted_by=$1",[actor])
    await db.end()
  }
}
