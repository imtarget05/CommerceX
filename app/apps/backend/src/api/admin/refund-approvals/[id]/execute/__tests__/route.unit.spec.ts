import { describe, expect, it, jest } from '@jest/globals'
import { createHash } from 'node:crypto'
import type { AuthenticatedMedusaRequest, MedusaResponse } from '@medusajs/framework/http'

type FakeResult = { rowCount?: number | null; rows: Array<Record<string, unknown>> }
type FakeQuery = (sql: string, params?: unknown[]) => Promise<FakeResult>
type FakeClient = { query: jest.Mock<FakeQuery>; release: jest.Mock<() => void> }
type WorkflowResult = { errors: unknown[]; transaction: { hasFinished: () => boolean } }
const connect = jest.fn<() => Promise<FakeClient>>()
const poolQuery = jest.fn<FakeQuery>()
const Pool = jest.fn(() => ({ connect, query: poolQuery }))
const refundPaymentWorkflow = jest.fn<(scope: unknown) => { run: (input: unknown) => Promise<WorkflowResult> }>()
jest.doMock('pg', () => ({ Pool }))
jest.doMock('@medusajs/core-flows', () => ({ refundPaymentWorkflow }))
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

describe('refund execution request boundary', () => {
  it('rejects a missing actor before requesting a database connection', async () => {
    const req = { auth_context: undefined, get: () => 'refund-key-1', params: { id: 'approval_test_1' } }
    const res = response()

    await POST(req as unknown as AuthenticatedMedusaRequest, res as unknown as MedusaResponse)

    expect(res.statusCode).toBe(401)
    expect(connect).not.toHaveBeenCalled()
    expect(refundPaymentWorkflow).not.toHaveBeenCalled()
  })

  it('rejects an invalid idempotency key before requesting a database connection', async () => {
    const req = { auth_context: { actor_id: 'user_finance_1' }, get: () => 'has space',
      params: { id: 'approval_test_1' } }
    const res = response()

    await POST(req as unknown as AuthenticatedMedusaRequest, res as unknown as MedusaResponse)

    expect(res.statusCode).toBe(400)
    expect(connect).not.toHaveBeenCalled()
    expect(refundPaymentWorkflow).not.toHaveBeenCalled()
  })

  it('denies execution by a finance actor other than the recorded approver', async () => {
    const approval = {
      id: 'refund_test_owner', order_id: 'order_test_owner', payment_id: 'pay_test_owner',
      amount_minor: '1250', currency_code: 'USD', reason: 'Synthetic owner check',
      approved_by: 'user_other_approver', status: 'approved',
    }
    const clientQuery = jest.fn<FakeQuery>()
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{}] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [approval] })
      .mockResolvedValueOnce({ rows: [] })
    const release = jest.fn<() => void>()
    connect.mockReset().mockResolvedValue({ query: clientQuery, release })
    refundPaymentWorkflow.mockClear()
    poolQuery.mockReset()
    const req = {
      auth_context: { actor_id: 'user_finance_1' },
      get: (name: string) => name === 'Idempotency-Key' ? 'refund-execute-owner-check' : undefined,
      params: { id: approval.id }, scope: {},
    }
    const res = response()

    await POST(req as unknown as AuthenticatedMedusaRequest, res as unknown as MedusaResponse)

    expect(res.statusCode).toBe(403)
    expect(res.body).toEqual({ message: 'Only the approving finance actor may execute this refund' })
    expect(refundPaymentWorkflow).not.toHaveBeenCalled()
    expect(poolQuery).not.toHaveBeenCalled()
    expect(release).toHaveBeenCalledTimes(1)
  })

  it('replays a completed execution response without invoking the refund workflow', async () => {
    const approval = {
      id: 'refund_test_completed', order_id: 'order_test_completed', payment_id: 'pay_test_completed',
      amount_minor: '1250', currency_code: 'USD', reason: 'Synthetic completed replay',
      approved_by: 'user_finance_1', status: 'completed',
    }
    const key = 'refund-execute-completed'
    const requestHash = createHash('sha256').update(JSON.stringify({ approval_id: approval.id })).digest('hex')
    const responseBody = {
      approval_id: approval.id, order_id: approval.order_id, payment_id: approval.payment_id,
      refund_id: 'refund_durable_1', amount_minor: 1250, payment_mode: 'local_simulator_only',
    }
    const clientQuery = jest.fn<FakeQuery>()
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{}] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [approval] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ request_hash: requestHash, status: 'completed', response: responseBody }] })
      .mockResolvedValueOnce({ rows: [] })
    const release = jest.fn<() => void>()
    connect.mockReset().mockResolvedValue({ query: clientQuery, release })
    refundPaymentWorkflow.mockClear()
    poolQuery.mockReset()
    const req = {
      auth_context: { actor_id: 'user_finance_1' },
      get: (name: string) => name === 'Idempotency-Key' ? key : undefined,
      params: { id: approval.id }, scope: {},
    }
    const res = response()

    await POST(req as unknown as AuthenticatedMedusaRequest, res as unknown as MedusaResponse)

    expect(res.statusCode).toBe(200)
    expect(res.body).toEqual(responseBody)
    expect(refundPaymentWorkflow).not.toHaveBeenCalled()
    expect(poolQuery).not.toHaveBeenCalled()
    expect(release).toHaveBeenCalledTimes(1)
  })

  it('recovers a processing execution only from an exact durable refund record', async () => {
    const approval = {
      id: 'refund_test_recovery', order_id: 'order_test_recovery', payment_id: 'pay_test_recovery',
      amount_minor: '1250', currency_code: 'USD', reason: 'Synthetic recovery',
      approved_by: 'user_finance_1', status: 'executing',
    }
    const key = 'refund-execute-recovery'
    const requestHash = createHash('sha256').update(JSON.stringify({ approval_id: approval.id })).digest('hex')
    const clientQuery = jest.fn<FakeQuery>()
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{}] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [approval] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ request_hash: requestHash, status: 'processing', response: null }] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ id: 'refund_durable_recovered', amount: '12.50' }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] })
    const release = jest.fn<() => void>()
    connect.mockReset().mockResolvedValue({ query: clientQuery, release })
    refundPaymentWorkflow.mockClear()
    poolQuery.mockReset()
    const req = {
      auth_context: { actor_id: 'user_finance_1' },
      get: (name: string) => name === 'Idempotency-Key' ? key : undefined,
      params: { id: approval.id }, scope: {},
    }
    const res = response()

    await POST(req as unknown as AuthenticatedMedusaRequest, res as unknown as MedusaResponse)

    expect(res.statusCode).toBe(200)
    expect(res.body).toEqual(expect.objectContaining({
      approval_id: approval.id, refund_id: 'refund_durable_recovered', amount_minor: 1250, recovered: true,
    }))
    expect(refundPaymentWorkflow).not.toHaveBeenCalled()
    expect(clientQuery.mock.calls.some(([sql]) => sql.includes("SET status='completed'"))).toBe(true)
    expect(release).toHaveBeenCalledTimes(1)
  })

  it('marks recovery uncertain and never reruns the workflow when the durable refund amount differs', async () => {
    const approval = {
      id: 'refund_test_recovery_mismatch', order_id: 'order_test_recovery_mismatch',
      payment_id: 'pay_test_recovery_mismatch', amount_minor: '1250', currency_code: 'USD',
      reason: 'Synthetic recovery mismatch', approved_by: 'user_finance_1', status: 'executing',
    }
    const key = 'refund-execute-recovery-mismatch'
    const requestHash = createHash('sha256').update(JSON.stringify({ approval_id: approval.id })).digest('hex')
    const clientQuery = jest.fn<FakeQuery>()
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{}] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [approval] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ request_hash: requestHash, status: 'processing', response: null }] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ id: 'refund_durable_wrong_amount', amount: '12.49' }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] })
    const release = jest.fn<() => void>()
    connect.mockReset().mockResolvedValue({ query: clientQuery, release })
    refundPaymentWorkflow.mockClear()
    poolQuery.mockReset()
    const req = {
      auth_context: { actor_id: 'user_finance_1' },
      get: (name: string) => name === 'Idempotency-Key' ? key : undefined,
      params: { id: approval.id }, scope: {},
    }
    const res = response()

    await POST(req as unknown as AuthenticatedMedusaRequest, res as unknown as MedusaResponse)

    expect(res.statusCode).toBe(503)
    expect(res.body).toEqual({
      message: 'Refund outcome requires reconciliation; do not retry with a new key', retryable: false,
    })
    expect(refundPaymentWorkflow).not.toHaveBeenCalled()
    expect(clientQuery.mock.calls.filter(([sql]) => sql.includes("SET status='uncertain'")).length).toBe(2)
    expect(release).toHaveBeenCalledTimes(1)
  })

  it('passes an exact decimal string to Medusa and verifies the durable refund in minor units', async () => {
    const approval = {
      id: 'refund_test_1', order_id: 'order_test_1', payment_id: 'pay_test_1',
      amount_minor: '9007199254740991', currency_code: 'USD', reason: 'Synthetic refund test',
      approved_by: 'user_finance_1', status: 'approved',
    }
    const candidate = {
      payment_id: 'pay_test_1', amount_minor: '9007199254740991', currency_code: 'USD',
      captured_amount: '90071992547409.91', refunded_amount: '0.00', simulator_status: 'captured',
      simulator_amount: '90071992547409.91', simulator_refunded_amount: '0.00',
    }
    const clientQuery = jest.fn<FakeQuery>()
    for (const result of [
      { rowCount: undefined, rows: [] },
      { rowCount: 1, rows: [{}] },
      { rowCount: undefined, rows: [] },
      { rowCount: 1, rows: [approval] },
      { rowCount: 0, rows: [] },
      { rowCount: 1, rows: [candidate] },
      { rowCount: 1, rows: [] },
      { rowCount: 1, rows: [] },
      { rowCount: undefined, rows: [] },
    ]) clientQuery.mockResolvedValueOnce(result)
    const release = jest.fn<() => void>()
    const completionQuery = jest.fn<FakeQuery>()
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [] })
      .mockResolvedValueOnce({ rows: [] })
    const completionRelease = jest.fn<() => void>()
    connect.mockReset()
      .mockResolvedValueOnce({ query: clientQuery, release })
      .mockResolvedValueOnce({ query: completionQuery, release: completionRelease })
    const workflowRun = jest.fn<(input: unknown) => Promise<WorkflowResult>>()
      .mockResolvedValue({ errors: [], transaction: { hasFinished: () => true } })
    refundPaymentWorkflow.mockReturnValue({ run: workflowRun })
    poolQuery.mockReset()
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ id: 'refund_test_1', amount: '90071992547409.91' }] })
    const req = {
      auth_context: { actor_id: 'user_finance_1' },
      get: (name: string) => name === 'Idempotency-Key' ? 'refund-execute-key' : undefined,
      params: { id: 'refund_test_1' }, scope: {},
    }
    const res = response()

    await POST(req as unknown as AuthenticatedMedusaRequest, res as unknown as MedusaResponse)

    expect(res.statusCode).toBe(200)
    expect(workflowRun).toHaveBeenCalledWith(expect.objectContaining({
      input: expect.objectContaining({ amount: '90071992547409.91' }),
    }))
    expect(release).toHaveBeenCalledTimes(1)
    expect(completionQuery.mock.calls.map(([sql]) => sql)).toEqual([
      'BEGIN', expect.stringContaining('UPDATE commerce_refund_execution'),
      expect.stringContaining('UPDATE commerce_refund_approval'), 'COMMIT',
    ])
    expect(completionRelease).toHaveBeenCalledTimes(1)
  })

  it('marks the outcome uncertain when the workflow finishes without a matching durable refund', async () => {
    const approval = {
      id: 'refund_test_2', order_id: 'order_test_2', payment_id: 'pay_test_2',
      amount_minor: '1250', currency_code: 'USD', reason: 'Synthetic uncertain outcome',
      approved_by: 'user_finance_1', status: 'approved',
    }
    const candidate = {
      payment_id: 'pay_test_2', amount_minor: '1250', currency_code: 'USD',
      captured_amount: '12.50', refunded_amount: '0.00', simulator_status: 'captured',
      simulator_amount: '12.50', simulator_refunded_amount: '0.00',
    }
    const clientQuery = jest.fn<FakeQuery>()
    for (const result of [
      { rowCount: undefined, rows: [] },
      { rowCount: 1, rows: [{}] },
      { rowCount: undefined, rows: [] },
      { rowCount: 1, rows: [approval] },
      { rowCount: 0, rows: [] },
      { rowCount: 1, rows: [candidate] },
      { rowCount: 1, rows: [] },
      { rowCount: 1, rows: [] },
      { rowCount: undefined, rows: [] },
    ]) clientQuery.mockResolvedValueOnce(result)
    const release = jest.fn<() => void>()
    connect.mockReset().mockResolvedValue({ query: clientQuery, release })
    const workflowRun = jest.fn<(input: unknown) => Promise<WorkflowResult>>()
      .mockResolvedValue({ errors: [], transaction: { hasFinished: () => true } })
    refundPaymentWorkflow.mockReturnValue({ run: workflowRun })
    poolQuery.mockReset()
      .mockResolvedValueOnce({ rowCount: 0, rows: [] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [] })
    const req = {
      auth_context: { actor_id: 'user_finance_1' },
      get: (name: string) => name === 'Idempotency-Key' ? 'refund-execute-uncertain' : undefined,
      params: { id: 'refund_test_2' }, scope: {},
    }
    const res = response()

    await POST(req as unknown as AuthenticatedMedusaRequest, res as unknown as MedusaResponse)

    expect(res.statusCode).toBe(503)
    expect(res.body).toEqual({
      message: 'Refund outcome requires reconciliation; do not retry with a new key', retryable: false,
    })
    expect(poolQuery.mock.calls[1]?.[0]).toContain("SET status='uncertain'")
    expect(poolQuery.mock.calls[2]?.[0]).toContain("SET status='uncertain'")
    expect(release).toHaveBeenCalledTimes(1)
  })
})
