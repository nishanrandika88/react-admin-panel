import type { Row } from '../reference/api'
import type { SellableProduct, SellableVariant } from './api'

export type InputKind = 'blank' | 'transfer' | 'packing'
export type Basis = 'per_item' | 'per_order' | 'per_shipment'
export const BASIS_LABEL: Record<Basis, string> = { per_item: 'Per item', per_order: 'Once per order', per_shipment: 'Once per shipment' }
export const KIND_LABEL: Record<InputKind, string> = { blank: 'Blank garment', transfer: 'Print transfer', packing: 'Packing' }

export interface Recipe { id: string; sellable_product_id: string; version: number; status: 'draft' | 'active' | 'retired'; note: string | null; activated_at: string | null }
export interface RecipeLine {
  id: string; recipe_id: string; input_kind: InputKind; gsm_id: string | null; fabric_id: string | null
  print_size_id: string | null; packing_item_id: string | null; quantity: number; basis: Basis; sort_order: number
}

export const activeRecipe = (recipes: Recipe[], productId: string): Recipe | undefined =>
  recipes.find((r) => r.sellable_product_id === productId && r.status === 'active')

/** The stock-ledger key of a recipe input. Must match the database (stock_key() and the transfer key). */
export function inputKey(line: RecipeLine, v: { variant_id: string; color_id: string; size_id: string }, designId: string): string {
  if (line.input_kind === 'blank') return `blank:${v.variant_id}:${v.color_id}:${line.gsm_id}:${line.fabric_id}:${v.size_id}:::`
  if (line.input_kind === 'transfer') return `transfer:${designId}:${line.print_size_id}`
  return `packing::::::::${line.packing_item_id}`
}

export interface ItemPatch {
  product_id: string; variant_id: string; color_id: string; size_id: string; gsm_id: string; fabric_id: string
  print_type_id: string; print_size_id: string; print_location_id: string
  packing: { packing_item_id: string; quantity: string }[]
  design_option: string; design_id: string; design_source: 'in_store'
}
export type Resolved =
  | { ok: true; patch: ItemPatch; needs: Need[] }
  | { ok: false; message: string }
export interface Need { key: string; label: string; quantity: number; scope: 'item' | 'order' }

/**
 * What a chosen sellable variant means for an order line: the same garment / print / packing fields the older form
 * filled in by hand, taken from the ACTIVE recipe. The server does this again and wins; this only previews it.
 */
export function resolveVariant(
  variant: SellableVariant, product: SellableProduct, design: { id: string; code: string; print_type_id: string | null },
  recipes: Recipe[], lines: RecipeLine[], tables: Record<string, Row[]>,
): Resolved {
  const recipe = activeRecipe(recipes, product.id)
  if (!recipe) return { ok: false, message: 'This product has no published recipe yet, so it cannot be ordered. Ask an administrator to add one on the Products page.' }
  const rl = lines.filter((l) => l.recipe_id === recipe.id).sort((a, b) => a.sort_order - b.sort_order)
  const blank = rl.find((l) => l.input_kind === 'blank')
  if (!blank) return { ok: false, message: 'The recipe has no blank garment line.' }
  const transfer = rl.find((l) => l.input_kind === 'transfer')
  const none = (tables.print_types ?? []).find((t) => t.is_none === true && !t.archived_at)
  if (transfer && !design.print_type_id) return { ok: false, message: 'Choose this design\'s print technique first (Products page).' }
  const printType = transfer ? design.print_type_id! : none ? String(none.id) : ''
  if (!printType) return { ok: false, message: 'The "No print" type is missing from Reference data.' }
  const productRow = (tables.product_variants ?? []).find((p) => p.id === product.variant_id)
  const key = { variant_id: product.variant_id, color_id: variant.color_id, size_id: variant.size_id }
  const label = (l: RecipeLine) => l.input_kind === 'blank' ? 'blank garment' : l.input_kind === 'transfer' ? 'print transfer'
    : String((tables.packing_items ?? []).find((p) => p.id === l.packing_item_id)?.name ?? 'packing')
  const needs: Need[] = []
  const order = new Map<string, Need>()
  for (const l of rl) {
    const n: Need = { key: inputKey(l, key, design.id), label: label(l), quantity: l.quantity, scope: l.basis === 'per_item' ? 'item' : 'order' }
    if (n.scope === 'item') needs.push(n)
    else order.set(n.key, { ...n, quantity: Math.max(n.quantity, order.get(n.key)?.quantity ?? 0) })
  }
  return {
    ok: true, needs: [...needs, ...order.values()],
    patch: {
      product_id: String(productRow?.product_id ?? ''), variant_id: product.variant_id, color_id: variant.color_id, size_id: variant.size_id,
      gsm_id: blank.gsm_id ?? '', fabric_id: blank.fabric_id ?? '', print_type_id: printType, print_size_id: transfer?.print_size_id ?? '', print_location_id: '',
      packing: rl.filter((l) => l.input_kind === 'packing' && l.basis === 'per_item').map((l) => ({ packing_item_id: l.packing_item_id!, quantity: String(l.quantity) })),
      design_option: product.name.slice(0, 120), design_id: design.code, design_source: 'in_store',
    },
  }
}

export interface Shortage { label: string; available: number; needed: number }
/**
 * Inputs that are not fully in stock for the whole order. `lines` = every active product line of the form (one entry
 * per line); a per-order input is counted once. `available` is stock_availability.available by key. A shortage is a
 * warning only: orders are never blocked.
 */
export function shortages(lines: Need[][], available: Map<string, number>): Shortage[] {
  const total = new Map<string, { label: string; needed: number }>()
  const perOrder = new Map<string, number>()
  for (const needs of lines) for (const n of needs) {
    if (n.scope === 'order') { perOrder.set(n.key, Math.max(perOrder.get(n.key) ?? 0, n.quantity)); total.set(n.key, { label: n.label, needed: 0 }) }
    else total.set(n.key, { label: n.label, needed: (total.get(n.key)?.needed ?? 0) + n.quantity })
  }
  const out: Shortage[] = []
  for (const [key, t] of total) {
    const needed = t.needed + (perOrder.get(key) ?? 0)
    const have = available.get(key) ?? 0
    if (have < needed) out.push({ label: t.label, available: have, needed })
  }
  return out
}
