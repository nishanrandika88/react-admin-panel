import { itemCost, type Tables } from '../orders/quote'
import type { ItemFormValues } from '../orders/validation'
import { covers, marginMinor, priceRowFor, type Costs, type Margin } from '../pricing/pricing'
import type { CatalogProduct } from '../pricing/types'
import type { ArtworkSource } from '../products/api'
import type { CartLine } from './cart'

export type Choice = Pick<CartLine, 'color_id' | 'size_id' | 'gsm_id' | 'fabric_id'>

/** The product's configuration with one choice made. */
export const configOf = (p: CatalogProduct, c: Choice) => ({
  variant_id: p.variant_id, color_id: c.color_id, size_id: c.size_id, gsm_id: c.gsm_id, fabric_id: c.fabric_id,
  prints: p.prints.map((x) => ({ print_size_id: x.print_size_id, print_location_id: x.print_location_id, design_id: x.design_id ?? '' })),
})

/** False once the product is deactivated or no longer offers the choice. */
export const stillOffered = (p: CatalogProduct | undefined, c: Choice): p is CatalogProduct => !!p && !p.archived_at && covers(p, configOf(p, c))

/** What an order would charge for one: the price row, otherwise cost + margin. `below` = the row is under the cost. */
export function choicePrice(p: CatalogProduct, c: Choice, tables: Tables, costs: Costs, global: Margin): { price: number; below: boolean } {
  const cost = itemCost({ ...configOf(p, c), packing: p.packing } as never, tables, costs)
  const base = cost.missing.length === 0 ? cost.total : p.price_minor
  const row = priceRowFor(p.price_rows, c)
  if (row) return { price: row.price_minor, below: cost.missing.length === 0 && row.price_minor < cost.total }
  const margin = p.margin_type && p.margin_value !== null ? { type: p.margin_type, value: p.margin_value } : global
  return { price: base + marginMinor(base, margin), below: false }
}

/** One order item per shirt, since each is tracked on its own. The order form works out cost and price. */
export function cartToItems(lines: CartLine[], products: CatalogProduct[], tables: Tables, blank: () => ItemFormValues): ItemFormValues[] {
  return lines.flatMap((l) => {
    const p = products.find((x) => x.id === l.product_id)
    if (!stillOffered(p, l)) return []
    return Array.from({ length: l.quantity }, (): ItemFormValues => ({
      ...blank(),
      product_id: p.product_id, variant_id: p.variant_id, color_id: l.color_id, size_id: l.size_id, gsm_id: l.gsm_id, fabric_id: l.fabric_id,
      prints: p.prints.map((x) => {
        const design = (tables.designs ?? []).find((d) => d.id === x.design_id)
        return { design_id: design ? design.id : '', print_size_id: x.print_size_id, print_location_id: x.print_location_id, art_source: design?.source as ArtworkSource | undefined }
      }),
      packing: p.packing.map((x) => ({ packing_item_id: x.packing_item_id, quantity: String(x.quantity) })),
      catalog_product_id: p.id, save_as_product: false,
    }))
  })
}
