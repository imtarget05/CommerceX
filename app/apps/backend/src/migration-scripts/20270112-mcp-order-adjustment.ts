import type { MedusaContainer } from '@medusajs/framework'
import { ContainerRegistrationKeys } from '@medusajs/framework/utils'

/** Durable, idempotent order price / line-item adjustment records for MCP finance actors. */
export default async function mcpOrderAdjustmentMigration({ container }: { container: MedusaContainer }) {
  const pgConnection = container.resolve(ContainerRegistrationKeys.PG_CONNECTION)
  await pgConnection.raw(`
    CREATE TABLE IF NOT EXISTS commerce_order_adjustment (
      id text PRIMARY KEY,
      order_id text NOT NULL,
      adjustment_type text NOT NULL CHECK (adjustment_type IN ('price','line_item')),
      adjustment_amount numeric NOT NULL CHECK (adjustment_amount > 0),
      currency_code text NOT NULL,
      line_item_id text,
      reason text NOT NULL CHECK (char_length(reason) BETWEEN 3 AND 500),
      requester_id text NOT NULL,
      status text NOT NULL CHECK (status IN ('requested','approved','executed','uncertain')),
      request_key text NOT NULL,
      request_hash text NOT NULL,
      response jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE UNIQUE INDEX IF NOT EXISTS commerce_order_adjustment_idempotency_idx
      ON commerce_order_adjustment (order_id, request_key);
    CREATE INDEX IF NOT EXISTS commerce_order_adjustment_order_idx
      ON commerce_order_adjustment (order_id, created_at DESC);

    ALTER TABLE commerce_order_adjustment ADD COLUMN IF NOT EXISTS currency_code text;
    ALTER TABLE commerce_order_adjustment ADD COLUMN IF NOT EXISTS line_item_id text;
    UPDATE commerce_order_adjustment a SET currency_code=pc.currency_code FROM order_payment_collection opc JOIN payment_collection pc ON pc.id=opc.payment_collection_id WHERE opc.order_id=a.order_id AND a.currency_code IS NULL;
    ALTER TABLE commerce_order_adjustment ALTER COLUMN currency_code SET NOT NULL;

    ALTER TABLE mcp_tool_audit DROP CONSTRAINT IF EXISTS mcp_tool_audit_tool_name_check;
    ALTER TABLE mcp_tool_audit ADD CONSTRAINT mcp_tool_audit_tool_name_check
      CHECK (tool_name IN ('search_products','get_my_orders','get_product_availability',
        'review_reconciliation_case','complete_my_cart','cancel_order',
        'request_refund','approve_refund','execute_refund','adjust_order'));
  `)
}
