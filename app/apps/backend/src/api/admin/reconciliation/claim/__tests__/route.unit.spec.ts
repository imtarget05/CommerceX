import { describe, expect, it, jest } from '@jest/globals'
import type { AuthenticatedMedusaRequest, MedusaResponse } from '@medusajs/framework/http'

const query = jest.fn(async () => ({ rowCount: 0, rows: [] as Array<Record<string, unknown>> }))
const Pool = jest.fn(() => ({ query }))
jest.doMock('pg', () => ({ Pool }))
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
  return { auth_context: { actor_id: 'user_finance_1' }, body }
}

describe('payment reconciliation claim request boundary', () => {
  it('rejects primitive and array bodies before claiming events', async () => {
    for (const body of ['10', 10, [], [1]]) {
      query.mockClear()
      const res = response()

      await POST(request(body) as unknown as AuthenticatedMedusaRequest, res as unknown as MedusaResponse)

      expect(res.statusCode).toBe(422)
      expect(res.body).toEqual({ message: 'request body must be an object' })
      expect(query).not.toHaveBeenCalled()
    }
  })

  it('rejects unknown claim fields before claiming events', async () => {
    query.mockClear()
    const res = response()

    await POST(request({ limit: 5, event_id: 'evt_synthetic_1', include_processed: true }) as unknown as AuthenticatedMedusaRequest,
      res as unknown as MedusaResponse)

    expect(res.statusCode).toBe(422)
    expect(res.body).toEqual({ message: 'Unknown reconciliation claim fields are not allowed' })
    expect(query).not.toHaveBeenCalled()
  })

  it('rejects string-valued limits instead of coercing them to numbers', async () => {
    query.mockClear()
    const res = response()

    await POST(request({ limit: '5' }) as unknown as AuthenticatedMedusaRequest, res as unknown as MedusaResponse)

    expect(res.statusCode).toBe(422)
    expect(res.body).toEqual({ message: 'limit must be an integer between 1 and 50' })
    expect(query).not.toHaveBeenCalled()
  })
})
