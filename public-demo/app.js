const $ = id => document.getElementById(id)
const paths = {
  logo:'M18 4H9L3 12l6 8h9M10 12h11m-5-5 5 5-5 5',
  plus:'M12 5v14M5 12h14',
  search:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0m-2 5 6 6',
  reset:'M4 4v6h6M4 10a8 8 0 1 1 1 6',
  arrow:'M3 12h18m-6-6 6 6-6 6',
  close:'M6 6l12 12M6 18 18 6',
  ticket:'M3 5h18v5a2 2 0 1 0 0 4v5H3v-5a2 2 0 1 0 0-4zM15 5v3m0 3v2m0 3v3',
  down:'M5 12l7 7 7-7M12 4v15',
  up:'M5 12l7-7 7 7M12 20V5',
  pending:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2'
}
const icon = name => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${paths[name]}"/></svg>`
const routes = [['Đà Lạt',450000],['Nha Trang',380000],['Vũng Tàu',200000],['Cần Thơ',240000]]
const clients = ['Minh Anh','Đức Phúc','Thu Hà','Tuấn Kiệt','Gia Hân','Hải Nam','Quỳnh Chi','Thanh Tùng']
const reasons = ['Khách đổi kế hoạch','Đặt nhầm chuyến','Chuyến bị hủy']
const labels = {paid:'Đã thu',pending:'Chờ xác nhận',refunded:'Đã hoàn'}
const fmt = n => n.toLocaleString('vi-VN') + ' ₫'
const time = () => new Date().toLocaleTimeString('vi-VN',{hour:'2-digit',minute:'2-digit',hour12:false})
const initial = () => clients.map((_,i)=>({
  id:4828-i,client:i,route:[0,2,1,3,2,0,1,3][i],qty:[2,3,1,1,2,1,2,4][i],
  status:i===1?'pending':i===3?'refunded':'paid',reason:0,
  time:['14:32','14:18','13:56','13:22','12:03','11:41','10:37','09:18'][i],
  refundTime:i===3?'13:46':null
}))
let state = JSON.parse(sessionStorage.getItem('cx-ops-v1') || 'null') || {orders:initial(),active:4828}
const apiSession = sessionStorage.getItem('cx-api-session') || crypto.randomUUID()
sessionStorage.setItem('cx-api-session',apiSession)
let apiMode=false, apiError=''
const amount = o=>o.amount_vnd??routes[o.route][1]*o.qty
const current = ()=>state.orders.find(o=>o.id===state.active)
const badge = o=>`<span class="badge ${o.status}">${labels[o.status]}</span>`
const options = list=>list.map((v,i)=>`<option value="${i}">${v}</option>`).join('')
$('app').innerHTML=`
<header><div class="wrap"><b class="brand">${icon('logo')} CommerceX</b><span class="sub">Sandbox đặt vé</span><button id="reset">${icon('reset')} Đặt lại</button><span class="avatar">CX</span></div></header>
<main class="wrap"><div class="line heading"><h1>Đơn hàng</h1><button class="primary" id="new">${icon('plus')} Tạo đơn</button></div>
<div id="metrics"></div>
<div class="workspace"><section>
<div class="tools"><label>${icon('search')}<input type="search" id="search" aria-label="Tìm đơn" placeholder="Tìm mã đơn, khách hoặc điểm đến"></label>
<select id="filter" aria-label="Trạng thái"><option value="">Tất cả trạng thái</option>${Object.entries(labels).map(([k,v])=>`<option value="${k}">${v}</option>`).join('')}</select></div>
<div class="row titles"><span>Đơn hàng</span><span>Khách hàng</span><span>Giá trị</span><span>Trạng thái</span></div>
<div id="orders"></div><div id="count"></div></section>
<aside id="detail" tabindex="-1"></aside></div>
<footer id="source">Bản xem trước · dữ liệu mẫu · không thanh toán thật</footer></main>
<dialog id="modal" aria-labelledby="title"></dialog>`
const simplify = s=>s.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().replaceAll('đ','d')
function list(){
  const search = simplify($('search').value.trim())
  const filtered = state.orders.filter(o=>
    (!$('filter').value||$('filter').value===o.status)&&
    simplify(`CX-${o.id} ${clients[o.client]} ${routes[o.route][0]}`).includes(search))
  $('orders').innerHTML=filtered.map(o=>`
    <button class="row" data-order="${o.id}" aria-pressed="${state.active===o.id}">
      <span>CX-${o.id}<small>${o.time}</small></span>
      <span>${clients[o.client]}<small>${routes[o.route][0]} · ${o.qty} vé</small></span>
      <span>${fmt(amount(o))}</span>${badge(o)}
    </button>`).join('')||'<p>Không tìm thấy đơn hàng</p>'
  $('count').textContent = filtered.length+' / '+state.orders.length+' đơn hàng'
}
function showDetail(){
  if(matchMedia('(max-width: 920px)').matches) $('detail').scrollIntoView({block:'start'})
  $('detail').focus({preventScroll:true})
}
function render(note=''){
  sessionStorage.setItem('cx-ops-v1',JSON.stringify(state))
  $('source').textContent=apiMode?'API + D1 · dữ liệu mẫu · thanh toán giả lập':'Bản xem trước · dữ liệu mẫu · không thanh toán thật'
  if(apiError){$('metrics').innerHTML='';$('orders').innerHTML='<p role="alert">'+apiError+'</p>';
    $('detail').innerHTML='';$('new').disabled=true;return}
  $('new').disabled=false
  const sum = type=>state.orders.filter(o=>o.status===type).reduce((n,o)=>n+amount(o),0)
  const pending = state.orders.filter(o=>o.status==='pending').length
  $('metrics').innerHTML=[
    ['down','Thực thu',fmt(sum('paid'))],['up','Đã hoàn',fmt(sum('refunded'))],
    ['pending','Chờ xác nhận',pending+' đơn'],['ticket','Tổng số đơn',state.orders.length]
  ].map(([symbol,label,value])=>`<div><i>${icon(symbol)}</i><div>${label}<strong>${value}</strong></div></div>`).join('')
  list()
  const o=current(), [destination,price]=routes[o.route]
  $('detail').innerHTML=`<div class="line"><h2>CX-${o.id}</h2>${badge(o)}</div>
    <div class="ticket"><div>${icon('ticket')} ${clients[o.client]} · ${o.qty} vé</div>
    <b>TP.HCM ${icon('arrow')} ${destination}</b></div>
    <div class="line"><span>Giá vé</span><b>${o.qty} × ${fmt(price)}</b></div>
    <div class="line"><span>Tổng đơn</span><strong>${fmt(amount(o))}</strong></div>
    ${note?`<p role="status">${note}</p>`:''}
    ${o.status==='pending'?(apiMode&&o.fixture?'<p>Đơn mẫu chỉ đọc. Tạo đơn chờ mới để thử đối chiếu.</p>':'<p>Chưa nhận được xác nhận thanh toán.</p><label>Số vé đối chiếu<select id="retryQty"><option>1</option><option>2</option><option>3</option><option>4</option><option>5</option></select></label><button id="retry" class="primary">Kiểm tra lại thanh toán</button>'):o.status==='paid'?(apiMode?'<p>Yêu cầu hoàn tiền được xử lý trong hệ thống nội bộ.</p>':'<button id="refund">'+icon('reset')+' Hoàn tiền</button>'):''}
    <h3>Sổ giao dịch</h3>
    ${o.status==='pending'?'<small>Đang đối chiếu giao dịch</small>':`<div class="entry">${icon('down')}<div>Thu tiền<small>PT-${o.id} · ${o.time}</small></div><b>+${fmt(amount(o))}</b></div>`}
    ${o.status==='refunded'?`<div class="entry out">${icon('up')}<div>Hoàn tiền<small>HT-${o.id} · ${o.refundTime}</small></div><b>−${fmt(amount(o))}</b></div><small>${reasons[o.reason]}</small>`:''}
    <div class="line total">Thực thu <b>${fmt(o.status==='paid'?amount(o):0)}</b></div>`
  if($('retryQty')) $('retryQty').value=o.qty
  if($('retry')) $('retry').onclick=async()=>{
    if(o.status!=='pending') return
    if(Number($('retryQty').value)!==o.qty) return render('Số vé không khớp với đơn ban đầu')
    if(apiMode){
      const result=await apiCall('/api/orders/confirm','POST',{session:apiSession,id:o.id,qty:o.qty})
      if(!result)return
      await loadApi();render('Đã xác nhận thanh toán giả lập PT-'+o.id);return
    }
    o.status='paid'
    render('Đã xác nhận thanh toán PT-'+o.id)
  }
  if($('refund')) $('refund').onclick=()=>{
    modal('Xác nhận hoàn tiền',`<p>CX-${o.id} · ${clients[o.client]}</p><strong>${fmt(amount(o))}</strong><label>Lý do hoàn<select id="reason">${options(reasons)}</select></label><button class="primary" id="confirm">Xác nhận hoàn</button>`)
    $('confirm').onclick=()=>{
      if(o.status!=='paid') return
      o.reason=Number($('reason').value)
      o.refundTime=time()
      o.status='refunded'
      $('modal').close()
      render('Đã hoàn toàn bộ giá trị đơn')
    }
  }
}
function modal(title,body){
  $('modal').innerHTML=`<div class="line"><h2 id="title">${title}</h2><button id="close" aria-label="Đóng">${icon('close')}</button></div>${body}`
  $('close').onclick=()=>$('modal').close()
  $('modal').showModal()
}
$('search').oninput=$('filter').onchange=list
$('orders').onclick=e=>{
  const row=e.target.closest('[data-order]')
  if(!row)return
  state.active=Number(row.dataset.order)
  render()
  showDetail()
}
function clearFilters(){ $('search').value=$('filter').value='' }
$('reset').onclick=()=>{
  modal('Đặt lại danh sách?', '<p>Các thay đổi trong phiên này sẽ bị xóa.</p><button id="confirm" class="primary">Đặt lại</button>')
  $('confirm').onclick=async()=>{
    if(apiMode && !await apiCall('/api/orders','DELETE',{session:apiSession}))return
    state={orders:initial(),active:4828}
    clearFilters()
    $('modal').close()
    if(apiMode)await loadApi()
    render()
  }
}
$('new').onclick=()=>{
  const id=state.orders[0].id+1
  const key=crypto.randomUUID()
  modal('Tạo đơn hàng',`
    <label>Khách hàng<select id="client">${options(clients)}</select></label>
    <label>Tuyến đường<select id="route">${options(routes.map(r=>'TP.HCM → '+r[0]))}</select></label>
    <label>Số vé<select id="qty">${[1,2,3,4,5].map(n=>'<option>'+n+'</option>').join('')}</select></label>
    <div class="line total">Tổng thanh toán<strong id="due"></strong></div>
    <button id="send" class="primary">Xác nhận thanh toán</button>
    <button id="drop">Lưu đơn chờ xác nhận</button>`)
  const update=()=>{$('due').textContent=fmt(routes[$('route').value][1]*Number($('qty').value))}
  $('route').onchange=$('qty').onchange=update
  update()
  const submit=async status=>{
    if(apiMode){
      const result=await apiCall('/api/orders','POST',{session:apiSession,key,
        client:Number($('client').value),route:Number($('route').value),
        qty:Number($('qty').value),status})
      if(!result)return
      state.active=result.order.id
      clearFilters();$('modal').close();await loadApi();render();showDetail();return
    }
    if(state.orders.some(o=>o.id===id))return
    state.orders.unshift({id,client:Number($('client').value),route:Number($('route').value),qty:Number($('qty').value),status,time:time()})
    state.active=id
    clearFilters()
    $('modal').close()
    render()
    showDetail()
  }
  $('send').onclick=()=>submit('paid')
  $('drop').onclick=()=>submit('pending')
}
render()
async function loadApi(){
  try{
    const response=await fetch('/api/orders?session='+encodeURIComponent(apiSession),{cache:'no-store'})
    if(response.status===404){apiMode=false;apiError='';return}
    if(!response.ok)throw Error('API '+response.status)
    const data=await response.json()
    if(!Array.isArray(data.orders)||!data.orders.length)throw Error('API response')
    apiMode=true;apiError='';state.orders=data.orders
    if(!state.orders.some(order=>order.id===state.active))state.active=state.orders[0].id
  }catch(error){apiMode=true;apiError='Không tải được API đơn hàng: '+error.message}
}
async function apiCall(path,method,body){
  try{
    const response=await fetch(path,{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
    const result=await response.json()
    if(!response.ok)throw Error(result.error||'API '+response.status)
    return result
  }catch(error){render('Không thực hiện được: '+error.message);return null}
}
loadApi().then(()=>render())
