import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { getSupabase } from '../lib/supabase'
import { compressImage } from './compress'
import { IMAGE_BUCKET, uploadWithProgress } from './upload'
import { newImagePath, OWNER_COLUMN, validateProductImage, type ImageKind, type OwnerKind, type ProductImage } from './images'

/** Not ['catalog']: the older catalog (colours, styles, size charts) caches different data under that key, and sharing it blanked the order page right after an order was saved. */
export const CATALOG_KEY = ['product-catalog'] as const

export const AUDIENCES = ['unisex', 'men', 'women', 'kids'] as const
export type Audience = (typeof AUDIENCES)[number]
export const AUDIENCE_LABEL: Record<Audience, string> = { unisex: 'Unisex', men: 'Men', women: 'Women', kids: 'Kids' }

export type ArtworkSource = 'in_house' | 'custom'
export const ARTWORK_SOURCE_LABEL: Record<ArtworkSource, string> = { in_house: 'In-house', custom: 'Custom' }
export interface Design { id: string; code: string; name: string; description: string | null; print_type_id: string | null; source: ArtworkSource; customer_id: string | null; archived_at: string | null }
export interface Catalog { designs: Design[]; images: ProductImage[] }

export class CatalogError extends Error {}
export function explainCatalogError(e: { code?: string; message?: string; hint?: string | null }): string {
  if (e.hint === 'user' && e.message) return e.message
  if (e.code === '23505') return 'That already exists. Deactivated entries count too: reactivate it instead.'
  if (e.code === '42703' || e.code === 'PGRST204') return 'The database has not had the artwork-type update yet. Ask whoever manages the database to apply the latest migration.'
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
    const withSource = () => db.from('designs').select('id,code,name,description,print_type_id,source,customer_id,archived_at').order('created_at')
    const [d0, i] = await Promise.all([
      withSource(),
      db.from('product_images').select('id,design_id,storage_path,mime_type,size_bytes,kind,alt_text,sort_order,is_cover').is('archived_at', null).order('sort_order'),
    ])
    // Until the artwork-type database update is applied, load the artworks without it (all treated as in-house) instead of failing.
    const d = d0.error
      ? await db.from('designs').select('id,code,name,description,print_type_id,archived_at').order('created_at').then((r) => ({ ...r, data: (r.data as Omit<Design, 'source' | 'customer_id'>[] | null)?.map((x) => ({ ...x, source: 'in_house' as const, customer_id: null })) ?? null }))
      : d0
    if (d.error || i.error) throw new Error('Could not load artworks. Check your connection and try again.')
    return { designs: d.data as Design[], images: i.data as ProductImage[] }
  },
})

/** One write, then refresh. RLS-filtered updates affect 0 rows without an error, so that counts as "not allowed". */
export function useCatalogWrite() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (op:
      | { op: 'insert'; table: 'designs'; values: Record<string, unknown> | Record<string, unknown>[] }
      | { op: 'update'; table: 'designs' | 'product_images'; id: string; values: Record<string, unknown> }) => {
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

/** Names of the customers that custom artworks belong to. */
export const useCustomerNames = (ids: string[]) => {
  const key = [...new Set(ids)].sort()
  return useQuery({
    queryKey: ['artwork-customers', key], enabled: key.length > 0, staleTime: 60_000,
    queryFn: async (): Promise<Record<string, string>> => {
      const { data, error } = await getSupabase().from('customers').select('id,name,display_id').in('id', key)
      if (error) return {}
      return Object.fromEntries(((data ?? []) as { id: string; name: string; display_id: string }[]).map((c) => [c.id, `${c.name} (${c.display_id})`]))
    },
  })
}

/** Adds one artwork and returns its id (so a picture can be attached straight away). */
export function useCreateArtwork() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (v: { name: string; print_type_id: string; source: ArtworkSource; customer_id: string | null; description?: string | null }): Promise<string> => {
      const { data, error } = await getSupabase().from('designs')
        .insert({ name: v.name.trim(), print_type_id: v.print_type_id, source: v.source, customer_id: v.source === 'custom' ? v.customer_id : null, description: v.description?.trim() || null })
        .select('id').single()
      if (error) fail(error)
      return (data as { id: string }).id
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
      const small = await compressImage(u.file)           // smaller upload, faster pages; falls back to the original
      const file = small.file
      const check = await validateProductImage(file)
      if (!check.ok) throw new CatalogError(check.message)
      const path = newImagePath(u.owner, u.ownerId, check.ext)
      await uploadWithProgress(path, file, check.mime, u.onProgress)
      const { error } = await getSupabase().from('product_images').insert({
        [OWNER_COLUMN[u.owner]]: u.ownerId, storage_path: path, mime_type: check.mime, size_bytes: file.size, kind: u.kind, alt_text: u.alt.trim() || null,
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
