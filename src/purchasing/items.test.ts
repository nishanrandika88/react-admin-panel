import { describe, expect, it } from 'vitest'
import { describeShape, emptyShape, shapeComplete, shapeFromRow, shapeKey, shapeToDb } from './items'

// Fixture values are test data, not business data.
describe('purchasable item shape', () => {
  it('is complete only when everything its kind needs is chosen', () => {
    expect(shapeComplete(emptyShape('packing'))).toBe(false)
    expect(shapeComplete({ ...emptyShape('packing'), packing_item_id: 'k1' })).toBe(true)
    expect(shapeComplete({ ...emptyShape('transfer'), design_id: 'd1' })).toBe(false)
    expect(shapeComplete({ ...emptyShape('transfer'), design_id: 'd1', print_size_id: 'ps1' })).toBe(true)
    const blank = { ...emptyShape('blank'), variant_id: 'v', color_id: 'c', gsm_id: 'g', fabric_id: 'f', size_id: 's' }
    expect(shapeComplete(blank)).toBe(true)
    expect(shapeComplete({ ...blank, size_id: '' })).toBe(false)
  })
  it('builds the same stock keys as the database', () => {
    expect(shapeKey({ ...emptyShape('blank'), variant_id: 'v', color_id: 'c', gsm_id: 'g', fabric_id: 'f', size_id: 's' })).toBe('blank:v:c:g:f:s:::')
    expect(shapeKey({ ...emptyShape('transfer'), design_id: 'd', print_size_id: 'p' })).toBe('transfer:d:p')
    expect(shapeKey({ ...emptyShape('packing'), packing_item_id: 'k' })).toBe('packing::::::::k')
  })
  it('sends only the fields of its kind, and round-trips a database row', () => {
    expect(shapeToDb({ ...emptyShape('packing'), packing_item_id: 'k', design_id: 'stale' })).toEqual({ kind: 'packing', packing_item_id: 'k' })
    expect(shapeToDb({ ...emptyShape('transfer'), design_id: 'd', print_size_id: 'p', color_id: 'stale' })).toEqual({ kind: 'transfer', design_id: 'd', print_size_id: 'p' })
    expect(shapeFromRow({ id: 'x', kind: 'packing', packing_item_id: 'k', variant_id: null })).toEqual({ ...emptyShape('packing'), packing_item_id: 'k' })
  })
  it('describes items in words', () => {
    const t = { packing_items: [{ id: 'k', name: 'Ziplock bag' }], print_sizes: [{ id: 'p', name: 'A4' }] }
    expect(describeShape({ ...emptyShape('packing'), packing_item_id: 'k' }, t, [])).toBe('Ziplock bag')
    expect(describeShape({ ...emptyShape('transfer'), design_id: 'd', print_size_id: 'p' }, t, [{ id: 'd', name: 'Sunset' }])).toBe('Transfer · Sunset · A4')
  })
})
