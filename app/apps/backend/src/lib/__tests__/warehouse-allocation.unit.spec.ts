import { describe, expect, it } from '@jest/globals'
import { recommendWarehouseAllocation } from '../warehouse-allocation'

describe('warehouse allocation numeric safety', () => {
  it('rejects a per-location cost product that cannot be represented exactly in cents', () => {
    expect(() => recommendWarehouseAllocation([
      { location_id: 'warehouse-a', available_quantity: 5_000_000_000_000_000, unit_cost_cents: 2, delivery_days: 1 },
    ], 5_000_000_000_000_000, 1)).toThrow('allocation_cost_exceeds_safe_integer')
  })

  it('rejects a total cost that overflows when individually safe line costs are combined', () => {
    expect(() => recommendWarehouseAllocation([
      { location_id: 'warehouse-a', available_quantity: 2_500_000_000_000_000, unit_cost_cents: 2, delivery_days: 1 },
      { location_id: 'warehouse-b', available_quantity: 2_500_000_000_000_000, unit_cost_cents: 2, delivery_days: 2 },
    ], 5_000_000_000_000_000, 2)).toThrow('allocation_cost_exceeds_safe_integer')
  })

  it('rejects duplicate location snapshots instead of treating one warehouse as two sources', () => {
    expect(() => recommendWarehouseAllocation([
      { location_id: 'warehouse-a', available_quantity: 4, unit_cost_cents: 200, delivery_days: 1 },
      { location_id: 'warehouse-a', available_quantity: 4, unit_cost_cents: 100, delivery_days: 2 },
    ], 6, 2)).toThrow('duplicate_warehouse_location')
  })

})
