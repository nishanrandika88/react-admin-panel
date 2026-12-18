import { LOGO_TYPES, sniffImageType, type LogoMime } from '../settings/logo'

export const IMAGE_MAX_BYTES = 5 * 1024 * 1024
export const IMAGE_MAX_PER_ITEM = 12
export const IMAGE_HELP = 'PNG, JPEG or WebP, up to 5 MB. SVG and other files are not accepted.'

export const IMAGE_KINDS = ['front', 'back', 'print_closeup', 'size_chart', 'lifestyle', 'other'] as const
export type ImageKind = (typeof IMAGE_KINDS)[number]
export const IMAGE_KIND_LABEL: Record<ImageKind, string> = {
  front: 'Front', back: 'Back', print_closeup: 'Print close-up', size_chart: 'Size chart', lifestyle: 'Lifestyle', other: 'Other',
}

export type OwnerKind = 'design' | 'product' | 'variant'
export const OWNER_COLUMN: Record<OwnerKind, 'design_id' | 'sellable_product_id' | 'sellable_variant_id'> = {
  design: 'design_id', product: 'sellable_product_id', variant: 'sellable_variant_id',
}

/** A fresh, safe storage name: never derived from the uploaded file's name. Matches the database and bucket rules. */
export const newImagePath = (kind: OwnerKind, ownerId: string, ext: string, id: string = crypto.randomUUID()): string => `${kind}/${ownerId}/${id}.${ext}`

export type ImageCheck = { ok: true; mime: LogoMime; ext: string } | { ok: false; message: string }

function head(file: Blob): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(new Uint8Array(r.result as ArrayBuffer))
    r.onerror = () => reject(r.error)
    r.readAsArrayBuffer(file.slice(0, 16))
  })
}

/** Size, declared type and the file's real first bytes must agree. The bucket and database check the same limits again. */
export async function validateProductImage(file: File): Promise<ImageCheck> {
  if (file.size === 0) return { ok: false, message: `${file.name} is empty.` }
  if (file.size > IMAGE_MAX_BYTES) return { ok: false, message: `${file.name} is ${(file.size / 1048576).toFixed(1)} MB. The limit is 5 MB.` }
  if (!(file.type in LOGO_TYPES)) return { ok: false, message: `${file.name}: that file type is not accepted. ${IMAGE_HELP}` }
  let bytes: Uint8Array
  try { bytes = await head(file) } catch { return { ok: false, message: `Could not read ${file.name}. Try another file.` } }
  const real = sniffImageType(bytes)
  if (!real || real !== file.type) return { ok: false, message: `${file.name}: the content does not match its type. Export it again as a PNG, JPEG or WebP image.` }
  return { ok: true, mime: real, ext: LOGO_TYPES[real] }
}

export interface ProductImage {
  id: string; design_id: string | null; sellable_product_id: string | null; sellable_variant_id: string | null
  storage_path: string; mime_type: string; size_bytes: number; kind: ImageKind; alt_text: string | null; sort_order: number; is_cover: boolean
}

/** Live images of one owner in display order (cover first only if it is also first in the order). */
export function imagesFor(all: ProductImage[], kind: OwnerKind, ownerId: string): ProductImage[] {
  const col = OWNER_COLUMN[kind]
  return all.filter((i) => i[col] === ownerId).sort((a, b) => a.sort_order - b.sort_order)
}

/** New order of ids after moving one image up (-1) or down (+1); unchanged at the ends. */
export function moveId(ids: string[], id: string, by: -1 | 1): string[] {
  const from = ids.indexOf(id), to = from + by
  if (from < 0 || to < 0 || to >= ids.length) return ids
  const out = [...ids]
  ;[out[from], out[to]] = [out[to]!, out[from]!]
  return out
}
