import type { MedusaResponse, MedusaStoreRequest } from '@medusajs/framework/http'
import { updateCustomersWorkflow } from '@medusajs/core-flows'
import { Modules } from '@medusajs/framework/utils'

/** Store an explicit customer opt-in/out; recommendation history is not read without opt-in. */
export async function POST(req: MedusaStoreRequest, res: MedusaResponse) {
  const body = req.body as { enabled?: unknown }
  if (!body || Object.keys(body).length !== 1 || typeof body.enabled !== 'boolean') {
    return res.status(422).json({ message: 'enabled must be a boolean' })
  }
  const customerId = req.auth_context?.actor_id
  if (!customerId || req.auth_context?.actor_type !== 'customer') {
    return res.status(401).json({ message: 'customer_authentication_required' })
  }
  const customerModule = req.scope.resolve(Modules.CUSTOMER)
  const customer = await customerModule.retrieveCustomer(customerId)
  const metadata = { ...(customer.metadata ?? {}), recommendations_consent: body.enabled,
    recommendations_consent_updated_at: new Date().toISOString() }
  await updateCustomersWorkflow(req.scope).run({ input: { selector: { id: customerId }, update: { metadata } } })
  return res.status(200).json({ recommendations_consent: body.enabled })
}
