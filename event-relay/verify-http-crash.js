import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {execFileSync,spawn,spawnSync} from 'node:child_process'
import {once} from 'node:events'
import {cpSync,mkdirSync,mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {setTimeout as sleep} from 'node:timers/promises'
import {createServer} from 'node:net'
import {performance} from 'node:perf_hooks'
import pg from 'pg'
import {recoverCheckout} from './recover-checkout.js'
import {verifyKafka} from './isolated-kafka.js'
import {checkHealth} from './worker.js'

const root=fileURLToPath(new URL('../',import.meta.url))
const source=new URL(process.env.DATABASE_URL)
assert.equal(source.host,'127.0.0.1:55432')
assert.equal(source.pathname,'/medusa')
const containers=[]
const staging=mkdtempSync(root+'app/apps/backend/.medusa/crash-')
const cwd=staging+'/server'
const key='crash-'+randomUUID()
const docker=(...args)=>execFileSync('docker',args,{encoding:'utf8'}).trim()
function launch(image,port,...options) {
  const id=docker('run','--pull=never','--rm','-d','-p','127.0.0.1::'+port,...options,image)
  containers.push(id)
  return Number(docker('port',id,String(port)).split(':').pop())
}
let db,child,apiKey,base
async function start() {
  const probe=createServer().listen(0,'127.0.0.1')
  await once(probe,'listening')
  const port=probe.address().port
  await new Promise(resolve=>probe.close(resolve))
  base='http://127.0.0.1:'+port
  child=spawn(process.execPath,[root+'app/apps/backend/node_modules/@medusajs/cli/cli.js','start','-H','127.0.0.1','-p',String(port)],
    {cwd,env:serverEnv,stdio:['ignore','pipe','pipe']})
  let logs=''
  for(const stream of [child.stdout,child.stderr]) stream.on('data',chunk=>{logs=(logs+chunk).slice(-50000)})
  for(let i=0;i<180;i++){
    if(child.exitCode!==null) throw Error('startup failed '+logs.replace(/\w+:\/\/[^\s]+/g,'[url]').replace(/(secret|password|token)\s*[=:]\s*[^\s,]+/gi,'$1=[redacted]').slice(-1000))
    if((await fetch(base+'/health',{signal:AbortSignal.timeout(1000)}).catch(()=>null))?.ok)return
    await sleep(500)
  }
  throw Error('startup timeout')
}
async function request(path,body,headers={}) {
  const res=await fetch(base+path,{method:body?'POST':'GET',headers:{'x-publishable-api-key':apiKey,
    'content-type':'application/json',...headers},body:body?JSON.stringify(body):undefined,
    redirect:'error',signal:AbortSignal.timeout(45000)})
  if(!res.ok)throw Error(path.split('?')[0]+' HTTP '+res.status)
  return res.json()
}
let serverEnv, ui
try {
  cpSync(root+'app/apps/backend/.medusa/server',cwd,{recursive:true,filter:p=>!p.split('/').pop().startsWith('.env')})
  const file=cwd+'/src/api/store/idempotent-carts/[id]/complete/route.js'
  const original=readFileSync(file,'utf8')
  const marker="const response = { type: 'order', order_id: result.id };"
  assert(original.includes(marker))
  writeFileSync(file,original.replace(marker,marker+'\nif(key === '+JSON.stringify(key)+') process.exit(73);'))
  const password=randomUUID()
  const port=launch('postgres:16-alpine',5432,'-e','POSTGRES_PASSWORD='+password)
  let redis='redis://127.0.0.1:'+launch('redis:7-alpine',6379)
  const redisContainer=containers.at(-1)
  const url='postgresql://postgres:'+password+'@127.0.0.1:'+port+'/postgres'
  const dump=spawnSync('pg_dump',['-h',source.hostname,'-p',source.port,'-U',source.username,'-d','medusa',
    '--no-owner','--no-acl','-Fc'],{env:{PATH:process.env.PATH,PGPASSWORD:decodeURIComponent(source.password)},maxBuffer:100*1024*1024})
  assert.equal(dump.status,0,'source dump failed')
  for(let i=0;i<60;i++){
    db=new pg.Client({connectionString:url})
    if(await db.connect().then(()=>true,()=>false))break
    await sleep(250)
  }
  const restore=spawnSync('pg_restore',['-h','127.0.0.1','-p',String(port),'-U','postgres','-d','postgres',
    '--exit-on-error','--no-owner','--no-acl'],{env:{PATH:process.env.PATH,PGPASSWORD:password},input:dump.stdout})
  if(restore.status)throw Error(restore.stderr.toString().slice(0,300))
  for(const sql of ['install.sql','inbox.sql'])await db.query(readFileSync(new URL(sql,import.meta.url),'utf8'))
  const script = name=>readFileSync(new URL(name,import.meta.url),'utf8')
  const before = await db.query(script('audit-checkouts.sql'))
  assert(before.rowCount>0 && before.rows.every(r=>r.outcome==='missing'))
  await db.query(script('install.sql'))
  assert.deepEqual((await db.query(script('audit-checkouts.sql'))).rows,before.rows)
  await assert.rejects(db.query(`INSERT INTO commerce_idempotency(scope,request_key,status,response,response_status)
    SELECT scope,'legacy-retry','completed',response,200 FROM commerce_idempotency
    WHERE scope LIKE 'cart-complete:%' AND response_status=200 AND status='completed' LIMIT 1`),
    /legacy checkout intents require review/)
  assert.equal((await db.query('SELECT count(*) FROM commerce_outbox')).rows[0].count,'0')
  console.log('PASS fresh migration, repeated install and historical retry blocked',before.rowCount,'legacy lines')
  apiKey=(await db.query("SELECT token FROM api_key WHERE type='publishable' AND revoked_at IS NULL LIMIT 1")).rows[0].token
  if(process.argv.includes('--browser') || process.argv.includes('--demo'))ui=await (await import('./browser-demo.js')).storefront()
  serverEnv={PATH:process.env.PATH,HOME:staging,NODE_ENV:'production',MEDUSA_DISABLE_TELEMETRY:'true',
    DATABASE_URL:url,REDIS_URL:redis,LOCKING_REDIS_URL:redis,EVENTS_REDIS_URL:redis,
    STORE_CORS:ui?.origin??'http://localhost',ADMIN_CORS:'http://localhost',AUTH_CORS:'http://localhost',
    JWT_SECRET:randomUUID(),COOKIE_SECRET:randomUUID()}
  await start()
  const region=(await request('/store/regions')).regions[0]
  const product=(await request('/store/products?limit=10')).products.find(p=>p.variants?.length)
  const {cart}=await request('/store/carts',{region_id:region.id,email:'crash@example.test'})
  await request('/store/carts/'+cart.id+'/line-items',{variant_id:product.variants[0].id,quantity:1})
  const address={first_name:'Demo',last_name:'Crash',address_1:'1 Test',city:'Test',country_code:region.countries[0].iso_2,postal_code:'10000'}
  await request('/store/carts/'+cart.id,{shipping_address:address,billing_address:address})
  const options=await request('/store/shipping-options?cart_id='+cart.id)
  await request('/store/carts/'+cart.id+'/shipping-methods',{option_id:options.shipping_options[0].id})
  const payment=await request('/store/payment-collections',{cart_id:cart.id})
  await request('/store/payment-collections/'+payment.payment_collection.id+'/payment-sessions',{provider_id:'pp_system_default'})
  const complete=()=>request('/store/idempotent-carts/'+cart.id+'/complete',{}, {'Idempotency-Key':key})
  const exited=once(child,'exit')
  await assert.rejects(complete(),e=>e instanceof TypeError)
  assert.equal((await exited)[0],73)
  const linked=await db.query('SELECT order_id FROM order_cart WHERE cart_id=$1 AND deleted_at IS NULL',[cart.id])
  assert.equal(linked.rowCount,1)
  const order=linked.rows[0].order_id
  assert.equal((await db.query('SELECT count(*) FROM commerce_outbox')).rows[0].count,'0')
  writeFileSync(file,original)
  await start()
  const premature=await fetch(base+'/store/idempotent-carts/'+cart.id+'/complete',{
    method:'POST',headers:{'x-publishable-api-key':apiKey,'content-type':'application/json',
      'Idempotency-Key':key},body:'{}',signal:AbortSignal.timeout(45000)})
  assert.equal(premature.status,409,'fresh processing claim must not publish a completed order')
  assert.equal((await db.query('SELECT count(*) FROM commerce_outbox')).rows[0].count,'0')
  assert.equal((await db.query("UPDATE commerce_idempotency SET updated_at=now()-interval '6 minutes' WHERE request_key=$1 AND status='processing'",[key])).rowCount,1)
  const canceled=await db.query(`UPDATE payment SET canceled_at=now()
    WHERE payment_collection_id IN (SELECT payment_collection_id FROM order_payment_collection WHERE order_id=$1)
      AND canceled_at IS NULL RETURNING id`,[order])
  assert.equal(canceled.rowCount,1)
  assert.equal(await recoverCheckout(db),0,'canceled payment must not complete a checkout claim')
  const unconfirmed=await fetch(base+'/store/idempotent-carts/'+cart.id+'/complete',{
    method:'POST',headers:{'x-publishable-api-key':apiKey,'content-type':'application/json',
      'Idempotency-Key':key},body:'{}',signal:AbortSignal.timeout(45000)})
  assert.equal(unconfirmed.status,409)
  assert.equal((await db.query('SELECT count(*) FROM commerce_outbox')).rows[0].count,'0')
  await db.query('UPDATE payment SET canceled_at=NULL WHERE id=$1',[canceled.rows[0].id])
  assert.equal(await recoverCheckout(db),1)
  assert.equal(await recoverCheckout(db),0)
  assert.equal((await complete()).order_id,order)
  assert.equal((await db.query('SELECT order_id FROM order_cart WHERE cart_id=$1 AND deleted_at IS NULL',[cart.id])).rowCount,1)
  assert.equal((await db.query("SELECT event_id FROM commerce_outbox WHERE body->>'aggregate_id'=$1",[order])).rowCount,1)
  await db.query(script('install.sql'))
  const after = await db.query(script('audit-checkouts.sql'))
  assert.deepEqual(after.rows.filter(r=>r.outcome==='missing'),before.rows)
  assert.equal(after.rows.filter(r=>r.outcome==='pending').length,1)
  assert.equal(after.rowCount,before.rowCount+1)
  assert(!(await checkHealth(db)).gap.some(g=>g.order_id===order))
  if(process.argv.includes('--kafka'))await verifyKafka(db,order)
  if(process.argv.includes('--browser'))await ui.run(base,apiKey,db)
  if(process.argv.includes('--restore-drill')){
    // All mutations are on the disposable PostgreSQL clone created above.
    // A post-backup commit demonstrates that a snapshot alone has nonzero RPO.
    await db.query('CREATE TABLE commerce_recovery_probe (marker text PRIMARY KEY)')
    await db.query("INSERT INTO commerce_recovery_probe(marker) VALUES ('before-backup')")
    assert.equal(docker('exec',redisContainer,'redis-cli','SET','commerce:restore:before','present'),'OK')
    const lastSurvivingCommitAt=Date.now()
    const snapshot=spawnSync('pg_dump',['-h','127.0.0.1','-p',String(port),'-U','postgres',
      '-d','postgres','--no-owner','--no-acl','-Fc'],
    {env:{PATH:process.env.PATH,PGPASSWORD:password},maxBuffer:100*1024*1024})
    assert.equal(snapshot.status,0,'disposable database backup failed')
    assert.equal(docker('exec',redisContainer,'redis-cli','SAVE'),'OK')
    const redisRestorePath=staging+'/redis-restore'
    mkdirSync(redisRestorePath)
    docker('cp',redisContainer+':/data/dump.rdb',redisRestorePath+'/dump.rdb')
    await db.query("INSERT INTO commerce_recovery_probe(marker) VALUES ('after-backup')")
    assert.equal(docker('exec',redisContainer,'redis-cli','SET','commerce:restore:after','lost'),'OK')
    const lostCommitAt=Date.now()
    const failedAt=Date.now()
    const recoveryStarted=performance.now()
    const stopped=once(child,'exit')
    child.kill('SIGKILL')
    await stopped
    await db.end()
    db=undefined
    const failedContainer=containers[0]
    docker('rm','-f',failedContainer)
    containers.splice(containers.indexOf(failedContainer),1)
    docker('rm','-f',redisContainer)
    containers.splice(containers.indexOf(redisContainer),1)

    const replacementPort=launch('postgres:16-alpine',5432,'-e','POSTGRES_PASSWORD='+password)
    redis='redis://127.0.0.1:'+launch('redis:7-alpine',6379,'-v',redisRestorePath+':/data')
    const replacementRedisContainer=containers.at(-1)
    const replacementUrl='postgresql://postgres:'+password+'@127.0.0.1:'+replacementPort+'/postgres'
    let connected=false
    for(let i=0;i<60;i++){
      db=new pg.Client({connectionString:replacementUrl})
      connected=await db.connect().then(()=>true,()=>false)
      if(connected)break
      await sleep(250)
    }
    assert(connected,'replacement PostgreSQL did not start')
    const restored=spawnSync('pg_restore',['-h','127.0.0.1','-p',String(replacementPort),
      '-U','postgres','-d','postgres','--exit-on-error','--no-owner','--no-acl'],
    {env:{PATH:process.env.PATH,PGPASSWORD:password},input:snapshot.stdout})
    if(restored.status)throw Error('disposable restore failed: '+restored.stderr.toString().slice(0,300))
    serverEnv.DATABASE_URL=replacementUrl
    for(const name of ['REDIS_URL','LOCKING_REDIS_URL','EVENTS_REDIS_URL'])serverEnv[name]=redis
    await start()
    assert.equal((await complete()).order_id,order)
    const rtoMs=Math.round(performance.now()-recoveryStarted)
    const markers=(await db.query('SELECT marker FROM commerce_recovery_probe ORDER BY marker')).rows.map(r=>r.marker)
    assert.deepEqual(markers,['before-backup'])
    assert.equal(docker('exec',replacementRedisContainer,'redis-cli','GET','commerce:restore:before'),'present')
    assert.equal(docker('exec',replacementRedisContainer,'redis-cli','GET','commerce:restore:after'),'')
    assert.equal((await db.query("SELECT count(*) FROM commerce_outbox WHERE body->>'aggregate_id'=$1",[order])).rows[0].count,'1')
    assert.equal((await db.query('SELECT count(*) FROM order_cart WHERE order_id=$1',[order])).rows[0].count,'1')
    console.log(JSON.stringify({result:'PASS',drill:'disposable_full_stack_postgres_redis_loss',
      rto_ms:rtoMs,observed_rpo_ms:failedAt-lastSurvivingCommitAt,
      lost_commits:1,lost_redis_writes:1,lost_commit_age_ms:failedAt-lostCommitAt,
      retained_order:order,retained_outbox_events:1,source_containers_untouched:true}))
  }
  if(process.argv.includes('--demo')){
    ui.configure(base,apiKey)
    console.log('CommerceX local demo',ui.origin,'(15 min, Ctrl+C to close)')
    await new Promise(resolve=>{
      const timer=setTimeout(stop,15*60*1000)
      function stop(){
        clearTimeout(timer)
        process.off('SIGINT',stop)
        process.off('SIGTERM',stop)
        resolve()
      }
      process.once('SIGINT',stop)
      process.once('SIGTERM',stop)
    })
  }
  console.log('PASS HTTP crash, fresh claim denied, canceled payment denied, one recovered intent, replay same order')
} finally {
  if(child && child.exitCode===null && !child.signalCode){child.kill('SIGKILL');await once(child,'exit')}
  ui?.close()
  await db?.end()
  for(const id of containers.reverse())docker('rm','-f',id)
  rmSync(staging,{recursive:true,force:true})
}
