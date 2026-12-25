import type { MarginType } from './pricing'

export interface CatalogProduct {
  id: string
  name: string
  product_id: string
  variant_id: string
  color_id: string
  gsm_id: string
  fabric_id: string
  size_id: string
  prints: { print_size_id: string; print_location_id: string }[]
  packing: { packing_item_id: string; quantity: number }[]
  price_minor: number
  /** a typed final price; null = price + margin */
  final_price_minor: number | null
  /** null = use the margin from Settings */
  margin_type: MarginType | null
  margin_value: number | null
  image_path: string | null
  archived_at: string | null
}
