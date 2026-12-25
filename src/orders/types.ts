import type { Audience } from '../catalog/types'

export const ORDER_STATUSES = ['new', 'in_progress', 'ready', 'dispatched', 'completed', 'cancelled'] as const
export type OrderStatus = (typeof ORDER_STATUSES)[number]
export const ORDER_STATUS_LABEL: Record<OrderStatus, string> = {
  new: 'New', in_progress: 'In progress', ready: 'Ready', dispatched: 'Dispatched', completed: 'Completed', cancelled: 'Cancelled',
}

export const ITEM_STATUSES = ['todo', 'done', 'cancelled'] as const
export type ItemStatus = (typeof ITEM_STATUSES)[number]
export const ITEM_STATUS_LABEL: Record<ItemStatus, string> = { todo: 'To Do', done: 'Done', cancelled: 'Cancelled' }

export type PaymentType = 'paid' | 'cod'
export const PAYMENT_LABEL: Record<PaymentType, string> = { paid: 'Paid', cod: 'COD' }

/** Payment track. Bank transfers: awaiting verification -> paid. COD: expected -> collected (by the courier) -> remitted (paid to us). */
export const PAYMENT_STATUSES = ['awaiting_verification', 'paid', 'cod_expected', 'cod_collected', 'cod_remitted'] as const
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number]
export const PAYMENT_STATUS_LABEL: Record<PaymentStatus, string> = {
  awaiting_verification: 'Awaiting verification', paid: 'Paid', cod_expected: 'COD: cash expected', cod_collected: 'COD: courier has the cash', cod_remitted: 'COD: cash received',
}
export const DELIVERY_STATUSES = ['not_shipped', 'in_transit', 'delivered', 'failed'] as const
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number]
export const DELIVERY_STATUS_LABEL: Record<DeliveryStatus, string> = { not_shipped: 'Not shipped', in_transit: 'In transit', delivered: 'Delivered', failed: 'Delivery failed' }

export type DesignSource = 'custom' | 'in_store'
export const DESIGN_SOURCE_LABEL: Record<DesignSource, string> = { custom: 'Custom', in_store: 'In-store' }

/** Label used everywhere for the courier reference, so staff never wonder which number goes here. */
export const TRACKING_LABEL = 'Courier tracking / consignment no.'

export interface Order {
  id: string
  display_id: string
  ordered_date: string
  customer_name: string
  address: string
  contact_number: string
  /** up to 4 more numbers for this order (second SIM, WhatsApp, a relative) */
  extra_contact_numbers: { phone: string; label: string | null }[]
  courier_charge_minor: number
  payment_type: PaymentType
  tracking_number: string | null
  note: string | null
  status: OrderStatus
  cod_collected_at: string | null
  payment_status: PaymentStatus
  payment_reference: string | null
  payment_verified_at: string | null
  delivery_status: DeliveryStatus
  delivered_at: string | null
  delivery_note: string | null
  cod_remittance_id: string | null
  completed_at: string | null
  cancelled_at: string | null
  cancel_reason: string | null
  currency_code: string
  currency_minor_digits: number
  items_total_minor: number
  order_total_minor: number
  /** 'legacy' = created before pricing existed: margin 0, typed prices, not repriced */
  pricing_mode: 'legacy' | 'catalog'
  margin_percent: number
  margin_minor: number
  courier_partner_id: string | null
  courier_lane_id: string | null
  courier_category_id: string | null
  weight_kg: number | null
  courier_override_minor: number | null
  courier_reason: string | null
  courier_source: 'rate' | 'override' | null
  courier_first_kg_minor: number | null
  courier_additional_kg_minor: number | null
  courier_extra_kg: number | null
  /** packing used once for the whole order (e.g. courier bag): snapshot lines and their total */
  extra_packing: { packing_item_id: string; name: string; quantity: number; unit_price_minor: number | null }[]
  extra_packing_minor: number
  discount_type: 'percent' | 'amount' | null
  discount_value: number | null
  discount_minor: number
  extra_packing_manual_minor: number | null
  extra_packing_reason: string | null
  created_at: string
  /** Kept as the raw string from the server: save_order compares it at microsecond precision. */
  updated_at: string
}

export interface OrderItem {
  id: string
  order_id: string
  line_no: number
  /** legacy items only (orders created before pricing existed) */
  style_id: string | null
  audience: Audience | null
  size_label: string | null
  color_id: string
  price_minor: number
  /** the price typed on the item, before its margin; null on items from before item pricing */
  unit_price_minor: number | null
  final_price_minor: number | null
  margin_type: 'percent' | 'amount' | null
  margin_value: number | null
  cost_minor: number | null
  catalog_product_id: string | null
  category_id: string | null
  product_id: string | null
  variant_id: string | null
  size_id: string | null
  gsm_id: string | null
  fabric_id: string | null
  importer_id: string | null
  /** the prints on this garment, as saved (with the price each had) */
  use_ready_made?: boolean
  prints: { design_id: string; design_name: string; print_type_id: string; print_size_id: string; print_location_id: string; unit_price_minor: number | null }[]
  packing: { packing_item_id: string; name: string; quantity: number; unit_price_minor: number | null }[]
  tshirt_price_minor: number | null
  print_price_minor: number | null
  packaging_price_minor: number | null
  tshirt_manual_minor: number | null
  print_manual_minor: number | null
  packaging_manual_minor: number | null
  manual_reason: string | null
  design_option: string | null
  design_id: string | null
  design_source: DesignSource
  status: ItemStatus
  done_at: string | null
  cancelled_at: string | null
}

export type OrderSummary = Pick<Order,
  'id' | 'display_id' | 'ordered_date' | 'customer_name' | 'contact_number' | 'payment_type' | 'status' | 'order_total_minor' |
  'currency_code' | 'currency_minor_digits' | 'tracking_number' | 'completed_at' | 'payment_status' | 'delivery_status'>
