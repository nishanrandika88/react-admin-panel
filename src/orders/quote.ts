import type { Row } from '../reference/api'
import { blankKey, stockKey } from '../inventory/stock'
import { courierCharge, packagingTotal, type CourierRateRow } from '../reference/pricing'
import { artKey, componentCost, configComplete, covers, marginMinor, priceRowFor, parseMargin, type Costs, type CostResult, type Margin, type MarginType } from '../pricing/pricing'
import type { CatalogProduct } from '../pricing/types'
import { minorToInput, parseMoney } from './totals'
import type { ItemFormValues } from './validation'

/**
 * The live quote shown while an order is typed. It mirrors what the database does when the order is saved
 * (order_items_pricing / orders_price). The database is the authority. Money is integer minor units.
 */
export type Tables = Record<string, Row[]>
export interface PricingContext {
  /** average purchase costs (component_costs) */
  costs: Costs
  products: CatalogProduct[]
  /** the margin from Settings */
  margin: Margin
}
export const NO_PRICING: PricingContext = { costs: new Map(), products: [], margin: { type: 'percent', value: 0 } }

const live = <T,>(rows: Row[] | undefined) => (rows ?? []).filter((r) => !r.archived_at) as unknown as T[]

/** The live saved product that already offers this item: same artwork first, else one with no artwork of its own. */
export const matchProduct = (v: ItemFormValues, products: CatalogProduct[]): CatalogProduct | null => {
  if (!configComplete(v)) return null
  const found = products.filter((p) => !p.archived_at && covers(p, v))
  return found.find((p) => artKey(p.prints) === artKey(v.prints)) ?? found.find((p) => artKey(p.prints) === '') ?? null
}

/** The product this item was loaded from, only while the choice is one it offers. */
export function linkedProduct(v: ItemFormValues, products: CatalogProduct[]): CatalogProduct | null {
  const p = products.find((x) => x.id === v.catalog_product_id)
  return p && configComplete(v) && covers(p, v) ? p : null
}

export function itemCost(v: ItemFormValues, t: Tables, costs: Costs): CostResult {
  const nm = (table: string, id: string) => String((t[table] ?? []).find((r) => r.id === id)?.name ?? '?')
  return componentCost(v, v.packing, costs, { printSize: (id) => nm('print_sizes', id), packing: (id) => nm('packing_items', id) })
}

/** The price an untouched price box shows: the loaded product's price, otherwise the cost. Null when a cost is missing. */
export function defaultPrice(v: ItemFormValues, t: Tables, ctx: PricingContext): number | null {
  if (!configComplete(v)) return null
  const c = itemCost(v, t, ctx.costs)
  if (c.missing.length === 0) return c.total
  return linkedProduct(v, ctx.products)?.price_minor ?? null      // the cost saved with the product
}

export function defaultMargin(v: ItemFormValues, ctx: PricingContext): Margin {
  const p = linkedProduct(v, ctx.products)
  return p?.margin_type && p.margin_value !== null ? { type: p.margin_type, value: p.margin_value } : ctx.margin
}

/** The margin in force on an item: what was typed, otherwise the default. Null when what was typed is not valid. */
export function itemMargin(v: ItemFormValues, ctx: PricingContext, digits: number): Margin | null {
  if (v.margin === null) return defaultMargin(v, ctx)
  return parseMargin((v.margin_type || defaultMargin(v, ctx).type) as MarginType, v.margin, (x) => parseMoney(x, digits))
}

/** The total in force without the margin being worked out: a typed one, else the loaded product's price row. */
export function pinnedTotal(v: ItemFormValues, ctx: PricingContext, digits: number): string | null {
  if (v.final !== null) return v.final
  if (v.margin !== null) return null
  const p = linkedProduct(v, ctx.products)
  const row = p && priceRowFor(p.price_rows, v)
  return row ? minorToInput(row.price_minor, digits) : null
}

export interface ItemQuote { price: number | null; margin: number; subtotal: number | null }

/** orderMarginPercent > 0 marks an order saved with a margin on the order: its items carry none of their own. */
export function quoteItem(v: ItemFormValues, ctx: PricingContext, digits: number, orderMarginPercent = 0): ItemQuote {
  const price = v.price.trim() === '' ? null : parseMoney(v.price, digits)
  const pinned = orderMarginPercent === 0 ? pinnedTotal(v, ctx, digits) : null
  if (pinned !== null) {       // a typed or product price: the margin is what it leaves over the cost
    const total = parseMoney(pinned, digits)
    if (price === null || total === null || total < price) return { price, margin: 0, subtotal: null }
    return { price, margin: total - price, subtotal: total }
  }
  const m = orderMarginPercent > 0 ? { type: 'amount' as const, value: 0 } : itemMargin(v, ctx, digits)
  if (price === null || m === null) return { price, margin: 0, subtotal: null }
  const margin = marginMinor(price, m)
  return { price, margin, subtotal: price + margin }
}

export interface CourierInput { partner: string; lane: string; category: string; weight: string; override: string; reason: string }
export type CourierQuote =
  | { status: 'ok'; chargeMinor: number; source: 'rate' | 'override' | 'saved'; extraKg?: number; first?: number; additional?: number }
  | { status: 'incomplete' | 'missing' | 'invalid'; message: string }

export const courierKey = (c: CourierInput) => JSON.stringify([c.partner, c.lane, c.category, c.weight.trim(), c.override.trim(), c.reason.trim()])

export function quoteCourier(c: CourierInput, t: Tables, digits: number, saved?: { key: string; charge: number }): CourierQuote {
  if (saved && saved.key === courierKey(c)) return { status: 'ok', chargeMinor: saved.charge, source: 'saved' }
  if (c.override.trim() !== '') {
    const amt = parseMoney(c.override, digits)
    if (amt === null) return { status: 'invalid', message: 'Enter the override amount as 0 or more.' }
    const r = courierCharge([], { partnerId: '', laneId: '', categoryId: '', weightKg: 1, override: { amountMinor: amt, reason: c.reason } })
    return r.status === 'ok' ? { status: 'ok', chargeMinor: r.chargeMinor, source: 'override' } : { status: 'invalid', message: r.message }
  }
  if (!c.partner || !c.lane || !c.category || c.weight.trim() === '') return { status: 'incomplete', message: 'Choose the courier partner, shipping method and delivery area and enter the parcel weight, or enter a manual charge with a reason.' }
  const w = /^\d{1,3}(\.\d{1,3})?$/.test(c.weight.trim()) ? Number(c.weight) : NaN
  const r = courierCharge(live<CourierRateRow>(t.courier_rates), { partnerId: c.partner, laneId: c.lane, categoryId: c.category, weightKg: w })
  if (r.status !== 'ok') return { status: r.status, message: r.message }
  const rate = live<CourierRateRow>(t.courier_rates).find((x) => x.partner_id === c.partner && x.lane_id === c.lane && x.category_id === c.category)
  return { status: 'ok', chargeMinor: r.chargeMinor, source: 'rate', extraKg: r.source === 'rate' ? r.extraKg : undefined, first: rate?.first_kg_minor ?? undefined, additional: rate?.additional_kg_minor ?? undefined }
}

export interface ExtraQuote {
  /** what will be charged; null when it cannot be worked out yet */
  total: number | null
  /** the sum of the chosen items' purchase costs; null when one has no recorded cost */
  auto: number | null
  missing?: string
}
export const extraKey = (lines: { packing_item_id: string; quantity: string }[]) =>
  JSON.stringify([...lines].filter((p) => p.packing_item_id).map((p) => [p.packing_item_id, Number(p.quantity)]).sort())

/** Extra packing on the order itself (e.g. courier bag): the items add up, and a typed price (0 or more) replaces the sum. */
export function quoteExtras(lines: { packing_item_id: string; quantity: string }[], manual: string | null, t: Tables, costs: Costs, digits: number, saved?: { key: string; total: number }): ExtraQuote {
  let auto: number | null = 0, missing: string | undefined
  if (saved && saved.key === extraKey(lines)) auto = saved.total
  else {
    const uses = lines.filter((p) => p.packing_item_id).map((p) => {
      const it = (t.packing_items ?? []).find((x) => x.id === p.packing_item_id)
      const cost = costs.get(stockKey({ ...blankKey('packing'), packing_item_id: p.packing_item_id }))
      return { name: String(it?.name ?? '?'), unit_price_minor: cost === undefined ? null : Math.round(cost), quantity: Number(p.quantity) || 0 }
    })
    if (uses.length > 0) {
      const pk = packagingTotal(uses)
      if (pk.status === 'ok') auto = pk.totalMinor
      else { auto = null; missing = `No purchase cost is recorded for: ${pk.items.join(', ')}. Type the extra packing price.` }
    }
  }
  if (manual !== null && manual.trim() !== '') return { total: parseMoney(manual, digits), auto, missing }
  return { total: auto, auto, missing }
}

/** Discount on items + extra packing: a percentage or an amount, never more than they add up to. Null when not a valid entry. */
export function discountMinor(base: number, type: MarginType, raw: string, digits: number): number | null {
  if (raw.trim() === '') return 0
  const m = parseMargin(type, raw, (x) => parseMoney(x, digits))
  if (!m || (type === 'percent' && m.value > 100)) return null
  return Math.min(base, marginMinor(base, m))
}

export interface OrderQuote { discount: number; subtotal: number; extras: number; margin: number; courier: number; total: number; complete: boolean }
/** Subtotal = sum of item prices (items being cancelled are left out), plus extra packing and courier. */
export function quoteOrder(items: ItemQuote[], orderMarginPercent: number, courier: CourierQuote, extras: ExtraQuote, discount: { type: MarginType; value: string; digits: number } = { type: 'percent', value: '', digits: 2 }): OrderQuote {
  const subtotal = items.reduce((s, i) => s + (i.subtotal ?? 0), 0)
  const margin = marginMinor(subtotal, { type: 'percent', value: orderMarginPercent })     // only orders saved before item margins
  const c = courier.status === 'ok' ? courier.chargeMinor : 0
  const x = extras.total ?? 0
  const off = discountMinor(subtotal + x + margin, discount.type, discount.value, discount.digits)
  return { discount: off ?? 0, subtotal, extras: x, margin, courier: c, total: subtotal + x + margin - (off ?? 0) + c,
    complete: items.length > 0 && items.every((i) => i.subtotal !== null) && extras.total !== null && courier.status === 'ok' }
}
