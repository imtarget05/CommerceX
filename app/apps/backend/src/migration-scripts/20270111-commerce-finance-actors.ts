import type { MedusaContainer } from '@medusajs/framework'
import { ContainerRegistrationKeys } from '@medusajs/framework/utils'

/** Finance permissions are provisioned by an operator; no user-facing route can grant them. */
export default async function commerceFinanceActorsMigration({ container }: { container: MedusaContainer }) {
  const pgConnection = container.resolve(ContainerRegistrationKeys.PG_CONNECTION)
  await pgConnection.raw(`
    CREATE TABLE IF NOT EXISTS commerce_finance_actor (
      actor_id text NOT NULL,
      role text NOT NULL CHECK (role IN ('refund_requester','refund_approver')),
      granted_by text NOT NULL,
      granted_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (actor_id,role)
    );
    CREATE INDEX IF NOT EXISTS commerce_finance_actor_role_idx
      ON commerce_finance_actor (role,actor_id);
  `)
}
