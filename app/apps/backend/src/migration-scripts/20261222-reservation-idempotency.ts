import type { MedusaContainer } from '@medusajs/framework'
import { ContainerRegistrationKeys } from '@medusajs/framework/utils'

/** Durable request-key storage for custom reservation requests. */
export default async function reservationIdempotencyMigration({ container }: { container: MedusaContainer }) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const pgConnection = container.resolve(ContainerRegistrationKeys.PG_CONNECTION)
  await pgConnection.raw(`
    CREATE TABLE IF NOT EXISTS reservation_idempotency (
      request_key text PRIMARY KEY,
      request_hash text NOT NULL,
      reservation_id text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `)
  logger.info('Installed reservation idempotency persistence table')
}
