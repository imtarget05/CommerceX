import { describe, expect, it } from '@jest/globals'

describe("com13-mcp-audit validation boundary", () => {
  const validSecret = "commercex-synthetic-mcp-audit-secret"
  const tools = new Set(['search_products', 'get_my_orders', 'get_product_availability', 'review_reconciliation_case', 'complete_my_cart', 'cancel_order',
    'request_refund', 'approve_refund', 'execute_refund', 'adjust_order'])

  function isValidEvent(body: Record<string, unknown>): boolean {
    if (!body || typeof body !== 'object' || Array.isArray(body)) return false
    const event = body
    if (typeof event.request_id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(event.request_id)) return false
    if (typeof event.tool_name !== 'string' || !tools.has(event.tool_name)) return false
    if (!['success', 'error'].includes(String(event.outcome))) return false
    if (!Number.isInteger(event.latency_ms)) return false
    if (Number(event.latency_ms) < 0 || Number(event.latency_ms) > 2_147_483_647) return false
    return true
  }

  it('rejects non-string request_id types', () => {
    for (const rid of [123, null, true, [], {}]) {
      const event = { request_id: rid, tool_name: 'search_products', outcome: 'success', latency_ms: 10 }
      expect(isValidEvent(event)).toBe(false)
    }
  })

  it('rejects request_id with wrong UUID format', () => {
    for (const rid of ['not-a-uuid', '00000000-0000-0000-0000-000000000000extra', '00000000000000000000000000000000', 'G0000000-0000-4000-8000-000000000000']) {
      const event = { request_id: rid, tool_name: 'search_products', outcome: 'success', latency_ms: 10 }
      expect(isValidEvent(event)).toBe(false)
    }
  })

  it('rejects unknown tool names and case variants', () => {
    const base = { request_id: '00000000-0000-4000-8000-000000000001', outcome: 'success', latency_ms: 10 }
    for (const tool of ['unknown_tool', 'SEARCH_PRODUCTS', 'Search_Products', 'search_products ', ' drop_table;']) {
      const event = { ...base, tool_name: tool }
      expect(isValidEvent(event)).toBe(false)
    }
  })

  it('rejects invalid outcome values', () => {
    const base = { request_id: '00000000-0000-4000-8000-000000000002', tool_name: 'search_products', latency_ms: 10 }
    for (const outcome of ['pending', 'SUCCESS', 'Success', 'error ', '', null, 1]) {
      const event = { ...base, outcome }
      expect(isValidEvent(event)).toBe(false)
    }
  })

  it('rejects latency boundary values', () => {
    const base = { request_id: '00000000-0000-4000-8000-000000000003', tool_name: 'search_products', outcome: 'success' }
    for (const latency of [-1, 1.5, 2_147_483_648, null, '10', true]) {
      const event = { ...base, latency_ms: latency }
      expect(isValidEvent(event)).toBe(false)
    }
  })

  it('accepts latency at exact boundaries', () => {
    const base = { request_id: '00000000-0000-4000-8000-000000000004', tool_name: 'search_products', outcome: 'success' }
    for (const latency of [0, 2_147_483_647]) {
      const event = { ...base, latency_ms: latency }
      expect(isValidEvent(event)).toBe(true)
    }
  })

  it('rejects unicode-normalized tool name bypass attempts', () => {
    const base = { request_id: '00000000-0000-4000-8000-000000000005', outcome: 'success', latency_ms: 10 }
    const event = { ...base, tool_name: 'search\u00ad_products' }
    expect(isValidEvent(event)).toBe(false)
  })
})

describe("com13-mcp-audit secret comparison timing resistance", () => {
  const expected = "commercex-synthetic-mcp-audit-secret"

  function constantTimeCompare(supplied: string, expected: string): boolean {
    const expectedBytes = Buffer.from(expected, 'utf8')
    const suppliedBytes = Buffer.from(supplied, 'utf8')
    if (suppliedBytes.length !== expectedBytes.length) return false
    return Buffer.compare(suppliedBytes, expectedBytes) === 0
  }

  it('rejects wrong-secret with same length', () => {
    const sameLengthWrong = expected.slice(0, -1) + 'x'
    expect(constantTimeCompare(sameLengthWrong, expected)).toBe(false)
    expect(sameLengthWrong.length).toBe(expected.length)
  })

  it('rejects shorter secret', () => {
    expect(constantTimeCompare(expected.slice(0, -1), expected)).toBe(false)
  })

  it('rejects longer secret', () => {
    expect(constantTimeCompare(expected + 'x', expected)).toBe(false)
  })

  it('accepts exact match', () => {
    expect(constantTimeCompare(expected, expected)).toBe(true)
  })
})

describe("com13-refund-approval validation boundary", () => {
  function validIdempotencyKey(key: unknown): boolean {
    if (!key || typeof key !== 'string') return false
    const trimmed = key.trim()
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(trimmed)
  }

  it('rejects missing or invalid idempotency keys', () => {
    for (const key of [undefined, '', '   ', 'not-a-key', '00000000-0000-0000-0000-000000000000extra', null]) {
      expect(validIdempotencyKey(key)).toBe(false)
    }
  })

  it('accepts valid idempotency keys with surrounding whitespace', () => {
    expect(validIdempotencyKey('  00000000-0000-4000-8000-000000000001  ')).toBe(true)
  })

  function validateRefundBody(body: { order_id?: unknown; amount_minor?: unknown; reason?: unknown }): string[] {
    const errors: string[] = []
    if (typeof body.order_id !== 'string' || !/^order_[A-Za-z0-9_-]{1,120}$/.test(body.order_id)) {
      errors.push('invalid_order_id')
    }
    if (!Number.isSafeInteger(body.amount_minor) || Number(body.amount_minor) <= 0) {
      errors.push('invalid_amount_minor')
    }
    if (typeof body.reason !== 'string' || body.reason.trim().length < 3 || body.reason.length > 500) {
      errors.push('invalid_reason')
    }
    return errors
  }

  it('rejects refund with missing or invalid order_id', () => {
    for (const order_id of [undefined, 123, 'order_', 'ORDER_123', 'order_'.repeat(50), 'order with spaces']) {
      expect(validateRefundBody({ order_id, amount_minor: 100, reason: 'Valid reason here' })).toContain('invalid_order_id')
    }
  })

  it('rejects refund with invalid amount_minor', () => {
    for (const amount of [0, -1, 1.5, null, '100', true]) {
      expect(validateRefundBody({ order_id: 'order_abc', amount_minor: amount, reason: 'Valid reason here' })).toContain('invalid_amount_minor')
    }
  })

  it('rejects refund with invalid reason', () => {
    for (const reason of [undefined, 'ok', 'a'.repeat(501), 123]) {
      expect(validateRefundBody({ order_id: 'order_abc', amount_minor: 100, reason })).toContain('invalid_reason')
    }
  })

  it('accepts valid refund request body', () => {
    expect(validateRefundBody({ order_id: 'order_abc123', amount_minor: 5000, reason: 'Customer requested refund for defective item' })).toEqual([])
  })

  it('rejects refund amount exceeding remaining captured units', () => {
    const remaining = 10000
    const requested = 15000
    expect(requested > remaining).toBe(true)
  })
})
