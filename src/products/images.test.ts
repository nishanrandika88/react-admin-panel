import { describe, expect, it } from 'vitest'
import { IMAGE_MAX_BYTES, imagesFor, moveId, newImagePath, validateProductImage, type ProductImage } from './images'

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]
const file = (bytes: number[], name: string, type: string) => new File([new Uint8Array(bytes)], name, { type })

describe('validateProductImage', () => {
  it('accepts a real PNG and returns the extension from its content', async () => {
    expect(await validateProductImage(file(PNG, 'front.png', 'image/png'))).toEqual({ ok: true, mime: 'image/png', ext: 'png' })
  })
  it('refuses empty, oversized, wrong-type and disguised files with a plain message', async () => {
    expect(await validateProductImage(file([], 'a.png', 'image/png'))).toMatchObject({ ok: false })
    const big = new File([new Uint8Array(IMAGE_MAX_BYTES + 1)], 'big.png', { type: 'image/png' })
    expect(await validateProductImage(big)).toMatchObject({ ok: false, message: expect.stringContaining('5 MB') })
    expect(await validateProductImage(file(PNG, 'x.svg', 'image/svg+xml'))).toMatchObject({ ok: false, message: expect.stringContaining('not accepted') })
    expect(await validateProductImage(file([0x4d, 0x5a, 0x90, 0, 1, 2, 3, 4], 'virus.png', 'image/png'))).toMatchObject({ ok: false, message: expect.stringContaining('does not match') })
    expect(await validateProductImage(file(PNG, 'p.jpg', 'image/jpeg'))).toMatchObject({ ok: false })
  })
})

describe('image helpers', () => {
  it('builds a storage name from ids only (never the file name)', () => {
    const id = '11111111-1111-4111-8111-111111111111'
    expect(newImagePath('design', id, 'jpg', id)).toBe(`design/${id}/${id}.jpg`)
    expect(newImagePath('variant', id, 'webp')).toMatch(/^variant\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.webp$/)
  })
  it('lists one owner\'s images in order and moves ids within bounds', () => {
    const img = (id: string, sort: number, owner = 'd1') => ({ id, design_id: owner, sellable_product_id: null, sellable_variant_id: null, sort_order: sort }) as unknown as ProductImage
    expect(imagesFor([img('b', 1), img('a', 0), img('z', 0, 'd2')], 'design', 'd1').map((i) => i.id)).toEqual(['a', 'b'])
    expect(moveId(['a', 'b', 'c'], 'b', -1)).toEqual(['b', 'a', 'c'])
    expect(moveId(['a', 'b', 'c'], 'a', -1)).toEqual(['a', 'b', 'c'])
    expect(moveId(['a', 'b', 'c'], 'c', 1)).toEqual(['a', 'b', 'c'])
  })
})
