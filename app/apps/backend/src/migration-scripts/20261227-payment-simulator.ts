import type { MedusaContainer } from '@medusajs/framework'
import { ContainerRegistrationKeys } from '@medusajs/framework/utils'

export default async function paymentSimulatorMigration({ container }: { container: MedusaContainer }) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const pgConnection = container.resolve(ContainerRegistrationKeys.PG_CONNECTION)
  await pgConnection.raw(`CREATE TABLE IF NOT EXISTS commerce_payment_simulator (
    session_id text PRIMARY KEY,
    amount numeric NOT NULL CHECK (amount > 0),
    currency_code text NOT NULL,
    status text NOT NULL CHECK (status IN ('pending','authorized','captured','refunded','canceled','declined','timed_out')),
    captured_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  )`)
  logger.info('Installed durable Commerce payment simulator state')
}
