import type { MedusaResponse, MedusaStoreRequest } from '@medusajs/framework/http'
import { ContainerRegistrationKeys, Modules } from '@medusajs/framework/utils'
import { randomUUID } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import { hasRecommendationConsent, rankProducts, trainRecommendationModel } from '../../../lib/recommendation-ranking'
import fixture from '../../../lib/recommendation-interactions.json'

type Product = { id: string; handle: string; title: string; status: string }
type CustomerOrder = { items?: Array<{ product_id?: string | null }> }

/** Return channel-scoped recommendations only after explicit customer consent. */
export async function GET(req: MedusaStoreRequest, res: MedusaResponse) {
  const start = performance.now()
  const customerId = req.auth_context?.actor_id
  if (!customerId || req.auth_context?.actor_type !== 'customer') {
    return res.status(401).json({ message: 'customer_authentication_required' })
  }
  const channels = req.publishable_key_context?.sales_channel_ids
  if (!Array.isArray(channels) || channels.length === 0 ||
      channels.some((channel) => typeof channel !== 'string' || !channel.trim())) {
    return res.status(403).json({ message: 'publishable_key_has_no_sales_channel' })
  }
  const customerModule = req.scope.resolve(Modules.CUSTOMER)
  const customer = await customerModule.retrieveCustomer(customerId)
  if (!hasRecommendationConsent(customer.metadata)) {
    return res.status(403).json({ message: 'recommendation_consent_required' })
  }
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  const { data: visible } = await query.graph({ entity: 'product',
    fields: ['id', 'handle', 'title', 'status', 'sales_channels.id'],
    filters: { status: 'published', sales_channels: { id: channels } }, pagination: { take: 100 } })
  const products = (visible as Product[]).filter((product) => product.status === 'published' && product.handle)
  const requestId = randomUUID()
  let historyHandles: string[] = []
  try {
    const { data: orders } = await query.graph({ entity: 'order', fields: ['items.product_id'],
      filters: { customer_id: customerId, sales_channel_id: channels }, pagination: { take: 100 } })
    const purchasedIds = new Set((orders as CustomerOrder[]).flatMap((order) =>
      (order.items ?? []).map((item) => item.product_id).filter((id): id is string => typeof id === 'string')))
    historyHandles = products.filter((product) => purchasedIds.has(product.id)).map((product) => product.handle)
  } catch {
    // Missing/incompatible order history safely falls back to the synthetic popularity baseline.
    historyHandles = []
  }
  const model = trainRecommendationModel(fixture.training_baskets)
  const ranked = rankProducts(model, products.map((product) => product.handle), historyHandles, 10)
  const byHandle = new Map(products.map((product) => [product.handle, product]))
  const recommendations = ranked.recommendations.flatMap((item) => {
    const product = byHandle.get(item.handle)
    return product ? [{ product_id: product.id, handle: product.handle, title: product.title, score: item.score }] : []
  })
  return res.status(200).json({ request_id: requestId,
    dataset_version: fixture.version, model_version: ranked.model_version, ranking_mode: ranked.ranking_mode,
    latency_ms: Number((performance.now() - start).toFixed(3)), recommendations })
}
