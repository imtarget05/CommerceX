import type { MedusaContainer } from '@medusajs/framework'
import { ContainerRegistrationKeys } from '@medusajs/framework/utils'

export default async function paymentSimulatorOutcomeMigration({ container }: { container: MedusaContainer }) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const pgConnection = container.resolve(ContainerRegistrationKeys.PG_CONNECTION)
  await pgConnection.raw(`ALTER TABLE commerce_payment_simulator
    DROP CONSTRAINT IF EXISTS commerce_payment_simulator_status_check`)
  await pgConnection.raw(`ALTER TABLE commerce_payment_simulator
    ADD CONSTRAINT commerce_payment_simulator_status_check
    CHECK (status IN ('pending','authorized','captured','refunded','canceled','declined','timed_out'))`)
  logger.info('Added explicit decline and timeout outcomes to Commerce payment simulator')
}
