import { compressImage, IMAGE_MAX_INPUT_BYTES, type CompressOptions } from '../products/compress'

export const LOGO_MAX_BYTES = 512 * 1024
export const LOGO_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' } as const
export type LogoMime = keyof typeof LOGO_TYPES
export const LOGO_HELP = 'PNG, JPEG or WebP. It is shrunk in your browser before it is uploaded. SVG is not accepted.'
export const FAVICON_HELP = 'PNG, JPEG or WebP, ideally a square picture. It is cropped to a square and shrunk to 64 px in your browser before it is uploaded.'

const startsWith = (b: Uint8Array, sig: number[], at = 0) => sig.every((v, i) => b[at + i] === v)

/** The real type from the first bytes, whatever the file is called or claims to be. */
export function sniffImageType(b: Uint8Array): LogoMime | null {
  if (startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png'
  if (startsWith(b, [0xff, 0xd8, 0xff])) return 'image/jpeg'
  if (startsWith(b, [0x52, 0x49, 0x46, 0x46]) && startsWith(b, [0x57, 0x45, 0x42, 0x50], 8)) return 'image/webp'
  return null
}

function readHead(file: Blob): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(new Uint8Array(r.result as ArrayBuffer))
    r.onerror = () => reject(r.error)
    r.readAsArrayBuffer(file.slice(0, 16))
  })
}

export type LogoCheck = { ok: true; mime: LogoMime; ext: string } | { ok: false; message: string }

/** Size, declared type and actual content must all agree. The server bucket enforces the same limits again. */
export async function validateLogo(file: File, maxBytes = LOGO_MAX_BYTES): Promise<LogoCheck> {
  if (file.size === 0) return { ok: false, message: 'That file is empty.' }
  if (file.size > maxBytes) return { ok: false, message: `That file is ${(file.size / 1024).toFixed(0)} KB. The limit is ${Math.round(maxBytes / 1024)} KB.` }
  if (!(file.type in LOGO_TYPES)) return { ok: false, message: `That file type is not accepted. ${LOGO_HELP}` }
  let head: Uint8Array
  try { head = await readHead(file) } catch { return { ok: false, message: 'Could not read that file. Try another one.' } }
  const real = sniffImageType(head)
  if (!real || real !== file.type) return { ok: false, message: 'The file content does not match its type. Export it again as a PNG, JPEG or WebP image.' }
  return { ok: true, mime: real, ext: LOGO_TYPES[real] }
}

/** How each branding picture is shrunk before upload. The logo keeps its shape; the icon is a small centred square. */
export const LOGO_SPEC: CompressOptions = { maxSide: 512, quality: 0.85, type: 'image/webp' }
export const FAVICON_SPEC: CompressOptions = { maxSide: 64, type: 'image/png', square: true, force: true }

/** Shrinks the picture (when the browser can), then runs the usual checks on what will really be uploaded. */
export async function prepareBrandImage(file: File, spec: CompressOptions): Promise<{ ok: true; file: File } | { ok: false; message: string }> {
  const raw = await validateLogo(file, IMAGE_MAX_INPUT_BYTES)   // type and content first, so a bad file is named as such
  if (!raw.ok) return raw
  const small = (await compressImage(file, spec)).file
  const final = await validateLogo(small)
  return final.ok ? { ok: true, file: small } : final
}

export const optimizeBrandImage = (file: File, spec: CompressOptions) => compressImage(file, spec)
