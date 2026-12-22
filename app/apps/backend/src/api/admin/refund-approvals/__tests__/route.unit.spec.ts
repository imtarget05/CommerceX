import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import { createHash } from 'node:crypto'
import type { AuthenticatedMedusaRequest, MedusaResponse } from '@medusajs/framework/http'

type FakeResult = { rowCount?: number | null; rows: Array<Record<string, unknown>> }
type FakeQuery = (sql: string, params?: unknown[]) => Promise<FakeResult>
type FakeClient = { query: jest.Mock<FakeQuery>; release: jest.Mock<() => void> }
const connect = jest.fn<() => Promise<FakeClient>>()
const Pool = jest.fn(() => ({ connect, query: jest.fn() }))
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

describe('refund approval request boundary', () => {
  beforeEach(() => {
    connect.mockClear()
  })

  it('requires an authenticated actor before requesting a database connection', async () => {
    const req = {
      auth_context: undefined,
      get: () => 'refund-request-key',
      body: { order_id: 'order_test_1', amount_minor: 100, reason: 'Synthetic test reason' },
    }
    const res = response()

    await POST(req as unknown as AuthenticatedMedusaRequest, res as unknown as MedusaResponse)

    expect(res.statusCode).toBe(401)
    expect(res.body).toEqual({ message: 'Authenticated finance actor is required' })
    expect(connect).not.toHaveBeenCalled()
  })

  it('rejects absent or malformed idempotency keys before requesting a database connection', async () => {
    for (const key of [undefined, '', 'has space', 'bad\nheader', 'x'.repeat(201)]) {
      const req = {
        auth_context: { actor_id: 'user_finance_1' },
        get: (name: string) => name === 'Idempotency-Key' ? key : undefined,
        body: { order_id: 'order_test_1', amount_minor: 100, reason: 'Synthetic test reason' },
      }
      const res = response()

      await POST(req as unknown as AuthenticatedMedusaRequest, res as unknown as MedusaResponse)

      expect(res.statusCode).toBe(400)
      expect(res.body).toEqual({ message: 'A valid Idempotency-Key header is required' })
      expect(connect).not.toHaveBeenCalled()
    }
  })

  it('rejects unknown request fields before requesting a database connection', async () => {
    const req = {
      auth_context: { actor_id: 'user_finance_1' },
      get: (name: string) => name === 'Idempotency-Key' ? 'refund-request-extra-field' : undefined,
      body: {
        order_id: 'order_test_1', amount_minor: 100, reason: 'Synthetic test reason', currency_code: 'EUR',
      },
    }
    const res = response()

    await POST(req as unknown as AuthenticatedMedusaRequest, res as unknown as MedusaResponse)

    expect(res.statusCode).toBe(422)
    expect(res.body).toEqual({ message: 'Unknown refund request fields are not allowed' })
    expect(connect).not.toHaveBeenCalled()
  })

  it('rejects invalid minor-unit amounts before requesting a database connection', async () => {
    const invalidAmounts: unknown[] = [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, '100', null]

    for (const amount_minor of invalidAmounts) {
      const req = {
        auth_context: { actor_id: 'user_finance_1' },
        get: (name: string) => name === 'Idempotency-Key' ? 'refund-request-key' : undefined,
        body: { order_id: 'order_test_1', amount_minor, reason: 'Synthetic test reason' },
      }
      const res = response()

      await POST(req as unknown as AuthenticatedMedusaRequest, res as unknown as MedusaResponse)

      expect(res.statusCode).toBe(422)
      expect(res.body).toEqual({ message: 'amount_minor must be a positive safe integer' })
    }

    expect(connect).not.toHaveBeenCalled()
  })

  it('replays the same approval request without rereading payment state', async () => {
    const actorId = 'user_finance_1'
    const requestKey = 'refund-request-replay'
    const body = { order_id: 'order_test_1', amount_minor: 100, reason: 'Synthetic test reason' }
    const requestHash = createHash('sha256').update(JSON.stringify(body)).digest('hex')
    const approval = {
      id: 'refund_existing_1', order_id: body.order_id, amount_minor: body.amount_minor,
      currency_code: 'USD', reason: body.reason, status: 'pending', revision: 0,
      requested_by: actorId, approved_by: null, created_at: 'synthetic-time',
    }
    const clientQuery = jest.fn<FakeQuery>()
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{}] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [approval] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ request_hash: requestHash }] })
      .mockResolvedValueOnce({ rows: [] })
    const release = jest.fn<() => void>()
    connect.mockReset().mockResolvedValue({ query: clientQuery, release })
    const req = {
      auth_context: { actor_id: actorId },
      get: (name: string) => name === 'Idempotency-Key' ? requestKey : undefined,
      body,
    }
    const res = response()

    await POST(req as unknown as AuthenticatedMedusaRequest, res as unknown as MedusaResponse)

    expect(res.statusCode).toBe(200)
    expect(res.body).toEqual({ approval, payment_mode: 'local_simulator_only', replayed: true })
    expect(clientQuery.mock.calls.some(([sql]) => sql.includes('commerce_payment_simulator'))).toBe(false)
    expect(clientQuery.mock.calls.some(([sql]) => sql.startsWith('INSERT INTO commerce_refund_approval'))).toBe(false)
    expect(release).toHaveBeenCalledTimes(1)
  })

  it('rejects a changed payload for an existing request key before payment lookup', async () => {
    const actorId = 'user_finance_1'
    const requestKey = 'refund-request-replay'
    const body = { order_id: 'order_test_1', amount_minor: 101, reason: 'Synthetic test reason' }
    const approval = {
      id: 'refund_existing_1', order_id: 'order_test_1', amount_minor: 100,
      currency_code: 'USD', reason: 'Synthetic test reason', status: 'pending', revision: 0,
      requested_by: actorId, approved_by: null, created_at: 'synthetic-time',
    }
    const clientQuery = jest.fn<FakeQuery>()
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{}] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [approval] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ request_hash: 'different-payload-hash' }] })
      .mockResolvedValueOnce({ rows: [] })
    const release = jest.fn<() => void>()
    connect.mockReset().mockResolvedValue({ query: clientQuery, release })
    const req = {
      auth_context: { actor_id: actorId },
      get: (name: string) => name === 'Idempotency-Key' ? requestKey : undefined,
      body,
    }
    const res = response()

    await POST(req as unknown as AuthenticatedMedusaRequest, res as unknown as MedusaResponse)

    expect(res.statusCode).toBe(409)
    expect(res.body).toEqual({ message: 'Idempotency-Key was used with a different refund request' })
    expect(clientQuery.mock.calls.some(([sql]) => sql.includes('commerce_payment_simulator'))).toBe(false)
    expect(clientQuery.mock.calls.some(([sql]) => sql.startsWith('INSERT INTO commerce_refund_approval'))).toBe(false)
    expect(release).toHaveBeenCalledTimes(1)
  })

  it('rolls back and releases the client when a transaction query fails', async () => {
    const clientQuery = jest.fn<FakeQuery>()
      .mockResolvedValueOnce({ rows: [] })
      .mockRejectedValueOnce(new Error('synthetic role lookup outage'))
      .mockResolvedValueOnce({ rows: [] })
    const release = jest.fn<() => void>()
    connect.mockReset().mockResolvedValue({ query: clientQuery, release })
    const req = {
      auth_context: { actor_id: 'user_finance_1' },
      get: (name: string) => name === 'Idempotency-Key' ? 'refund-request-db-failure' : undefined,
      body: { order_id: 'order_test_1', amount_minor: 100, reason: 'Synthetic test reason' },
    }
    const res = response()

    await expect(POST(req as unknown as AuthenticatedMedusaRequest, res as unknown as MedusaResponse))
      .rejects.toThrow('synthetic role lookup outage')

    expect(clientQuery.mock.calls.map(([sql]) => sql)).toContain('ROLLBACK')
    expect(release).toHaveBeenCalledTimes(1)
    expect(res.json).not.toHaveBeenCalled()
  })

})
