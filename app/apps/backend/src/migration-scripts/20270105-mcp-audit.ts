import type { MedusaContainer } from '@medusajs/framework'
import { ContainerRegistrationKeys } from '@medusajs/framework/utils'

export default async function mcpAuditMigration({ container }: { container: MedusaContainer }) {
  const pgConnection = container.resolve(ContainerRegistrationKeys.PG_CONNECTION)
  await pgConnection.raw(`
    CREATE TABLE IF NOT EXISTS mcp_tool_audit (
      request_id uuid PRIMARY KEY,
      tool_name text NOT NULL CHECK (tool_name IN ('search_products','get_my_orders','get_product_availability','review_reconciliation_case')),
      outcome text NOT NULL CHECK (outcome IN ('success','error')),
      latency_ms integer NOT NULL CHECK (latency_ms >= 0),
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `)
  await pgConnection.raw('CREATE INDEX IF NOT EXISTS mcp_tool_audit_created_at_idx ON mcp_tool_audit (created_at DESC)')
}
