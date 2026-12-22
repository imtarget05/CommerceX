const CLEANUP_TABLES = [
  { table: 'reservation_request_items', column: 'request_key', createdKey: 'requestKeys' },
  { table: 'reservation_request_idempotency', column: 'request_key', createdKey: 'requestKeys' },
  { table: 'reservation_item', column: 'id', createdKey: 'reservations' },
  { table: 'inventory_level', column: 'id', createdKey: 'levels' },
  { table: 'inventory_item', column: 'id', createdKey: 'items' },
]

/** Delete and verify only benchmark-owned rows, in dependency order. */
export async function cleanupInventoryContentionFixtures(client, created) {
  const failures = []
  for (const { table, column, createdKey } of CLEANUP_TABLES) {
    const ids = [...new Set(created[createdKey] ?? [])]
    const requestLabels = table === 'reservation_item'
      ? [...new Set((created.requestKeys ?? []).map((key) => `request:${key}`))]
      : []
    if (!ids.length && !requestLabels.length) continue
    const where = requestLabels.length
      ? 'id = ANY($1::text[]) OR description = ANY($2::text[])'
      : `${column} = ANY($1::text[])`
    const values = requestLabels.length ? [ids, requestLabels] : [ids]
    try {
      await client.query(`DELETE FROM ${table} WHERE ${where}`, values)
      const remaining = await client.query(`SELECT ${column} FROM ${table} WHERE ${where}`, values)
      if (remaining.rowCount > 0 || remaining.rows?.length > 0) failures.push(table)
    } catch {
      failures.push(table)
    }
  }
  if (failures.length) {
    throw new Error(`inventory_contention_cleanup_failed:${[...new Set(failures)].join(',')}`)
  }
}
