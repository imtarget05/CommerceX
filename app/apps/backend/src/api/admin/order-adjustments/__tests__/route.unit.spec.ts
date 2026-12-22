import { createHash } from 'node:crypto'
import { describe, expect, it, jest } from '@jest/globals'
import type { AuthenticatedMedusaRequest, MedusaResponse } from '@medusajs/framework/http'

type FakeResult = { rowCount: number; rows: Array<Record<string, unknown>> }
type FakeClient = { query: (sql: string) => Promise<FakeResult>; release: () => void }
const connect = jest.fn<() => Promise<FakeClient>>()
const Pool = jest.fn(() => ({ connect }))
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

describe('order adjustment request boundary', () => {
  it('rejects unknown fields before opening a database connection', async () => {
    const res = response()
    const req = {
      auth_context: { actor_id: 'user_finance_1' },
      get: () => 'adjustment-key-1',
      body: {
        order_id: 'order_synthetic_1',
        adjustment_type: 'price',
        adjustment_amount: 250,
        reason: 'Synthetic review',
        requester_id: 'user_finance_1',
        untrusted_override: 'ignored-by-contract',
      },
    }

    await POST(req as unknown as AuthenticatedMedusaRequest, res as unknown as MedusaResponse)

    expect(res.statusCode).toBe(422)
    expect(res.body).toEqual({ message: 'Unknown order adjustment fields are not allowed' })
    expect(connect).not.toHaveBeenCalled()
  })

  it('denies an authenticated actor without finance membership before reading the order', async () => {
    const clientQuery = jest.fn(async (sql: string) => {
      if (sql.includes('commerce_finance_actor')) return { rowCount: 0, rows: [] }
      return { rowCount: 0, rows: [] }
    })
    const release = jest.fn()
    connect.mockReset().mockResolvedValue({ query: clientQuery, release })
    const res = response()
    const req = {
      auth_context: { actor_id: 'user_unprivileged_1' },
      get: (name: string) => name === 'Idempotency-Key' ? 'adjustment-denied-key' : undefined,
      body: {
        order_id: 'order_synthetic_4', adjustment_type: 'price', adjustment_amount: 250,
        reason: 'Synthetic review', requester_id: 'user_unprivileged_1',
      },
    }

    await POST(req as unknown as AuthenticatedMedusaRequest, res as unknown as MedusaResponse)

    expect(res.statusCode).toBe(403)
    expect(res.body).toEqual({ message: 'Finance actor role is required' })
    expect(clientQuery.mock.calls.some(([sql]) => sql.includes('FROM "order"'))).toBe(false)
    expect(clientQuery.mock.calls.some(([sql]) => sql.includes('INSERT INTO commerce_order_adjustment'))).toBe(false)
    expect(release).toHaveBeenCalledTimes(1)
  })

  it('rolls back and releases the client when a database operation fails', async () => {
    const failure = new Error('synthetic database failure')
    const clientQuery = jest.fn(async (sql: string) => {
      if (sql === 'BEGIN') return { rowCount: 0, rows: [] }
      if (sql.includes('commerce_finance_actor')) throw failure
      return { rowCount: 0, rows: [] }
    })
    const release = jest.fn()
    connect.mockReset().mockResolvedValue({ query: clientQuery, release })
    const res = response()
    const req = {
      auth_context: { actor_id: 'user_finance_1' },
      get: (name: string) => name === 'Idempotency-Key' ? 'adjustment-db-failure' : undefined,
      body: {
        order_id: 'order_synthetic_failure', adjustment_type: 'price', adjustment_amount: 250,
        reason: 'Synthetic database failure', requester_id: 'user_finance_1',
      },
    }

    await expect(POST(req as unknown as AuthenticatedMedusaRequest, res as unknown as MedusaResponse))
      .rejects.toBe(failure)

    expect(clientQuery.mock.calls.some(([sql]) => sql === 'ROLLBACK')).toBe(true)
    expect(clientQuery.mock.calls.some(([sql]) => sql === 'COMMIT')).toBe(false)
    expect(release).toHaveBeenCalledTimes(1)
  })

  it('creates a requested price adjustment using the order payment currency', async () => {
    const body = {
      order_id: 'order_synthetic_price', adjustment_type: 'price', adjustment_amount: 250,
      reason: 'Synthetic price correction', requester_id: 'user_finance_1',
    }
    const requestKey = 'adjustment-create-price'
    const inserted = {
      id: 'adjust_synthetic_price', ...body, currency_code: 'JPY', line_item_id: null,
      status: 'requested', request_key: requestKey, created_at: '2026-12-22T00:00:00.000Z',
    }
    const clientQuery = jest.fn(async (sql: string, params?: unknown[]) => {
      if (sql.includes('commerce_finance_actor')) return { rowCount: 1, rows: [{}] }
      if (sql.includes('FROM commerce_order_adjustment WHERE order_id=$1 AND request_key=$2')) {
        return { rowCount: 0, rows: [] }
      }
      if (sql.includes('FROM "order" o')) {
        return { rowCount: 1, rows: [{ id: body.order_id, currency_code: 'JPY' }] }
      }
      if (sql.includes('INSERT INTO commerce_order_adjustment')) {
        expect(params?.[1]).toBe(body.order_id)
        expect(params?.[2]).toBe('price')
        expect(params?.[3]).toBe(250)
        expect(params?.[4]).toBe('JPY')
        expect(params?.[7]).toBe('user_finance_1')
        expect(params?.[8]).toBe(requestKey)
        return { rowCount: 1, rows: [inserted] }
      }
      return { rowCount: 0, rows: [] }
    })
    const release = jest.fn()
    connect.mockReset().mockResolvedValue({ query: clientQuery, release })
    const res = response()
    const req = {
      auth_context: { actor_id: 'user_finance_1' },
      get: (name: string) => name === 'Idempotency-Key' ? requestKey : undefined,
      body,
    }

    await POST(req as unknown as AuthenticatedMedusaRequest, res as unknown as MedusaResponse)

    expect(res.statusCode).toBe(201)
    expect(res.body).toEqual({ adjustment: inserted })
    expect(clientQuery.mock.calls.some(([sql]) => sql.includes("VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'requested',$9,$10)"))).toBe(true)
    expect(clientQuery.mock.calls.some(([sql]) => sql === 'COMMIT')).toBe(true)
    expect(release).toHaveBeenCalledTimes(1)
  })

  it('rejects a line-item adjustment when the item is not part of the order', async () => {
    const clientQuery = jest.fn(async (sql: string) => {
      if (sql.includes('commerce_finance_actor')) return { rowCount: 1, rows: [{}] }
      if (sql.includes('FROM commerce_order_adjustment WHERE order_id=$1 AND request_key=$2')) {
        return { rowCount: 0, rows: [] }
      }
      if (sql.includes('FROM "order" o')) {
        return { rowCount: 1, rows: [{ id: 'order_synthetic_line', currency_code: 'USD' }] }
      }
      if (sql.includes('FROM order_item WHERE order_id=$1')) return { rowCount: 0, rows: [] }
      return { rowCount: 0, rows: [] }
    })
    const release = jest.fn()
    connect.mockReset().mockResolvedValue({ query: clientQuery, release })
    const res = response()
    const req = {
      auth_context: { actor_id: 'user_finance_1' },
      get: (name: string) => name === 'Idempotency-Key' ? 'adjustment-foreign-line' : undefined,
      body: {
        order_id: 'order_synthetic_line', adjustment_type: 'line_item', adjustment_amount: 250,
        reason: 'Synthetic line correction', requester_id: 'user_finance_1', line_item_id: 'item_other_order',
      },
    }

    await POST(req as unknown as AuthenticatedMedusaRequest, res as unknown as MedusaResponse)

    expect(res.statusCode).toBe(422)
    expect(res.body).toEqual({ message: 'line_item_id does not belong to this order' })
    expect(clientQuery.mock.calls.some(([sql]) => sql.includes('INSERT INTO commerce_order_adjustment'))).toBe(false)
    expect(clientQuery.mock.calls.some(([sql]) => sql === 'COMMIT')).toBe(true)
    expect(release).toHaveBeenCalledTimes(1)
  })

  it('returns not found and does not persist when the order has no active payment collection', async () => {
    const clientQuery = jest.fn(async (sql: string) => {
      if (sql.includes('commerce_finance_actor')) return { rowCount: 1, rows: [{}] }
      if (sql.includes('FROM commerce_order_adjustment WHERE order_id=$1 AND request_key=$2')) {
        return { rowCount: 0, rows: [] }
      }
      if (sql.includes('FROM "order" o')) return { rowCount: 0, rows: [] }
      return { rowCount: 0, rows: [] }
    })
    const release = jest.fn()
    connect.mockReset().mockResolvedValue({ query: clientQuery, release })
    const res = response()
    const req = {
      auth_context: { actor_id: 'user_finance_1' },
      get: (name: string) => name === 'Idempotency-Key' ? 'adjustment-missing-payment' : undefined,
      body: {
        order_id: 'order_synthetic_unpaid', adjustment_type: 'price', adjustment_amount: 250,
        reason: 'Synthetic price review', requester_id: 'user_finance_1',
      },
    }

    await POST(req as unknown as AuthenticatedMedusaRequest, res as unknown as MedusaResponse)

    expect(res.statusCode).toBe(404)
    expect(res.body).toEqual({ message: 'Order not found' })
    expect(clientQuery.mock.calls.some(([sql]) => sql.includes('INSERT INTO commerce_order_adjustment'))).toBe(false)
    expect(clientQuery.mock.calls.some(([sql]) => sql === 'COMMIT')).toBe(true)
    expect(release).toHaveBeenCalledTimes(1)
  })

  it('replays a matching line-item request before rechecking current order-item state', async () => {
    const body = {
      order_id: 'order_synthetic_2', adjustment_type: 'line_item', adjustment_amount: 250,
      reason: 'Synthetic review', requester_id: 'user_finance_1', line_item_id: 'item_synthetic_1',
    }
    const requestKey = 'adjustment-replay-key'
    const requestHash = createHash('sha256').update(JSON.stringify(body)).digest('hex')
    const adjustment = {
      id: 'adjust_synthetic_1', ...body, currency_code: 'USD', status: 'requested', request_key: requestKey,
      request_hash: requestHash, response: null,
    }
    const clientQuery = jest.fn(async (sql: string) => {
      if (sql.includes('commerce_finance_actor')) return { rowCount: 1, rows: [{}] }
      if (sql.includes('FROM commerce_order_adjustment WHERE order_id=$1 AND request_key=$2')) {
        return { rowCount: 1, rows: [adjustment] }
      }
      return { rowCount: 0, rows: [] }
    })
    const release = jest.fn()
    connect.mockReset().mockResolvedValue({ query: clientQuery, release })
    const res = response()
    const req = {
      auth_context: { actor_id: 'user_finance_1' },
      get: (name: string) => name === 'Idempotency-Key' ? requestKey : undefined,
      body,
    }

    await POST(req as unknown as AuthenticatedMedusaRequest, res as unknown as MedusaResponse)

    expect(res.statusCode).toBe(200)
    expect(res.body).toEqual({ adjustment, replayed: true })
    const lockIndex = clientQuery.mock.calls.findIndex(([sql]) => sql.includes('pg_advisory_xact_lock'))
    const replayIndex = clientQuery.mock.calls.findIndex(([sql]) => sql.includes('FROM commerce_order_adjustment WHERE order_id=$1 AND request_key=$2'))
    expect(lockIndex).toBeGreaterThanOrEqual(0)
    expect(replayIndex).toBeGreaterThan(lockIndex)
    expect(clientQuery.mock.calls.some(([sql]) => sql.includes('SELECT request_hash FROM commerce_order_adjustment'))).toBe(false)
    expect(clientQuery.mock.calls.some(([sql]) => sql.includes('FROM "order"'))).toBe(false)
    expect(clientQuery.mock.calls.some(([sql]) => sql.includes('FROM order_item'))).toBe(false)
    expect(release).toHaveBeenCalledTimes(1)
  })

  it('rejects a changed payload for an existing key before checking current order state', async () => {
    const body = {
      order_id: 'order_synthetic_3', adjustment_type: 'line_item', adjustment_amount: 300,
      reason: 'Changed synthetic review', requester_id: 'user_finance_1', line_item_id: 'item_synthetic_2',
    }
    const requestKey = 'adjustment-conflict-key'
    const existingAdjustment = {
      id: 'adjust_synthetic_2', order_id: body.order_id, adjustment_type: 'line_item', adjustment_amount: 250,
      currency_code: 'USD', line_item_id: body.line_item_id, reason: 'Original synthetic review',
      requester_id: body.requester_id, status: 'requested', request_key: requestKey, request_hash: '0'.repeat(64),
    }
    const clientQuery = jest.fn(async (sql: string) => {
      if (sql.includes('commerce_finance_actor')) return { rowCount: 1, rows: [{}] }
      if (sql.includes('FROM commerce_order_adjustment WHERE order_id=$1 AND request_key=$2')) {
        return { rowCount: 1, rows: [existingAdjustment] }
      }
      return { rowCount: 0, rows: [] }
    })
    const release = jest.fn()
    connect.mockReset().mockResolvedValue({ query: clientQuery, release })
    const res = response()
    const req = {
      auth_context: { actor_id: 'user_finance_1' },
      get: (name: string) => name === 'Idempotency-Key' ? requestKey : undefined,
      body,
    }

    await POST(req as unknown as AuthenticatedMedusaRequest, res as unknown as MedusaResponse)

    expect(res.statusCode).toBe(409)
    expect(res.body).toEqual({ message: 'Idempotency-Key was used with a different adjustment request' })
    expect(clientQuery.mock.calls.some(([sql]) => sql.includes('FROM "order"'))).toBe(false)
    expect(clientQuery.mock.calls.some(([sql]) => sql.includes('FROM order_item'))).toBe(false)
    expect(release).toHaveBeenCalledTimes(1)
  })
})
