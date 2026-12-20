import type { Row } from '../reference/api'
import { courierCharge, marginMinor, packagingTotal, printPrice, tshirtPrice, type CourierRateRow, type PrintPriceRow, type PrintTypeRow, type TshirtPriceRow } from '../reference/pricing'
import { parseMoney } from './totals'
import type { ItemFormValues } from './validation'

/**
 * The live quote shown while an order is typed. It mirrors what the database does when the order is saved
 * (order_items_pricing / orders_price), using the same lookups from src/reference/pricing.ts. The database is the
 * authority: it recomputes everything on save and refuses a missing price. Money is integer minor units.
 */
export type Tables = Record<string, Row[]>
export type PartState = 'incomplete' | 'catalog' | 'manual' | 'missing' | 'saved'
export interface Part { state: PartState; minor: number | null; message?: string }
export interface ItemQuote { tshirt: Part; print: Part; packaging: Part; subtotal: number | null; needsReason: boolean; complete: boolean }

const live = <T,>(rows: Row[] | undefined) => (rows ?? []).filter((r) => !r.archived_at) as unknown as T[]

/** What decides an item's price. If this is unchanged from the saved item, the saved snapshot is kept. */
export function priceKey(v: ItemFormValues): string {
  return JSON.stringify([v.variant_id, v.color_id, v.gsm_id, v.fabric_id, v.size_id, v.prints.map((p) => [p.design_id, p.print_size_id, p.print_location_id]),
    [...v.packing].filter((p) => p.packing_item_id).map((p) => [p.packing_item_id, Number(p.quantity)]).sort(),
    v.tshirt_manual, v.print_manual, v.packaging_manual])
}

const INCOMPLETE: Part = { state: 'incomplete', minor: null }

export function quoteItem(v: ItemFormValues, t: Tables, digits: number): ItemQuote {
  if (v.snapshot && v.snapshot.key === priceKey(v)) {
    const { tshirt, print, packaging } = v.snapshot
    return { tshirt: { state: 'saved', minor: tshirt }, print: { state: 'saved', minor: print }, packaging: { state: 'saved', minor: packaging }, subtotal: tshirt + print + packaging, needsReason: false, complete: true }
  }
  const manual = (s: string) => (s.trim() === '' ? null : parseMoney(s, digits))

  // t-shirt
  let tshirt: Part = INCOMPLETE
  if (v.variant_id && v.color_id && v.gsm_id && v.fabric_id && v.size_id) {
    const r = tshirtPrice(live<TshirtPriceRow>(t.tshirt_prices), { variantId: v.variant_id, colorId: v.color_id, gsmId: v.gsm_id, fabricId: v.fabric_id, sizeId: v.size_id })
    if (r.status === 'ok') tshirt = { state: 'catalog', minor: r.priceMinor }
    else { const m = manual(v.tshirt_manual); tshirt = m === null ? { state: 'missing', minor: null, message: r.message } : { state: 'manual', minor: m, message: r.message } }
  }

  // prints: one price per print (artwork's technique + print size); no prints = no print price
  let print: Part = { state: 'catalog', minor: 0 }
  if (v.prints.length > 0) {
    const types = (t.print_types ?? []) as unknown as PrintTypeRow[]
    const designs = t.designs ?? []
    let total = 0, unpriced = 0, incomplete = false, message: string | undefined
    for (const p of v.prints) {
      const typeId = String(designs.find((d) => d.id === p.design_id)?.print_type_id ?? '')
      if (!typeId || !p.print_size_id) { incomplete = true; continue }
      const r = printPrice(types, live<PrintPriceRow>(t.print_prices), typeId, p.print_size_id)
      if (r.status === 'ok') total += r.priceMinor
      else { unpriced += 1; message = r.message }
    }
    if (incomplete) print = INCOMPLETE
    else if (unpriced > 0) {
      const m = manual(v.print_manual)
      print = m === null ? { state: 'missing', minor: null, message: unpriced === v.prints.length && v.prints.length === 1 ? message : `${unpriced} of the prints have no price in the Price list.` }
        : { state: 'manual', minor: m, message: `${unpriced} of the prints have no price in the Price list.` }
    } else print = { state: 'catalog', minor: total }
  }

  // packaging (no lines = 0)
  const lines = v.packing.filter((p) => p.packing_item_id)
  const uses = lines.map((p) => {
    const it = (t.packing_items ?? []).find((x) => x.id === p.packing_item_id)
    return { name: String(it?.name ?? '?'), unit_price_minor: it?.unit_price_minor === null || it?.unit_price_minor === undefined ? null : Number(it.unit_price_minor), quantity: Number(p.quantity) || 0 }
  })
  const pk = packagingTotal(uses)
  let packaging: Part
  if (pk.status === 'ok') packaging = { state: 'catalog', minor: pk.totalMinor }
  else { const m = manual(v.packaging_manual); packaging = m === null ? { state: 'missing', minor: null, message: pk.message } : { state: 'manual', minor: m, message: pk.message } }

  const parts = [tshirt, print, packaging]
  const complete = parts.every((p) => p.minor !== null)
  return { tshirt, print, packaging, subtotal: complete ? parts.reduce((s, p) => s + (p.minor ?? 0), 0) : null, needsReason: parts.some((p) => p.state === 'manual'), complete }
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

export interface ExtraQuote { part: Part; total: number }
export const extraKey = (lines: { packing_item_id: string; quantity: string }[], manual: string) =>
  JSON.stringify([[...lines].filter((p) => p.packing_item_id).map((p) => [p.packing_item_id, Number(p.quantity)]).sort(), manual.trim()])

/** Extra packing on the order itself (e.g. courier bag): same rules as an item's packaging. */
export function quoteExtras(lines: { packing_item_id: string; quantity: string }[], manual: string, t: Tables, digits: number, saved?: { key: string; total: number }): ExtraQuote {
  if (saved && saved.key === extraKey(lines, manual)) return { part: { state: 'saved', minor: saved.total }, total: saved.total }
  const used = lines.filter((p) => p.packing_item_id)
  if (used.length === 0) return { part: { state: 'catalog', minor: 0 }, total: 0 }
  const uses = used.map((p) => {
    const it = (t.packing_items ?? []).find((x) => x.id === p.packing_item_id)
    return { name: String(it?.name ?? '?'), unit_price_minor: it?.unit_price_minor === null || it?.unit_price_minor === undefined ? null : Number(it.unit_price_minor), quantity: Number(p.quantity) || 0 }
  })
  const pk = packagingTotal(uses)
  if (pk.status === 'ok') return { part: { state: 'catalog', minor: pk.totalMinor }, total: pk.totalMinor }
  const m = manual.trim() === '' ? null : parseMoney(manual, digits)
  return m === null ? { part: { state: 'missing', minor: null, message: pk.message }, total: 0 } : { part: { state: 'manual', minor: m, message: pk.message }, total: m }
}

export interface OrderQuote { subtotal: number; extras: number; margin: number; courier: number; total: number; complete: boolean }
/** Subtotal = sum of item prices (items being cancelled are left out); margin on the subtotal; plus courier. */
export function quoteOrder(items: ItemQuote[], marginPercent: number, courier: CourierQuote, extras: ExtraQuote = { part: { state: 'catalog', minor: 0 }, total: 0 }): OrderQuote {
  const subtotal = items.reduce((s, i) => s + (i.subtotal ?? 0), 0)
  const margin = marginMinor(subtotal, marginPercent)      // the margin is on item prices only; extra packing and courier are added as they are
  const c = courier.status === 'ok' ? courier.chargeMinor : 0
  return { subtotal, extras: extras.total, margin, courier: c, total: subtotal + extras.total + margin + c,
    complete: items.length > 0 && items.every((i) => i.subtotal !== null) && extras.part.minor !== null && courier.status === 'ok' }
}
