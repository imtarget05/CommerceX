import { randomUUID } from 'node:crypto'
import pg from '../app/node_modules/pg/lib/index.js'
import { readFile } from 'node:fs/promises'
const base=process.env.COMMERCE_API_URL??'http://127.0.0.1:9000', apiKey=process.env.PUBLISHABLE_API_KEY, db=process.env.DATABASE_URL
if(!apiKey||!db)throw new Error('Set PUBLISHABLE_API_KEY and DATABASE_URL')
const pool=new pg.Pool({connectionString:db}), hdr={'x-publishable-api-key':apiKey,'content-type':'application/json'}
async function req(path,{method='GET',body,token}={}){const r=await fetch(base+path,{method,headers:{...hdr,...(token?{authorization:`Bearer ${token}`}:{})},...(body?{body:JSON.stringify(body)}:{})});return {status:r.status,data:await r.json().catch(()=>({}))}}
const must=(x,label)=>{if(!x)throw Error(label)}
try{
 const email=`core-${randomUUID()}@example.test`, password=`Test-${randomUUID()}!`
 const adminCredentials=JSON.parse(await readFile(new URL('../.codex-local/medusa-reconciliation-user.json',import.meta.url),'utf8'))
 const adminAuth=await req('/auth/user/emailpass',{method:'POST',body:{email:adminCredentials.email,password:adminCredentials.password}})
 must(adminAuth.status===200&&adminAuth.data.token,'admin login failed')
 const adminToken=adminAuth.data.token
 const reg=await req('/auth/customer/emailpass/register',{method:'POST',body:{email,password}})
 must(reg.status===200&&reg.data.token,'customer auth registration failed')
 const create=await req('/store/customers',{method:'POST',token:reg.data.token,body:{email,first_name:'Core',last_name:'E2E'}})
 must(create.status===200&&create.data.customer?.id,'customer actor creation failed')
 const login=await req('/auth/customer/emailpass',{method:'POST',body:{email,password}})
 must(login.status===200&&login.data.token,'customer login failed')
 const me=await req('/store/customers/me',{token:login.data.token})
 const admin=await req('/admin/products?limit=1',{token:login.data.token})
 must(me.status===200&&admin.status===401,'customer/admin isolation failed')
 const anonymousAdmin=await req('/admin/products?limit=1')
 must(anonymousAdmin.status===401,'anonymous admin access was not denied')
 const stockLocations=await req('/admin/stock-locations?limit=10',{token:adminToken})
 const location=stockLocations.data.stock_locations?.[0]
 must(location,'stock location missing')
 const sku=`E2E-${randomUUID().replaceAll('-','').slice(0,12)}`
 const inventory=await req('/admin/inventory-items',{method:'POST',token:adminToken,body:{sku,title:'Acceptance '+sku,requires_shipping:true}})
 must(inventory.status===200&&inventory.data.inventory_item?.id,'inventory item create failed')
 const level=await req(`/admin/inventory-items/${inventory.data.inventory_item.id}/location-levels`,{method:'POST',token:adminToken,body:{location_id:location.id,stocked_quantity:7}})
 must(level.status===200,'inventory level create failed')
 const products=await req('/store/products?limit=20')
 const product=products.data.products?.find(p=>p.variants?.length), region=(await req('/store/regions')).data.regions?.[0]
 must(product&&region,'seed catalog missing')
 const variant=product.variants[0]
 const priceResult=await pool.query(`SELECT p.amount FROM price p JOIN product_variant_price_set pvps ON pvps.price_set_id=p.price_set_id WHERE pvps.variant_id=$1 ORDER BY p.amount LIMIT 1`,[variant.id]).catch(()=>({rows:[]}))
 const price=Number(variant.calculated_price?.calculated_amount??variant.prices?.[0]?.amount??priceResult.rows[0]?.amount)
 must(Number.isFinite(price),'authoritative variant price missing')
 const cart=(await req('/store/carts',{method:'POST',body:{region_id:region.id,email}})).data.cart
 const add=await req(`/store/carts/${cart.id}/line-items`,{method:'POST',body:{variant_id:variant.id,quantity:1}})
 must(add.status===200,'add cart line failed')
 const forged=await req(`/store/carts/${cart.id}/line-items`,{method:'POST',body:{variant_id:variant.id,quantity:1,unit_price:1}})
 const persisted=await req(`/store/carts/${cart.id}`)
 const line=persisted.data.cart?.items?.[0]
 must(line&&Number(line.unit_price)===price&&forged.status===400,'authoritative price or rejected forged price contract failed')
 const made=await req('/admin/products',{method:'POST',token:adminToken,body:{title:'Acceptance SKU '+sku,handle:sku.toLowerCase(),status:'published',options:[{title:'Default',values:['Standard']}],variants:[{title:'Standard',sku,options:{Default:'Standard'},manage_inventory:true,inventory_items:[{inventory_item_id:inventory.data.inventory_item.id,required_quantity:1}],prices:[{currency_code:region.currency_code,amount:1250}]}]}})
 if(made.status!==200)throw Error(`product create failed ${made.status}: ${made.data.message??''}`)
 const published=await req('/store/products?limit=100')
 must(published.status===200&&published.data.products?.some(p=>p.handle===sku.toLowerCase()&&p.variants?.some(v=>v.sku===sku)),'published SKU not visible on storefront')
 const stock=await pool.query(`SELECT stocked_quantity FROM inventory_level WHERE inventory_item_id=$1 AND location_id=$2`,[inventory.data.inventory_item.id,location.id])
 must(Number(stock.rows[0]?.stocked_quantity)===7,'inventory level was not persisted')
 console.log(JSON.stringify({result:'PASS',customer_register:reg.status,customer_login:login.status,customer_me:me.status,customer_admin:admin.status,anonymous_admin:anonymousAdmin.status,admin_catalog_create:made.status,inventory_level:7,storefront_sku:sku,authoritative_price:price,client_supplied_price:1,cart_persists_read:true,cart_id:cart.id}))
}finally{await pool.end()}
