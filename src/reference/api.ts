import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { getSupabase } from '../lib/supabase'

export type Row = { id: string; archived_at?: string | null; [k: string]: unknown }
export interface Settings { currency_code: string; currency_minor_digits: number; margin_percent: number }
export interface RefData { tables: Record<string, Row[]>; settings: Settings }

export const REF_TABLES = [
  'categories', 'products', 'product_variants', 'colors', 'gsm_options', 'materials', 'fabrics', 'fabric_compositions', 'importers', 'suppliers',
  'sizes', 'measurement_types', 'measurements', 'print_types', 'print_sizes', 'print_locations',
  'courier_partners', 'courier_lanes', 'courier_categories', 'courier_rates', 'packing_items', 'tshirt_prices', 'print_prices',
] as const

export const REF_KEY = ['reference'] as const

const NUMERIC = ['first_kg_minor', 'additional_kg_minor', 'unit_price_minor', 'price_minor', 'value_in', 'percent']

export async function loadReference(): Promise<RefData> {
  const db = getSupabase()
  const [settings, ...rest] = await Promise.all([
    db.from('app_settings').select('currency_code,currency_minor_digits,margin_percent').single(),
    ...REF_TABLES.map((t) => db.from(t).select('*').order('created_at')),
  ])
  if (settings.error || rest.some((r) => r.error)) throw new Error('Could not load the reference data. Check your connection and try again.')
  const tables: Record<string, Row[]> = {}
  REF_TABLES.forEach((t, i) => {
    // PostgREST returns bigint/numeric columns as numbers or strings depending on size; normalise to numbers.
    tables[t] = ((rest[i]!.data ?? []) as Row[]).map((r) => {
      const o: Row = { ...r }
      for (const k of NUMERIC) if (k in o && o[k] !== null && o[k] !== undefined) o[k] = Number(o[k])
      return o
    })
  })
  const s = settings.data as { currency_code: string; currency_minor_digits: number; margin_percent: number | string }
  return { tables, settings: { currency_code: s.currency_code, currency_minor_digits: s.currency_minor_digits, margin_percent: Number(s.margin_percent) } }
}
export const useReference = () => useQuery({ queryKey: REF_KEY, queryFn: loadReference })

/** Staff-readable text for a database error. Triggers/RPCs mark their own messages with hint 'user'. */
export function explainRefError(e: { code?: string; message?: string; hint?: string | null }): string {
  if (e.hint === 'user' && e.message) return e.message
  if (e.code === '23505') return 'That already exists (names are not case-sensitive). Deactivated entries also count: reactivate it instead.'
  if (e.code === '42501') return 'Only an admin can change this.'
  if (e.code === '23503') return 'That choice does not exist or does not belong together.'
  if (e.code === '23514' || e.code === '22P02') return 'That value is not allowed.'
  return 'Could not save. Check your connection and try again. Nothing you typed has been lost.'
}
export class RefError extends Error {}
const fail = (e: { code?: string; message?: string; hint?: string | null }): never => { throw new RefError(explainRefError(e)) }

export type RefOp =
  | { op: 'insert'; table: string; values: Record<string, unknown> }
  | { op: 'update'; table: string; id: string; values: Record<string, unknown> }
  | { op: 'upsert'; table: string; values: Record<string, unknown>[]; onConflict: string }
  | { op: 'composition'; fabricId: string; lines: { material_id: string; percent: number }[] }
  | { op: 'batch'; ops: RefOp[] }

/** One write, then refresh. RLS-filtered updates affect 0 rows without an error, so that is treated as forbidden. */
export function useRefMutation() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async function run(o: RefOp): Promise<void> {
      const db = getSupabase()
      if (o.op === 'batch') {
        let done = 0
        for (const x of o.ops) {
          try { await run(x) } catch (e) { throw new RefError(`Saved ${done} of ${o.ops.length} changes, then stopped: ${(e as Error).message}`) }
          done++
        }
        return
      }
      if (o.op === 'insert') {
        const { error } = await db.from(o.table).insert(o.values)
        if (error) fail(error)
      } else if (o.op === 'update') {
        const { data, error } = await db.from(o.table).update(o.values).eq('id', o.id).select('id')
        if (error) fail(error)
        if (!data?.length) fail({ code: '42501' })
      } else if (o.op === 'upsert') {
        const { error } = await db.from(o.table).upsert(o.values, { onConflict: o.onConflict })
        if (error) fail(error)
      } else if (o.op === 'composition') {
        const { error } = await db.rpc('save_fabric_composition', { p_fabric: o.fabricId, p_lines: o.lines })
        if (error) fail(error)
      }
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: REF_KEY }),
  })
}
