import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { getSupabase } from '../lib/supabase'
import { IMAGE_BUCKET, uploadWithProgress } from './upload'
import type { Recipe, RecipeLine } from './resolve'
import { newImagePath, OWNER_COLUMN, validateProductImage, type ImageKind, type OwnerKind, type ProductImage } from './images'

/** Not ['catalog']: the older catalog (colours, styles, size charts) caches different data under that key, and sharing it blanked the order page right after an order was saved. */
export const CATALOG_KEY = ['product-catalog'] as const

export const AUDIENCES = ['unisex', 'men', 'women', 'kids'] as const
export type Audience = (typeof AUDIENCES)[number]
export const AUDIENCE_LABEL: Record<Audience, string> = { unisex: 'Unisex', men: 'Men', women: 'Women', kids: 'Kids' }

export interface Design { id: string; code: string; name: string; description: string | null; print_type_id: string | null; archived_at: string | null }
export interface SellableProduct { id: string; design_id: string; variant_id: string; audience: Audience; name: string; description: string | null; archived_at: string | null }
export interface SellableVariant { id: string; sku: string; sellable_product_id: string; variant_id: string; color_id: string; size_id: string; archived_at: string | null }
export interface Catalog { designs: Design[]; products: SellableProduct[]; variants: SellableVariant[]; images: ProductImage[] }

export class CatalogError extends Error {}
export function explainCatalogError(e: { code?: string; message?: string; hint?: string | null }): string {
  if (e.hint === 'user' && e.message) return e.message
  if (e.code === '23505') return 'That already exists. Deactivated entries count too: reactivate it instead.'
  if (e.code === '42501') return 'Only an administrator can change products.'
  if (e.code === '23503') return 'That choice does not exist or does not belong together.'
  if (e.code === '23514') return 'One of the values is not allowed. Check the form and try again.'
  return 'Could not save. Check your connection and try again. What you typed is still on screen.'
}
const fail = (e: { code?: string; message?: string; hint?: string | null }): never => { throw new CatalogError(explainCatalogError(e)) }

export const useCatalog = () => useQuery({
  queryKey: CATALOG_KEY,
  queryFn: async (): Promise<Catalog> => {
    const db = getSupabase()
    const [d, p, v, i] = await Promise.all([
      db.from('designs').select('id,code,name,description,print_type_id,archived_at').order('created_at'),
      db.from('sellable_products').select('id,design_id,variant_id,audience,name,description,archived_at').order('created_at'),
      db.from('sellable_variants').select('id,sku,sellable_product_id,variant_id,color_id,size_id,archived_at').order('created_at'),
      db.from('product_images').select('id,design_id,sellable_product_id,sellable_variant_id,storage_path,mime_type,size_bytes,kind,alt_text,sort_order,is_cover').is('archived_at', null).order('sort_order'),
    ])
    if (d.error || p.error || v.error || i.error) throw new Error('Could not load products. Check your connection and try again.')
    return { designs: d.data as Design[], products: p.data as SellableProduct[], variants: v.data as SellableVariant[], images: i.data as ProductImage[] }
  },
})

/** One write, then refresh. RLS-filtered updates affect 0 rows without an error, so that counts as "not allowed". */
export function useCatalogWrite() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (op:
      | { op: 'insert'; table: 'designs' | 'sellable_products' | 'sellable_variants'; values: Record<string, unknown> | Record<string, unknown>[] }
      | { op: 'update'; table: 'designs' | 'sellable_products' | 'sellable_variants' | 'product_images'; id: string; values: Record<string, unknown> }) => {
      const t = getSupabase().from(op.table)
      if (op.op === 'insert') {
        const { error } = await t.insert(op.values as never)
        if (error) fail(error)
        return
      }
      const { data, error } = await t.update(op.values).eq('id', op.id).select('id')
      if (error) fail(error)
      if (!data?.length) fail({ code: '42501' })
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: CATALOG_KEY }),
  })
}

// ---------------------------------------------------------------- images
/** Short-lived links for private files. Cached for 50 minutes of the 60 they are valid. */
export const useSignedUrls = (paths: string[]) => {
  const key = [...paths].sort().join('|')
  return useQuery({
    queryKey: ['signed-urls', key],
    enabled: paths.length > 0,
    staleTime: 50 * 60_000,
    queryFn: async (): Promise<Record<string, string>> => {
      const { data, error } = await getSupabase().storage.from(IMAGE_BUCKET).createSignedUrls(paths, 3600)
      if (error || !data) throw new Error('Could not load the pictures.')
      return Object.fromEntries(data.filter((d) => d.signedUrl && d.path).map((d) => [d.path as string, d.signedUrl as string]))
    },
  })
}

export interface UploadInput { owner: OwnerKind; ownerId: string; file: File; kind: ImageKind; alt: string; onProgress: (f: number) => void }

/** Check, upload the file under a fresh name, then record it. If recording fails the file is removed again. */
export function useUploadImage() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (u: UploadInput) => {
      const check = await validateProductImage(u.file)
      if (!check.ok) throw new CatalogError(check.message)
      const path = newImagePath(u.owner, u.ownerId, check.ext)
      await uploadWithProgress(path, u.file, check.mime, u.onProgress)
      const { error } = await getSupabase().from('product_images').insert({
        [OWNER_COLUMN[u.owner]]: u.ownerId, storage_path: path, mime_type: check.mime, size_bytes: u.file.size, kind: u.kind, alt_text: u.alt.trim() || null,
      })
      if (error) {
        await getSupabase().storage.from(IMAGE_BUCKET).remove([path]).catch(() => undefined)
        fail(error)
      }
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: CATALOG_KEY }),
  })
}

/**
 * "Remove" archives the record (so history stays) and then deletes the file. Each upload has its own file, so
 * removing it can never break another product. If the file cannot be deleted it is only an unused file; the record is already gone from view.
 */
export function useRemoveImage() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (img: ProductImage) => {
      const { data, error } = await getSupabase().from('product_images').update({ archived_at: new Date().toISOString() }).eq('id', img.id).select('id')
      if (error) fail(error)
      if (!data?.length) fail({ code: '42501' })
      await getSupabase().storage.from(IMAGE_BUCKET).remove([img.storage_path]).catch(() => undefined)
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: CATALOG_KEY }),
  })
}

export function useImageRpc() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (c: { fn: 'set_cover_image'; image: string } | { fn: 'reorder_images'; ids: string[] }) => {
      const { error } = c.fn === 'set_cover_image' ? await getSupabase().rpc('set_cover_image', { p_image: c.image }) : await getSupabase().rpc('reorder_images', { p_ids: c.ids })
      if (error) fail(error)
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: CATALOG_KEY }),
  })
}

// ---------------------------------------------------------------- recipes
export const RECIPES_KEY = ['recipes'] as const
export interface Recipes { recipes: Recipe[]; lines: RecipeLine[] }

export const useRecipes = () => useQuery({
  queryKey: RECIPES_KEY,
  queryFn: async (): Promise<Recipes> => {
    const db = getSupabase()
    const [r, l] = await Promise.all([
      db.from('recipes').select('id,sellable_product_id,version,status,note,activated_at').order('version'),
      db.from('recipe_lines').select('id,recipe_id,input_kind,gsm_id,fabric_id,print_size_id,packing_item_id,quantity,basis,sort_order').order('sort_order'),
    ])
    if (r.error || l.error) throw new Error('Could not load recipes. Check your connection and try again.')
    return { recipes: r.data as Recipe[], lines: l.data as RecipeLine[] }
  },
})

export type RecipeOp =
  | { op: 'draft'; productId: string }
  | { op: 'lines'; recipeId: string; lines: Record<string, unknown>[] }
  | { op: 'publish'; recipeId: string }

export function useRecipeWrite() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (o: RecipeOp) => {
      const db = getSupabase()
      const { error } = o.op === 'draft' ? await db.from('recipes').insert({ sellable_product_id: o.productId })
        : o.op === 'lines' ? await db.rpc('save_recipe_lines', { p_recipe: o.recipeId, p_lines: o.lines })
        : await db.rpc('activate_recipe', { p_recipe: o.recipeId })
      if (error) fail(error)
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: RECIPES_KEY }),
  })
}

// ---------------------------------------------------------------- availability
export const AVAILABILITY_KEY = ['availability'] as const
export interface Availability { stock_key: string; kind: string; on_hand: number; reserved: number; available: number; inbound: number; on_hold: number }

export const useAvailability = () => useQuery({
  queryKey: AVAILABILITY_KEY,
  queryFn: async (): Promise<Availability[]> => {
    const { data, error } = await getSupabase().from('stock_availability').select('*')
    if (error) throw new Error('Could not load availability. Check your connection and try again.')
    return ((data ?? []) as Record<string, unknown>[]).map((r) => ({
      stock_key: String(r.stock_key), kind: String(r.kind), on_hand: Number(r.on_hand), reserved: Number(r.reserved), available: Number(r.available), inbound: Number(r.inbound), on_hold: Number(r.on_hold),
    }))
  },
})

export function useTransferMovement() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (values: Record<string, unknown>) => {
      const { error } = await getSupabase().from('transfer_movements').insert(values)
      if (error) fail(error)
    },
    onSuccess: () => { void qc.invalidateQueries({ queryKey: AVAILABILITY_KEY }); void qc.invalidateQueries({ queryKey: ['transfers'] }) },
  })
}
