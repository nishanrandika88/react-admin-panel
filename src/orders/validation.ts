import { z } from 'zod'
import { defaultMargin, discountMinor, itemMargin, pinnedTotal, linkedProduct, matchProduct, NO_PRICING, quoteCourier, quoteExtras, courierKey, type PricingContext, type Tables } from './quote'
import type { MarginType } from '../pricing/pricing'
import { parseMoney } from './totals'

/** Contact numbers: optional +, then digits with spaces, dashes or brackets; 7-15 digits. Same rule as the DB check. */
export function isValidPhone(raw: string): boolean {
  const t = raw.trim()
  if (!/^\+?[0-9 ()-]{7,20}$/.test(t)) return false
  const digits = t.replace(/\D/g, '').length
  return digits >= 7 && digits <= 15
}

export interface ContactLine { phone: string; label: string }
export const MAX_EXTRA_CONTACTS = 4
export interface PackingLine { packing_item_id: string; quantity: string }
export interface PrintLine { design_id: string; print_size_id: string; print_location_id: string; /** which artwork list this line picks from; worked out from the chosen artwork when absent */ art_source?: 'in_house' | 'custom' }
export interface ItemFormValues {
  id?: string
  /** Saved items are cancelled, never deleted: ticked in the form, applied on save. */
  cancel?: boolean
  category_id: string
  product_id: string
  variant_id: string
  color_id: string
  gsm_id: string
  fabric_id: string
  importer_id: string
  size_id: string
  /** any number of prints: artwork + print size + place on the garment */
  prints: PrintLine[]
  /** use a ready-made piece (a returned printed shirt) instead of a blank shirt and new prints */
  use_ready_made?: boolean
  packing: PackingLine[]
  /** the single item price, before margin, as typed */
  /** the item cost */
  price: string
  /** a typed item total; null = cost + margin */
  final: string | null
  /** true once someone typed a price: it is then never replaced by a calculated one */
  price_touched: boolean
  /** null = the default margin (the loaded product's, otherwise Settings) */
  margin: string | null
  margin_type: MarginType | ''
  /** set while the item is loaded from the product catalogue */
  catalog_product_id: string
  /** save this configuration as a product when the order is saved (only when nothing matches it) */
  save_as_product: boolean
  design_source: 'custom' | 'in_store'
  design_option: string
  design_id: string
}
export interface OrderFormValues {
  ordered_date: string
  customer_name: string
  contact_number: string
  /** other numbers for this order; rows left blank are ignored */
  extra_contacts: ContactLine[]
  address: string
  payment_type: 'paid' | 'cod'
  tracking_number: string
  note: string
  courier_partner_id: string
  courier_lane_id: string
  courier_category_id: string
  weight_kg: string
  courier_override: string
  courier_reason: string
  /** packing used once per order (e.g. courier bag) */
  extra_packing: PackingLine[]
  /** typed extra packing price; null = the sum of the chosen items */
  extra_packing_manual: string | null
  discount_type: 'percent' | 'amount'
  discount: string
  items: ItemFormValues[]
}

export interface SchemaContext {
  minorDigits: number
  tables: Tables
  /** yyyy-mm-dd in the shop's day */
  today: string
  editing: boolean
  /** an order created before pricing existed: only its details are edited, items and courier are left alone */
  legacy?: boolean
  /** saved courier charge for an unchanged courier section */
  courierSaved?: { key: string; charge: number }
  /** saved extra-packing total for an unchanged extras section */
  extrasSaved?: { key: string; total: number }
  pricing?: PricingContext
  /** > 0 for an order saved with a margin on the order: items have none of their own */
  orderMarginPercent?: number
}

export const MSG = {
  name: 'Enter the customer name.',
  address: 'Enter the delivery address.',
  phone: 'Enter a valid contact number (7 to 15 digits, e.g. +94 71 234 5678).',
  date: 'Enter a valid date that is not in the future.',
  items: 'Add at least one item.',
  price: 'Enter the item cost (0 or more).',
  total: 'Enter the item total (0 or more).',
} as const

export function makeOrderSchema(ctx: SchemaContext) {
  const text = (msg: string, max: number) => z.string().trim().min(1, msg).max(max, `Use ${max} characters or fewer.`)
  const s = z.string()
  const item = z.object({
    id: s.optional(), cancel: z.boolean().optional(),
    category_id: s, product_id: s, variant_id: s, color_id: s, gsm_id: s, fabric_id: s, importer_id: s, size_id: s,
    prints: z.array(z.object({ design_id: s, print_size_id: s, print_location_id: s, art_source: z.enum(['in_house', 'custom']).optional() })),
    packing: z.array(z.object({ packing_item_id: s, quantity: s })),
    price: s, final: s.nullable(), price_touched: z.boolean(), margin: s.nullable(), margin_type: z.enum(['', 'percent', 'amount']),
    catalog_product_id: s, save_as_product: z.boolean(), use_ready_made: z.boolean().optional(),
    design_source: z.enum(['custom', 'in_store']),
    design_option: z.string().trim().max(120, 'Use 120 characters or fewer.'),
    design_id: z.string().trim().max(60, 'Use 60 characters or fewer.'),
  }).superRefine((v, c) => {
    if (v.cancel) return
    const bad = (path: string, message: string) => c.addIssue({ code: 'custom', path: [path], message })
    if (!v.product_id) bad('product_id', 'Choose a category.')
    if (!v.variant_id) bad('variant_id', 'Choose a type.')
    if (!v.color_id) bad('color_id', 'Choose a colour.')
    if (!v.gsm_id) bad('gsm_id', 'Choose a GSM.')
    if (!v.fabric_id) bad('fabric_id', 'Choose a fabric.')
    if (!v.size_id) bad('size_id', 'Choose a size.')
    const places = new Set<string>()
    v.prints.forEach((p, i) => {
      const at = (k: string, message: string) => c.addIssue({ code: 'custom', path: ['prints', i, k], message })
      if (!p.design_id) at('design_id', 'Choose the artwork.')
      if (!p.print_size_id) at('print_size_id', 'Choose the print size.')
      if (!p.print_location_id) at('print_location_id', 'Choose where it goes on the shirt.')
      else if (places.has(p.print_location_id)) at('print_location_id', 'Another print already goes in this place.')
      places.add(p.print_location_id)
    })
    const seen = new Set<string>()
    v.packing.forEach((p, i) => {
      if (!p.packing_item_id) c.addIssue({ code: 'custom', path: ['packing', i, 'packing_item_id'], message: 'Choose a packing item.' })
      else if (seen.has(p.packing_item_id)) c.addIssue({ code: 'custom', path: ['packing', i, 'packing_item_id'], message: 'Each packing item can be listed once.' })
      seen.add(p.packing_item_id)
      if (!/^\d{1,4}$/.test(p.quantity) || Number(p.quantity) < 1 || Number(p.quantity) > 1000) c.addIssue({ code: 'custom', path: ['packing', i, 'quantity'], message: 'Enter a whole number from 1 to 1000.' })
    })
    if (parseMoney(v.price, ctx.minorDigits) === null) bad('price', MSG.price)
    if (!(ctx.orderMarginPercent ?? 0) && v.final !== null) {
      const total = parseMoney(v.final, ctx.minorDigits), cost = parseMoney(v.price, ctx.minorDigits)
      if (total === null) bad('final', MSG.total)
      else if (cost !== null && total < cost) bad('final', 'The item total is below the item cost.')
    } else if (!(ctx.orderMarginPercent ?? 0) && itemMargin(v as ItemFormValues, ctx.pricing ?? NO_PRICING, ctx.minorDigits) === null) {
      bad('margin', 'Enter a percentage from 0 to 1000, or an amount of 0 or more.')
    }
  })
  return z.object({
    ordered_date: s,
    customer_name: text(MSG.name, 120),
    contact_number: s.refine(isValidPhone, MSG.phone),
    extra_contacts: z.array(z.object({ phone: s, label: s.max(30, 'Use 30 characters or fewer.') })).max(MAX_EXTRA_CONTACTS, `Up to ${MAX_EXTRA_CONTACTS} other numbers.`),
    address: text(MSG.address, 400),
    payment_type: z.enum(['paid', 'cod']),
    tracking_number: z.string().trim().max(80, 'Use 80 characters or fewer.'),
    note: z.string().trim().max(1000, 'Use 1000 characters or fewer.'),
    courier_partner_id: s, courier_lane_id: s, courier_category_id: s, weight_kg: s, courier_override: s, courier_reason: s.max(300, 'Use 300 characters or fewer.'),
    extra_packing: z.array(z.object({ packing_item_id: s, quantity: s })), extra_packing_manual: s.nullable(),
    discount_type: z.enum(['percent', 'amount']), discount: s,
    items: z.array(item),
  }).superRefine((v, c) => {
    if (!ctx.editing && !(/^\d{4}-\d{2}-\d{2}$/.test(v.ordered_date) && !Number.isNaN(Date.parse(v.ordered_date)) && v.ordered_date <= ctx.today))
      c.addIssue({ code: 'custom', path: ['ordered_date'], message: MSG.date })
    const keys = new Set<string>([v.contact_number.replace(/\D/g, '').slice(-9)])
    v.extra_contacts.forEach((x, i) => {
      if (x.phone.trim() === '') return                      // an empty row is ignored
      const key = x.phone.replace(/\D/g, '').slice(-9)
      if (!isValidPhone(x.phone)) c.addIssue({ code: 'custom', path: ['extra_contacts', i, 'phone'], message: MSG.phone })
      else if (keys.has(key)) c.addIssue({ code: 'custom', path: ['extra_contacts', i, 'phone'], message: 'That number is already listed on this order.' })
      keys.add(key)
    })
    if (ctx.legacy) return
    if (!v.items.some((i) => !i.cancel)) c.addIssue({ code: 'custom', path: ['items'], message: MSG.items })
    const seen = new Set<string>()
    let extraBad = false
    v.extra_packing.forEach((p, i) => {
      if (!p.packing_item_id) { extraBad = true; c.addIssue({ code: 'custom', path: ['extra_packing', i, 'packing_item_id'], message: 'Choose a packing item.' }) }
      else if (seen.has(p.packing_item_id)) { extraBad = true; c.addIssue({ code: 'custom', path: ['extra_packing', i, 'packing_item_id'], message: 'Each packing item can be listed once.' }) }
      seen.add(p.packing_item_id)
      if (!/^\d{1,4}$/.test(p.quantity) || Number(p.quantity) < 1 || Number(p.quantity) > 1000) { extraBad = true; c.addIssue({ code: 'custom', path: ['extra_packing', i, 'quantity'], message: 'Enter a whole number from 1 to 1000.' }) }
    })
    const typed = v.extra_packing_manual?.trim() ?? ''
    if (typed !== '' && parseMoney(typed, ctx.minorDigits) === null) c.addIssue({ code: 'custom', path: ['extra_packing_manual'], message: 'Enter a price of 0 or more, e.g. 250.00.' })
    else if (!extraBad) {
      const eq = quoteExtras(v.extra_packing, v.extra_packing_manual, ctx.tables, (ctx.pricing ?? NO_PRICING).costs, ctx.minorDigits, ctx.extrasSaved)
      if (eq.total === null) c.addIssue({ code: 'custom', path: ['extra_packing_manual'], message: `${eq.missing ?? ''} Type the extra packing price.`.trim() })
    }
    if (discountMinor(Number.MAX_SAFE_INTEGER, v.discount_type, v.discount, ctx.minorDigits) === null)
      c.addIssue({ code: 'custom', path: ['discount'], message: v.discount_type === 'percent' ? 'Enter a percentage from 0 to 100.' : 'Enter an amount of 0 or more.' })
    const cq = quoteCourier({ partner: v.courier_partner_id, lane: v.courier_lane_id, category: v.courier_category_id, weight: v.weight_kg, override: v.courier_override, reason: v.courier_reason },
      ctx.tables, ctx.minorDigits, ctx.courierSaved)
    if (cq.status !== 'ok') {
      const path = v.courier_override.trim() !== '' ? (cq.message.includes('reason') ? 'courier_reason' : 'courier_override')
        : cq.status === 'missing' ? 'courier_override'
        : !v.courier_partner_id ? 'courier_partner_id' : !v.courier_lane_id ? 'courier_lane_id' : !v.courier_category_id ? 'courier_category_id' : 'weight_kg'
      c.addIssue({ code: 'custom', path: [path], message: cq.message })
    }
  })
}

/** Form values -> the jsonb that save_order() takes. Prices become integer minor units; the server prices everything itself. */
export function toSavePayload(v: OrderFormValues, minorDigits: number, tables: Tables, opts: { editing: boolean; legacy?: boolean; pricing?: PricingContext }) {
  const pricing = opts.pricing ?? NO_PRICING
  const m = (x: string) => (x.trim() === '' ? null : parseMoney(x, minorDigits))
  const order: Record<string, unknown> = {
    customer_name: v.customer_name.trim(), contact_number: v.contact_number.trim(), address: v.address.trim(), payment_type: v.payment_type,
    extra_contact_numbers: v.extra_contacts.filter((x) => x.phone.trim() !== '').map((x) => ({ phone: x.phone.trim(), label: x.label.trim() || null })),
    tracking_number: v.tracking_number.trim() || null, note: v.note.trim() || null,
    courier_partner_id: v.courier_partner_id || null, courier_lane_id: v.courier_lane_id || null, courier_category_id: v.courier_category_id || null,
    weight_kg: v.weight_kg.trim() === '' ? null : Number(v.weight_kg), courier_override_minor: m(v.courier_override),
    courier_reason: v.courier_override.trim() === '' ? null : v.courier_reason.trim() || null,
  }
  if (!opts.legacy) {
    order.extra_packing = v.extra_packing.filter((p) => p.packing_item_id).map((p) => ({ packing_item_id: p.packing_item_id, quantity: Number(p.quantity) }))
    order.extra_packing_manual_minor = m(v.extra_packing_manual ?? '')
    const off = v.discount.trim() === '' ? null : v.discount_type === 'percent' ? Number(v.discount) : parseMoney(v.discount, minorDigits)
    order.discount_type = off === null ? null : v.discount_type
    order.discount_value = off
  }
  if (!opts.editing) order.ordered_date = v.ordered_date
  if (opts.legacy) return { order, items: [] as unknown[] }
  const items = v.items.map((i) => {
    if (i.cancel && i.id) return { id: i.id, cancel: true }
    const pinned = pinnedTotal(i, pricing, minorDigits)
    const total = pinned === null ? null : parseMoney(pinned, minorDigits)
    const margin = total === null ? itemMargin(i, pricing, minorDigits) : { type: i.margin_type || defaultMargin(i, pricing).type, value: null }
    return {
      ...(i.id ? { id: i.id } : {}), ...(i.cancel ? { cancel: true } : {}),
      category_id: i.category_id || null, product_id: i.product_id, variant_id: i.variant_id, color_id: i.color_id, gsm_id: i.gsm_id, fabric_id: i.fabric_id,
      importer_id: i.importer_id || null, size_id: i.size_id,
      prints: i.prints.map((p) => ({ design_id: p.design_id, print_size_id: p.print_size_id, print_location_id: p.print_location_id })),
      use_ready_made: !!i.use_ready_made && i.prints.length > 0,
      packing: i.packing.filter((p) => p.packing_item_id).map((p) => ({ packing_item_id: p.packing_item_id, quantity: Number(p.quantity) })),
      unit_price_minor: m(i.price), final_price_minor: total, margin_type: margin?.type ?? null, margin_value: margin?.value ?? null,
      catalog_product_id: linkedProduct(i, pricing.products)?.id ?? null,
      save_as_product: i.save_as_product && !matchProduct(i, pricing.products),
      design_source: i.prints.length === 0 ? i.design_source : i.prints.some((p) => tables.designs?.find((d) => d.id === p.design_id)?.source === 'custom') ? 'custom' : 'in_store', design_option: i.design_option.trim() || null, design_id: i.design_id.trim() || null,
    }
  })
  return { order, items }
}
export { courierKey }
