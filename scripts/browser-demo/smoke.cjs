const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const http = require('node:http')
const path = require('node:path')
const {chromium} = require('playwright')

const root = path.resolve(__dirname, '../../public-demo')
const assets = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/style.css', ['style.css', 'text/css; charset=utf-8']],
])

async function main() {
  let server
  let url = process.env.PUBLIC_DEMO_URL?.replace(/\/$/, '')
  if (!url) {
    server = http.createServer(async (request, response) => {
      const asset = assets.get(new URL(request.url, 'http://localhost').pathname)
      if (!asset) { response.writeHead(404); response.end(); return }
      const body = await fs.readFile(path.join(root, asset[0]))
      response.writeHead(200, {'Content-Type': asset[1]})
      response.end(body)
    })
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    url = `http://127.0.0.1:${server.address().port}`
  }
  const browser = await chromium.launch({channel: 'chrome', headless: true})
  try {
    const page = await browser.newPage({viewport: {width: 1440, height: 900}})
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    const initialApi = page.waitForResponse(response => response.url().includes('/api/orders?'))
    await page.goto(url)
    const apiMode = (await initialApi).status() === 200
    if(apiMode)await page.waitForFunction(() => document.querySelector('#source')?.textContent.includes('API + D1'))
    assert.match(await page.title(), /CommerceX/)
    assert.equal(await page.locator('#orders [data-order]').count(), 8)

    await page.click('#new')
    await page.selectOption('#qty', '2')
    await page.click('#drop')
    await page.waitForFunction(() => document.querySelectorAll('#orders [data-order]').length === 9)
    const newId = Number((await page.locator('#detail h2').innerText()).replace('CX-', ''))
    assert.equal(await page.locator(`#orders [data-order="${newId}"]`).count(), 1)
    assert.equal(await page.locator('#detail .badge.pending').count(), 1)
    await page.selectOption('#retryQty', '1')
    await page.click('#retry')
    assert.match(await page.locator('#detail [role="status"]').innerText(), /không khớp/)
    assert.equal(await page.locator('#detail .badge.pending').count(), 1)
    await page.selectOption('#retryQty', '2')
    await page.click('#retry')
    await page.waitForFunction(() => !!document.querySelector('#detail .badge.paid'))
    assert.equal(await page.locator('#detail .badge.paid').count(), 1)

    if(apiMode){
      assert.equal(await page.locator('#refund').count(), 0)
    }else{
      await page.click('#refund')
      await page.click('#confirm')
      assert.equal(await page.locator('#detail .badge.refunded').count(), 1)
      assert.match(await page.locator('#detail').innerText(), /Hoàn tiền/)
    }
    const reloadApi = page.waitForResponse(response => response.url().includes('/api/orders?'))
    await page.reload()
    await reloadApi
    await page.waitForFunction(expected => document.querySelector('#detail h2')?.textContent === `CX-${expected}`, newId)
    assert.equal(await page.locator(`#detail .badge.${apiMode?'paid':'refunded'}`).count(), 1)
    await page.click('#reset')
    await page.click('#confirm')
    await page.waitForFunction(() => document.querySelectorAll('#orders [data-order]').length === 8)
    assert.equal(await page.locator('#orders [data-order]').count(), 8)
    assert.equal(await page.locator(`#orders [data-order="${newId}"]`).count(), 0)

    await page.setViewportSize({width: 390, height: 844})
    await page.reload()
    assert.equal(await page.locator('#new').isVisible(), true)
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true)
    assert.deepEqual(errors, [])
    console.log(`PASS CommerceX browser: pending mismatch, payment, ${apiMode?'finance denial':'refund preview'}, reload, reset, mobile`)
  } finally {
    await browser.close()
    if (server) await new Promise(resolve => server.close(resolve))
  }
}

main().catch(error => { console.error(error); process.exitCode = 1 })
