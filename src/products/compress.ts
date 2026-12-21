/** Longest side kept, and the WebP quality used, when a picture is shrunk before upload. */
export const IMAGE_MAX_SIDE = 1600
export const IMAGE_QUALITY = 0.8
/** Anything bigger than this is refused before we try to decode it (it would only fill the browser's memory). */
export const IMAGE_MAX_INPUT_BYTES = 25 * 1024 * 1024

/** The size to draw at: the longest side is at most `max`, the shape is kept, and a small picture is never enlarged. */
export function fitWithin(w: number, h: number, max: number = IMAGE_MAX_SIDE): { width: number; height: number } {
  const scale = Math.min(1, max / Math.max(w, h))
  return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) }
}

export interface CompressOptions {
  maxSide?: number
  quality?: number
  /** Output type. WebP is smallest; PNG is used where the browser needs it (icons). */
  type?: 'image/webp' | 'image/png'
  /** Crop to a centred square first (icons). */
  square?: boolean
  /** Use the result even when it is not smaller than the original (it has a required shape). */
  force?: boolean
}

export interface Compressed { file: File; before: number; after: number; changed: boolean }

/**
 * Shrinks a picture in the browser: longest side 1600 px, re-saved as WebP at 80%. The original is kept when
 * it is already smaller, when the browser cannot do it, or when the file is not a picture (the normal checks
 * then explain what is wrong). Transparency is kept (WebP has it).
 */
export async function compressImage(file: File, opts: CompressOptions = {}): Promise<Compressed> {
  const { maxSide = IMAGE_MAX_SIDE, quality = IMAGE_QUALITY, type = 'image/webp', square = false, force = false } = opts
  const same: Compressed = { file, before: file.size, after: file.size, changed: false }
  if (!/^image\/(png|jpeg|webp)$/.test(file.type) || file.size > IMAGE_MAX_INPUT_BYTES) return same
  try {
    if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') return same
    const bmp = await createImageBitmap(file)
    const side = square ? Math.min(bmp.width, bmp.height) : 0
    const sx = square ? Math.floor((bmp.width - side) / 2) : 0
    const sy = square ? Math.floor((bmp.height - side) / 2) : 0
    const { width, height } = square ? fitWithin(side, side, maxSide) : fitWithin(bmp.width, bmp.height, maxSide)
    const canvas = document.createElement('canvas')
    canvas.width = width; canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) { bmp.close(); return same }
    if (square) ctx.drawImage(bmp, sx, sy, side, side, 0, 0, width, height)
    else ctx.drawImage(bmp, 0, 0, width, height)
    bmp.close()
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality))
    if (!blob || blob.type !== type || (!force && blob.size >= file.size)) return same
    const name = file.name.replace(/\.[^.]+$/, '') + (type === 'image/png' ? '.png' : '.webp')
    return { file: new File([blob], name, { type }), before: file.size, after: blob.size, changed: true }
  } catch {
    return same
  }
}
