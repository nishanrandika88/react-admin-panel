import type { MarginType } from './pricing'

export interface PriceRow { size_ids: string[]; gsm_ids: string[]; fabric_ids: string[]; price_minor: number }

export interface CatalogProduct {
  id: string
  name: string
  product_id: string
  variant_id: string
  /** color_id, gsm_id, fabric_id and size_id are the choice shown first */
  color_id: string
  gsm_id: string
  fabric_id: string
  size_id: string
  /** everything the product is offered in */
  color_ids: string[]
  gsm_ids: string[]
  fabric_ids: string[]
  size_ids: string[]
  /** artwork is optional: it fills the order item but does not affect the price */
  prints: { print_size_id: string; print_location_id: string; design_id?: string | null }[]
  packing: { packing_item_id: string; quantity: number }[]
  /** fallback cost, used while a purchase cost is not recorded */
  price_minor: number
  /** selling prices; a choice with no row is priced as cost + margin */
  price_rows: PriceRow[]
  /** null = use the margin from Settings */
  margin_type: MarginType | null
  margin_value: number | null
  image_path: string | null
  /** colour id -> picture path; a colour without one shows image_path */
  color_images: Record<string, string>
  archived_at: string | null
}
