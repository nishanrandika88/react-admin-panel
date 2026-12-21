import { describe, expect, it } from 'vitest'
import { compressImage, fitWithin } from './compress'

describe('fitWithin', () => {
  it('shrinks the longest side to the limit and keeps the shape', () => {
    expect(fitWithin(4000, 3000)).toEqual({ width: 1600, height: 1200 })
    expect(fitWithin(3000, 6000, 1600)).toEqual({ width: 800, height: 1600 })
  })
  it('never enlarges a small picture', () => { expect(fitWithin(800, 600)).toEqual({ width: 800, height: 600 }) })
})

describe('compressImage', () => {
  it('leaves a file alone when the browser cannot decode it (the normal checks then report it)', async () => {
    const f = new File([new Uint8Array([1, 2, 3])], 'x.png', { type: 'image/png' })
    const r = await compressImage(f)
    expect(r.changed).toBe(false)
    expect(r.file).toBe(f)
  })
  it('ignores files that are not png, jpeg or webp', async () => {
    const f = new File(['<svg/>'], 'x.svg', { type: 'image/svg+xml' })
    expect((await compressImage(f)).file).toBe(f)
  })
})

describe('compressImage options', () => {
  it('leaves a file alone when the browser cannot decode pictures (no createImageBitmap)', async () => {
    const { compressImage } = await import('./compress')
    const f = new File([new Uint8Array(10)], 'i.png', { type: 'image/png' })
    const r = await compressImage(f, { maxSide: 64, type: 'image/png', square: true, force: true })
    expect(r).toMatchObject({ changed: false, file: f })
  })
})
