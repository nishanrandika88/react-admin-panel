import { describe, expect, it } from 'vitest'
import { blankKey, describeKey, keyColumns, keyComplete, levelOf, lowStockRows, stockKey, stockRows } from './stock'

const t = {
  products: [{ id: 'p1', name: 'Prod A' }], product_variants: [{ id: 'v1', product_id: 'p1', name: 'Type X' }], colors: [{ id: 'c1', name: 'Sand' }],
  gsm_options: [{ id: 'g1', label: '190' }], fabrics: [{ id: 'f1', name: 'Cotton' }], sizes: [{ id: 'z1', variant_id: 'v1', label: 'M' }],
  print_types: [{ id: 'pt1', name: 'DTF' }], print_sizes: [{ id: 'ps1', print_type_id: 'pt1', name: 'A4' }], packing_items: [{ id: 'k1', name: 'Bag' }],
}
const blank = { ...blankKey('blank'), variant_id: 'v1', color_id: 'c1', gsm_id: 'g1', fabric_id: 'f1', size_id: 'z1' }

describe('stock keys', () => {
  it('match the database format: nine parts, only the fields of the kind', () => {
    expect(stockKey(blank)).toBe('blank:v1:c1:g1:f1:z1:::')
    expect(stockKey({ ...blankKey('print'), print_type_id: 'pt1', print_size_id: 'ps1', color_id: 'ignored' })).toBe('print::::::pt1:ps1:')
    expect(stockKey({ ...blankKey('packing'), packing_item_id: 'k1' })).toBe('packing::::::::k1')
  })
  it('knows when a key is complete', () => {
    expect(keyComplete(blank)).toBe(true)
    expect(keyComplete({ ...blank, size_id: '' })).toBe(false)
    expect(keyComplete(blankKey('print'))).toBe(false)
    expect(keyComplete({ ...blankKey('packing'), packing_item_id: 'k1' })).toBe(true)
  })
  it('describes items in words and builds the insert columns', () => {
    expect(describeKey(blank, t)).toBe('Prod A › Type X · Sand · 190 GSM · Cotton · M')
    expect(describeKey({ ...blankKey('print'), print_type_id: 'pt1', print_size_id: 'ps1' }, t)).toBe('DTF › A4')
    expect(keyColumns(blank, t)).toEqual({ kind: 'blank', product_id: 'p1', variant_id: 'v1', color_id: 'c1', gsm_id: 'g1', fabric_id: 'f1', size_id: 'z1' })
    expect(keyColumns({ ...blankKey('packing'), packing_item_id: 'k1' }, t)).toEqual({ kind: 'packing', packing_item_id: 'k1' })
  })
  it('flags short and low stock', () => {
    expect(levelOf(-1, null)).toBe('short')
    expect(levelOf(5, 5)).toBe('low')
    expect(levelOf(6, 5)).toBe('ok')
    expect(levelOf(0, 0)).toBe('ok')          // alert 0 = off
    expect(levelOf(0, null)).toBe('ok')
  })
})

describe('stockRows / lowStockRows (shared by Inventory and the dashboard)', () => {
  const tb = { packing_items: [{ id: 'k1', name: 'Bag', archived_at: null }, { id: 'k2', name: 'Tag', archived_at: null }, { id: 'k3', name: 'Old', archived_at: '2026-01-01' }] } as never
  const key = (id: string) => stockKey({ ...blankKey('packing'), packing_item_id: id })
  const lvl = (id: string, onHand: number) => ({ stock_key: key(id), kind: 'packing', packing_item_id: id, received: 0, adjusted: 0, used: 0, on_hand: onHand })
  it('flags low (at or below the alert) and short (below zero); an alert of 0 is off; archived items are not listed', () => {
    const rows = stockRows([lvl('k1', 5), lvl('k2', 1)] as never, new Map([[key('k1'), 5], [key('k2'), 0]]), 'packing', tb)
    expect(rows.map((r) => [r.label, r.level])).toEqual([['Bag', 'low'], ['Tag', 'ok']])
    const short = stockRows([lvl('k1', 9), lvl('k2', -2)] as never, new Map([[key('k1'), 5]]), 'packing', tb)
    expect(lowStockRows(short).map((r) => [r.label, r.level])).toEqual([['Tag', 'short']])
  })
  it('a packing item with no stock movements yet counts as 0 on hand, so it can be low', () => {
    const rows = stockRows([], new Map([[key('k1'), 3]]), 'packing', tb)
    expect(lowStockRows(rows).map((r) => r.label)).toEqual(['Bag'])
  })
})
