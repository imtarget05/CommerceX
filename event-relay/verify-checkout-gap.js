import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import pg from 'pg'
import {recoverCheckout} from './recover-checkout.js'
import {valid, reconcileCancellations} from './publish.js'
import {checkHealth, runWorker} from './worker.js'

const url = new URL(process.env.DATABASE_URL)
assert.equal(url.host, '127.0.0.1:55432')
assert.equal(url.pathname, '/medusa')
const db = new pg.Client({connectionString:url.href})
await db.connect()
try {
  await db.query('BEGIN')
  await db.query('SET LOCAL search_path TO pg_temp')
  await db.query(`CREATE TEMP TABLE commerce_idempotency (LIKE public.commerce_idempotency INCLUDING ALL);
    CREATE TEMP TABLE order_cart AS
      SELECT c.* FROM public.order_cart c JOIN public."order" o ON o.id=c.order_id
      JOIN public.order_item i ON i.order_id=o.id AND i.version=o.version
      JOIN public.order_line_item l ON l.id=i.item_id
      WHERE c.deleted_at IS NULL AND o.deleted_at IS NULL AND i.deleted_at IS NULL
        AND l.deleted_at IS NULL AND l.variant_id IS NOT NULL AND o.currency_code='eur' AND i.unit_price IS NULL AND l.unit_price=10 AND o.version=1
      LIMIT 1;
    CREATE TEMP TABLE "order" AS SELECT o.* FROM public."order" o JOIN order_cart c ON o.id=c.order_id;
    CREATE TEMP TABLE order_item AS SELECT i.* FROM public.order_item i JOIN "order" o
      ON i.order_id=o.id AND i.version=o.version WHERE i.deleted_at IS NULL;
    CREATE TEMP TABLE order_line_item AS SELECT l.* FROM public.order_line_item l JOIN order_item i ON i.item_id=l.id;
    INSERT INTO order_item(order_id,version,item_id,quantity,unit_price)
      SELECT order_id,version,'fixture-line',1,42 FROM order_item LIMIT 1;
    INSERT INTO order_line_item(id,variant_id,unit_price) VALUES ('fixture-line','fixture-sku',11)`)
  for (const file of ['install.sql','inbox.sql']) {
    await db.query(readFileSync(new URL(file,import.meta.url),'utf8').replaceAll('commerce_checkout_intent()', 'pg_temp.commerce_checkout_intent()'))
  }
  const claim = await db.query(`INSERT INTO commerce_idempotency(scope,request_key,status)
    SELECT 'cart-complete:'||cart_id,'synthetic-key','processing' FROM order_cart`)
  assert.equal(claim.rowCount,1)
  assert.equal(await recoverCheckout(db),0)
  await db.query("UPDATE commerce_idempotency SET updated_at=now()-interval '6 minutes'")
  assert.equal((await checkHealth(db)).gap.length,1)
  await db.query('SAVEPOINT ambiguous')
  await db.query('INSERT INTO order_cart SELECT * FROM order_cart')
  assert.equal(await recoverCheckout(db),0)
  await db.query('ROLLBACK TO ambiguous')
  // Simulate an edit between Medusa commit and stale-claim recovery.
  await db.query(`UPDATE "order" SET version=2;
    INSERT INTO order_item(order_id,version,item_id,quantity,unit_price)
      SELECT order_id,2,'edited-line',1,81 FROM order_item LIMIT 1;
    INSERT INTO order_line_item(id,variant_id,unit_price) VALUES ('edited-line','new-sku',81)`)
  await db.query('SAVEPOINT no_original')
  await db.query('DELETE FROM order_item WHERE version=1')
  await assert.rejects(recoverCheckout(db), /missing original order revision/)
  await db.query('ROLLBACK TO no_original')
  await db.query('SAVEPOINT repair')
  assert.equal(await recoverCheckout(db),1)
  assert.equal((await db.query('SELECT * FROM commerce_outbox')).rowCount,2)
  await db.query('ROLLBACK TO repair')
  assert.equal((await db.query('SELECT * FROM commerce_checkout_snapshot')).rowCount,0)
  assert.equal((await db.query('SELECT * FROM commerce_outbox')).rowCount,0)
  assert.equal((await checkHealth(db)).gap.length,1)
  const sent = [], alerts = []
  const producer = {send: async record => sent.push(JSON.parse(record.messages[0].value))}
  const options = {recoverCheckouts:true, maxIterations:2, pollInterval:1, onAlert:a=>alerts.push(a)}
  await runWorker(db, producer, options)
  assert.equal(sent.length,2)
  assert.deepEqual(sent.map(e=>e.payload.amount_minor).sort((a,b)=>a-b),[1000,4200])
  assert.equal(new Set(sent.map(e=>e.event_id)).size,2)
  assert(sent.every(e=>e.aggregate_version===1 && e.payload.revision===1))
  assert.equal(await recoverCheckout(db),0)
  assert.equal(alerts.length,0)
  await db.query(`UPDATE order_item SET deleted_at=now() WHERE version=1;
    UPDATE commerce_idempotency SET status='completed'`)
  assert.equal((await checkHealth(db)).gap.length,0)
  assert.equal((await db.query('SELECT * FROM commerce_outbox')).rowCount,2)
  await db.query("DELETE FROM commerce_outbox WHERE body->'payload'->>'line_id'='fixture-line'")
  await db.query("UPDATE commerce_outbox SET published_at=NULL, available_at=now()-interval '7 minutes'")
  const report = await checkHealth(db,5)
  assert.deepEqual(report.gap.map(row=>row.item_id),['fixture-line'])
  assert.equal(report.stuck.length,1)
  assert.equal((await checkHealth(db,10)).stuck.length,0)
  await runWorker(db, producer, {...options,maxIterations:1})
  assert.equal(alerts.length,1)
  assert.equal(alerts[0].gapCount,1)
  // Replay actual successful local claims against read-only source views.
  await db.query(`TRUNCATE commerce_idempotency,commerce_checkout_snapshot,commerce_outbox;
    DROP TABLE pg_temp.order_item,pg_temp.order_line_item,pg_temp."order";
    CREATE TEMP VIEW order_item AS SELECT * FROM public.order_item;
    CREATE TEMP VIEW order_line_item AS SELECT * FROM public.order_line_item;
    CREATE TEMP VIEW "order" AS SELECT * FROM public."order"`)
  const replay = await db.query(`INSERT INTO commerce_idempotency(scope,request_key,status,response,response_status)
    SELECT scope,request_key,status,response,response_status FROM public.commerce_idempotency
    WHERE scope LIKE 'cart-complete:%' AND status='completed' AND response_status=200`)
  assert(replay.rowCount>0)
  const expected = await db.query(`SELECT DISTINCT o.id,oi.item_id, o.version,
      (coalesce(oi.unit_price,l.unit_price)*oi.quantity*
        CASE WHEN upper(o.currency_code)='VND' THEN 1 ELSE 100 END)::bigint AS cents
    FROM commerce_idempotency i
    JOIN "order" o ON o.id=i.response->>'order_id'
    JOIN order_item oi ON oi.order_id=o.id AND oi.version=1
    JOIN order_line_item l ON l.id=oi.item_id`)
  const projected = await db.query('SELECT * FROM commerce_outbox')
  assert.equal(projected.rowCount,expected.rowCount)
  assert.equal(await reconcileCancellations(db),0)
  await db.query('UPDATE commerce_outbox SET published_at=now()')
  const cancelled = await db.query(`SELECT DISTINCT o.id,oi.item_id,o.version
    FROM commerce_idempotency i JOIN "order" o ON o.id=i.response->>'order_id'
    JOIN order_item oi ON oi.order_id=o.id AND oi.version=1
    WHERE o.status='canceled' AND o.canceled_at IS NOT NULL AND o.deleted_at IS NULL`)
  assert.equal(await reconcileCancellations(db),cancelled.rowCount)
  assert.equal(await reconcileCancellations(db),0)
  const reversals = await db.query("SELECT * FROM commerce_outbox WHERE business_key LIKE 'cancelled:%'")
  const reverseByKey = new Map(reversals.rows.map(e=>[e.business_key,e]))
  const byKey = new Map(projected.rows.map(e=>[e.business_key,e]))
  for (const line of expected.rows) {
    const e = byKey.get('completed:'+line.id+':'+line.item_id)
    assert(e && valid({...e.body,event_id:e.event_id}))
    assert.equal(e.body.aggregate_version,1)
    assert.equal(e.body.payload.amount_minor,Number(line.cents))
  }
  for (const line of cancelled.rows) {
    const suffix = line.id+':'+line.item_id
    const reversal = reverseByKey.get('cancelled:'+suffix)
    assert(reversal && valid({...reversal.body,event_id:reversal.event_id}))
    const original = byKey.get('completed:'+suffix)
    assert.notEqual(reversal.event_id,original.event_id)
    assert.deepEqual(reversal.body.payload,{...original.body.payload,revision:Math.max(2,line.version)})
  }
  const audit = () => db.query(readFileSync(new URL('audit-checkouts.sql',import.meta.url),'utf8'))
  const clean = await audit()
  assert.equal(clean.rowCount,expected.rowCount)
  assert(clean.rows.every(r=>r.outcome==='published'))
  await db.query('SAVEPOINT legacy')
  await db.query('TRUNCATE commerce_checkout_snapshot')
  const [drift,missing,pending] = clean.rows
  await db.query("UPDATE commerce_outbox SET body=jsonb_set(body,'{payload,amount_minor}','-1') WHERE event_id=$1",[drift.event_id])
  await db.query('DELETE FROM commerce_outbox WHERE event_id=$1',[missing.event_id])
  await db.query('UPDATE commerce_outbox SET published_at=NULL WHERE event_id=$1',[pending.event_id])
  await db.query("INSERT INTO commerce_outbox(business_key,topic,body) VALUES ('completed:extra:line','commerce.orders.v1','{}')")
  const dirty = await audit()
  assert.deepEqual(dirty.rows.map(r=>r.outcome).filter(v=>v!=='published').sort(),
    ['conflict','missing','pending','unexpected'])
  const replayLegacy = () => db.query("UPDATE commerce_idempotency SET status='completed' WHERE status='completed'")
  await replayLegacy()
  assert.deepEqual((await audit()).rows,dirty.rows,'legacy status rewrite must not enqueue historical lines')
  await db.query('SAVEPOINT other_key')
  await assert.rejects(db.query(`INSERT INTO commerce_idempotency(scope,request_key,status,response,response_status)
    SELECT scope,'fixture-retry','completed',response,200 FROM commerce_idempotency
    WHERE response->>'order_id'=(SELECT body->>'aggregate_id' FROM commerce_outbox WHERE event_id=$1) LIMIT 1`,
    [drift.event_id]), /legacy checkout intents require review/)
  await db.query('ROLLBACK TO other_key')
  assert.deepEqual((await audit()).rows,dirty.rows)
  await db.query('ROLLBACK TO legacy')
  assert.deepEqual((await audit()).rows,clean.rows)
  console.log('PASS migration audit: conflict, missing, pending, unexpected, no historical replay')
  console.log('PASS cancellation reversal and replay',cancelled.rowCount)
  console.log('Orders with later revisions',new Set(expected.rows.filter(r=>r.version>1).map(r=>r.id)).size)
  assert.equal((await checkHealth(db)).gap.length,0)
  console.log('PASS historical claim replay',replay.rowCount,'claims',projected.rowCount,'original lines')
  console.log('PASS fresh/ambiguous skips, stale recovery, atomic rollback, two lines, replay, partial gap and SLA alert')
} finally {
  await db.query('ROLLBACK')
  await db.end()
}
