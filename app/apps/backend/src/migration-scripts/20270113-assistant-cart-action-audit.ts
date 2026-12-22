import type { MedusaContainer } from '@medusajs/framework'
import { ContainerRegistrationKeys } from '@medusajs/framework/utils'

/** Persist confirmed assistant cart actions and prevent duplicate request IDs from mutating twice. */
export default async function assistantCartActionAuditMigration({ container }: { container: MedusaContainer }) {
  const pgConnection = container.resolve(ContainerRegistrationKeys.PG_CONNECTION)
  await pgConnection.raw(`
    CREATE TABLE IF NOT EXISTS assistant_cart_action_audit (
      request_id uuid PRIMARY KEY,
      customer_id text NOT NULL,
      cart_id text NOT NULL,
      product_id text NOT NULL,
      variant_id text NOT NULL,
      quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 10),
      payload_hash text NOT NULL CHECK (payload_hash ~ '^[0-9a-f]{64}$'),
      status text NOT NULL CHECK (status IN ('processing', 'succeeded', 'failed')),
      response jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `)
  await pgConnection.raw(`
    CREATE INDEX IF NOT EXISTS assistant_cart_action_audit_customer_created_idx
    ON assistant_cart_action_audit (customer_id, created_at DESC)
  `)
}
