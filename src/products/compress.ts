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

export interface Compressed { file: File; before: number; after: number; changed: boolean }

/**
 * Shrinks a picture in the browser: longest side 1600 px, re-saved as WebP at 80%. The original is kept when
 * it is already smaller, when the browser cannot do it, or when the file is not a picture (the normal checks
 * then explain what is wrong). Transparency is kept (WebP has it).
 */
export async function compressImage(file: File): Promise<Compressed> {
  const same: Compressed = { file, before: file.size, after: file.size, changed: false }
  if (!/^image\/(png|jpeg|webp)$/.test(file.type) || file.size > IMAGE_MAX_INPUT_BYTES) return same
  try {
    if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') return same
    const bmp = await createImageBitmap(file)
    const { width, height } = fitWithin(bmp.width, bmp.height)
    const canvas = document.createElement('canvas')
    canvas.width = width; canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) { bmp.close(); return same }
    ctx.drawImage(bmp, 0, 0, width, height)
    bmp.close()
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/webp', IMAGE_QUALITY))
    if (!blob || blob.type !== 'image/webp' || blob.size >= file.size) return same
    const name = file.name.replace(/\.[^.]+$/, '') + '.webp'
    return { file: new File([blob], name, { type: 'image/webp' }), before: file.size, after: blob.size, changed: true }
  } catch {
    return same
  }
}
