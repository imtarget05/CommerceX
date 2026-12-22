import type { MedusaContainer } from '@medusajs/framework'
import { ContainerRegistrationKeys } from '@medusajs/framework/utils'

/**
 * Durable, two-person approved refunds for the local payment simulator.
 * The route resolves the payment from the order; callers never submit payment
 * or session IDs themselves.
 */
export default async function mcpRefundApprovalsMigration({ container }: { container: MedusaContainer }) {
  const pgConnection = container.resolve(ContainerRegistrationKeys.PG_CONNECTION)
  await pgConnection.raw(`
    ALTER TABLE commerce_payment_simulator
      ADD COLUMN IF NOT EXISTS refunded_amount numeric NOT NULL DEFAULT 0 CHECK (refunded_amount >= 0);
    ALTER TABLE commerce_payment_simulator
      DROP CONSTRAINT IF EXISTS commerce_payment_simulator_status_check;
    ALTER TABLE commerce_payment_simulator
      ADD CONSTRAINT commerce_payment_simulator_status_check
      CHECK (status IN ('pending','authorized','captured','partially_refunded','refunded','canceled','declined','timed_out'));

    CREATE TABLE IF NOT EXISTS commerce_refund_approval (
      id text PRIMARY KEY,
      order_id text NOT NULL,
      payment_id text NOT NULL,
      amount_minor numeric NOT NULL CHECK (amount_minor > 0),
      currency_code text NOT NULL,
      reason text NOT NULL CHECK (char_length(reason) BETWEEN 3 AND 500),
      requested_by text NOT NULL,
      approved_by text,
      status text NOT NULL CHECK (status IN ('pending','approved','executing','completed','uncertain')),
      revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0),
      response jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      approved_at timestamptz,
      completed_at timestamptz,
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS commerce_refund_approval_order_idx
      ON commerce_refund_approval (order_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS commerce_refund_approval_payment_open_idx
      ON commerce_refund_approval (payment_id)
      WHERE status IN ('pending','approved','executing','uncertain');

    CREATE TABLE IF NOT EXISTS commerce_refund_execution (
      approval_id text NOT NULL REFERENCES commerce_refund_approval(id),
      request_key text NOT NULL,
      request_hash text NOT NULL,
      status text NOT NULL CHECK (status IN ('processing','completed','uncertain')),
      response jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (approval_id, request_key)
    );

    ALTER TABLE mcp_tool_audit DROP CONSTRAINT IF EXISTS mcp_tool_audit_tool_name_check;
    ALTER TABLE mcp_tool_audit ADD CONSTRAINT mcp_tool_audit_tool_name_check
      CHECK (tool_name IN ('search_products','get_my_orders','get_product_availability',
        'review_reconciliation_case','complete_my_cart','cancel_order',
        'request_refund','approve_refund','execute_refund'));
  `)
}
