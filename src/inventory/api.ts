import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { getSupabase } from '../lib/supabase'
import { AVAILABILITY_KEY } from '../products/api'
import { explainRefError, REF_KEY, RefError, type Row } from '../reference/api'

export const STOCK_KEY = ['stock'] as const
/** usage = stock taken by dispatched product orders (a consumed reservation), newest first */
export interface StockData { levels: Row[]; alerts: Map<string, number>; movements: Row[]; usage: Row[]
  /** print transfers (kept per design), read-only here; they come from the availability view */
  transfers: Row[] }

const NUM_LEVEL = ['received', 'adjusted', 'used', 'on_hand']

export const useStock = () => useQuery({
  queryKey: STOCK_KEY,
  queryFn: async (): Promise<StockData> => {
    const db = getSupabase()
    const [l, a, m, av, u, tm, fm] = await Promise.all([
      db.from('stock_levels').select('*'),
      db.from('stock_alerts').select('stock_key,min_qty'),
      db.from('stock_movements').select('*').order('created_at', { ascending: false }).limit(200),
      db.from('stock_availability').select('stock_key,kind,on_hand,reserved'),
      db.from('stock_reservations').select('id,kind,stock_key,quantity,resolved_at,orders(display_id)').eq('status', 'consumed').order('resolved_at', { ascending: false }).limit(200),
      db.from('transfer_movements').select('id,design_id,print_size_id,movement_type,moved_on,quantity,supplier_id,unit_cost_minor,reason,note,created_at').order('created_at', { ascending: false }).limit(200),
      db.from('finished_movements').select('id,movement_type,moved_on,quantity,stock_key,reason,created_at').order('created_at', { ascending: false }).limit(200),
    ])
    if (l.error || a.error || m.error || av.error || u.error || tm.error || fm.error) throw new Error('Could not load stock. Check your connection and try again.')
    // stock_levels only counts the older custom-garment lines. Product orders are counted through reservations, which the
    // availability view already takes into account, so on hand, used and reserved come from there when it has the line.
    const avail = new Map(((av.data ?? []) as unknown as Row[]).map((r) => [String(r.stock_key), r]))
    const levels = ((l.data ?? []) as Row[]).map((r) => {
      const o: Row = { ...r }; for (const k of NUM_LEVEL) o[k] = Number(o[k])
      const x = avail.get(String(r.stock_key))
      o.reserved = x ? Number(x.reserved) : 0
      if (x) { o.on_hand = Number(x.on_hand); o.used = Number(o.received) + Number(o.adjusted) - Number(o.on_hand) }
      return o
    })
    // garments and packing, prints (per artwork + size) and ready-made pieces are kept in three tables; the history shows them together
    const cost = (r: Row) => (r.unit_cost_minor === null || r.unit_cost_minor === undefined ? null : Number(r.unit_cost_minor))
    const movements: Row[] = [
      ...((m.data ?? []) as Row[]).map((r) => ({ ...r, quantity: Number(r.quantity), unit_cost_minor: cost(r) })),
      ...((tm.data ?? []) as Row[]).map((r) => ({ ...r, id: `t${String(r.id)}`, kind: 'transfer', stock_key: `transfer:${String(r.design_id)}:${String(r.print_size_id)}`, quantity: Number(r.quantity), unit_cost_minor: cost(r) })),
      ...((fm.data ?? []) as Row[]).map((r) => ({ ...r, id: `f${String(r.id)}`, kind: 'finished', quantity: Number(r.quantity), unit_cost_minor: null })),
    ].sort((x, y) => String((y as Row & { created_at?: string }).created_at).localeCompare(String((x as Row & { created_at?: string }).created_at))).slice(0, 200)
    const usage = ((u.data ?? []) as Row[]).map((r) => ({ ...r, quantity: Number(r.quantity) }))
    const transfers = ((av.data ?? []) as unknown as Row[]).filter((r) => r.kind === 'transfer').map((r) => ({ ...r, on_hand: Number(r.on_hand), reserved: Number(r.reserved) }))
    return { levels, alerts: new Map(((a.data ?? []) as { stock_key: string; min_qty: number }[]).map((x) => [x.stock_key, Number(x.min_qty)])), movements, usage, transfers }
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

/** Records one or more delivery lines in one insert, so the lines of one table are saved all together or not at all. */
export function useReceiveStock() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ table, rows }: { table: 'stock_movements' | 'transfer_movements'; rows: Record<string, unknown>[] }) => {
      // defaultToNull: false, because garment and packing rows fill different columns
      const { error } = await getSupabase().from(table).insert(rows.length === 1 ? rows[0]! : rows, { defaultToNull: false })
      if (error) throw new RefError(explainRefError(error))
    },
    // every stock view: levels, availability, transfers and the reference data that depends on them
    onSuccess: () => { for (const queryKey of [STOCK_KEY, REF_KEY, AVAILABILITY_KEY, ['transfers']]) void qc.invalidateQueries({ queryKey }) },
  })
}
