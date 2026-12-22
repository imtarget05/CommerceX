import assert from 'node:assert/strict'
import test from 'node:test'
import { cleanupInventoryContentionFixtures } from '../scripts/inventory-contention-cleanup.mjs'
import { validateInventoryContentionTarget } from '../scripts/inventory-contention-target.mjs'

test('accepts only explicit loopback targets and a dedicated G07 database name', () => {
  assert.deepEqual(validateInventoryContentionTarget({
    medusaUrl: 'http://127.0.0.1:19001/',
    databaseUrl: 'postgresql://synthetic:secret@localhost:55439/commercex_g07_run_a',
    apiKey: 'synthetic-publishable-key',
  }), { medusaOrigin: 'http://127.0.0.1:19001', databaseName: 'commercex_g07_run_a' })
  assert.throws(() => validateInventoryContentionTarget({
    medusaUrl: undefined, databaseUrl: 'postgresql://localhost/commercex_g07_run_a', apiKey: 'x',
  }), /contention_target_url_invalid/)
  assert.throws(() => validateInventoryContentionTarget({
    medusaUrl: 'https://example.test', databaseUrl: 'postgresql://localhost/commercex_g07_run_a', apiKey: 'x',
  }), /contention_medusa_target_must_be_local_http/)
  assert.throws(() => validateInventoryContentionTarget({
    medusaUrl: 'http://localhost:9000', databaseUrl: 'postgresql://db.example.test/commercex_g07_run_a', apiKey: 'x',
  }), /contention_database_must_be_local_g07_database/)
  assert.throws(() => validateInventoryContentionTarget({
    medusaUrl: 'http://localhost:9000', databaseUrl: 'postgresql://localhost/medusa', apiKey: 'x',
  }), /contention_database_must_be_local_g07_database/)
  assert.throws(() => validateInventoryContentionTarget({
    medusaUrl: 'http://localhost:9000', databaseUrl: 'postgresql://localhost/commercex_g07_run_a', apiKey: '',
  }), /contention_api_key_required/)
})

test('deletes and verifies fixture IDs in dependency order', async () => {
  const calls = []
  const client = { query: async (sql, values) => { calls.push({ sql, values }); return { rowCount: 0, rows: [] } } }
  await cleanupInventoryContentionFixtures(client, {
    items: ['item-a'], levels: ['level-a'], reservations: ['reservation-a'],
    requestKeys: ['key-a', 'key-a'],
  })

  assert.deepEqual(calls.map(({ sql }) => sql.match(/^(DELETE|SELECT).* FROM ([a-z_]+)/)?.slice(1)), [
    ['DELETE', 'reservation_request_items'], ['SELECT', 'reservation_request_items'],
    ['DELETE', 'reservation_request_idempotency'], ['SELECT', 'reservation_request_idempotency'],
    ['DELETE', 'reservation_item'], ['SELECT', 'reservation_item'],
    ['DELETE', 'inventory_level'], ['SELECT', 'inventory_level'],
    ['DELETE', 'inventory_item'], ['SELECT', 'inventory_item'],
  ])
  assert.deepEqual(calls[0].values, [['key-a']])
  assert.deepEqual(calls[4].values, [['reservation-a'], ['request:key-a']])
})

test('does not pass when cleanup leaves any owned rows behind', async () => {
  const client = { query: async (sql) => sql.startsWith('SELECT id FROM inventory_item')
    ? { rowCount: 1, rows: [{ id: 'item-a' }] }
    : { rowCount: 0, rows: [] } }
  await assert.rejects(cleanupInventoryContentionFixtures(client, { items: ['item-a'] }),
    /inventory_contention_cleanup_failed:inventory_item/)
})

test('continues cleanup attempts after a table failure and reports failure', async () => {
  const attempted = []
  const client = { query: async (sql) => {
    attempted.push(sql)
    if (sql.startsWith('DELETE FROM reservation_item')) throw new Error('synthetic cleanup failure')
    return { rowCount: 0, rows: [] }
  } }
  await assert.rejects(cleanupInventoryContentionFixtures(client, {
    items: ['item-a'], levels: ['level-a'], reservations: ['reservation-a'], requestKeys: ['key-a'],
  }), /inventory_contention_cleanup_failed:reservation_item/)
  assert.ok(attempted.some((sql) => sql.startsWith('DELETE FROM inventory_level')))
  assert.ok(attempted.some((sql) => sql.startsWith('DELETE FROM inventory_item')))
})

test('uses request-scoped reservation descriptions when response IDs were never captured', async () => {
  const calls = []
  const client = { query: async (sql, values) => { calls.push({ sql, values }); return { rowCount: 0, rows: [] } } }
  await cleanupInventoryContentionFixtures(client, { items: [], levels: [], reservations: [], requestKeys: ['key-before-response'] })

  const reservationDelete = calls.find(({ sql }) => sql.startsWith('DELETE FROM reservation_item'))
  assert.deepEqual(reservationDelete?.values, [[], ['request:key-before-response']])
  assert.match(reservationDelete?.sql ?? '', /description = ANY\(\$2::text\[\]\)/)
})

test('skips database work when no fixture IDs were created', async () => {
  const client = { query: async () => { throw new Error('unexpected query') } }
  await assert.doesNotReject(cleanupInventoryContentionFixtures(client, {
    items: [], levels: [], reservations: [], requestKeys: [],
  }))
})
