import type { MedusaResponse, MedusaStoreRequest } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"

type ProductSearchRequest = { query?: unknown; limit?: unknown }

/** Store-scoped, read-only product search for the customer assistant. */
export async function POST(req: MedusaStoreRequest, res: MedusaResponse) {
  const body = (req.body ?? {}) as ProductSearchRequest
  if (Object.keys(body).some((key) => !["query", "limit"].includes(key)) ||
      typeof body.query !== "string" || body.query.trim().length < 2 || body.query.length > 120 ||
      (body.limit !== undefined && (!Number.isInteger(body.limit) || Number(body.limit) < 1 || Number(body.limit) > 10))) {
    return res.status(422).json({ message: "query (2-120 chars) and optional limit (1-10) are required" })
  }
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  const channelIds = req.publishable_key_context.sales_channel_ids
  if (!channelIds.length) return res.status(403).json({ message: "publishable key has no sales channel" })
  const { data: products } = await query.graph({
    entity: "product", fields: ["id", "title", "description", "handle", "thumbnail", "status", "sales_channels.id",
      "variants.id", "variants.title", "variants.manage_inventory", "variants.allow_backorder", "variants.inventory_quantity"],
    filters: { status: "published", sales_channels: { id: channelIds } }, pagination: { take: Number(body.limit ?? 5) },
  })
  const needle = body.query.trim().toLocaleLowerCase()
  const matches = products.filter((product) =>
    product.status === "published" && (product.id === body.query ||
      `${product.title ?? ""} ${product.description ?? ""}`.toLocaleLowerCase().includes(needle)))
  const variantIds = matches.flatMap((product) => (product.variants ?? []).map((variant: { id: string }) => variant.id))
  const pg = req.scope.resolve(ContainerRegistrationKeys.PG_CONNECTION)
  const inventoryRows = variantIds.length ? await pg("product_variant_inventory_item as pvi")
    .join("inventory_level as il", "il.inventory_item_id", "pvi.inventory_item_id")
    .whereIn("pvi.variant_id", variantIds).whereNull("pvi.deleted_at").whereNull("il.deleted_at")
    .groupBy("pvi.variant_id")
    .select("pvi.variant_id")
    .sum({ available_quantity: pg.raw("GREATEST(il.stocked_quantity - il.reserved_quantity, 0)") }) : []
  const typedInventoryRows = inventoryRows as Array<{ variant_id: string; available_quantity: number | string }>
  const availableByVariant = new Map(typedInventoryRows.map((row) => [row.variant_id, Number(row.available_quantity ?? 0)]))
  return res.status(200).json({ products: matches.map((product: Record<string, unknown>) => ({
    id: product.id, title: product.title, description: product.description, handle: product.handle,
    thumbnail: product.thumbnail,
    variants: (product.variants as Array<Record<string, unknown>> ?? []).map((variant) => ({
      id: variant.id, title: variant.title, manage_inventory: variant.manage_inventory,
      allow_backorder: variant.allow_backorder,
      available_quantity: variant.manage_inventory === false ? null : (availableByVariant.get(String(variant.id)) ?? 0),
    })),
  })) })
}
