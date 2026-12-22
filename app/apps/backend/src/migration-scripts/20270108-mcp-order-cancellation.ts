import type { MedusaContainer } from '@medusajs/framework'
import { ContainerRegistrationKeys } from '@medusajs/framework/utils'

export default async function mcpOrderCancellationMigration({ container }: { container: MedusaContainer }) {
  const pgConnection = container.resolve(ContainerRegistrationKeys.PG_CONNECTION)
  await pgConnection.raw(`
    ALTER TABLE mcp_tool_audit DROP CONSTRAINT IF EXISTS mcp_tool_audit_tool_name_check;
    ALTER TABLE mcp_tool_audit ADD CONSTRAINT mcp_tool_audit_tool_name_check
      CHECK (tool_name IN ('search_products','get_my_orders','get_product_availability',
        'review_reconciliation_case','complete_my_cart','cancel_order'));
  `)
}
