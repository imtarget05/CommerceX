import type { MedusaContainer } from '@medusajs/framework'
import { ContainerRegistrationKeys } from '@medusajs/framework/utils'

export default async function mcpRefundRequestIdempotencyMigration({ container }: { container: MedusaContainer }) {
  const pgConnection = container.resolve(ContainerRegistrationKeys.PG_CONNECTION)
  await pgConnection.raw(`
    ALTER TABLE commerce_refund_approval ADD COLUMN IF NOT EXISTS request_key text;
    ALTER TABLE commerce_refund_approval ADD COLUMN IF NOT EXISTS request_hash text;
    CREATE UNIQUE INDEX IF NOT EXISTS commerce_refund_approval_request_key_idx
      ON commerce_refund_approval (requested_by,request_key) WHERE request_key IS NOT NULL;
  `)
}
