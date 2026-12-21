import { describe, expect, it } from 'vitest'
import { LOGO_MAX_BYTES, sniffImageType, validateLogo } from './logo'

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]
const JPG = [0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]
const WEBP = [0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50]
const file = (bytes: number[], name: string, type: string, pad = 0) => new File([new Uint8Array([...bytes, ...new Array(pad).fill(0)])], name, { type })

describe('logo validation', () => {
  it('recognises real PNG, JPEG and WebP content', () => {
    expect(sniffImageType(new Uint8Array(PNG))).toBe('image/png')
    expect(sniffImageType(new Uint8Array(JPG))).toBe('image/jpeg')
    expect(sniffImageType(new Uint8Array(WEBP))).toBe('image/webp')
    expect(sniffImageType(new Uint8Array([1, 2, 3]))).toBeNull()
  })
  it('accepts a valid file of each type and gives the extension to store', async () => {
    expect(await validateLogo(file(PNG, 'a.png', 'image/png'))).toEqual({ ok: true, mime: 'image/png', ext: 'png' })
    expect(await validateLogo(file(JPG, 'a.jpg', 'image/jpeg'))).toEqual({ ok: true, mime: 'image/jpeg', ext: 'jpg' })
    expect(await validateLogo(file(WEBP, 'a.webp', 'image/webp'))).toEqual({ ok: true, mime: 'image/webp', ext: 'webp' })
  })
  it('accepts a file of exactly the size limit and refuses one byte more', async () => {
    expect((await validateLogo(file(PNG, 'a.png', 'image/png', LOGO_MAX_BYTES - PNG.length))).ok).toBe(true)
    const big = await validateLogo(file(PNG, 'a.png', 'image/png', LOGO_MAX_BYTES - PNG.length + 1))
    expect(big).toMatchObject({ ok: false, message: expect.stringContaining('512 KB') })
  })
  it('refuses SVG, GIF, PDF and unknown types by declared type', async () => {
    for (const t of ['image/svg+xml', 'image/gif', 'application/pdf', '']) {
      expect((await validateLogo(file(PNG, 'x', t))).ok, t).toBe(false)
    }
  })
  it('refuses a file whose content is not what its type claims (renamed script, wrong type)', async () => {
    expect(await validateLogo(file([...'<svg onload=alert(1)>'].map((c) => c.charCodeAt(0)), 'logo.png', 'image/png'))).toMatchObject({ ok: false })
    expect(await validateLogo(file(JPG, 'logo.png', 'image/png'))).toMatchObject({ ok: false, message: expect.stringContaining('does not match') })
  })
  it('refuses an empty file', async () => {
    expect(await validateLogo(new File([], 'a.png', { type: 'image/png' }))).toMatchObject({ ok: false, message: 'That file is empty.' })
  })
})

describe('prepareBrandImage', () => {
  it('refuses a file that is not a real PNG/JPEG/WebP, even when it is small', async () => {
    const { prepareBrandImage, FAVICON_SPEC } = await import('./logo')
    const r = await prepareBrandImage(new File(['<svg/>'], 'a.svg', { type: 'image/svg+xml' }), FAVICON_SPEC)
    expect(r.ok).toBe(false)
  })
  it('accepts a big original (it is shrunk first) but still refuses one that stays over 512 KB', async () => {
    const { prepareBrandImage, LOGO_SPEC } = await import('./logo')
    const png = new Uint8Array(600 * 1024); png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    const r = await prepareBrandImage(new File([png], 'big.png', { type: 'image/png' }), LOGO_SPEC)   // jsdom cannot shrink, so it stays big
    expect(r).toMatchObject({ ok: false, message: expect.stringContaining('512 KB') })
  })
})
