import { describe, expect, it, jest } from '@jest/globals'
import type { AuthenticatedMedusaRequest, MedusaResponse } from '@medusajs/framework/http'

type FakeResult = { rowCount?: number | null; rows: Array<Record<string, unknown>> }
type FakeClient = { query: (sql: string, params?: unknown[]) => Promise<FakeResult>; release: () => void }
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
  it('rejects a missing actor before requesting a database connection', async () => {
    const req = { auth_context: undefined, body: { expected_revision: 0 }, params: { id: 'approval_test_1' } }
    const res = response()

    await POST(req as unknown as AuthenticatedMedusaRequest, res as unknown as MedusaResponse)

    expect(res.statusCode).toBe(401)
    expect(connect).not.toHaveBeenCalled()
  })

  it('rejects negative, fractional, unsafe or non-number revisions before requesting a database connection', async () => {
    const invalidRevisions: unknown[] = [-1, 1.5, Number.MAX_SAFE_INTEGER + 1, '0', null]
    for (const expected_revision of invalidRevisions) {
      const req = { auth_context: { actor_id: 'user_finance_1' }, body: { expected_revision },
        params: { id: 'approval_test_1' } }
      const res = response()

      await POST(req as unknown as AuthenticatedMedusaRequest, res as unknown as MedusaResponse)

      expect(res.statusCode).toBe(422)
    }
    expect(connect).not.toHaveBeenCalled()
  })

  it('rejects unknown approval fields before requesting a database connection', async () => {
    const req = {
      auth_context: { actor_id: 'user_finance_1' },
      body: { expected_revision: 0, approved_by: 'user_other' },
      params: { id: 'approval_test_1' },
    }
    const res = response()

    await POST(req as unknown as AuthenticatedMedusaRequest, res as unknown as MedusaResponse)

    expect(res.statusCode).toBe(422)
    expect(res.body).toEqual({ message: 'Unknown refund approval fields are not allowed' })
    expect(connect).not.toHaveBeenCalled()
  })

  it('prevents the requester from approving their own refund without issuing an update', async () => {
    const clientQuery = jest.fn< (sql: string, params?: unknown[]) => Promise<FakeResult> >(async (sql) => {
      if (sql === 'BEGIN' || sql === 'COMMIT') return { rows: [] }
      if (sql.includes('commerce_finance_actor')) return { rowCount: 1, rows: [{}] }
      if (sql.includes('SELECT requested_by')) return { rowCount: 1, rows: [{ requested_by: 'user_finance_1' }] }
      return { rowCount: 0, rows: [] }
    })
    const release = jest.fn<() => void>()
    connect.mockReset().mockResolvedValue({ query: clientQuery, release })
    const req = {
      auth_context: { actor_id: 'user_finance_1' }, body: { expected_revision: 0 },
      params: { id: 'approval_test_self_approval' },
    }
    const res = response()

    await POST(req as unknown as AuthenticatedMedusaRequest, res as unknown as MedusaResponse)

    expect(res.statusCode).toBe(403)
    expect(res.body).toEqual({ message: 'Refund requester and approver must be distinct authenticated actors' })
    expect(clientQuery.mock.calls.some(([sql]) => sql.startsWith('UPDATE'))).toBe(false)
    expect(release).toHaveBeenCalledTimes(1)
  })

  it('denies an actor without refund_approver role before reading the approval row', async () => {
    const clientQuery = jest.fn<(sql: string, params?: unknown[]) => Promise<FakeResult>>()
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rowCount: 0, rows: [] })
      .mockResolvedValueOnce({ rows: [] })
    const release = jest.fn<() => void>()
    connect.mockReset().mockResolvedValue({ query: clientQuery, release })
    const req = {
      auth_context: { actor_id: 'user_not_approver' }, body: { expected_revision: 0 },
      params: { id: 'approval_test_role_denial' },
    }
    const res = response()

    await POST(req as unknown as AuthenticatedMedusaRequest, res as unknown as MedusaResponse)

    expect(res.statusCode).toBe(403)
    expect(res.body).toEqual({ message: 'Refund approver role is required' })
    expect(clientQuery.mock.calls.some(([sql]) => sql.includes('commerce_refund_approval'))).toBe(false)
    expect(release).toHaveBeenCalledTimes(1)
  })

  it('returns a conflict when the pending approval revision is stale', async () => {
    const clientQuery = jest.fn<(sql: string, params?: unknown[]) => Promise<FakeResult>>()
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{}] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ requested_by: 'user_requester' }] })
      .mockResolvedValueOnce({ rowCount: 0, rows: [] })
      .mockResolvedValueOnce({ rows: [] })
    const release = jest.fn<() => void>()
    connect.mockReset().mockResolvedValue({ query: clientQuery, release })
    const req = {
      auth_context: { actor_id: 'user_approver' }, body: { expected_revision: 4 },
      params: { id: 'approval_test_stale_revision' },
    }
    const res = response()

    await POST(req as unknown as AuthenticatedMedusaRequest, res as unknown as MedusaResponse)

    expect(res.statusCode).toBe(409)
    expect(res.body).toEqual({ message: 'Refund approval is no longer pending or its revision is stale' })
    const updateCall = clientQuery.mock.calls.find(([sql]) => sql.startsWith('UPDATE commerce_refund_approval'))
    expect(updateCall?.[1]).toEqual(['approval_test_stale_revision', 4, 'user_approver'])
    expect(release).toHaveBeenCalledTimes(1)
  })

  it('rolls back and releases the client when the finance-role query fails', async () => {
    const clientQuery = jest.fn<(sql: string, params?: unknown[]) => Promise<FakeResult>>()
      .mockResolvedValueOnce({ rows: [] })
      .mockRejectedValueOnce(new Error('synthetic finance role query outage'))
      .mockResolvedValueOnce({ rows: [] })
    const release = jest.fn<() => void>()
    connect.mockReset().mockResolvedValue({ query: clientQuery, release })
    const req = {
      auth_context: { actor_id: 'user_approver' }, body: { expected_revision: 0 },
      params: { id: 'approval_test_role_outage' },
    }
    const res = response()

    await expect(POST(req as unknown as AuthenticatedMedusaRequest, res as unknown as MedusaResponse))
      .rejects.toThrow('synthetic finance role query outage')

    expect(clientQuery.mock.calls.map(([sql]) => sql)).toContain('ROLLBACK')
    expect(release).toHaveBeenCalledTimes(1)
    expect(res.json).not.toHaveBeenCalled()
  })

  it('rolls back and releases the client when the conditional revision update fails', async () => {
    const clientQuery = jest.fn<(sql: string, params?: unknown[]) => Promise<FakeResult>>()
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{}] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ requested_by: 'user_requester' }] })
      .mockRejectedValueOnce(new Error('synthetic approval update outage'))
      .mockResolvedValueOnce({ rows: [] })
    const release = jest.fn<() => void>()
    connect.mockReset().mockResolvedValue({ query: clientQuery, release })
    const req = {
      auth_context: { actor_id: 'user_approver' }, body: { expected_revision: 2 },
      params: { id: 'approval_test_update_outage' },
    }
    const res = response()

    await expect(POST(req as unknown as AuthenticatedMedusaRequest, res as unknown as MedusaResponse))
      .rejects.toThrow('synthetic approval update outage')

    expect(clientQuery.mock.calls.map(([sql]) => sql)).toContain('ROLLBACK')
    expect(release).toHaveBeenCalledTimes(1)
    expect(res.json).not.toHaveBeenCalled()
  })
})
