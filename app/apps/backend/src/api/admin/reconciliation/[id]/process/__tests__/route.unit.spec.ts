import { describe, expect, it, jest } from '@jest/globals'
import type { AuthenticatedMedusaRequest, MedusaResponse } from '@medusajs/framework/http'

const query = jest.fn(async () => ({ rowCount: 0, rows: [] as Array<Record<string, unknown>> }))
const Pool = jest.fn(() => ({ query }))
jest.doMock('pg', () => ({ Pool }))
jest.doMock('@medusajs/medusa/core-flows', () => ({ processPaymentWorkflow: jest.fn() }))
process.env.DATABASE_URL = 'postgres://127.0.0.1:1/commercex_unit_only'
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

function request(body: unknown) {
  return { auth_context: { actor_id: 'user_finance_1' }, params: { id: 'evt_synthetic_1' }, body }
}

describe('payment reconciliation process request boundary', () => {
  it('rejects missing, null, and non-object bodies before querying the inbox', async () => {
    for (const body of [undefined, null, 'lease-token', []]) {
      query.mockClear()
      const res = response()

      await POST(request(body) as unknown as AuthenticatedMedusaRequest, res as unknown as MedusaResponse)

      expect(res.statusCode).toBe(422)
      expect(query).not.toHaveBeenCalled()
    }
  })

  it('rejects empty, whitespace-only, and oversized lease tokens before querying the inbox', async () => {
    for (const lease_token of ['', '   ', 'x'.repeat(101)]) {
      query.mockClear()
      const res = response()

      await POST(request({ lease_token }) as unknown as AuthenticatedMedusaRequest, res as unknown as MedusaResponse)

      expect(res.statusCode).toBe(422)
      expect(query).not.toHaveBeenCalled()
    }
  })

  it('rejects fields outside the lease-token contract before querying the inbox', async () => {
    query.mockClear()
    const res = response()

    await POST(request({ lease_token: 'synthetic-lease', action: 'captured' }) as unknown as AuthenticatedMedusaRequest,
      res as unknown as MedusaResponse)

    expect(res.statusCode).toBe(422)
    expect(res.body).toEqual({ message: 'Unknown reconciliation process fields are not allowed' })
    expect(query).not.toHaveBeenCalled()
  })
})
