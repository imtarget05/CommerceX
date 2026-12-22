import { MedusaError } from '@medusajs/framework/utils'

export type WarehouseOption = {
  location_id: string
  available_quantity: number
  unit_cost_cents: number
  delivery_days: number
}

export type WarehouseAllocation = { location_id: string; quantity: number; unit_cost_cents: number; delivery_days: number }

type Plan = { allocations: WarehouseAllocation[]; total_cost_cents: number; total_quantity: number }

function buildPlan(options: WarehouseOption[], requested: number, order: (a: WarehouseOption, b: WarehouseOption) => number): Plan {
  let remaining = requested
  let total_cost_cents = 0
  const allocations: WarehouseAllocation[] = []
  for (const option of [...options].sort(order)) {
    const quantity = Math.min(remaining, option.available_quantity)
    if (quantity > 0) {
      const lineCost = quantity * option.unit_cost_cents
      if (!Number.isSafeInteger(lineCost) || !Number.isSafeInteger(total_cost_cents + lineCost)) {
        throw new MedusaError(MedusaError.Types.INVALID_DATA, 'allocation_cost_exceeds_safe_integer')
      }
      total_cost_cents += lineCost
      allocations.push({ location_id: option.location_id, quantity,
        unit_cost_cents: option.unit_cost_cents, delivery_days: option.delivery_days })
      remaining -= quantity
    }
    if (remaining === 0) break
  }
  const total_quantity = allocations.reduce((sum, item) => sum + item.quantity, 0)
  return { allocations, total_quantity, total_cost_cents }
}

export function recommendWarehouseAllocation(options: WarehouseOption[], requested: number, maxDeliveryDays: number) {
  if (!Number.isSafeInteger(requested) || requested < 1 || !Number.isSafeInteger(maxDeliveryDays) || maxDeliveryDays < 0) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, 'invalid_allocation_constraints')
  }
  if (!Array.isArray(options) || options.some((option) => !option || !option.location_id || !Number.isSafeInteger(option.available_quantity) || option.available_quantity < 0 ||
      !Number.isSafeInteger(option.unit_cost_cents) || option.unit_cost_cents < 0 ||
      !Number.isSafeInteger(option.delivery_days) || option.delivery_days < 0)) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, 'invalid_warehouse_snapshot')
  }
  if (new Set(options.map((option) => option.location_id)).size !== options.length) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, 'duplicate_warehouse_location')
  }
  const eligible = options.filter((option) => option.available_quantity > 0 && option.delivery_days <= maxDeliveryDays)
  const baseline = buildPlan(eligible, requested, (a, b) => a.delivery_days - b.delivery_days || a.unit_cost_cents - b.unit_cost_cents || a.location_id.localeCompare(b.location_id))
  const optimized = buildPlan(eligible, requested, (a, b) => a.unit_cost_cents - b.unit_cost_cents || a.delivery_days - b.delivery_days || a.location_id.localeCompare(b.location_id))
  const feasible = optimized.total_quantity === requested
  return {
    status: feasible ? 'recommended' : 'manual_resolution_required',
    requested_quantity: requested,
    max_delivery_days: maxDeliveryDays,
    baseline,
    recommendation: feasible ? optimized : null,
    allocation_within_available_stock: [...baseline.allocations, ...(feasible ? optimized.allocations : [])]
      .every((allocation) => allocation.quantity <= (options.find((option) => option.location_id === allocation.location_id)?.available_quantity ?? -1)),
  }
}
