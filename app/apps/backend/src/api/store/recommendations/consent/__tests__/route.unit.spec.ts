import { describe, expect, it, jest } from '@jest/globals'
import type { MedusaResponse, MedusaStoreRequest } from '@medusajs/framework/http'

const updateCustomersWorkflow = jest.fn()
jest.doMock('@medusajs/core-flows', () => ({ updateCustomersWorkflow }))
const { Modules } = require('@medusajs/framework/utils') as typeof import('@medusajs/framework/utils')
const { POST } = require('../route') as typeof import('../route')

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

describe('recommendation consent request boundary', () => {
  it('updates only the authenticated customer consent and preserves existing metadata', async () => {
    const run = jest.fn(async () => ({ result: {} }))
    jest.mocked(updateCustomersWorkflow).mockReturnValue({ run } as unknown as ReturnType<typeof updateCustomersWorkflow>)
    const customer = { retrieveCustomer: jest.fn(async () => ({ metadata: { locale: 'vi', existing_flag: true } })) }
    const req = {
      body: { enabled: true },
      auth_context: { actor_id: 'cus_test_1', actor_type: 'customer' },
      scope: { resolve: jest.fn(() => customer) },
    }
    const res = response()

    await POST(req as unknown as MedusaStoreRequest, res as unknown as MedusaResponse)

    expect(req.scope.resolve).toHaveBeenCalledWith(Modules.CUSTOMER)
    expect(customer.retrieveCustomer).toHaveBeenCalledWith('cus_test_1')
    expect(updateCustomersWorkflow).toHaveBeenCalledWith(req.scope)
    expect(run).toHaveBeenCalledWith({ input: {
      selector: { id: 'cus_test_1' },
      update: { metadata: expect.objectContaining({
        locale: 'vi', existing_flag: true, recommendations_consent: true,
        recommendations_consent_updated_at: expect.any(String),
      }) },
    } })
    expect(res.statusCode).toBe(200)
    expect(res.body).toEqual({ recommendations_consent: true })
  })

  it('rejects a non-customer actor before resolving customer data', async () => {
    const req = {
      body: { enabled: false },
      auth_context: { actor_id: 'user_admin_1', actor_type: 'user' },
      scope: { resolve: jest.fn() },
    }
    const res = response()

    await POST(req as unknown as MedusaStoreRequest, res as unknown as MedusaResponse)

    expect(res.statusCode).toBe(401)
    expect(res.body).toEqual({ message: 'customer_authentication_required' })
    expect(req.scope.resolve).not.toHaveBeenCalled()
  })

  it('rejects malformed consent payload before resolving customer data', async () => {
    const req = {
      body: { enabled: false, customer_id: 'cus_other_1' },
      auth_context: { actor_id: 'cus_test_1', actor_type: 'customer' },
      scope: { resolve: jest.fn() },
    }
    const res = response()

    await POST(req as unknown as MedusaStoreRequest, res as unknown as MedusaResponse)

    expect(res.statusCode).toBe(422)
    expect(req.scope.resolve).not.toHaveBeenCalled()
  })
})
