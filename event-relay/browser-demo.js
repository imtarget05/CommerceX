import {createServer} from 'node:http'
import {readFileSync,mkdirSync} from 'node:fs'
import {once} from 'node:events'
import {createRequire} from 'node:module'
import assert from 'node:assert/strict'

export async function storefront() {
  const files = new Map([['/', ['text/html','index.html']], ['/checkout.js',['text/javascript','checkout.js']]])
  let config, origin
  const server = createServer((req,res)=>{
    if(!config || req.method!=='GET'|| req.headers.host!==new URL(origin).host) return res.writeHead(403).end()
    const file=files.get(req.url)
    if(!file && !(req.url==='/config.json' && config))return res.writeHead(404).end()
    res.writeHead(200,{'Content-Type':(file?.[0]??'application/json')+'; charset=utf-8',
      'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',
      'Content-Security-Policy':"default-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'; connect-src 'self' "+config.base})
    res.end(file?readFileSync(new URL('../web/'+file[1],import.meta.url)):JSON.stringify(config))
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  origin='http://127.0.0.1:'+server.address().port
  function configure(base,key) {
    assert.match(base,/^http:\/\/127\.0\.0\.1:\d+$/)
    config={base,key}
  }
  return {origin, configure, close:()=>server.close(), async run(base,key,db){
    configure(base,key)
    const {chromium}=createRequire(import.meta.url)('playwright')
    const browser=await chromium.launch({channel:'chrome'})
    try {
      for(const width of [1280,390]){
        const page=await browser.newPage({viewport:{width,height:860}})
        await page.goto(origin)
        await page.locator('#buy').click({timeout:12000})
        await page.waitForFunction(()=>document.querySelector('#receipt').textContent.startsWith('order_'))
        const id=await page.locator('#receipt').textContent()
        await page.locator('#repeat').click()
        await page.getByText('Gửi lại thành công',{exact:false}).waitFor()
        assert.equal(await page.locator('#receipt').textContent(),id)
        assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
        const result=await db.query(`SELECT count(*)::int AS links,
          (SELECT count(*)::int FROM commerce_outbox WHERE body->>'aggregate_id'=$1) AS intents
          FROM order_cart WHERE cart_id=(SELECT cart_id FROM order_cart WHERE order_id=$1 AND deleted_at IS NULL)
          AND deleted_at IS NULL`,[id])
        assert.deepEqual(result.rows,[{links:1,intents:1}])
        assert.equal((await page.request.get(base+'/store/products')).status(),400)
        assert.equal((await page.request.get(base+'/admin/orders')).status(),401)
        if(process.env.COMMERCE_SCREENSHOTS){
          const directory=process.env.COMMERCE_SCREENSHOTS
          mkdirSync(directory,{recursive:true})
          await page.screenshot({path:directory+'/checkout-'+width+'.png',fullPage:true,
            mask:[page.locator('#receipt')],maskColor:'#c2e7df'})
        }
        console.log('PASS browser width',width,'checkout, replay, one order, one intent, denied 400/401')
        await page.close()
      }
    } finally {await browser.close()}
  }}
}
