import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useAuth } from '../auth/AuthContext'
import { getSupabase } from '../lib/supabase'
import type { Catalog } from './types'

export const CATALOG_KEY = ['catalog'] as const

export async function loadCatalog(): Promise<Catalog> {
  const db = getSupabase()
  const [types, styles, colors, styleColors, charts, sizes, points, measurements, links] = await Promise.all([
    db.from('product_types').select('id,name,archived_at').order('name'),
    db.from('product_styles').select('id,type_id,name,description,sort_order,archived_at').order('sort_order').order('name'),
    db.from('colors').select('id,name,hex,archived_at').order('sort_order').order('name'),
    db.from('style_colors').select('id,style_id,color_id,is_available'),
    db.from('size_charts').select('id,type_id,name,audience,unit,notes,archived_at').order('name'),
    db.from('size_chart_sizes').select('id,chart_id,size_label,size_rank,is_available').order('size_rank'),
    db.from('size_chart_points').select('id,chart_id,name,point_rank,archived_at').order('point_rank'),
    db.from('size_chart_measurements').select('id,chart_id,size_id,point_id,value,is_placeholder'),
    db.from('style_size_charts').select('id,style_id,type_id,audience,chart_id'),
  ])
  const failed = [types, styles, colors, styleColors, charts, sizes, points, measurements, links].some((r) => r.error)
  if (failed) throw new Error('Could not load the catalog. Check your connection and try again.')
  return {
    types: types.data, styles: styles.data, colors: colors.data, styleColors: styleColors.data, charts: charts.data,
    sizes: sizes.data, points: points.data,
    // numeric(6,1) may arrive as a string depending on transport; normalise
    measurements: (measurements.data ?? []).map((m) => ({ ...m, value: m.value === null ? null : Number(m.value) })),
    links: links.data,
  } as Catalog
}

export const useCatalog = () => useQuery({ queryKey: CATALOG_KEY, queryFn: loadCatalog })

export function useIsAdmin(): boolean {
  const { state } = useAuth()
  return state.status === 'signedIn' && state.profile.role === 'admin'
}

/** Turns a Supabase/Postgres error into text a staff member can act on. */
export function explainDbError(e: { code?: string; message?: string }): string {
  if (e.code === '23505') return 'That name (or combination) already exists.'
  if (e.code === '42501') return 'You do not have permission to change the catalog.'
  if (e.code === '23514' || e.code === '23503') return 'That value is not allowed.'
  return 'Could not save. Try again.'
}

class DbError extends Error {}
const fail = (e: { code?: string; message?: string }) => { throw new DbError(explainDbError(e)) }

type Row = Record<string, unknown>
export type CatalogOp =
  | { op: 'insert'; table: string; values: Row }
  | { op: 'update'; table: string; id: string; values: Row }
  | { op: 'upsert'; table: string; values: Row | Row[]; onConflict: string }

/** Runs one write, then refreshes the catalog. RLS-filtered updates affect 0 rows without an error, so that is treated as forbidden. */
export function useCatalogMutation() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (o: CatalogOp) => {
      const t = getSupabase().from(o.table)
      if (o.op === 'insert') {
        const { error } = await t.insert(o.values)
        if (error) fail(error)
      } else if (o.op === 'update') {
        const { data, error } = await t.update(o.values).eq('id', o.id).select('id')
        if (error) fail(error)
        if (!data?.length) fail({ code: '42501' })
      } else {
        const { error } = await t.upsert(o.values, { onConflict: o.onConflict })
        if (error) fail(error)
      }
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: CATALOG_KEY }),
  })
}
