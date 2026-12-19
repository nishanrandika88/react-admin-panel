import type { TshirtPriceRow } from '../reference/pricing'

export interface Chosen { colorId: string; gsmId: string; fabricId: string; sizeId: string }
export interface Offered { color: Set<string>; gsm: Set<string>; fabric: Set<string>; size: Set<string> }

/**
 * Which colours, GSMs, fabrics and sizes the price list offers for a type, given what is already chosen.
 * Each list is narrowed by the other three choices (not by its own), so changing a choice never traps the user.
 * Returns null when the type has no prices at all: nothing can be narrowed, so everything is offered.
 */
export function offeredFromPrices(rows: TshirtPriceRow[], variantId: string, c: Chosen): Offered | null {
  const live = rows.filter((r) => !r.archived_at && r.variant_id === variantId)
  if (!variantId || live.length === 0) return null
  const ok = (r: TshirtPriceRow, skip: keyof Chosen) =>
    (skip === 'colorId' || !c.colorId || r.color_id === c.colorId) && (skip === 'gsmId' || !c.gsmId || r.gsm_id === c.gsmId) &&
    (skip === 'fabricId' || !c.fabricId || r.fabric_id === c.fabricId) && (skip === 'sizeId' || !c.sizeId || r.size_id === c.sizeId)
  const ids = (skip: keyof Chosen, f: (r: TshirtPriceRow) => string) => new Set(live.filter((r) => ok(r, skip)).map(f))
  return { color: ids('colorId', (r) => r.color_id), gsm: ids('gsmId', (r) => r.gsm_id), fabric: ids('fabricId', (r) => r.fabric_id), size: ids('sizeId', (r) => r.size_id) }
}
