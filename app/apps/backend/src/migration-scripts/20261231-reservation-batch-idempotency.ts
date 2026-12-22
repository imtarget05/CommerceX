import type { MedusaContainer } from '@medusajs/framework'
import { ContainerRegistrationKeys } from '@medusajs/framework/utils'

/** Persist one idempotency key over an all-location reservation plan. */
export default async function reservationBatchIdempotencyMigration({ container }: { container: MedusaContainer }) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const pgConnection = container.resolve(ContainerRegistrationKeys.PG_CONNECTION)
  await pgConnection.raw(`
    CREATE TABLE IF NOT EXISTS reservation_request_idempotency (
      request_key text PRIMARY KEY,
      request_hash text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `)
  await pgConnection.raw(`
    CREATE TABLE IF NOT EXISTS reservation_request_items (
      request_key text NOT NULL REFERENCES reservation_request_idempotency(request_key) ON DELETE CASCADE,
      ordinal integer NOT NULL,
      reservation_id text NOT NULL,
      PRIMARY KEY (request_key, ordinal),
      UNIQUE (reservation_id)
    )
  `)
  logger.info('Installed multi-location reservation idempotency tables')
}
