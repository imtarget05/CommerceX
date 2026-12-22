const $ = id => document.getElementById(id)
$('app').innerHTML = `<div class="grid"><section><h2>01 · Giỏ hàng</h2>
<p>Vé TP.HCM → Đà Lạt · 450.000 ₫</p>
<label for="qty">Số vé</label><select id="qty"><option>1</option><option>2</option><option>3</option></select>
<div class="actions"><button id="send">Đặt vé</button><button class="light" id="drop">Đặt vé rồi mất kết nối</button></div>
<p class="muted">Khóa yêu cầu CX-001 · Sau khi đặt, thử gửi lại rồi đổi số vé và gửi tiếp.</p>
<output id="result"></output></section><section><h2>02 · Sổ giao dịch</h2>
<div id="ledger"></div><button id="refund">Hoàn tiền mô phỏng</button>
<ol id="log"></ol></section></div>
<details><summary>Vì sao đơn không bị tạo hai lần?</summary><p>Một khóa lưu một kết quả và số vé ban đầu. Gửi lại cùng dữ liệu trả về đơn cũ. Đổi số vé gây xung đột. Bản này mô phỏng trong tab. Backend Medusa dùng PostgreSQL để lưu kết quả và kiểm soát yêu cầu đồng thời. Không có giao dịch tiền thật.</p></details>`
let state = JSON.parse(sessionStorage.cx || '{"qty":1,"events":[]}')
function render(message) {
  if (message) state.events = [message,...state.events].slice(0,5)
  sessionStorage.cx = JSON.stringify(state)
  $('qty').value = state.qty
  $('send').textContent = state.order ? 'Gửi lại cùng khóa' : 'Đặt vé'
  $('drop').disabled = !!state.order
  $('refund').disabled = !state.order
  $('result').textContent = state.events[0] || 'Chưa gửi yêu cầu'
  const amount = (state.order || 0)*450000
  const money = n => n.toLocaleString('vi-VN')+' ₫'
  $('ledger').replaceChildren()
  for (const [name,value] of [['Đơn hàng',amount?'1 · ORD-001':'0'],['Đã thu',money(amount)],['Đã hoàn',money(state.refunded?amount:0)],['Thu ròng',money(state.refunded?0:amount)]]) {
    const row = document.createElement('div')
    row.className = 'line'
    row.append(name,document.createElement('b'))
    row.lastChild.textContent = value
    $('ledger').append(row)
  }
  $('log').replaceChildren(...state.events.map(e=>Object.assign(document.createElement('li'),{textContent:e})))
}
function checkout(drop) {
  if (state.order) return render(state.order===state.qty?'200 · Đơn cũ ORD-001, không thu thêm':'409 · Số vé khác với đơn ban đầu')
  state.order = state.qty
  render(drop?'Mất kết nối sau khi ghi đơn. Hãy gửi lại.':'201 · Đã tạo ORD-001')
}
$('send').onclick = ()=>checkout(false)
$('drop').onclick = ()=>checkout(true)
$('qty').onchange = e=>{state.qty=Number(e.target.value);render()}
$('refund').onclick = ()=>{
  const prior = state.refunded
  state.refunded = true
  render(prior?'Đã hoàn trước đó, không hoàn thêm':'Đã hoàn toàn bộ')
}
$('reset').onclick = ()=>{state={qty:1,events:[]};render()}
render()
