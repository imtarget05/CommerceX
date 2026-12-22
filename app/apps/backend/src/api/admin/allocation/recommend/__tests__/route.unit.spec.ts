import { describe, expect, it, jest } from '@jest/globals'
import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import middlewareConfig from '../../../../middlewares'
import { POST } from '../route'

type Level = { location_id: string; stocked_quantity: number | string; reserved_quantity: number | string }
type Location = { id: string; metadata: Record<string, unknown> | null }

function response() {
  const res = {
    statusCode: 200,
    body: undefined as unknown,
    status(code: number) { this.statusCode = code; return this },
    json(body: unknown) { this.body = body; return this },
  }
  return res
}

async function invokeAllocation(
  levels: Array<Level | null>,
  locations: Location[],
  policies: Record<string, unknown>,
  body?: Record<string, unknown>,
  itemExists = true,
) {
  const originalPolicies = process.env.COMMERCE_WAREHOUSE_POLICIES
  process.env.COMMERCE_WAREHOUSE_POLICIES = JSON.stringify(policies)
  const graph = async ({ entity }: { entity: string }) => entity === 'inventory_item'
    ? { data: itemExists ? [{ id: 'iitem_synthetic', location_levels: levels }] : [] }
    : { data: locations }
  const req = {
    body: body ?? { inventory_item_id: 'iitem_synthetic', quantity: 1, max_delivery_days: 2 },
    scope: { resolve: () => ({ graph }) },
  }
  const res = response()
  try {
    await POST(req as unknown as MedusaRequest, res as unknown as MedusaResponse)
    return res
  } finally {
    if (originalPolicies === undefined) delete process.env.COMMERCE_WAREHOUSE_POLICIES
    else process.env.COMMERCE_WAREHOUSE_POLICIES = originalPolicies
  }
}

describe('warehouse allocation route snapshot completeness', () => {
  it('keeps the recommendation endpoint behind authenticated admin POST middleware', () => {
    const route = middlewareConfig.routes?.find((entry) => entry.matcher === '/admin/allocation/recommend')

    expect(route?.methods).toEqual(['POST'])
    expect(route?.middlewares).toHaveLength(1)
    expect(typeof route?.middlewares?.[0]).toBe('function')
  })

  it.each([
    [{ inventory_item_id: 'iitem_synthetic', quantity: 0, max_delivery_days: 2 }],
    [{ inventory_item_id: 'iitem_synthetic', quantity: 1.5, max_delivery_days: 2 }],
    [{ inventory_item_id: 'iitem_synthetic', quantity: 1, max_delivery_days: -1 }],
    [{ inventory_item_id: 'iitem_synthetic', quantity: 1, max_delivery_days: 2, unexpected: true }],
  ])('rejects invalid request body %#', async (body) => {
    const res = await invokeAllocation([], [], {}, body)

    expect(res.statusCode).toBe(422)
    expect(res.body).toEqual(expect.objectContaining({ message: expect.any(String) }))
  })

  it('fails closed when warehouse policy JSON is malformed', async () => {
    const originalPolicies = process.env.COMMERCE_WAREHOUSE_POLICIES
    process.env.COMMERCE_WAREHOUSE_POLICIES = '{'
    const graph = jest.fn()
    const res = response()
    try {
      await POST({ body: { inventory_item_id: 'iitem_synthetic', quantity: 1, max_delivery_days: 2 },
        scope: { resolve: () => ({ graph }) } } as unknown as MedusaRequest, res as unknown as MedusaResponse)
    } finally {
      if (originalPolicies === undefined) delete process.env.COMMERCE_WAREHOUSE_POLICIES
      else process.env.COMMERCE_WAREHOUSE_POLICIES = originalPolicies
    }

    expect(res.statusCode).toBe(503)
    expect(res.body).toEqual({ message: 'warehouse_policy_unavailable' })
    expect(graph).not.toHaveBeenCalled()
  })

  it('returns not found without querying stock locations for an unknown inventory item', async () => {
    const res = await invokeAllocation([], [], {}, undefined, false)

    expect(res.statusCode).toBe(404)
    expect(res.body).toEqual({ message: 'inventory_item_not_found' })
  })

  it('does not recommend from a partial cost/SLA policy snapshot', async () => {
    const res = await invokeAllocation([
      { location_id: 'sloc_costed', stocked_quantity: 2, reserved_quantity: 0 },
      { location_id: 'sloc_unpriced', stocked_quantity: 4, reserved_quantity: 0 },
    ], [
      { id: 'sloc_costed', metadata: null }, { id: 'sloc_unpriced', metadata: null },
    ], { sloc_costed: { unit_cost_cents: 100, delivery_days: 1 } })

    expect(res.statusCode).toBe(503)
    expect(res.body).toEqual({ message: 'warehouse_allocation_snapshot_incomplete' })
  })

  it('rejects a malformed policy instead of silently excluding its available location', async () => {
    const res = await invokeAllocation([
      { location_id: 'sloc_invalid', stocked_quantity: 4, reserved_quantity: 0 },
    ], [{ id: 'sloc_invalid', metadata: null }], {
      sloc_invalid: { unit_cost_cents: -1, delivery_days: 1 },
    })

    expect(res.statusCode).toBe(503)
    expect(res.body).toEqual({ message: 'warehouse_allocation_snapshot_incomplete' })
  })

  it('uses stock-location metadata policy and accepts numeric database strings', async () => {
    const res = await invokeAllocation([
      { location_id: 'sloc_metadata', stocked_quantity: '4', reserved_quantity: '1' },
    ], [{ id: 'sloc_metadata', metadata: { allocation_unit_cost_cents: 150, allocation_delivery_days: 2 } }], {})

    expect(res.statusCode).toBe(200)
    expect(res.body).toEqual(expect.objectContaining({
      status: 'recommended',
      recommendation: expect.objectContaining({ allocations: [expect.objectContaining({
        location_id: 'sloc_metadata', quantity: 1, unit_cost_cents: 150, delivery_days: 2,
      })] }),
    }))
  })

  it('fails closed when a stocked location is missing from the location query snapshot', async () => {
    const res = await invokeAllocation([
      { location_id: 'sloc_missing', stocked_quantity: 4, reserved_quantity: 0 },
    ], [], {
      sloc_missing: { unit_cost_cents: 100, delivery_days: 1 },
    })

    expect(res.statusCode).toBe(503)
    expect(res.body).toEqual({ message: 'warehouse_allocation_snapshot_incomplete' })
  })

  it('does not require a policy for a fully reserved location', async () => {
    const res = await invokeAllocation([
      { location_id: 'sloc_costed', stocked_quantity: 2, reserved_quantity: 0 },
      { location_id: 'sloc_fully_reserved', stocked_quantity: 4, reserved_quantity: 4 },
    ], [
      { id: 'sloc_costed', metadata: null }, { id: 'sloc_fully_reserved', metadata: null },
    ], { sloc_costed: { unit_cost_cents: 100, delivery_days: 1 } })

    expect(res.statusCode).toBe(200)
    expect(res.body).toEqual(expect.objectContaining({
      status: 'recommended',
      recommendation: expect.objectContaining({ allocations: [expect.objectContaining({ location_id: 'sloc_costed' })] }),
    }))
  })

  it('rejects impossible reservation quantities even when another location could fulfill', async () => {
    const res = await invokeAllocation([
      { location_id: 'sloc_costed', stocked_quantity: 2, reserved_quantity: 0 },
      { location_id: 'sloc_corrupt', stocked_quantity: 1, reserved_quantity: 2 },
    ], [
      { id: 'sloc_costed', metadata: null }, { id: 'sloc_corrupt', metadata: null },
    ], { sloc_costed: { unit_cost_cents: 100, delivery_days: 1 } })

    expect(res.statusCode).toBe(503)
    expect(res.body).toEqual({ message: 'warehouse_allocation_snapshot_incomplete' })
  })

  it('fails closed for a malformed null location level', async () => {
    const res = await invokeAllocation([
      { location_id: 'sloc_costed', stocked_quantity: 2, reserved_quantity: 0 },
      null,
    ], [{ id: 'sloc_costed', metadata: null }], {
      sloc_costed: { unit_cost_cents: 100, delivery_days: 1 },
    })

    expect(res.statusCode).toBe(503)
    expect(res.body).toEqual({ message: 'warehouse_allocation_snapshot_incomplete' })
  })
})
