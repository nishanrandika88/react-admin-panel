import { z } from 'zod'
import { quoteCourier, quoteExtras, quoteItem, courierKey, priceKey, type Tables } from './quote'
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
export interface ItemSnapshot { key: string; tshirt: number; print: number; packaging: number }
export interface ItemFormValues {
  id?: string
  /** Saved items are cancelled, never deleted: ticked in the form, applied on save. */
  cancel?: boolean
  /** The prices saved with this item; kept as long as what decides the price is unchanged. */
  snapshot?: ItemSnapshot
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
  tshirt_manual: string
  print_manual: string
  packaging_manual: string
  manual_reason: string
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
  extra_packing_manual: string
  extra_packing_reason: string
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
}

export const MSG = {
  name: 'Enter the customer name.',
  address: 'Enter the delivery address.',
  phone: 'Enter a valid contact number (7 to 15 digits, e.g. +94 71 234 5678).',
  date: 'Enter a valid date that is not in the future.',
  items: 'Add at least one item.',
  manual: 'Enter a manual price (0 or more).',
  reason: 'Enter a reason for the manual price.',
} as const

export function makeOrderSchema(ctx: SchemaContext) {
  const text = (msg: string, max: number) => z.string().trim().min(1, msg).max(max, `Use ${max} characters or fewer.`)
  const s = z.string()
  const item = z.object({
    id: s.optional(), cancel: z.boolean().optional(), snapshot: z.any().optional(),
    category_id: s, product_id: s, variant_id: s, color_id: s, gsm_id: s, fabric_id: s, importer_id: s, size_id: s,
    prints: z.array(z.object({ design_id: s, print_size_id: s, print_location_id: s, art_source: z.enum(['in_house', 'custom']).optional() })),
    packing: z.array(z.object({ packing_item_id: s, quantity: s })),
    tshirt_manual: s, print_manual: s, packaging_manual: s, manual_reason: s.max(300, 'Use 300 characters or fewer.'),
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
    for (const k of ['tshirt_manual', 'print_manual', 'packaging_manual'] as const) {
      if (v[k].trim() !== '' && parseMoney(v[k], ctx.minorDigits) === null) bad(k, 'Enter a price of 0 or more, e.g. 2500.00.')
    }
    if (c.issues?.length) return
    // prices: a missing catalog price must be covered by a manual price and a reason
    const q = quoteItem(v as ItemFormValues, ctx.tables, ctx.minorDigits)
    if (q.tshirt.state === 'missing') bad('tshirt_manual', `${q.tshirt.message ?? ''} ${MSG.manual}`.trim())
    if (q.print.state === 'missing') bad('print_manual', `${q.print.message ?? ''} ${MSG.manual}`.trim())
    if (q.packaging.state === 'missing') bad('packaging_manual', `${q.packaging.message ?? ''} ${MSG.manual}`.trim())
    if (q.needsReason && v.manual_reason.trim() === '') bad('manual_reason', MSG.reason)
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
    extra_packing: z.array(z.object({ packing_item_id: s, quantity: s })), extra_packing_manual: s, extra_packing_reason: s.max(300, 'Use 300 characters or fewer.'),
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
    if (v.extra_packing_manual.trim() !== '' && parseMoney(v.extra_packing_manual, ctx.minorDigits) === null) c.addIssue({ code: 'custom', path: ['extra_packing_manual'], message: 'Enter a price of 0 or more, e.g. 250.00.' })
    else if (!extraBad) {
      const eq = quoteExtras(v.extra_packing, v.extra_packing_manual, ctx.tables, ctx.minorDigits, ctx.extrasSaved)
      if (eq.part.state === 'missing') c.addIssue({ code: 'custom', path: ['extra_packing_manual'], message: `${eq.part.message ?? ''} ${MSG.manual}`.trim() })
      if (eq.part.state === 'manual' && v.extra_packing_reason.trim() === '') c.addIssue({ code: 'custom', path: ['extra_packing_reason'], message: MSG.reason })
    }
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
export function toSavePayload(v: OrderFormValues, minorDigits: number, tables: Tables, opts: { editing: boolean; legacy?: boolean }) {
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
    const eq = quoteExtras(v.extra_packing, v.extra_packing_manual, tables, minorDigits)
    order.extra_packing = v.extra_packing.filter((p) => p.packing_item_id).map((p) => ({ packing_item_id: p.packing_item_id, quantity: Number(p.quantity) }))
    order.extra_packing_manual_minor = eq.part.state === 'manual' || (eq.part.state === 'saved' && v.extra_packing_manual.trim() !== '') ? m(v.extra_packing_manual) : null
    order.extra_packing_reason = order.extra_packing_manual_minor === null ? null : v.extra_packing_reason.trim() || null
  }
  if (!opts.editing) order.ordered_date = v.ordered_date
  if (opts.legacy) return { order, items: [] as unknown[] }
  const items = v.items.map((i) => {
    if (i.cancel && i.id) return { id: i.id, cancel: true }
    // a manual amount is only sent for a part that really has no catalog price (or is unchanged from what was saved)
    const q = quoteItem(i, tables, minorDigits)
    const manual = (state: string, raw: string) => (state === 'manual' || state === 'saved' ? m(raw) : null)
    const usesManual = [q.tshirt.state, q.print.state, q.packaging.state].some((x) => x === 'manual' || (x === 'saved' && i.manual_reason.trim() !== ''))
    return {
      ...(i.id ? { id: i.id } : {}), ...(i.cancel ? { cancel: true } : {}), 
      category_id: i.category_id || null, product_id: i.product_id, variant_id: i.variant_id, color_id: i.color_id, gsm_id: i.gsm_id, fabric_id: i.fabric_id,
      importer_id: i.importer_id || null, size_id: i.size_id,
      prints: i.prints.map((p) => ({ design_id: p.design_id, print_size_id: p.print_size_id, print_location_id: p.print_location_id })),
      use_ready_made: !!i.use_ready_made && i.prints.length > 0,
      packing: i.packing.filter((p) => p.packing_item_id).map((p) => ({ packing_item_id: p.packing_item_id, quantity: Number(p.quantity) })),
      tshirt_manual_minor: manual(q.tshirt.state, i.tshirt_manual), print_manual_minor: manual(q.print.state, i.print_manual),
      packaging_manual_minor: manual(q.packaging.state, i.packaging_manual), manual_reason: usesManual ? i.manual_reason.trim() || null : null,
      design_source: i.prints.length === 0 ? i.design_source : i.prints.some((p) => tables.designs?.find((d) => d.id === p.design_id)?.source === 'custom') ? 'custom' : 'in_store', design_option: i.design_option.trim() || null, design_id: i.design_id.trim() || null,
    }
  })
  return { order, items }
}
export { courierKey, priceKey }
