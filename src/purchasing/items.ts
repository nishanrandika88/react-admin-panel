import type { Row } from '../reference/api'
import { variantLabel } from '../reference/config'
import { specText } from '../reference/specs'

export type PurchaseKind = 'blank' | 'transfer' | 'packing'
export const PURCHASE_KIND_LABEL: Record<PurchaseKind, string> = { blank: 'Blank garment', transfer: 'Prints (by artwork and size)', packing: 'Packing item' }

/** One thing you can buy. Same fields as the database's purchasable-item shape. '' = not chosen yet. */
export interface ItemShape {
  kind: PurchaseKind
  variant_id: string; color_id: string; gsm_id: string; fabric_id: string; size_id: string
  design_id: string; print_size_id: string
  packing_item_id: string
}
export const emptyShape = (kind: PurchaseKind = 'packing'): ItemShape => ({ kind, variant_id: '', color_id: '', gsm_id: '', fabric_id: '', size_id: '', design_id: '', print_size_id: '', packing_item_id: '' })

export function shapeComplete(s: ItemShape): boolean {
  if (s.kind === 'blank') return !!(s.variant_id && s.color_id && s.gsm_id && s.fabric_id && s.size_id)
  if (s.kind === 'transfer') return !!(s.design_id && s.print_size_id)
  return !!s.packing_item_id
}

/** The same text the database builds (stock_key), so a typed item can be matched to stock and to a supplier's saved entry. */
export function shapeKey(s: ItemShape): string {
  if (s.kind === 'blank') return `blank:${s.variant_id}:${s.color_id}:${s.gsm_id}:${s.fabric_id}:${s.size_id}:::`
  if (s.kind === 'transfer') return `transfer:${s.design_id}:${s.print_size_id}`
  return `packing::::::::${s.packing_item_id}`
}

/** For the RPC / table insert: only the fields that belong to the kind, '' left out. */
export function shapeToDb(s: ItemShape): Record<string, string> {
  const pick = (keys: (keyof ItemShape)[]) => Object.fromEntries(keys.filter((k) => s[k]).map((k) => [k, s[k]]))
  if (s.kind === 'blank') return { kind: 'blank', ...pick(['variant_id', 'color_id', 'gsm_id', 'fabric_id', 'size_id']) }
  if (s.kind === 'transfer') return { kind: 'transfer', ...pick(['design_id', 'print_size_id']) }
  return { kind: 'packing', ...pick(['packing_item_id']) }
}

export function shapeFromRow(r: Row): ItemShape {
  const s = (v: unknown) => (v === null || v === undefined ? '' : String(v))
  return { kind: r.kind as PurchaseKind, variant_id: s(r.variant_id), color_id: s(r.color_id), gsm_id: s(r.gsm_id), fabric_id: s(r.fabric_id), size_id: s(r.size_id),
    design_id: s(r.design_id), print_size_id: s(r.print_size_id), packing_item_id: s(r.packing_item_id) }
}

const nm = (rows: Row[] | undefined, id: string, f = 'name') => String(rows?.find((r) => r.id === id)?.[f] ?? '?')

export function describeShape(s: ItemShape, t: Record<string, Row[]>, designs: { id: string; name: string }[]): string {
  if (s.kind === 'packing') return nm(t.packing_items, s.packing_item_id)
  if (s.kind === 'transfer') return `Prints · ${designs.find((d) => d.id === s.design_id)?.name ?? '?'} · ${nm(t.print_sizes, s.print_size_id)}`
  const v = t.product_variants?.find((x) => x.id === s.variant_id)
  const spec = specText(t, s.gsm_id, s.fabric_id)
  return `${v ? variantLabel(v, t) : '?'} · ${nm(t.colors, s.color_id)}${spec ? ` · ${spec}` : ''} · ${nm(t.sizes, s.size_id, 'label')}`
}

export const PO_STATUS_LABEL: Record<string, string> = { draft: 'Draft', ordered: 'Ordered', partly_received: 'Part received', received: 'Received', cancelled: 'Cancelled' }
