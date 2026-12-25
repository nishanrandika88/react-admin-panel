import { blankKey, stockKey } from '../inventory/stock'
import type { CatalogProduct, PriceRow } from './types'

/**
 * Item pricing, mirroring the database (component_cost, _margin_minor, _config_key). The database is the authority.
 * cost = blank garment + one transfer per print + packing, at average purchase cost.
 * item price = price (defaults to the cost) + margin (percentage markup on the price, or a fixed amount).
 */
export type MarginType = 'percent' | 'amount'
export interface Margin { type: MarginType; value: number }   // value: percent, or minor units

/** stock_key (blank / packing) or `print:<print_size_id>` -> average purchase cost in minor units */
export type Costs = Map<string, number>

export interface Config {
  variant_id: string; color_id: string; gsm_id: string; fabric_id: string; size_id: string
  prints: { print_size_id: string; print_location_id: string }[]
}

export const marginMinor = (price: number, m: Margin): number =>
  m.type === 'amount' ? Math.round(m.value) : Math.floor((price * Math.round(m.value * 100) + 5000) / 10000)

export const configComplete = (c: Config): boolean =>
  !!(c.variant_id && c.color_id && c.gsm_id && c.fabric_id && c.size_id) && c.prints.every((p) => p.print_size_id && p.print_location_id)

/** Two configurations with the same key are the same product. Artwork and packing do not count. */
export function configKey(c: Config): string {
  const prints = [...c.prints].sort((a, b) => (a.print_location_id < b.print_location_id ? -1 : 1))
    .map((p) => `${p.print_size_id}@${p.print_location_id}`).join(',')
  return `${[c.variant_id, c.color_id, c.gsm_id, c.fabric_id, c.size_id].join(':')}|${prints}`
}

export interface CostResult { total: number; missing: string[] }

export function componentCost(c: Config, packing: { packing_item_id: string; quantity: string | number }[], costs: Costs,
  names: { printSize: (id: string) => string; packing: (id: string) => string }): CostResult {
  const missing: string[] = []
  const blank = costs.get(stockKey({ ...blankKey('blank'), variant_id: c.variant_id, color_id: c.color_id, gsm_id: c.gsm_id, fabric_id: c.fabric_id, size_id: c.size_id }))
  if (blank === undefined) missing.push('the blank garment')
  let prints = 0
  for (const p of c.prints) {
    const v = costs.get(`print:${p.print_size_id}`)
    if (v === undefined) missing.push(`the ${names.printSize(p.print_size_id)} print`); else prints += v
  }
  let pack = 0
  for (const l of packing) {
    if (!l.packing_item_id) continue
    const v = costs.get(stockKey({ ...blankKey('packing'), packing_item_id: l.packing_item_id }))
    if (v === undefined) missing.push(names.packing(l.packing_item_id)); else pack += v * (Number(l.quantity) || 0)
  }
  return { total: Math.round(blank ?? 0) + Math.round(prints) + Math.round(pack), missing }
}

/** "30" + percent, or "250.00" + amount, as typed. Returns null when it is not a valid margin. */
export function parseMargin(type: MarginType, raw: string, parseMoney: (s: string) => number | null): Margin | null {
  if (type === 'amount') { const v = parseMoney(raw); return v === null ? null : { type, value: v } }
  return /^\d{1,4}(\.\d{1,2})?$/.test(raw.trim()) && Number(raw) <= 1000 ? { type, value: Number(raw) } : null
}

/** The margin a typed total leaves over the cost, as the text for the margin box. '' when a percentage of nothing. */
export function marginFromTotal(cost: number, total: number, type: MarginType, digits: number): string {
  const diff = total - cost
  if (type === 'amount') return (diff / 10 ** digits).toFixed(digits)
  return cost > 0 ? String(Math.round((diff * 10000) / cost) / 100) : ''
}

/** What to store for a typed total: the chosen kind of margin, falling back to an amount when a percentage cannot hold it. */
export function storedMargin(cost: number, total: number, type: MarginType): Margin {
  const diff = total - cost
  return type === 'percent' && cost > 0 && diff <= cost * 10 ? { type, value: Math.round((diff * 10000) / cost) / 100 } : { type: 'amount', value: diff }
}

type Choice = Pick<Config, 'size_id' | 'gsm_id' | 'fabric_id'>
export const priceRowFor = (rows: PriceRow[], c: Choice): PriceRow | undefined =>
  rows.find((r) => r.size_ids.includes(c.size_id) && r.gsm_ids.includes(c.gsm_id) && r.fabric_ids.includes(c.fabric_id))

const places = (prints: Config['prints']) => prints.map((p) => `${p.print_size_id}@${p.print_location_id}`).sort().join(',')
/** Which artwork is at each place; '' when none is chosen. */
export const artKey = (prints: { print_location_id: string; design_id?: string | null }[]) =>
  prints.filter((p) => p.design_id).map((p) => `${p.print_location_id}=${p.design_id}`).sort().join(',')

/** Is this choice one of the variations the product offers (same type and print places)? */
export const covers = (p: CatalogProduct, c: Config): boolean =>
  p.variant_id === c.variant_id && p.color_ids.includes(c.color_id) && p.size_ids.includes(c.size_id)
  && p.gsm_ids.includes(c.gsm_id) && p.fabric_ids.includes(c.fabric_id) && places(p.prints) === places(c.prints)

/** The price shown for a product: the row for its default choice, else cost + margin. */
export const productPrice = (p: CatalogProduct, global: Margin): number =>
  priceRowFor(p.price_rows, p)?.price_minor
  ?? p.price_minor + marginMinor(p.price_minor, p.margin_type && p.margin_value !== null ? { type: p.margin_type, value: p.margin_value } : global)
