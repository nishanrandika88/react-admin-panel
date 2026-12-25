// Test fixtures only. Names and prices are invented for tests, not business data.
import type { PricingContext, Tables } from './quote'
import type { ItemFormValues, OrderFormValues } from './validation'

const r = (id: string, o: Record<string, unknown> = {}) => ({ id, archived_at: null, sort_order: 0, ...o })

export const tables: Tables = {
  categories: [r('cat1', { name: 'Category One' })],
  products: [r('p1', { name: 'Product One' }), r('p2', { name: 'Product Two' })],
  product_variants: [r('v1', { product_id: 'p1', name: 'Type One' }), r('v2', { product_id: 'p2', name: 'Type Two' })],
  colors: [r('c1', { name: 'Sand' }), r('c2', { name: 'Ink' })],
  gsm_options: [r('g1', { label: '180' })],
  fabrics: [r('f1', { name: 'Fabric One' })],
  importers: [r('i1', { name: 'Importer One' })],
  sizes: [r('z1', { label: 'M' }), r('z2', { label: 'L' }), r('z3', { label: 'S' })],
  print_types: [r('pt0', { name: 'No print', is_none: true }), r('pt1', { name: 'Print One', is_none: false })],
  print_sizes: [r('ps1', { print_type_id: 'pt1', name: 'Small' }), r('ps2', { print_type_id: 'pt1', name: 'Large' })],
  print_locations: [r('pl1', { name: 'Front' }), r('pl2', { name: 'Back' })],
  designs: [r('d1', { name: 'Artwork One', print_type_id: 'pt1' })],
  packing_items: [r('k1', { name: 'Bag', unit_price_minor: 1000, per_order: false, add_by_default: false }), r('k2', { name: 'Tag', unit_price_minor: null, per_order: false, add_by_default: false }),
    r('k3', { name: 'Courier bag', unit_price_minor: 1000, per_order: true, add_by_default: true }), r('k4', { name: 'Label', unit_price_minor: null, per_order: true, add_by_default: false })],
  courier_partners: [r('cp1', { name: 'Partner One' })],
  courier_lanes: [r('cl1', { name: 'Domestic' })],
  courier_categories: [r('cc1', { name: 'Parcel' })],
  courier_rates: [{ id: 'cr1', partner_id: 'cp1', lane_id: 'cl1', category_id: 'cc1', first_kg_minor: 40000, additional_kg_minor: 10000, archived_at: null }],
}

/** blank 2000.00 + print 500.00 + 2 bags at 10.00 = 2520.00; the margin from Settings is 30% */
export const pricing: PricingContext = {
  costs: new Map([['blank:v1:c1:g1:f1:z1:::', 200000], ['print:ps1', 50000], ['packing::::::::k1', 1000], ['packing::::::::k3', 1000]]),
  products: [],
  margin: { type: 'percent', value: 30 },
}

export const item = (o: Partial<ItemFormValues> = {}): ItemFormValues => ({
  category_id: '', product_id: 'p1', variant_id: 'v1', color_id: 'c1', gsm_id: 'g1', fabric_id: 'f1', importer_id: '', size_id: 'z1',
  prints: [{ design_id: 'd1', print_size_id: 'ps1', print_location_id: 'pl1' }], packing: [{ packing_item_id: 'k1', quantity: '2' }],
  price: '2520.00', final: null, price_touched: true, margin: null, margin_type: '', catalog_product_id: '', save_as_product: false, design_source: 'custom', design_option: '', design_id: '', ...o,
})

export const form = (o: Partial<OrderFormValues> = {}): OrderFormValues => ({
  ordered_date: '2026-12-10', customer_name: 'Test Customer', contact_number: '+94 71 234 5678', extra_contacts: [], address: '1 Placeholder Rd',
  payment_type: 'paid', tracking_number: '', note: '',
  courier_partner_id: 'cp1', courier_lane_id: 'cl1', courier_category_id: 'cc1', weight_kg: '1.5', courier_override: '', courier_reason: '',
  extra_packing: [], extra_packing_manual: null, discount_type: 'percent', discount: '', items: [item()], ...o,
})
