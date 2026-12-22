const el = id => document.getElementById(id)
const product = el('product'), buy = el('buy'), repeat = el('repeat'), receipt = el('receipt')
const log = message => {
  const li = document.createElement('li')
  li.textContent = message
  el('events').append(li)
}
let region, cartId, original, config
const key = crypto.randomUUID()
async function api(path, body, headers = {}) {
  const response = await fetch(config.base + '/store/' + path, {
    method: body ? 'POST' : 'GET', redirect: 'error', credentials: 'omit',
    headers: {'x-publishable-api-key': config.key, 'content-type':'application/json', ...headers},
    body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30000)
  })
  if (!response.ok) throw new Error('HTTP ' + response.status)
  return response.json()
}
async function complete() {
  repeat.disabled = true
  try {
    const result = await api('idempotent-carts/'+cartId+'/complete', {}, {'Idempotency-Key':key})
    if (!result.order_id) throw new Error()
    if (original && original !== result.order_id) {
      receipt.textContent = 'Cảnh báo: mã đơn thay đổi. Dừng thử nghiệm.'
      return
    }
    log(original ? 'Gửi lại thành công · Mã đơn không đổi' : 'Đã tạo đơn hàng')
    original = result.order_id
    receipt.textContent = original
  } catch {
    log('Chưa xác nhận kết quả. Gửi lại cùng khóa để kiểm tra.')
  }
  repeat.disabled = false
}
repeat.onclick = complete
buy.onclick = async () => {
  buy.disabled = product.disabled = true
  try {
    const {cart} = await api('carts',{region_id:region.id,email:'browser-'+crypto.randomUUID()+'@example.test'})
    cartId = cart.id
    const path = 'carts/'+cartId
    await api(path+'/line-items',{variant_id:product.value,quantity:1})
    log('Đã thêm sản phẩm vào giỏ')
    const address = {first_name:'Demo',last_name:'Browser',address_1:'1 Test',city:'Test',country_code:region.countries[0].iso_2,postal_code:'10000'}
    await api(path,{shipping_address:address,billing_address:address})
    const {shipping_options} = await api('shipping-options?cart_id='+cartId)
    await api(path+'/shipping-methods',{option_id:shipping_options[0].id})
    const {payment_collection} = await api('payment-collections',{cart_id:cartId})
    await api('payment-collections/'+payment_collection.id+'/payment-sessions',{provider_id:'pp_system_default'})
    log('Đã mở phiên thanh toán mô phỏng')
    await complete()
  } catch {
    receipt.textContent = 'Không thể chuẩn bị giỏ. Kiểm tra cấu hình sản phẩm và giao hàng.'
  }
}
try {
  config = await (await fetch('/config.json',{cache:'no-store'})).json()
  region = (await api('regions')).regions[0]
  const {products} = await api('products?limit=10')
  for (const p of products) for (const v of p.variants || []) {
    product.add(new Option(p.title+' · '+v.title,v.id))
  }
  if (!product.length) throw new Error()
  product.disabled = buy.disabled = false
  receipt.textContent = 'Chờ tạo đơn'
} catch {
  receipt.textContent = 'Không tải được danh mục Medusa.'
}
