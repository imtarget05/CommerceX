import type { MedusaContainer } from '@medusajs/framework'
import { ContainerRegistrationKeys } from '@medusajs/framework/utils'

/** Track bounded recovery attempts for abandoned checkout claims. */
export default async function commerceIdempotencyRecoveryMigration({ container }: { container: MedusaContainer }) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const pgConnection = container.resolve(ContainerRegistrationKeys.PG_CONNECTION)
  await pgConnection.raw(`
    ALTER TABLE commerce_idempotency
    ADD COLUMN IF NOT EXISTS attempt integer NOT NULL DEFAULT 1 CHECK (attempt > 0)
  `)
  logger.info('Added commerce idempotency recovery attempt tracking')
}
