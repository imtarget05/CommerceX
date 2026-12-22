import { describe, expect, it, jest } from '@jest/globals'
import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'

const query = jest.fn(async () => ({ rowCount: 1, rows: [] }))
const Pool = jest.fn(() => ({ query }))
jest.doMock('pg', () => ({ Pool }))
process.env.DATABASE_URL = 'postgres://127.0.0.1:1/commercex_unit_only'
process.env.COMMERCE_MCP_AUDIT_SECRET = 'commercex-synthetic-mcp-audit-secret'
const { POST } = require('../route') as typeof import('../route')

const secret = 'commercex-synthetic-mcp-audit-secret'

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

function request(body: unknown, suppliedSecret = secret) {
  return { body, headers: { 'x-commerce-mcp-audit-secret': suppliedSecret } }
}

describe('internal MCP audit request boundary', () => {
  it('rejects malformed or unauthorized events before querying the audit table', async () => {
    const res = response()

    await POST(request({}) as unknown as MedusaRequest, res as unknown as MedusaResponse)
    expect(res.statusCode).toBe(400)
    expect(query).not.toHaveBeenCalled()

    const denied = response()
    await POST(request({ request_id: '00000000-0000-4000-8000-000000000000' }, 'wrong-secret') as unknown as MedusaRequest,
      denied as unknown as MedusaResponse)
    expect(denied.statusCode).toBe(401)
    expect(query).not.toHaveBeenCalled()

    const sameLengthWrongSecret = `${secret.slice(0, -1)}x`
    const sameLengthDenied = response()
    await POST(request({ request_id: '00000000-0000-4000-8000-000000000000' }, sameLengthWrongSecret) as unknown as MedusaRequest,
      sameLengthDenied as unknown as MedusaResponse)
    expect(sameLengthDenied.statusCode).toBe(401)
    expect(query).not.toHaveBeenCalled()
  })

  it('returns a validation response for null, absent, array and malformed audit bodies', async () => {
    for (const body of [undefined, null, [], {}, { request_id: 'bad' }]) {
      const res = response()

      await POST(request(body) as unknown as MedusaRequest, res as unknown as MedusaResponse)

      expect(res.statusCode).toBe(400)
      expect(res.body).toEqual({ message: 'invalid_audit_event' })
    }
    expect(query).not.toHaveBeenCalled()
  })

  it('rejects unknown tools, outcomes and invalid latency values before querying the audit table', async () => {
    const valid = { request_id: '00000000-0000-4000-8000-000000000002', tool_name: 'search_products',
      outcome: 'success', latency_ms: 18 }
    const invalidEvents = [
      { ...valid, tool_name: 'unknown_tool' },
      { ...valid, outcome: 'pending' },
      { ...valid, latency_ms: -1 },
      { ...valid, latency_ms: 1.5 },
      { ...valid, latency_ms: 2_147_483_648 },
    ]
    query.mockClear()
    for (const body of invalidEvents) {
      const res = response()

      await POST(request(body) as unknown as MedusaRequest, res as unknown as MedusaResponse)

      expect(res.statusCode).toBe(400)
      expect(res.body).toEqual({ message: 'invalid_audit_event' })
    }
    expect(query).not.toHaveBeenCalled()
  })

  it('writes only a valid whitelisted event with parameterized values', async () => {
    const body = { request_id: '00000000-0000-4000-8000-000000000001', tool_name: 'search_products',
      outcome: 'success', latency_ms: 18 }
    const res = response()

    await POST(request(body) as unknown as MedusaRequest, res as unknown as MedusaResponse)

    expect(res.statusCode).toBe(201)
    expect(res.body).toEqual({ recorded: true })
    expect(query).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO mcp_tool_audit'),
      [body.request_id, body.tool_name, body.outcome, body.latency_ms])
  })
})
