import { blankKey, keyComplete, stockKey } from '../inventory/stock'
import type { Tables } from './quote'
import type { ItemFormValues, PackingLine } from './validation'

/** One thing an order will use up. Keys match the database (stock_key() and the print key transfer:<artwork>:<size>). */
export interface Need { key: string; label: string; quantity: number }

const packingName = (t: Tables, id: string) => String(t.packing_items?.find((x) => x.id === id)?.name ?? 'packing')

/** The stock line of a ready-made piece: the same text the database builds (_finished_key). */
export function readyMadeKey(v: ItemFormValues): string | null {
  const ps = v.prints.filter((p) => p.design_id && p.print_size_id && p.print_location_id)
  if (!v.variant_id || !v.color_id || !v.gsm_id || !v.fabric_id || !v.size_id || ps.length === 0 || ps.length !== v.prints.length) return null
  const list = ps.map((p) => `${p.design_id}.${p.print_size_id}.${p.print_location_id}`).sort((a, b) => (a.split('.')[2]! < b.split('.')[2]! ? -1 : 1)).join(',')
  return `finished:${v.variant_id}:${v.color_id}:${v.gsm_id}:${v.fabric_id}:${v.size_id}:${list}`
}

/** What one garment line uses: 1 blank garment, 1 print per print on it, and its packing. */
export function itemNeeds(v: ItemFormValues, t: Tables): Need[] {
  const out: Need[] = []
  const rm = v.use_ready_made ? readyMadeKey(v) : null
  if (rm) {
    out.push({ key: rm, label: 'the ready-made piece', quantity: 1 })
    for (const l of v.packing) if (l.packing_item_id) out.push({ key: stockKey({ ...blankKey('packing'), packing_item_id: l.packing_item_id }), label: packingName(t, l.packing_item_id), quantity: Number(l.quantity) || 0 })
    return out
  }
  const blank = { ...blankKey('blank'), variant_id: v.variant_id, color_id: v.color_id, gsm_id: v.gsm_id, fabric_id: v.fabric_id, size_id: v.size_id }
  if (keyComplete(blank)) out.push({ key: stockKey(blank), label: 'the blank garment', quantity: 1 })
  for (const p of v.prints) {
    if (!p.design_id || !p.print_size_id) continue
    const art = String(t.designs?.find((d) => d.id === p.design_id)?.name ?? 'artwork')
    const size = String(t.print_sizes?.find((s) => s.id === p.print_size_id)?.name ?? '')
    out.push({ key: `transfer:${p.design_id}:${p.print_size_id}`, label: `${art} prints (${size})`, quantity: 1 })
  }
  for (const l of v.packing) if (l.packing_item_id) out.push({ key: stockKey({ ...blankKey('packing'), packing_item_id: l.packing_item_id }), label: packingName(t, l.packing_item_id), quantity: Number(l.quantity) || 0 })
  return out
}

/** Everything the whole order uses, added up per stock line (extra packing is once per order). */
export function orderNeeds(items: ItemFormValues[], extra: PackingLine[], t: Tables): Need[] {
  const all = new Map<string, Need>()
  const add = (n: Need) => { const cur = all.get(n.key); all.set(n.key, cur ? { ...cur, quantity: cur.quantity + n.quantity } : n) }
  for (const i of items) if (!i.cancel && !i.id) itemNeeds(i, t).forEach(add)
  for (const l of extra) if (l.packing_item_id) add({ key: stockKey({ ...blankKey('packing'), packing_item_id: l.packing_item_id }), label: packingName(t, l.packing_item_id), quantity: Number(l.quantity) || 0 })
  return [...all.values()]
}

export interface Shortage { label: string; available: number; needed: number }
/** What is not fully in stock. A warning only: orders are never blocked. `available` = stock_availability.available by key. */
export const shortages = (needs: Need[], available: Map<string, number>): Shortage[] =>
  needs.flatMap((n) => { const have = available.get(n.key) ?? 0; return have < n.quantity ? [{ label: n.label, available: have, needed: n.quantity }] : [] })
