import type { MedusaContainer } from '@medusajs/framework'
import { ContainerRegistrationKeys } from '@medusajs/framework/utils'

export default async function paymentReconciliationMigration({ container }: { container: MedusaContainer }) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const pgConnection = container.resolve(ContainerRegistrationKeys.PG_CONNECTION)
  await pgConnection.raw(`ALTER TABLE commerce_payment_simulator
    ADD COLUMN IF NOT EXISTS reconciliation_attempts integer NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS reconciliation_next_at timestamptz NOT NULL DEFAULT now(),
    ADD COLUMN IF NOT EXISTS reconciled_at timestamptz,
    ADD COLUMN IF NOT EXISTS reconciliation_error text`)
  logger.info('Installed payment reconciliation polling state')
}
