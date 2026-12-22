import { timingSafeEqual } from 'node:crypto'
import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { Pool } from 'pg'

const pool = new Pool({ connectionString: process.env.DATABASE_URL })
const tools = new Set(['search_products', 'get_my_orders', 'get_product_availability', 'review_reconciliation_case', 'complete_my_cart', 'cancel_order',
  'request_refund', 'approve_refund', 'execute_refund', 'adjust_order'])

export const POST = async (req: MedusaRequest, res: MedusaResponse) => {
  const expected = process.env.COMMERCE_MCP_AUDIT_SECRET
  const supplied = req.headers['x-commerce-mcp-audit-secret']
  if (!expected || typeof supplied !== 'string') return res.status(401).json({ message: 'unauthorized' })
  const expectedBytes = Buffer.from(expected, 'utf8')
  const suppliedBytes = Buffer.from(supplied, 'utf8')
  if (suppliedBytes.length !== expectedBytes.length || !timingSafeEqual(suppliedBytes, expectedBytes)) {
    return res.status(401).json({ message: 'unauthorized' })
  }
  const body = req.body
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return res.status(400).json({ message: 'invalid_audit_event' })
  }
  const event = body as Record<string, unknown>
  if (typeof event.request_id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(event.request_id) ||
      typeof event.tool_name !== 'string' || !tools.has(event.tool_name) ||
      !['success', 'error'].includes(String(event.outcome)) || !Number.isInteger(event.latency_ms) ||
      Number(event.latency_ms) < 0 || Number(event.latency_ms) > 2_147_483_647) {
    return res.status(400).json({ message: 'invalid_audit_event' })
  }
  await pool.query(
    `INSERT INTO mcp_tool_audit (request_id,tool_name,outcome,latency_ms) VALUES ($1,$2,$3,$4)
     ON CONFLICT (request_id) DO NOTHING`,
    [event.request_id, event.tool_name, event.outcome, event.latency_ms],
  )
  return res.status(201).json({ recorded: true })
}
