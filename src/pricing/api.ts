import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { getSupabase } from '../lib/supabase'
import { validateProductImage } from '../products/images'
import { IMAGE_BUCKET, uploadWithProgress } from '../products/upload'
import { SETTINGS_KEY } from '../settings/api'
import type { Costs, Margin } from './pricing'
import type { CatalogProduct } from './types'

export const PRODUCTS_KEY = ['catalog-products'] as const

export class ProductError extends Error {}
function explain(e: { code?: string; message?: string; hint?: string | null }): string {
  if (e.hint === 'user' && e.message) return e.message
  if (e.code === '42501') return 'Only an administrator can change products.'
  if (e.code === '23505') return 'A product with this garment and these prints already exists.'
  if (e.code === '23514') return 'One of the values is not allowed. Check the form and try again.'
  return 'Could not save. Check your connection and try again. What you typed is still on screen.'
}
const fail = (e: { code?: string; message?: string; hint?: string | null }): never => { throw new ProductError(explain(e)) }

export const useProducts = () => useQuery({
  queryKey: PRODUCTS_KEY,
  queryFn: async (): Promise<CatalogProduct[]> => {
    const { data, error } = await getSupabase().from('catalog_products').select('*').order('name')
    if (error) throw new Error('Could not load products. Check your connection and try again.')
    return (data as CatalogProduct[]).map((p) => ({ ...p, price_minor: Number(p.price_minor), final_price_minor: p.final_price_minor == null ? null : Number(p.final_price_minor), margin_value: p.margin_value === null ? null : Number(p.margin_value) }))
  },
})

export const useCosts = () => useQuery({
  queryKey: ['component-costs'],
  queryFn: async (): Promise<Costs> => {
    const { data, error } = await getSupabase().rpc('component_costs')
    if (error) throw new Error('Could not load purchase costs. Check your connection and try again.')
    return new Map((data as { cost_key: string; unit_cost_minor: number | string }[]).map((r) => [r.cost_key, Number(r.unit_cost_minor)]))
  },
})

export const useGlobalMargin = () => useQuery({
  queryKey: [...SETTINGS_KEY, 'margin'],
  queryFn: async (): Promise<Margin> => {
    const { data, error } = await getSupabase().from('app_settings').select('margin_type,margin_percent,margin_amount_minor').single()
    if (error || !data) throw new Error('Could not load the margin setting.')
    const r = data as { margin_type: Margin['type']; margin_percent: number | string; margin_amount_minor: number | string }
    return { type: r.margin_type, value: Number(r.margin_type === 'amount' ? r.margin_amount_minor : r.margin_percent) }
  },
})

/** Insert or update one product, then optionally upload its picture. RLS-filtered updates affect 0 rows, which means "not allowed". */
export function useSaveProduct() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (a: { id?: string; values: Record<string, unknown>; image?: File | null; onProgress?: (fraction: number) => void }) => {
      const db = getSupabase()
      const res = a.id ? await db.from('catalog_products').update(a.values).eq('id', a.id).select('id,image_path')
        : await db.from('catalog_products').insert(a.values).select('id,image_path')
      if (res.error) fail(res.error)
      const row = res.data?.[0] as { id: string; image_path: string | null } | undefined
      if (!row) return fail({ code: '42501' })
      if (!a.image) return row.id
      const file = a.image                                  // already optimised when it was chosen
      const check = await validateProductImage(file)
      if (!check.ok) throw new ProductError(`The product was saved, but not its picture. ${check.message}`)
      const path = `catalog/${row.id}/${crypto.randomUUID()}.${check.ext}`
      await uploadWithProgress(path, file, check.mime, a.onProgress ?? (() => undefined))
      const up = await db.from('catalog_products').update({ image_path: path }).eq('id', row.id)
      if (up.error) { await db.storage.from(IMAGE_BUCKET).remove([path]).catch(() => undefined); fail(up.error) }
      if (row.image_path) await db.storage.from(IMAGE_BUCKET).remove([row.image_path]).catch(() => undefined)
      return row.id
    },
    onSettled: () => qc.invalidateQueries({ queryKey: PRODUCTS_KEY }),
  })
}
