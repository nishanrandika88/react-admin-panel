import type { Row } from '../reference/api'

export type Kind = 'blank' | 'print' | 'packing'
export const KIND_LABEL: Record<Kind, string> = { blank: 'Blank garments', print: 'Print work', packing: 'Packing items' }

/** What identifies one stock line. Blank = the t-shirt price key; print = print type + size; packing = the item. */
export interface StockKey {
  kind: Kind
  variant_id: string; color_id: string; gsm_id: string; fabric_id: string; size_id: string
  print_type_id: string; print_size_id: string
  packing_item_id: string
}
export const blankKey = (kind: Kind = 'packing'): StockKey => ({ kind, variant_id: '', color_id: '', gsm_id: '', fabric_id: '', size_id: '', print_type_id: '', print_size_id: '', packing_item_id: '' })

/** Same text as the database's stock_key(), so alerts and levels line up even for items with no movements yet. */
export function stockKey(k: StockKey): string {
  const blank = k.kind === 'blank', print = k.kind === 'print', pack = k.kind === 'packing'
  return [k.kind, blank ? k.variant_id : '', blank ? k.color_id : '', blank ? k.gsm_id : '', blank ? k.fabric_id : '', blank ? k.size_id : '',
    print ? k.print_type_id : '', print ? k.print_size_id : '', pack ? k.packing_item_id : ''].join(':')
}

export function keyComplete(k: StockKey): boolean {
  if (k.kind === 'blank') return !!(k.variant_id && k.color_id && k.gsm_id && k.fabric_id && k.size_id)
  if (k.kind === 'print') return !!(k.print_type_id && k.print_size_id)
  return !!k.packing_item_id
}

export function keyFromRow(r: Row): StockKey {
  const s = (v: unknown) => (v === null || v === undefined ? '' : String(v))
  return { kind: r.kind as Kind, variant_id: s(r.variant_id), color_id: s(r.color_id), gsm_id: s(r.gsm_id), fabric_id: s(r.fabric_id), size_id: s(r.size_id),
    print_type_id: s(r.print_type_id), print_size_id: s(r.print_size_id), packing_item_id: s(r.packing_item_id) }
}

type Tables = Record<string, Row[]>
const nm = (t: Tables, table: string, id: string, f = 'name') => String(t[table]?.find((r) => r.id === id)?.[f] ?? '?')

export function describeKey(k: StockKey, t: Tables): string {
  if (k.kind === 'packing') return nm(t, 'packing_items', k.packing_item_id)
  if (k.kind === 'print') return `${nm(t, 'print_types', k.print_type_id)} › ${nm(t, 'print_sizes', k.print_size_id)}`
  const v = t.product_variants?.find((x) => x.id === k.variant_id)
  return `${nm(t, 'products', String(v?.product_id ?? ''))} › ${String(v?.name ?? '?')} · ${nm(t, 'colors', k.color_id)} · ${nm(t, 'gsm_options', k.gsm_id, 'label')} GSM · ${nm(t, 'fabrics', k.fabric_id)} · ${nm(t, 'sizes', k.size_id, 'label')}`
}

/** Column values for an insert into stock_movements (product_id follows from the product type). */
export function keyColumns(k: StockKey, t: Tables): Record<string, unknown> {
  if (k.kind === 'packing') return { kind: 'packing', packing_item_id: k.packing_item_id }
  if (k.kind === 'print') return { kind: 'print', print_type_id: k.print_type_id, print_size_id: k.print_size_id }
  return { kind: 'blank', product_id: t.product_variants?.find((x) => x.id === k.variant_id)?.product_id, variant_id: k.variant_id, color_id: k.color_id, gsm_id: k.gsm_id, fabric_id: k.fabric_id, size_id: k.size_id }
}

export type Level = 'ok' | 'low' | 'short'
export function levelOf(onHand: number, alertAt: number | null): Level {
  if (onHand < 0) return 'short'
  if (alertAt !== null && alertAt > 0 && onHand <= alertAt) return 'low'
  return 'ok'
}

export interface StockRow { r: Row; key: StockKey; label: string; stockKey: string; onHand: number; alertAt: number | null; level: Level }

/** Every stock line of one kind with its level. Active packing items are listed even before they have any stock. */
export function stockRows(levels: Row[], alerts: Map<string, number>, kind: Kind, t: Tables): StockRow[] {
  const byKey = new Map<string, Row>(levels.filter((l) => l.kind === kind).map((l) => [String(l.stock_key), l]))
  if (kind === 'packing') {
    for (const p of t.packing_items ?? []) {
      if (p.archived_at) continue
      const k = stockKey({ ...blankKey('packing'), packing_item_id: String(p.id) })
      if (!byKey.has(k)) byKey.set(k, { stock_key: k, kind: 'packing', packing_item_id: p.id, received: 0, adjusted: 0, used: 0, on_hand: 0 } as unknown as Row)
    }
  }
  return [...byKey.values()].map((r) => {
    const key = keyFromRow(r)
    const stockKeyText = String(r.stock_key)
    const onHand = Number(r.on_hand)
    const alertAt = alerts.get(stockKeyText) ?? null
    return { r, key, label: describeKey(key, t), stockKey: stockKeyText, onHand, alertAt, level: levelOf(onHand, alertAt) }
  }).sort((a, b) => a.label.localeCompare(b.label))
}

/** The lines that need attention: short (below zero) or at/below their alert. */
export const lowStockRows = (rows: StockRow[]): StockRow[] => rows.filter((x) => x.level !== 'ok')
