import { describe, expect, it } from '@jest/globals'
import { recommendWarehouseAllocation } from '../warehouse-allocation'

function bruteForceMinimumCost(options: Array<{ location_id: string; available_quantity: number; unit_cost_cents: number; delivery_days: number }>,
  requested: number, maxDeliveryDays: number): number | null {
  const eligible = options.filter((option) => option.delivery_days <= maxDeliveryDays)
  let minimum = Number.POSITIVE_INFINITY
  const visit = (index: number, remaining: number, cost: number) => {
    if (index === eligible.length) {
      if (remaining === 0) minimum = Math.min(minimum, cost)
      return
    }
    const option = eligible[index]
    if (!option) return
    for (let quantity = 0; quantity <= Math.min(option.available_quantity, remaining); quantity += 1) {
      visit(index + 1, remaining - quantity, cost + quantity * option.unit_cost_cents)
    }
  }
  visit(0, requested, 0)
  return Number.isFinite(minimum) ? minimum : null
}

function seededRandom(seed: number) {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0
    return state / 0x1_0000_0000
  }
}

describe('warehouse allocation COM-14-T contract', () => {
  it('compares feasible baseline and cost plans without exceeding any location snapshot', () => {
    const options = [
      { location_id: 'nearest', available_quantity: 2, unit_cost_cents: 300, delivery_days: 1 },
      { location_id: 'low-cost', available_quantity: 3, unit_cost_cents: 100, delivery_days: 2 },
      { location_id: 'second-low-cost', available_quantity: 5, unit_cost_cents: 250, delivery_days: 2 },
      { location_id: 'too-slow', available_quantity: 20, unit_cost_cents: 1, delivery_days: 5 },
    ]
    const result = recommendWarehouseAllocation(options, 6, 2)

    expect(result.status).toBe('recommended')
    expect(result.baseline.total_quantity).toBe(6)
    expect(result.recommendation?.total_quantity).toBe(6)
    expect(result.baseline.total_cost_cents).toBe(1150)
    expect(result.recommendation?.total_cost_cents).toBe(1050)
    expect(result.allocation_within_available_stock).toBe(true)
    for (const plan of [result.baseline, result.recommendation!]) {
      for (const allocation of plan.allocations) {
        expect(allocation.quantity).toBeLessThanOrEqual(
          options.find((option) => option.location_id === allocation.location_id)!.available_quantity,
        )
      }
    }

    const insufficient = recommendWarehouseAllocation(options, 11, 2)
    expect(insufficient.status).toBe('manual_resolution_required')
    expect(insufficient.recommendation).toBeNull()
    expect(insufficient.baseline.total_quantity).toBe(10)
    expect(insufficient.allocation_within_available_stock).toBe(true)
  })

  it('matches a brute-force minimum cost across bounded synthetic inventory/SLA cases', () => {
    const scenarios = [
      [
        { location_id: 'a', available_quantity: 0, unit_cost_cents: 2, delivery_days: 0 },
        { location_id: 'b', available_quantity: 3, unit_cost_cents: 1, delivery_days: 2 },
        { location_id: 'c', available_quantity: 2, unit_cost_cents: 3, delivery_days: 1 },
      ],
      [
        { location_id: 'c', available_quantity: 3, unit_cost_cents: 2, delivery_days: 1 },
        { location_id: 'a', available_quantity: 2, unit_cost_cents: 2, delivery_days: 1 },
        { location_id: 'b', available_quantity: 2, unit_cost_cents: 0, delivery_days: 3 },
      ],
      [
        { location_id: 'fast', available_quantity: 1, unit_cost_cents: 5, delivery_days: 0 },
        { location_id: 'cheap', available_quantity: 4, unit_cost_cents: 1, delivery_days: 2 },
        { location_id: 'slow', available_quantity: 5, unit_cost_cents: 0, delivery_days: 4 },
      ],
    ]

    for (const options of scenarios) {
      const maxQuantity = options.reduce((sum, option) => sum + option.available_quantity, 0)
      for (let maxDeliveryDays = 0; maxDeliveryDays <= 4; maxDeliveryDays += 1) {
        for (let requested = 1; requested <= maxQuantity + 1; requested += 1) {
          const expectedCost = bruteForceMinimumCost(options, requested, maxDeliveryDays)
          const result = recommendWarehouseAllocation(options, requested, maxDeliveryDays)
          if (expectedCost === null) {
            expect(result.status).toBe('manual_resolution_required')
            expect(result.recommendation).toBeNull()
            continue
          }
          expect(result.status).toBe('recommended')
          expect(result.recommendation?.total_quantity).toBe(requested)
          expect(result.recommendation?.total_cost_cents).toBe(expectedCost)
          expect(result.recommendation?.allocations.every((allocation) => allocation.delivery_days <= maxDeliveryDays)).toBe(true)
        }
      }
    }
  })

  it('matches the exact allocation oracle across 100 seeded small inventory cases', () => {
    const random = seededRandom(0x84_2027)

    for (let scenario = 0; scenario < 100; scenario += 1) {
      const locationCount = 1 + Math.floor(random() * 4)
      const options = Array.from({ length: locationCount }, (_, index) => ({
        location_id: `warehouse-${scenario}-${index}`,
        available_quantity: Math.floor(random() * 6),
        unit_cost_cents: Math.floor(random() * 101),
        delivery_days: Math.floor(random() * 5),
      }))
      const maxDeliveryDays = Math.floor(random() * 5)
      const eligibleQuantity = options
        .filter((option) => option.delivery_days <= maxDeliveryDays)
        .reduce((sum, option) => sum + option.available_quantity, 0)
      const requested = 1 + Math.floor(random() * (eligibleQuantity + 2))
      const expectedCost = bruteForceMinimumCost(options, requested, maxDeliveryDays)
      const result = recommendWarehouseAllocation(options, requested, maxDeliveryDays)

      if (expectedCost === null) {
        expect(result.status).toBe('manual_resolution_required')
        expect(result.recommendation).toBeNull()
        continue
      }

      expect(result.status).toBe('recommended')
      expect(result.recommendation?.total_quantity).toBe(requested)
      expect(result.recommendation?.total_cost_cents).toBe(expectedCost)
      expect(result.allocation_within_available_stock).toBe(true)
      for (const allocation of result.recommendation?.allocations ?? []) {
        const source = options.find((option) => option.location_id === allocation.location_id)
        expect(source).toBeDefined()
        expect(allocation.delivery_days).toBeLessThanOrEqual(maxDeliveryDays)
        expect(allocation.quantity).toBeLessThanOrEqual(source?.available_quantity ?? -1)
      }
    }
  })
})
