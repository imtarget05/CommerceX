import type { MedusaContainer } from '@medusajs/framework'
import { ContainerRegistrationKeys } from '@medusajs/framework/utils'

export default async function orderCancelIdempotencyMigration({ container }: { container: MedusaContainer }) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const pgConnection = container.resolve(ContainerRegistrationKeys.PG_CONNECTION)
  await pgConnection.raw(`
    CREATE TABLE IF NOT EXISTS order_cancel_idempotency (
      order_id text NOT NULL,
      request_key text NOT NULL,
      request_hash text NOT NULL,
      status text NOT NULL CHECK (status IN ('processing', 'completed', 'uncertain')),
      response jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (order_id, request_key)
    )
  `)
  logger.info('Installed order cancellation idempotency table')
}
