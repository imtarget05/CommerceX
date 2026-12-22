import { describe, expect, it, jest } from '@jest/globals'
import { ContainerRegistrationKeys, Modules } from '@medusajs/framework/utils'
import type { MedusaResponse, MedusaStoreRequest } from '@medusajs/framework/http'
import { GET } from '../route'
import { performance } from 'node:perf_hooks'

function response() {
  const res = {
    statusCode: 200,
    body: undefined as unknown,
    status: jest.fn((code: number) => {
      res.statusCode = code
      return res
    }),
    json: jest.fn((body: unknown) => {
      res.body = body
      return res
    }),
  }
  return res
}

describe('customer recommendation authorization and scope', () => {
  it('rejects missing or non-customer identity before resolving customer data', async () => {
    for (const auth_context of [undefined, { actor_id: 'user_admin_1', actor_type: 'user' }]) {
      const res = response()
      const req = {
        auth_context,
        publishable_key_context: { sales_channel_ids: ['sc_test_1'] },
        scope: { resolve: jest.fn() },
      }

      await GET(req as unknown as MedusaStoreRequest, res as unknown as MedusaResponse)

      expect(res.statusCode).toBe(401)
      expect(req.scope.resolve).not.toHaveBeenCalled()
    }
  })

  it('rejects missing sales-channel scope before resolving customer data', async () => {
    const res = response()
    const req = {
      auth_context: { actor_id: 'cus_test_1', actor_type: 'customer' },
      publishable_key_context: { sales_channel_ids: [] },
      scope: { resolve: jest.fn() },
    }

    await GET(req as unknown as MedusaStoreRequest, res as unknown as MedusaResponse)

    expect(res.statusCode).toBe(403)
    expect(req.scope.resolve).not.toHaveBeenCalled()
  })

  it.each([
    undefined,
    { sales_channel_ids: null },
    { sales_channel_ids: 'sc_test_1' },
    { sales_channel_ids: [null] },
    { sales_channel_ids: [''] },
  ])('rejects absent or malformed sales-channel context before resolving customer data', async (context) => {
    const res = response()
    const req = {
      auth_context: { actor_id: 'cus_test_1', actor_type: 'customer' },
      publishable_key_context: context,
      scope: { resolve: jest.fn() },
    }

    await GET(req as unknown as MedusaStoreRequest, res as unknown as MedusaResponse)

    expect(res.statusCode).toBe(403)
    expect(res.body).toEqual({ message: 'publishable_key_has_no_sales_channel' })
    expect(req.scope.resolve).not.toHaveBeenCalled()
  })

  it('filters order history by authenticated customer and channel after explicit consent', async () => {
    const graph = jest.fn(async (query: { entity: string }) => query.entity === 'product'
      ? { data: [{ id: 'prod_shorts', handle: 'shorts', title: 'Shorts', status: 'published' }] }
      : { data: [{ items: [{ product_id: 'prod_tshirt' }] }] })
    const customer = { retrieveCustomer: jest.fn(async () => ({ metadata: { recommendations_consent: true } })) }
    const req = {
      auth_context: { actor_id: 'cus_test_1', actor_type: 'customer' },
      publishable_key_context: { sales_channel_ids: ['sc_test_1'] },
      scope: { resolve: jest.fn((key: string) => key === Modules.CUSTOMER ? customer : { graph }) },
    }
    const res = response()

    await GET(req as unknown as MedusaStoreRequest, res as unknown as MedusaResponse)

    expect(res.statusCode).toBe(200)
    expect(graph).toHaveBeenCalledWith(expect.objectContaining({
      entity: 'order',
      filters: { customer_id: 'cus_test_1', sales_channel_id: ['sc_test_1'] },
    }))
    expect(res.body).toEqual(expect.objectContaining({
      recommendations: [expect.objectContaining({ product_id: 'prod_shorts' })],
    }))
    expect(req.scope.resolve).toHaveBeenCalledWith(ContainerRegistrationKeys.QUERY)
  })

  it('measures successful route latency across customer and catalog reads', async () => {
    const timeline: string[] = []
    const clock = jest.spyOn(performance, 'now').mockImplementation(() => {
      timeline.push('clock')
      return timeline.filter((entry) => entry === 'clock').length === 1 ? 100 : 145
    })
    const graph = jest.fn(async (query: { entity: string }) => {
      timeline.push(`query:${query.entity}`)
      return query.entity === 'product'
        ? { data: [{ id: 'prod_test', handle: 'test-product', title: 'Test product', status: 'published' }] }
        : { data: [] }
    })
    const customer = { retrieveCustomer: jest.fn(async () => {
      timeline.push('customer')
      return { metadata: { recommendations_consent: true } }
    }) }
    const req = {
      auth_context: { actor_id: 'cus_test_1', actor_type: 'customer' },
      publishable_key_context: { sales_channel_ids: ['sc_test_1'] },
      scope: { resolve: jest.fn((key: string) => key === Modules.CUSTOMER ? customer : { graph }) },
    }
    const res = response()

    try {
      await GET(req as unknown as MedusaStoreRequest, res as unknown as MedusaResponse)

      expect(timeline[0]).toBe('clock')
      expect(timeline.indexOf('customer')).toBeGreaterThan(timeline.indexOf('clock'))
      expect(timeline.indexOf('query:product')).toBeGreaterThan(timeline.indexOf('customer'))
      expect(timeline[timeline.length - 1]).toBe('clock')
      expect(res.body).toEqual(expect.objectContaining({ latency_ms: 45 }))
    } finally {
      clock.mockRestore()
    }
  })

  it('falls back to cold-start ranking when consented order-history lookup fails', async () => {
    const graph = jest.fn(async (query: { entity: string }) => {
      if (query.entity === 'product') {
        return { data: [{ id: 'prod_shirt', handle: 't-shirt', title: 'T-shirt', status: 'published' }] }
      }
      throw new Error('synthetic history lookup failure')
    })
    const customer = { retrieveCustomer: jest.fn(async () => ({ metadata: { recommendations_consent: true } })) }
    const req = {
      auth_context: { actor_id: 'cus_test_1', actor_type: 'customer' },
      publishable_key_context: { sales_channel_ids: ['sc_test_1'] },
      scope: { resolve: jest.fn((key: string) => key === Modules.CUSTOMER ? customer : { graph }) },
    }
    const res = response()

    await GET(req as unknown as MedusaStoreRequest, res as unknown as MedusaResponse)

    expect(res.statusCode).toBe(200)
    expect(res.body).toEqual(expect.objectContaining({
      ranking_mode: 'cold_start_popularity',
      recommendations: [expect.objectContaining({ product_id: 'prod_shirt', handle: 't-shirt' })],
    }))
    expect(graph).toHaveBeenCalledTimes(2)
  })

  it('uses visible popular fallback when consented co-occurrence candidates are outside the channel', async () => {
    const graph = jest.fn(async (query: { entity: string }) => query.entity === 'product'
      ? { data: [
        { id: 'prod_tshirt', handle: 't-shirt', title: 'T-shirt', status: 'published' },
        { id: 'prod_sweatpants', handle: 'sweatpants', title: 'Sweatpants', status: 'published' },
      ] }
      : { data: [{ items: [{ product_id: 'prod_tshirt' }] }] })
    const customer = { retrieveCustomer: jest.fn(async () => ({ metadata: { recommendations_consent: true } })) }
    const req = {
      auth_context: { actor_id: 'cus_test_1', actor_type: 'customer' },
      publishable_key_context: { sales_channel_ids: ['sc_test_1'] },
      scope: { resolve: jest.fn((key: string) => key === Modules.CUSTOMER ? customer : { graph }) },
    }
    const res = response()

    await GET(req as unknown as MedusaStoreRequest, res as unknown as MedusaResponse)

    expect(res.body).toEqual(expect.objectContaining({
      ranking_mode: 'cold_start_popularity',
      recommendations: [expect.objectContaining({ product_id: 'prod_sweatpants', handle: 'sweatpants' })],
    }))
  })

  it('denies recommendations without explicit consent before querying orders', async () => {
    const graph = jest.fn()
    const customer = { retrieveCustomer: jest.fn(async () => ({ metadata: { recommendations_consent: false } })) }
    const req = {
      auth_context: { actor_id: 'cus_test_1', actor_type: 'customer' },
      publishable_key_context: { sales_channel_ids: ['sc_test_1'] },
      scope: { resolve: jest.fn((key: string) => key === Modules.CUSTOMER ? customer : { graph }) },
    }
    const res = response()

    await GET(req as unknown as MedusaStoreRequest, res as unknown as MedusaResponse)

    expect(res.statusCode).toBe(403)
    expect(graph).not.toHaveBeenCalled()
  })
})
