import type { MedusaContainer } from '@medusajs/framework'
import { ContainerRegistrationKeys } from '@medusajs/framework/utils'

export default async function paymentWebhookInboxMigration({ container }: { container: MedusaContainer }) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const pgConnection = container.resolve(ContainerRegistrationKeys.PG_CONNECTION)
  await pgConnection.raw(`
    CREATE TABLE IF NOT EXISTS payment_webhook_inbox (
      event_id text PRIMARY KEY,
      payload_hash text NOT NULL,
      event_type text NOT NULL,
      payload jsonb NOT NULL,
      received_at timestamptz NOT NULL DEFAULT now(),
      processed_at timestamptz,
      processing_error text
    )
  `)
  logger.info('Installed payment webhook inbox')
}
