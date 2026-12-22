const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]'])

function isLoopback(hostname) {
  const normalized = hostname.toLowerCase()
  return LOOPBACK_HOSTS.has(normalized) || /^127(?:\.\d{1,3}){3}$/.test(normalized)
}

/** Require explicit, local-only targets dedicated to the G07 synthetic stack. */
export function validateInventoryContentionTarget({ medusaUrl, databaseUrl, apiKey }) {
  if (typeof apiKey !== 'string' || !apiKey.trim()) throw new Error('contention_api_key_required')
  let api
  let database
  try {
    api = new URL(medusaUrl)
    database = new URL(databaseUrl)
  } catch {
    throw new Error('contention_target_url_invalid')
  }
  if (api.protocol !== 'http:' || !isLoopback(api.hostname) || api.username || api.password ||
      api.pathname !== '/' || api.search || api.hash) {
    throw new Error('contention_medusa_target_must_be_local_http')
  }
  if (!['postgres:', 'postgresql:'].includes(database.protocol) || !isLoopback(database.hostname) ||
      !database.pathname.slice(1).startsWith('commercex_g07_')) {
    throw new Error('contention_database_must_be_local_g07_database')
  }
  return { medusaOrigin: api.origin, databaseName: decodeURIComponent(database.pathname.slice(1)) }
}
