import { describe, expect, it } from 'vitest'
import { recommendWarehouseAllocation } from '../app/apps/backend/src/lib/warehouse-allocation.js'

describe('multi-warehouse allocation recommendation', () => {
  const options = [
    { location_id: 'near', available_quantity: 4, unit_cost_cents: 250, delivery_days: 1 },
    { location_id: 'cheap', available_quantity: 6, unit_cost_cents: 100, delivery_days: 3 },
    { location_id: 'slow', available_quantity: 20, unit_cost_cents: 20, delivery_days: 8 },
  ]

  it('compares nearest-first baseline with the lowest-cost SLA-feasible allocation', () => {
    const result = recommendWarehouseAllocation(options, 8, 3)
    expect(result.status).toBe('recommended')
    expect(result.baseline.total_cost_cents).toBe(1400)
    expect(result.recommendation?.total_cost_cents).toBe(1100)
    expect(result.recommendation?.allocations).toEqual([
      { location_id: 'cheap', quantity: 6, unit_cost_cents: 100, delivery_days: 3 },
      { location_id: 'near', quantity: 2, unit_cost_cents: 250, delivery_days: 1 },
    ])
    expect(result.allocation_within_available_stock).toBe(true)
    expect(result.recommendation?.total_quantity).toBe(8)
  })

  it('requests human resolution when SLA-feasible stock is insufficient', () => {
    const result = recommendWarehouseAllocation(options, 11, 3)
    expect(result.status).toBe('manual_resolution_required')
    expect(result.recommendation).toBeNull()
    expect(result.baseline.total_quantity).toBe(10)
  })

  it('rejects invalid integer and inventory snapshots', () => {
    expect(() => recommendWarehouseAllocation(options, 0, 2)).toThrow('invalid_allocation_constraints')
    expect(() => recommendWarehouseAllocation([{ ...options[0], available_quantity: -1 }], 1, 2))
      .toThrow('invalid_warehouse_snapshot')
  })

  it('rejects duplicate warehouses and costs outside safe integer precision', () => {
    expect(() => recommendWarehouseAllocation([
      { ...options[0], location_id: 'duplicate' }, { ...options[1], location_id: 'duplicate' },
    ], 5, 3)).toThrow('duplicate_warehouse_location')
    expect(() => recommendWarehouseAllocation([
      { location_id: 'large', available_quantity: 5_000_000_000_000_000, unit_cost_cents: 2, delivery_days: 1 },
    ], 5_000_000_000_000_000, 1)).toThrow('allocation_cost_exceeds_safe_integer')
  })
})
