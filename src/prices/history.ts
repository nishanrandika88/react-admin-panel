import { useQuery } from '@tanstack/react-query'
import { getSupabase } from '../lib/supabase'
import { minorToInput } from '../orders/totals'
import { variantLabel } from '../reference/config'
import type { Row } from '../reference/api'

export const PRICE_TABLES = ['tshirt_prices', 'print_prices', 'packing_items'] as const
type Data = Record<string, unknown> | null
export interface PriceAudit { id: number; at: string; actor_id: string | null; action: string; table_name: string; old_data: Data; new_data: Data }
export interface PriceChange { id: number; at: string; who: string; what: string; from: string; to: string }

/** Admin only (the audit log is admin-only by RLS). Newest first, last 200 changes. */
export const usePriceHistory = (enabled: boolean) => useQuery({
  queryKey: ['price_history'],
  enabled,
  queryFn: async () => {
    const db = getSupabase()
    const [a, people] = await Promise.all([
      db.from('audit_log').select('id,at,actor_id,action,table_name,old_data,new_data').in('table_name', [...PRICE_TABLES]).order('id', { ascending: false }).limit(200),
      db.from('profiles').select('id,display_name'),
    ])
    if (a.error) throw new Error('Could not load the price history.')
    const names = new Map((people.data ?? []).map((p) => [p.id as string, p.display_name as string]))
    return (a.data as PriceAudit[]).map((e) => ({ ...e, who: e.actor_id ? names.get(e.actor_id) ?? 'Unknown user' : 'System' }))
  },
})

const nm = (rows: Row[] | undefined, id: unknown) => { const r = rows?.find((x) => x.id === id); return String(r?.name ?? r?.label ?? 'removed item') }

/** Turns one audit entry into a readable line; returns null when the price itself did not change (e.g. a packing item rename). */
export function describePriceChange(e: PriceAudit & { who: string }, t: Record<string, Row[]>, digits: number): PriceChange | null {
  const d = (e.new_data ?? e.old_data) ?? {}
  const money = (v: unknown) => (v === null || v === undefined ? 'No price' : minorToInput(Number(v), digits))
  let what: string, from: unknown, to: unknown
  if (e.table_name === 'packing_items') {
    from = e.old_data?.unit_price_minor ?? null; to = e.new_data?.unit_price_minor ?? null
    if (from === to) return null
    what = `Packing: ${String(d.name ?? nm(t.packing_items, d.id))}`
  } else {
    from = e.old_data && !e.old_data.archived_at ? e.old_data.price_minor : null
    to = e.new_data && !e.new_data.archived_at ? e.new_data.price_minor : null
    if (from === to) return null
    if (e.table_name === 'tshirt_prices') {
      const v = t.product_variants?.find((x) => x.id === d.variant_id)
      what = `${v ? variantLabel(v, t) : 'T-shirt'} · ${nm(t.colors, d.color_id)} · ${nm(t.gsm_options, d.gsm_id)} · ${nm(t.fabrics, d.fabric_id)} · ${nm(t.sizes, d.size_id)}`
    } else what = `Print: ${nm(t.print_types, d.print_type_id)} · ${nm(t.print_sizes, d.print_size_id)}`
  }
  return { id: e.id, at: e.at, who: e.who, what, from: money(from), to: money(to) }
}
