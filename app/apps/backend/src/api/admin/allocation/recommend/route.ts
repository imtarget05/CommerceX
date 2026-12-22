import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { ContainerRegistrationKeys } from '@medusajs/framework/utils'
import { recommendWarehouseAllocation, type WarehouseOption } from '../../../../lib/warehouse-allocation'

type InventoryItem = { id: string; location_levels?: Array<{
  location_id: string; stocked_quantity: number | string; reserved_quantity: number | string
} | null> }
type StockLocation = { id: string; metadata?: Record<string, unknown> | null }

/** Recommend an allocation from Medusa's current inventory snapshot; never reserves stock. */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const body = req.body as { inventory_item_id?: unknown; quantity?: unknown; max_delivery_days?: unknown }
  if (!body || Object.keys(body).some((key) => !['inventory_item_id', 'quantity', 'max_delivery_days'].includes(key)) ||
      typeof body.inventory_item_id !== 'string' || !body.inventory_item_id ||
      !Number.isSafeInteger(body.quantity) || !Number.isSafeInteger(body.max_delivery_days)) {
    return res.status(422).json({ message: 'inventory_item_id, positive integer quantity and max_delivery_days are required' })
  }
  if ((body.quantity as number) < 1 || (body.max_delivery_days as number) < 0) {
    return res.status(422).json({ message: 'quantity must be positive and max_delivery_days non-negative' })
  }
  let policies: Record<string, { unit_cost_cents: number; delivery_days: number }>
  try {
    policies = JSON.parse(process.env.COMMERCE_WAREHOUSE_POLICIES ?? '{}')
  } catch {
    return res.status(503).json({ message: 'warehouse_policy_unavailable' })
  }
  if (!policies || typeof policies !== 'object' || Array.isArray(policies)) {
    return res.status(503).json({ message: 'warehouse_policy_unavailable' })
  }
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await query.graph({ entity: 'inventory_item', fields: [
    'id', 'location_levels.location_id', 'location_levels.stocked_quantity', 'location_levels.reserved_quantity',
  ], filters: { id: body.inventory_item_id }, pagination: { take: 1 } })
  const item = (data as InventoryItem[])[0]
  if (!item) return res.status(404).json({ message: 'inventory_item_not_found' })
  const levels = item.location_levels ?? []
  if (!Array.isArray(levels)) return res.status(503).json({ message: 'warehouse_allocation_snapshot_incomplete' })
  let incompleteSnapshot = false
  const locationIds = [...new Set(levels.flatMap((level) => {
    if (!level || typeof level.location_id !== 'string' || !level.location_id) {
      incompleteSnapshot = true
      return []
    }
    return [level.location_id]
  }))]
  const locations = locationIds.length ? await query.graph({ entity: 'stock_location',
    fields: ['id', 'metadata'], filters: { id: locationIds }, pagination: { take: locationIds.length } }) : { data: [] }
  if (!Array.isArray(locations?.data)) {
    return res.status(503).json({ message: 'warehouse_allocation_snapshot_incomplete' })
  }
  const metadataByLocation = new Map<string, StockLocation['metadata']>()
  for (const location of locations.data as StockLocation[]) {
    if (!location || typeof location.id !== 'string' || !location.id || metadataByLocation.has(location.id)) {
      return res.status(503).json({ message: 'warehouse_allocation_snapshot_incomplete' })
    }
    metadataByLocation.set(location.id, location.metadata)
  }
  if (locationIds.some((locationId) => !metadataByLocation.has(locationId))) {
    return res.status(503).json({ message: 'warehouse_allocation_snapshot_incomplete' })
  }
  const options: WarehouseOption[] = levels.flatMap((level) => {
    if (!level || typeof level.location_id !== 'string' || !level.location_id) {
      incompleteSnapshot = true
      return []
    }
    const parseQuantity = (value: unknown) => {
      if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null
      const quantity = Number(value)
      return Number.isSafeInteger(quantity) && quantity >= 0 ? quantity : null
    }
    const stocked = parseQuantity(level.stocked_quantity)
    const reserved = parseQuantity(level.reserved_quantity)
    if (stocked === null || reserved === null || reserved > stocked) {
      incompleteSnapshot = true
      return []
    }
    const available = stocked - reserved
    if (available === 0) return []
    const metadata = metadataByLocation.get(level.location_id)
    const policy = policies[level.location_id] ?? (metadata && {
      unit_cost_cents: metadata.allocation_unit_cost_cents,
      delivery_days: metadata.allocation_delivery_days,
    }) as { unit_cost_cents: number; delivery_days: number } | undefined
    if (!policy || typeof policy !== 'object' || Array.isArray(policy) ||
        !Number.isSafeInteger(policy.unit_cost_cents) || policy.unit_cost_cents < 0 ||
        !Number.isSafeInteger(policy.delivery_days) || policy.delivery_days < 0) {
      incompleteSnapshot = true
      return []
    }
    return [{ location_id: level.location_id, available_quantity: available,
      unit_cost_cents: policy.unit_cost_cents, delivery_days: policy.delivery_days }]
  })
  if (incompleteSnapshot) return res.status(503).json({ message: 'warehouse_allocation_snapshot_incomplete' })
  try {
    return res.status(200).json({ inventory_item_id: item.id,
      ...recommendWarehouseAllocation(options, body.quantity as number, body.max_delivery_days as number) })
  } catch {
    return res.status(422).json({ message: 'invalid_allocation_snapshot' })
  }
}
