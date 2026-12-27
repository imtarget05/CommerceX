const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
function reply(body, status = 200) {
  return Response.json(body, {status, headers: {'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'}})
}
export async function onRequestPost({request, env}) {
  if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') return reply({error: 'json_required'}, 415)
  const origin = request.headers.get('origin')
  if (origin && origin !== new URL(request.url).origin) return reply({error: 'origin_denied'}, 403)
  const raw = await request.text()
  if (raw.length > 1024) return reply({error: 'payload_too_large'}, 413)
  let body
  try { body = JSON.parse(raw) } catch (_) { return reply({error: 'invalid_json'}, 400) }
  const {session, id, qty} = body ?? {}
  if (typeof session !== 'string' || !UUID.test(session) || !Number.isSafeInteger(id) || id < 4829 ||
      !Number.isInteger(qty) || qty < 1 || qty > 5) return reply({error: 'invalid_confirmation'}, 400)
  if (!env.DEMO_DB) return reply({error: 'database_unavailable'}, 503)
  try {
    const db = env.DEMO_DB
    const result = await db.prepare(`UPDATE demo_orders SET status='paid' WHERE id=?
      AND session_id=? AND qty=? AND status='pending'`).bind(id,session,qty).run()
    const row = await db.prepare(`SELECT qty,status FROM demo_orders
      WHERE id=? AND session_id=?`).bind(id,session).first()
    if (!row) return reply({error: 'not_found'}, 404)
    if (row.qty !== qty) return reply({error: 'quantity_mismatch'}, 409)
    if (row.status !== 'paid') return reply({error: 'not_confirmable'}, 409)
    return reply({id, status: 'paid', replayed: result.meta.changes === 0})
  } catch (_) { return reply({error: 'database_unavailable'}, 503) }
}
