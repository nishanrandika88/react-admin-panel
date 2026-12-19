import { describe, expect, it } from 'vitest'
import { offeredFromPrices } from './offered'

const p = (variant_id: string, color_id: string, gsm_id: string, fabric_id: string, size_id: string, archived_at: string | null = null) =>
  ({ variant_id, color_id, gsm_id, fabric_id, size_id, price_minor: 100, archived_at })
const none = { colorId: '', gsmId: '', fabricId: '', sizeId: '' }
const rows = [p('v1', 'black', '180', 'cotton', 'S'), p('v1', 'black', '180', 'cotton', 'M'), p('v1', 'green', '220', 'cotton', 'M'), p('v1', 'white', '180', 'poly', 'S', '2026-01-01'), p('v2', 'red', '180', 'cotton', 'S')]

describe('offeredFromPrices', () => {
  it('offers what has a live price for the type, ignoring deactivated prices and other types', () => {
    const o = offeredFromPrices(rows, 'v1', none)!
    expect([...o.color].sort()).toEqual(['black', 'green'])
    expect([...o.gsm].sort()).toEqual(['180', '220'])
    expect([...o.fabric]).toEqual(['cotton'])
    expect([...o.size].sort()).toEqual(['M', 'S'])
  })
  it('narrows each list by the other choices but not by its own', () => {
    const o = offeredFromPrices(rows, 'v1', { ...none, colorId: 'green', sizeId: 'M' })!
    expect([...o.gsm]).toEqual(['220'])
    expect([...o.color].sort()).toEqual(['black', 'green'])   // colour ignores its own choice, so black stays reachable
    expect([...o.size].sort()).toEqual(['M'])
  })
  it('offers everything (null) when the type has no prices or no type is chosen', () => {
    expect(offeredFromPrices(rows, 'v3', none)).toBeNull()
    expect(offeredFromPrices(rows, '', none)).toBeNull()
    expect(offeredFromPrices([p('v1', 'a', 'b', 'c', 'd', '2026-01-01')], 'v1', none)).toBeNull()
  })
})
