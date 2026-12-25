import { describe, expect, it } from 'vitest'
import type { CatalogProduct } from '../pricing/types'
import { configKey } from '../pricing/pricing'
import { courierKey, defaultPrice, extraKey, itemCost, linkedProduct, matchProduct, quoteCourier, quoteExtras, quoteItem, quoteOrder, type PricingContext } from './quote'
import { item, pricing, tables } from './testFixtures'

const product: CatalogProduct = {
  id: 'cp', name: 'Saved', product_id: 'p1', variant_id: 'v1', color_id: 'c1', gsm_id: 'g1', fabric_id: 'f1', size_id: 'z1',
  prints: [{ print_size_id: 'ps1', print_location_id: 'pl1' }], packing: [], price_minor: 300000, price_rows: [], color_images: {}, color_ids: ['c1'], size_ids: ['z1'], gsm_ids: ['g1'], fabric_ids: ['f1'], margin_type: 'amount', margin_value: 5000, image_path: null, archived_at: null,
}
const withProduct: PricingContext = { ...pricing, products: [product] }

describe('item pricing', () => {
  it('cost = blank + prints + packaging at purchase cost, and is the default price', () => {
    expect(itemCost(item(), tables, pricing.costs)).toEqual({ total: 252000, missing: [] })
    expect(defaultPrice(item(), tables, pricing)).toBe(252000)
  })
  it('does not guess a missing cost', () => {
    const v = item({ size_id: 'z2' })
    expect(itemCost(v, tables, pricing.costs).missing).toEqual(['the blank garment'])
    expect(defaultPrice(v, tables, pricing)).toBeNull()
  })
  it('item total = price + margin: global percentage, or what was typed', () => {
    expect(quoteItem(item(), pricing, 2)).toEqual({ price: 252000, margin: 75600, subtotal: 327600 })
    expect(quoteItem(item({ margin: '100', margin_type: 'amount' }), pricing, 2).subtotal).toBe(262000)
    expect(quoteItem(item({ price: '' }), pricing, 2).subtotal).toBeNull()
    expect(quoteItem(item(), pricing, 2, 30).margin).toBe(0)          // the order carries the margin
  })
  it('artwork and packaging change neither the price nor which product matches', () => {
    const v = item({ packing: [], prints: [{ design_id: 'other', print_size_id: 'ps1', print_location_id: 'pl1' }] })
    expect(quoteItem(v, pricing, 2).subtotal).toBe(quoteItem(item(), pricing, 2).subtotal)
    expect(matchProduct(v, [product])).toBe(product)
    expect(configKey(v)).toBe(configKey(item()))
  })
  it('a loaded product supplies the default price and margin until the configuration changes', () => {
    const v = item({ catalog_product_id: 'cp' })
    expect(defaultPrice(v, tables, withProduct)).toBe(252000)                                   // the component cost
    expect(defaultPrice(v, tables, { ...withProduct, costs: new Map() })).toBe(300000)          // nothing recorded: the product's cost
    expect(quoteItem(v, withProduct, 2).margin).toBe(5000)
    expect(linkedProduct(item({ catalog_product_id: 'cp', color_id: 'c2' }), [product])).toBeNull()
    expect(matchProduct(item(), [{ ...product, archived_at: 'x' }])).toBeNull()
  })
})

describe('quoteCourier and quoteOrder', () => {
  const c = { partner: 'cp1', lane: 'cl1', category: 'cc1', weight: '1.5', override: '', reason: '' }
  const none = quoteExtras([], null, tables, pricing.costs, 2)
  it('first kg + additional kg x extra kg rounded up', () => {
    expect(quoteCourier(c, tables, 2)).toMatchObject({ status: 'ok', chargeMinor: 50000, source: 'rate', extraKg: 1 })
    expect(quoteCourier({ ...c, weight: '1' }, tables, 2)).toMatchObject({ chargeMinor: 40000, extraKg: 0 })
    expect(quoteCourier({ ...c, weight: '3.001' }, tables, 2)).toMatchObject({ chargeMinor: 40000 + 10000 * 3 })
  })
  it('a missing rate is reported, never zero; an override needs a reason', () => {
    expect(quoteCourier({ ...c, category: 'x' }, tables, 2)).toMatchObject({ status: 'missing' })
    expect(quoteCourier({ ...c, partner: '' }, tables, 2).status).toBe('incomplete')
    expect(quoteCourier({ ...c, override: '100' }, tables, 2).status).toBe('invalid')
    expect(quoteCourier({ ...c, override: '100', reason: 'Hand' }, tables, 2)).toMatchObject({ status: 'ok', chargeMinor: 10000, source: 'override' })
  })
  it('keeps the saved charge while courier inputs are unchanged', () => {
    const saved = { key: courierKey(c), charge: 777 }
    expect(quoteCourier(c, tables, 2, saved)).toMatchObject({ chargeMinor: 777, source: 'saved' })
    expect(quoteCourier({ ...c, weight: '2' }, tables, 2, saved)).toMatchObject({ chargeMinor: 50000 })
  })
  it('order total = items + extra packing + courier, with no order margin', () => {
    const i = quoteItem(item(), pricing, 2)
    expect(quoteOrder([i], 0, quoteCourier(c, tables, 2), none)).toEqual({ discount: 0, subtotal: 327600, extras: 0, margin: 0, courier: 50000, total: 377600, complete: true })
    expect(quoteOrder([i], 10, quoteCourier(c, tables, 2), none).margin).toBe(32760)      // an order saved with its own margin
  })
})

describe('extra packing on the order', () => {
  const bag = [{ packing_item_id: 'k3', quantity: '3' }]
  it('adds up the items, and a typed price replaces the sum, including 0', () => {
    expect(quoteExtras(bag, null, tables, pricing.costs, 2)).toMatchObject({ total: 3000, auto: 3000 })
    expect(quoteExtras(bag, '0', tables, pricing.costs, 2)).toMatchObject({ total: 0, auto: 3000 })
    expect(quoteExtras([], '12.50', tables, pricing.costs, 2).total).toBe(1250)
  })
  it('an unpriced item has no total until one is typed', () => {
    const lines = [{ packing_item_id: 'k4', quantity: '1' }]
    expect(quoteExtras(lines, null, tables, pricing.costs, 2).total).toBeNull()
    expect(quoteExtras(lines, '250', tables, pricing.costs, 2).total).toBe(25000)
  })
  it('keeps the saved sum while the lines are unchanged', () => {
    const lines = [{ packing_item_id: 'k3', quantity: '1' }]
    expect(quoteExtras(lines, null, tables, pricing.costs, 2, { key: extraKey(lines), total: 7 }).total).toBe(7)
    expect(quoteExtras([{ packing_item_id: 'k3', quantity: '2' }], null, tables, pricing.costs, 2, { key: extraKey(lines), total: 7 }).total).toBe(2000)
  })
})

describe('price rows', () => {
  const ranged: CatalogProduct = { ...product, size_ids: ['z1', 'z2'], price_rows: [{ size_ids: ['z2'], gsm_ids: ['g1'], fabric_ids: ['f1'], price_minor: 400000 }] }
  const ctx = { ...pricing, products: [ranged] }
  it('the row for the chosen size sets the total; other sizes are cost plus margin', () => {
    expect(quoteItem(item({ catalog_product_id: 'cp', size_id: 'z2', price: '2000.00' }), ctx, 2).subtotal).toBe(400000)
    expect(quoteItem(item({ catalog_product_id: 'cp', price: '2000.00' }), ctx, 2).subtotal).toBe(205000)
  })
  it('a typed total or margin replaces the row', () => {
    expect(quoteItem(item({ catalog_product_id: 'cp', size_id: 'z2', price: '2000.00', final: '4500.00' }), ctx, 2).subtotal).toBe(450000)
    expect(quoteItem(item({ catalog_product_id: 'cp', size_id: 'z2', price: '2000.00', margin: '1.00', margin_type: 'amount' }), ctx, 2).subtotal).toBe(200100)
  })
  it('a size the product does not offer is not linked', () => {
    expect(linkedProduct(item({ catalog_product_id: 'cp', size_id: 'z3' }), [ranged])).toBeNull()
  })
})
