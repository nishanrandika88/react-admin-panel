/**
 * Lookups for the pricing rules. Pure functions over rows already loaded from the admin-managed tables.
 * A missing price is reported, never guessed: callers must show the message and ask for a manual price with a reason.
 * Money is integer minor units throughout.
 */

export type Lookup = { status: 'ok'; priceMinor: number } | { status: 'missing'; message: string }

// ---- t-shirt: product type (variant) + colour + GSM + fabric + size
export interface TshirtPriceRow { variant_id: string; color_id: string; gsm_id: string; fabric_id: string; size_id: string; price_minor: number; archived_at: string | null }
export interface TshirtKey { variantId: string; colorId: string; gsmId: string; fabricId: string; sizeId: string }

export function tshirtPrice(rows: TshirtPriceRow[], k: TshirtKey): Lookup {
  const r = rows.find((x) => !x.archived_at && x.variant_id === k.variantId && x.color_id === k.colorId && x.gsm_id === k.gsmId && x.fabric_id === k.fabricId && x.size_id === k.sizeId)
  return r ? { status: 'ok', priceMinor: r.price_minor } : { status: 'missing', message: 'No t-shirt price is set for this product type, colour, GSM, fabric and size. Enter a manual price with a reason, or ask an admin to add the price.' }
}

// ---- print: print type + print size (location does not matter; "no print" is 0)
export interface PrintTypeRow { id: string; is_none: boolean }
export interface PrintPriceRow { print_type_id: string; print_size_id: string; price_minor: number; archived_at: string | null }

export function printPrice(types: PrintTypeRow[], rows: PrintPriceRow[], typeId: string, sizeId: string | null): Lookup {
  const t = types.find((x) => x.id === typeId)
  if (!t) return { status: 'missing', message: 'Choose a print type.' }
  if (t.is_none) return { status: 'ok', priceMinor: 0 }
  if (!sizeId) return { status: 'missing', message: 'Choose a print size.' }
  const r = rows.find((x) => !x.archived_at && x.print_type_id === typeId && x.print_size_id === sizeId)
  return r ? { status: 'ok', priceMinor: r.price_minor } : { status: 'missing', message: 'No print price is set for this print type and size. Enter a manual price with a reason, or ask an admin to add the price.' }
}

// ---- packaging: sum of unit price x quantity
export interface PackingUse { name: string; unit_price_minor: number | null; quantity: number }
export type PackagingResult = { status: 'ok'; totalMinor: number } | { status: 'missing'; message: string; items: string[] }

export function packagingTotal(uses: PackingUse[]): PackagingResult {
  const missing = uses.filter((u) => u.quantity > 0 && u.unit_price_minor === null).map((u) => u.name)
  if (missing.length) return { status: 'missing', items: missing, message: `No unit price is set for: ${missing.join(', ')}. Ask an admin to add it.` }
  return { status: 'ok', totalMinor: uses.reduce((s, u) => s + (u.quantity > 0 ? (u.unit_price_minor ?? 0) * u.quantity : 0), 0) }
}

// ---- courier: first kg + additional kg x ceil(extra kg)
export interface CourierRateRow { partner_id: string; lane_id: string; category_id: string; first_kg_minor: number | null; additional_kg_minor: number | null; archived_at: string | null }
export interface CourierQuery { partnerId: string; laneId: string; categoryId: string; weightKg: number; override?: { amountMinor: number; reason: string } }
export type CourierResult =
  | { status: 'ok'; chargeMinor: number; source: 'rate'; extraKg: number }
  | { status: 'ok'; chargeMinor: number; source: 'override'; reason: string }
  | { status: 'missing' | 'invalid'; message: string }

/** Extra kilograms beyond the first, rounded up to a whole kg. Weight is taken to the gram so 1.001 kg counts as 1 extra kg. */
export function extraKg(weightKg: number): number {
  const grams = Math.round(weightKg * 1000)
  return grams <= 1000 ? 0 : Math.ceil((grams - 1000) / 1000)
}

export function courierCharge(rates: CourierRateRow[], q: CourierQuery): CourierResult {
  if (q.override) {
    if (!q.override.reason.trim()) return { status: 'invalid', message: 'Enter a reason for overriding the courier charge.' }
    if (!Number.isSafeInteger(q.override.amountMinor) || q.override.amountMinor < 0) return { status: 'invalid', message: 'The override amount must be 0 or more.' }
    return { status: 'ok', chargeMinor: q.override.amountMinor, source: 'override', reason: q.override.reason.trim() }
  }
  if (!Number.isFinite(q.weightKg) || q.weightKg <= 0) return { status: 'invalid', message: 'Enter the parcel weight in kg (more than 0).' }
  const r = rates.find((x) => !x.archived_at && x.partner_id === q.partnerId && x.lane_id === q.laneId && x.category_id === q.categoryId)
  if (!r || r.first_kg_minor === null || r.additional_kg_minor === null) {
    return { status: 'missing', message: 'No courier rate is set for this courier partner, shipping method and delivery area. Enter a manual charge with a reason, or ask an admin to add the rate.' }
  }
  const extra = extraKg(q.weightKg)
  return { status: 'ok', source: 'rate', extraKg: extra, chargeMinor: r.first_kg_minor + r.additional_kg_minor * extra }
}

// ---- margin and totals: margin is a percentage of the subtotal; percent has at most 2 decimals
/** Half-up rounding in integer math: subtotal x percent / 100. */
export function marginMinor(subtotalMinor: number, percent: number): number {
  const hundredths = Math.round(percent * 100)
  return Math.floor((subtotalMinor * hundredths + 5000) / 10000)
}

export function orderTotal(p: { tshirtMinor: number; printMinor: number; packagingMinor: number }[], marginPercent: number, courierMinor: number) {
  const subtotal = p.reduce((s, i) => s + i.tshirtMinor + i.printMinor + i.packagingMinor, 0)
  const margin = marginMinor(subtotal, marginPercent)
  return { subtotalMinor: subtotal, marginMinor: margin, courierMinor, totalMinor: subtotal + margin + courierMinor }
}
