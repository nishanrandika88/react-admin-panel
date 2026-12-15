import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { getSupabase } from '../lib/supabase'
import { explainRefError, REF_KEY, RefError, type Row } from '../reference/api'

export const STOCK_KEY = ['stock'] as const
export interface StockData { levels: Row[]; alerts: Map<string, number>; movements: Row[] }

const NUM_LEVEL = ['received', 'adjusted', 'used', 'on_hand']

export const useStock = () => useQuery({
  queryKey: STOCK_KEY,
  queryFn: async (): Promise<StockData> => {
    const db = getSupabase()
    const [l, a, m] = await Promise.all([
      db.from('stock_levels').select('*'),
      db.from('stock_alerts').select('stock_key,min_qty'),
      db.from('stock_movements').select('*').order('created_at', { ascending: false }).limit(200),
    ])
    if (l.error || a.error || m.error) throw new Error('Could not load stock. Check your connection and try again.')
    const levels = ((l.data ?? []) as Row[]).map((r) => { const o: Row = { ...r }; for (const k of NUM_LEVEL) o[k] = Number(o[k]); return o })
    const movements = ((m.data ?? []) as Row[]).map((r) => ({ ...r, quantity: Number(r.quantity), unit_cost_minor: r.unit_cost_minor === null || r.unit_cost_minor === undefined ? null : Number(r.unit_cost_minor) }))
    return { levels, alerts: new Map(((a.data ?? []) as { stock_key: string; min_qty: number }[]).map((x) => [x.stock_key, Number(x.min_qty)])), movements }
  },
})

export type StockOp =
  | { op: 'move'; values: Record<string, unknown> }
  | { op: 'alert'; stockKey: string; minQty: number }

export function useStockMutation() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (o: StockOp) => {
      const db = getSupabase()
      const { error } = o.op === 'move'
        ? await db.from('stock_movements').insert(o.values)
        : await db.from('stock_alerts').upsert({ stock_key: o.stockKey, min_qty: o.minQty }, { onConflict: 'stock_key' })
      if (error) throw new RefError(explainRefError(error))
    },
    onSuccess: () => { void qc.invalidateQueries({ queryKey: STOCK_KEY }); void qc.invalidateQueries({ queryKey: REF_KEY }) },
  })
}
