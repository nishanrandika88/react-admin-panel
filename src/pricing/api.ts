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
  if (e.code === '23505') return 'A product with this design already exists for some of these options.'
  if (e.code === '23514') return 'One of the values is not allowed. Check the form and try again.'
  return 'Could not save. Check your connection and try again. What you typed is still on screen.'
}
const fail = (e: { code?: string; message?: string; hint?: string | null }): never => { throw new ProductError(explain(e)) }

export const useProducts = () => useQuery({
  queryKey: PRODUCTS_KEY,
  queryFn: async (): Promise<CatalogProduct[]> => {
    const { data, error } = await getSupabase().from('catalog_products').select('*').order('name')
    if (error) throw new Error('Could not load products. Check your connection and try again.')
    return (data as CatalogProduct[]).map((p) => ({ ...p, price_minor: Number(p.price_minor), price_rows: (p.price_rows ?? []).map((r) => ({ ...r, price_minor: Number(r.price_minor) })), color_images: p.color_images ?? {}, margin_value: p.margin_value === null ? null : Number(p.margin_value) }))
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

/** Insert or update one product, then optionally upload its pictures (the main one and one per colour). RLS-filtered updates affect 0 rows, which means "not allowed". */
export function useSaveProduct() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (a: { id?: string; values: Record<string, unknown>; image?: File | null; colorImages?: Record<string, File>; removeImages?: string[]; onProgress?: (fraction: number) => void }) => {
      const db = getSupabase()
      const res = a.id ? await db.from('catalog_products').update(a.values).eq('id', a.id).select('id,image_path,color_images')
        : await db.from('catalog_products').insert(a.values).select('id,image_path,color_images')
      if (res.error) fail(res.error)
      const row = res.data?.[0] as { id: string; image_path: string | null; color_images: Record<string, string> | null } | undefined
      if (!row) return fail({ code: '42501' })
      // the pictures were already optimised when they were chosen
      const todo: [string | null, File][] = [...(a.image ? [[null, a.image] as [null, File]] : []), ...Object.entries(a.colorImages ?? {})]
      let colors = row.color_images ?? {}
      // removed pictures first ('main' or a colour id), unless a new one was chosen for the same place
      const gone = (a.removeImages ?? []).filter((k) => (k === 'main' ? !a.image && row.image_path : !a.colorImages?.[k] && colors[k]))
      if (gone.length) {
        const paths = gone.map((k) => (k === 'main' ? row.image_path! : colors[k]!))
        colors = Object.fromEntries(Object.entries(colors).filter(([k]) => !gone.includes(k)))
        const up = await db.from('catalog_products').update({ color_images: colors, ...(gone.includes('main') ? { image_path: null } : {}) }).eq('id', row.id)
        if (up.error) fail(up.error)
        await db.storage.from(IMAGE_BUCKET).remove(paths).catch(() => undefined)
      }
      for (const [n, [color, file]] of todo.entries()) {
        const check = await validateProductImage(file)
        if (!check.ok) throw new ProductError(`The product was saved, but not all its pictures. ${check.message}`)
        const path = `catalog/${row.id}/${crypto.randomUUID()}.${check.ext}`
        await uploadWithProgress(path, file, check.mime, (f) => a.onProgress?.((n + f) / todo.length))
        const next = color === null ? { image_path: path } : { color_images: { ...colors, [color]: path } }
        const up = await db.from('catalog_products').update(next).eq('id', row.id)
        if (up.error) { await db.storage.from(IMAGE_BUCKET).remove([path]).catch(() => undefined); fail(up.error) }
        const old = color === null ? row.image_path : colors[color]
        if (color !== null) colors = { ...colors, [color]: path }
        if (old) await db.storage.from(IMAGE_BUCKET).remove([old]).catch(() => undefined)
      }
      return row.id
    },
    onSettled: () => qc.invalidateQueries({ queryKey: PRODUCTS_KEY }),
  })
}
