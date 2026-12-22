import { describe, expect, it, jest } from '@jest/globals'
import type { AuthenticatedMedusaRequest, MedusaResponse } from '@medusajs/framework/http'

const query = jest.fn(async () => ({ rowCount: 0, rows: [] as Array<Record<string, unknown>> }))
const Pool = jest.fn(() => ({ query }))
jest.doMock('pg', () => ({ Pool }))
process.env.DATABASE_URL = 'postgres://127.0.0.1:1/commercex_unit_only'
const { POST } = require('../route') as typeof import('../route')
const { GET } = require('../../../route') as typeof import('../../../route')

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

function request(body: unknown, queryParams: Record<string, unknown> = {}) {
  return {
    auth_context: { actor_id: 'user_finance_1' },
    params: { id: 'evt_synthetic_1' },
    body,
    query: queryParams,
  }
}

describe('payment reconciliation review request boundary', () => {
  it('rejects missing, null, and non-object review bodies before querying the inbox', async () => {
    for (const body of [undefined, null, 'matched', []]) {
      query.mockClear()
      const res = response()

      await POST(request(body) as unknown as AuthenticatedMedusaRequest, res as unknown as MedusaResponse)

      expect(res.statusCode).toBe(422)
      expect(query).not.toHaveBeenCalled()
    }
  })

  it('rejects fields outside the decision/revision/note contract before querying the inbox', async () => {
    query.mockClear()
    const res = response()

    await POST(request({ decision: 'matched', expected_revision: 0, reviewed_by: 'other' }) as unknown as AuthenticatedMedusaRequest,
      res as unknown as MedusaResponse)

    expect(res.statusCode).toBe(422)
    expect(res.body).toEqual({ message: 'Unknown reconciliation review fields are not allowed' })
    expect(query).not.toHaveBeenCalled()
  })

  it('rejects non-numeric review-list limits before querying the inbox', async () => {
    for (const limit of ['invalid', 'Infinity', '-1']) {
      query.mockClear()
      const res = response()

      await GET(request(undefined, { state: 'open', limit }) as unknown as AuthenticatedMedusaRequest,
        res as unknown as MedusaResponse)

      expect(res.statusCode).toBe(400)
      expect(res.body).toEqual({ message: 'limit must be a positive integer' })
      expect(query).not.toHaveBeenCalled()
    }
  })
})
