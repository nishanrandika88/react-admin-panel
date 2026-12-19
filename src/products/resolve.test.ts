import { describe, expect, it } from 'vitest'
import type { SellableProduct, SellableVariant } from './api'
import { inputKey, resolveVariant, shortages, type Recipe, type RecipeLine } from './resolve'

// Fixture values are test data, not business data.
const product = { id: 'p1', design_id: 'd1', variant_id: 'v1', audience: 'unisex', name: 'Sample · Type X · Unisex' } as SellableProduct
const variant = { id: 'sv1', sku: 'SKU-1', sellable_product_id: 'p1', variant_id: 'v1', color_id: 'c1', size_id: 'z1' } as SellableVariant
const design = { id: 'd1', code: 'DES-0001', print_type_id: 'pt1' }
const tables = { print_types: [{ id: 'none', is_none: true }, { id: 'pt1', is_none: false }], product_variants: [{ id: 'v1', product_id: 'pr1' }], packing_items: [{ id: 'k1', name: 'Tag' }, { id: 'k2', name: 'Bag' }] }
const recipe = (status: Recipe['status'] = 'active'): Recipe => ({ id: 'r1', sellable_product_id: 'p1', version: 1, status, note: null, activated_at: null })
const L = (o: Partial<RecipeLine>): RecipeLine => ({ id: 'l', recipe_id: 'r1', input_kind: 'blank', gsm_id: null, fabric_id: null, print_size_id: null, packing_item_id: null, quantity: 1, basis: 'per_item', sort_order: 0, ...o })
const lines = [L({ id: 'a', gsm_id: 'g1', fabric_id: 'f1' }), L({ id: 'b', input_kind: 'transfer', print_size_id: 'ps1', sort_order: 1 }),
  L({ id: 'c', input_kind: 'packing', packing_item_id: 'k1', quantity: 2, sort_order: 2 }), L({ id: 'd', input_kind: 'packing', packing_item_id: 'k2', basis: 'per_order', sort_order: 3 })]

describe('resolveVariant', () => {
  it('fills the garment, print and per-item packing fields from the active recipe', () => {
    const r = resolveVariant(variant, product, design, [recipe()], lines, tables)
    expect(r.ok && r.patch).toMatchObject({ product_id: 'pr1', variant_id: 'v1', color_id: 'c1', size_id: 'z1', gsm_id: 'g1', fabric_id: 'f1', print_type_id: 'pt1', print_size_id: 'ps1', design_id: 'DES-0001', packing: [{ packing_item_id: 'k1', quantity: '2' }] })
  })
  it('uses "No print" when the recipe has no transfer', () => {
    const r = resolveVariant(variant, product, design, [recipe()], [lines[0]!], tables)
    expect(r.ok && r.patch).toMatchObject({ print_type_id: 'none', print_size_id: '' })
  })
  it('explains why a product cannot be ordered', () => {
    expect(resolveVariant(variant, product, design, [recipe('draft')], lines, tables)).toMatchObject({ ok: false, message: expect.stringContaining('no published recipe') })
    expect(resolveVariant(variant, product, { ...design, print_type_id: null }, [recipe()], lines, tables)).toMatchObject({ ok: false, message: expect.stringContaining('print technique') })
  })
})

describe('keys and shortages', () => {
  it('builds the same stock keys as the database', () => {
    const k = { variant_id: 'v1', color_id: 'c1', size_id: 'z1' }
    expect(inputKey(lines[0]!, k, 'd1')).toBe('blank:v1:c1:g1:f1:z1:::')
    expect(inputKey(lines[1]!, k, 'd1')).toBe('transfer:d1:ps1')
    expect(inputKey(lines[2]!, k, 'd1')).toBe('packing::::::::k1')
  })
  it('adds up two lines, counts per-order inputs once, and reports only what is short', () => {
    const r = resolveVariant(variant, product, design, [recipe()], lines, tables)
    if (!r.ok) throw new Error('expected ok')
    const avail = new Map([['blank:v1:c1:g1:f1:z1:::', 5], ['transfer:d1:ps1', 1], ['packing::::::::k1', 4], ['packing::::::::k2', 1]])
    expect(shortages([r.needs, r.needs], avail)).toEqual([{ label: 'print transfer', available: 1, needed: 2 }])
    expect(shortages([r.needs, r.needs, r.needs], avail).map((s) => s.label).sort()).toEqual(['Tag', 'print transfer'])
    expect(shortages([r.needs], new Map())).toHaveLength(4)
  })
})
