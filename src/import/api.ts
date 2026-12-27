import { useQuery } from '@tanstack/react-query'
import { getSupabase } from '../lib/supabase'
import { compressImage } from '../products/compress'
import { newImagePath, validateProductImage } from '../products/images'
import { IMAGE_BUCKET, uploadWithProgress } from '../products/upload'
import type { Existing, List } from './names'
import { printSlots, type ImportOrder, type ImportRow } from './rows'

export interface OrderResult {
  ref: string
  result: 'saved' | 'skipped' | 'failed'
  order_no?: string
  total_minor?: number
  error?: string
  /** lower-case name -> id, for attaching pictures */
  artworks?: Record<string, string>
  /** by sheet row number: the catalogue product the row went into */
  products?: Record<string, { id: string; name: string; new: boolean }>
  colors?: Record<string, string>
}

export async function importOrders(orders: ImportOrder[], dryRun: boolean, newProducts: string[] = []): Promise<{ orders: OrderResult[]; new_products: string[] }> {
  const { data, error } = await getSupabase().rpc('import_orders', { p_orders: orders, p_dry_run: dryRun, p_new_products: newProducts })
  if (error) {
    throw new Error(error.hint === 'user' && error.message ? error.message
      : error.code === 'PGRST202' ? 'The database has not had the import update yet. Apply the latest migration.'
      : `The import could not run: ${error.message}`)
  }
  return data as { orders: OrderResult[]; new_products: string[] }
}

/** One order per request, so a large file cannot time out and a lost connection loses nothing already saved. */
export async function importOneByOne(orders: ImportOrder[], onResult: (index: number, result: OrderResult) => void): Promise<OrderResult[]> {
  const out: OrderResult[] = []
  let made: string[] = []
  for (const [n, order] of orders.entries()) {
    let result: OrderResult
    try {
      const r = await importOrders([order], false, made)
      made = r.new_products
      result = r.orders[0]!
    } catch (e) { result = { ref: order.ref, result: 'failed', error: (e as Error).message } }
    out.push(result)
    onResult(n, result)
  }
  return out
}

const TABLES: List[] = ['colors', 'sizes', 'gsm_options', 'fabrics', 'print_types', 'print_sizes', 'print_locations', 'packing_items', 'courier_partners', 'courier_lanes', 'courier_categories', 'designs', 'product_variants']

export const useExisting = () => useQuery({
  queryKey: ['import-existing'],
  queryFn: async (): Promise<Existing> => {
    const db = getSupabase()
    const all = await Promise.all(TABLES.map(async (t) => {
      const { data, error } = await db.from(t).select(t === 'product_variants' ? 'name,products(name)' : t === 'sizes' || t === 'gsm_options' ? 'label' : 'name')
      if (error) throw new Error('Could not load the reference data. Check your connection and try again.')
      const rows = data as unknown as { name?: string; label?: string; products?: { name: string } }[]
      return [t, rows.map((r) => `${r.products ? `${r.products.name} > ` : ''}${r.name ?? r.label ?? ''}`)] as const
    }))
    return Object.fromEntries(all) as Existing
  },
})

async function send(path: (ext: string) => string, source: File): Promise<{ path: string; mime: string; size: number }> {
  const { file } = await compressImage(source)
  const check = await validateProductImage(file)
  if (!check.ok) throw new Error(check.message)
  const to = path(check.ext)
  await uploadWithProgress(to, file, check.mime, () => undefined)
  return { path: to, mime: check.mime, size: file.size }
}

/** Attaches the pictures named on the saved rows where there is none yet. Returns what could not be attached. */
export async function attachPictures(rows: ImportRow[], saved: OrderResult[], files: File[]): Promise<string[]> {
  const db = getSupabase()
  const file = (name: string) => files.find((f) => f.name.toLowerCase() === name.trim().toLowerCase())
  const problems: string[] = []
  const done = new Set<string>()
  const byRef = new Map(saved.filter((s) => s.result === 'saved').map((s) => [s.ref, s]))
  const attempt = async (label: string, run: () => Promise<void>) => { try { await run() } catch (e) { problems.push(`${label}: ${(e as Error).message}`) } }
  for (const r of rows) {
    const s = byRef.get(r.cells['Order ref'])
    if (!s) continue
    for (const p of printSlots(r.cells)) {
      const id = s.artworks?.[p.artwork.toLowerCase()], picture = p.image && file(p.image)
      if (!id || !picture || done.has(id)) continue
      done.add(id)
      await attempt(p.image, async () => {
        const has = await db.from('product_images').select('id').eq('design_id', id).is('archived_at', null).limit(1)
        if (has.error || has.data.length) return
        const up = await send((ext) => newImagePath('design', id, ext), picture)
        const { error } = await db.from('product_images').insert({ design_id: id, storage_path: up.path, mime_type: up.mime, size_bytes: up.size, kind: 'front' })
        if (error) throw new Error('the picture was uploaded but could not be recorded.')
      })
    }
    const id = s.products?.[r.no]?.id, color = s.colors?.[r.cells.Colour.toLowerCase()]
    const picture = r.cells['Product picture'] && file(r.cells['Product picture'])
    if (!id || !color || !picture || done.has(`${id}:${color}`)) continue
    done.add(`${id}:${color}`)
    await attempt(r.cells['Product picture'], async () => {
      const { data, error } = await db.from('catalog_products').select('image_path,color_images').eq('id', id).single()
      if (error) throw new Error('the product could not be read.')
      const row = data as { image_path: string | null; color_images: Record<string, string> }
      if (row.color_images[color]) return
      const folder = (ext: string) => `catalog/${id}/${crypto.randomUUID()}.${ext}`
      const own = await send(folder, picture)
      // the first picture a product gets is also its main one (a separate file, so either can be removed)
      const main = row.image_path ? null : await send(folder, picture)
      const up = await db.from('catalog_products').update({ color_images: { ...row.color_images, [color]: own.path }, ...(main ? { image_path: main.path } : {}) }).eq('id', id)
      if (up.error) { await db.storage.from(IMAGE_BUCKET).remove([own.path, ...(main ? [main.path] : [])]).catch(() => undefined); throw new Error('could not be saved on the product.') }
    })
  }
  return problems
}
