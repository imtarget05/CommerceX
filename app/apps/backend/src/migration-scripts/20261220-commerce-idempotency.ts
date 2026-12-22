import type { MedusaContainer } from '@medusajs/framework'
import { ContainerRegistrationKeys } from '@medusajs/framework/utils'

/** Install durable idempotency storage through Medusa's tracked migration scripts. */
export default async function commerceIdempotencyMigration({ container }: { container: MedusaContainer }) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const pgConnection = container.resolve(ContainerRegistrationKeys.PG_CONNECTION)
  await pgConnection.raw(`
    CREATE TABLE IF NOT EXISTS commerce_idempotency (
      scope text NOT NULL,
      request_key text NOT NULL,
      status text NOT NULL CHECK (status IN ('processing', 'completed')),
      response jsonb,
      response_status integer,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (scope, request_key)
    )
  `)
  logger.info('Installed commerce_idempotency persistence table')
}
