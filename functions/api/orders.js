const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const KEYS = /^[a-zA-Z0-9_-]{8,100}$/

function reply(body, status = 200) {
  return Response.json(body, {status, headers: {'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'}})
}

function validSession(value) { return typeof value === 'string' && UUID.test(value) }

async function jsonBody(request) {
  if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') return {error: 'json_required', status: 415}
  const origin = request.headers.get('origin')
  if (origin && origin !== new URL(request.url).origin) return {error: 'origin_denied', status: 403}
  const raw = await request.text()
  if (raw.length > 1024) return {error: 'payload_too_large', status: 413}
  try { return {value: JSON.parse(raw)} } catch (_) { return {error: 'invalid_json', status: 400} }
}

function rowToOrder(row) {
  return {id: row.id, client: row.client, route: row.route, qty: row.qty,
    status: row.status, time: row.created_at.slice(11, 16),
    amount_vnd: row.qty * row.unit_price_vnd, fixture: row.session_id === 'fixture'}
}

export async function onRequestGet({request, env}) {
  const session = new URL(request.url).searchParams.get('session')
  if (!validSession(session)) return reply({error: 'invalid_session'}, 400)
  if (!env.DEMO_DB) return reply({error: 'database_unavailable'}, 503)
  try {
    const rows = await env.DEMO_DB.prepare(`SELECT id,session_id,client,route,qty,
      unit_price_vnd,status,created_at FROM demo_orders
      WHERE session_id IN ('fixture',?) ORDER BY id DESC LIMIT 100`).bind(session).all()
    return reply({orders: rows.results.map(rowToOrder),
      source: 'Cloudflare D1 · synthetic checkout simulator'})
  } catch (_) { return reply({error: 'database_unavailable'}, 503) }
}

export async function onRequestPost({request, env}) {
  const parsed = await jsonBody(request)
  if (parsed.error) return reply({error: parsed.error}, parsed.status)
  const {session, key, client, route, qty, status} = parsed.value ?? {}
  if (!validSession(session) || typeof key !== 'string' || !KEYS.test(key) ||
      !Number.isInteger(client) || client < 0 || client > 7 ||
      !Number.isInteger(route) || route < 0 || route > 3 ||
      !Number.isInteger(qty) || qty < 1 || qty > 5 ||
      !['paid','pending'].includes(status)) return reply({error: 'invalid_checkout'}, 400)
  if (!env.DEMO_DB) return reply({error: 'database_unavailable'}, 503)
  const fingerprint = JSON.stringify([client,route,qty,status])
  try {
    const db = env.DEMO_DB
    const result = await db.prepare(`INSERT OR IGNORE INTO demo_orders
      (session_id,idempotency_key,fingerprint,client,route,qty,unit_price_vnd,status)
      SELECT ?,?,?,?,?,?,unit_price_vnd,? FROM demo_routes WHERE route_id=?
      AND (SELECT count(*) FROM demo_orders WHERE session_id=?) < 25`)
      .bind(session,key,fingerprint,client,route,qty,status,route,session).run()
    const row = await db.prepare(`SELECT id,session_id,client,route,qty,unit_price_vnd,
      status,created_at,fingerprint FROM demo_orders
      WHERE session_id=? AND idempotency_key=?`).bind(session,key).first()
    if (!row) return reply({error: 'session_order_limit'}, 429)
    if (row.fingerprint !== fingerprint) return reply({error: 'idempotency_conflict'}, 409)
    return reply({order: rowToOrder(row), replayed: result.meta.changes === 0},
      result.meta.changes ? 201 : 200)
  } catch (_) { return reply({error: 'database_unavailable'}, 503) }
}

export async function onRequestDelete({request, env}) {
  const parsed = await jsonBody(request)
  if (parsed.error) return reply({error: parsed.error}, parsed.status)
  const session = parsed.value?.session
  if (!validSession(session)) return reply({error: 'invalid_session'}, 400)
  if (!env.DEMO_DB) return reply({error: 'database_unavailable'}, 503)
  try {
    const result = await env.DEMO_DB.prepare(`DELETE FROM demo_orders
      WHERE session_id=?`).bind(session).run()
    return reply({deleted: result.meta.changes})
  } catch (_) { return reply({error: 'database_unavailable'}, 503) }
}
