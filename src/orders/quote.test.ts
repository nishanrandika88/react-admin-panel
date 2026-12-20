import { describe, expect, it } from 'vitest'
import { courierKey, extraKey, priceKey, quoteCourier, quoteExtras, quoteItem, quoteOrder } from './quote'
import { item, tables } from './testFixtures'

describe('quoteItem', () => {
  it('adds t-shirt + print + packaging (unit price x quantity) from the tables', () => {
    const q = quoteItem(item(), tables, 2)
    expect(q.tshirt).toMatchObject({ state: 'catalog', minor: 200000 })
    expect(q.print).toMatchObject({ state: 'catalog', minor: 50000 })
    expect(q.packaging).toMatchObject({ state: 'catalog', minor: 2000 })
    expect(q.subtotal).toBe(252000)
    expect(q.complete).toBe(true)
  })
  it('no prints is free; every print adds its own price and the place does not change it', () => {
    expect(quoteItem(item({ prints: [] }), tables, 2).print.minor).toBe(0)
    const one = { design_id: 'd1', print_size_id: 'ps1', print_location_id: 'pl1' }
    expect(quoteItem(item({ prints: [one] }), tables, 2).print.minor).toBe(50000)
    expect(quoteItem(item({ prints: [one, { ...one, print_location_id: 'pl2' }] }), tables, 2).print.minor).toBe(100000)
  })
  it('does not guess a missing price; a manual price is flagged and needs a reason', () => {
    const q = quoteItem(item({ size_id: 'z2' }), tables, 2)
    expect(q.tshirt.state).toBe('missing')
    expect(q.tshirt.message).toMatch(/No t-shirt price/)
    expect(q.subtotal).toBeNull()
    const m = quoteItem(item({ size_id: 'z2', tshirt_manual: '1500' }), tables, 2)
    expect(m.tshirt).toMatchObject({ state: 'manual', minor: 150000 })
    expect(m.needsReason).toBe(true)
    expect(m.subtotal).toBe(150000 + 50000 + 2000)
  })
  it('a packing item without a price is missing, not zero', () => {
    expect(quoteItem(item({ packing: [{ packing_item_id: 'k2', quantity: '1' }] }), tables, 2).packaging.state).toBe('missing')
  })
  it('is incomplete until the choices are made', () => {
    const q = quoteItem(item({ size_id: '' }), tables, 2)
    expect(q.tshirt.state).toBe('incomplete')
    expect(q.complete).toBe(false)
  })
  it('keeps the saved snapshot while the price inputs are unchanged, and reprices when they change', () => {
    const base = item({ id: 'a' })
    const snap = { key: priceKey(base), tshirt: 111, print: 22, packaging: 3 }
    expect(quoteItem({ ...base, snapshot: snap }, tables, 2)).toMatchObject({ subtotal: 136, tshirt: { state: 'saved' } })
    expect(quoteItem({ ...base, size_id: 'z1', color_id: 'c2', snapshot: snap }, tables, 2).tshirt.state).toBe('missing')
    // design text is not a price input
    expect(quoteItem({ ...base, design_id: 'D9', snapshot: snap }, tables, 2).tshirt.state).toBe('saved')
  })
})

describe('quoteCourier and quoteOrder', () => {
  const c = { partner: 'cp1', lane: 'cl1', category: 'cc1', weight: '1.5', override: '', reason: '' }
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
  it('order total = subtotal + margin (half-up) + courier', () => {
    const i = quoteItem(item(), tables, 2)
    const t = quoteOrder([i], 30, quoteCourier(c, tables, 2))
    expect(t).toEqual({ subtotal: 252000, extras: 0, margin: 75600, courier: 50000, total: 377600, complete: true })
    expect(quoteOrder([{ ...i, subtotal: 5 }], 30, { status: 'incomplete', message: '' })).toMatchObject({ margin: 2, complete: false })   // 1.5 rounds up
  })
})

describe('extra packing on the order', () => {
  const c = { partner: 'cp1', lane: 'cl1', category: 'cc1', weight: '1', override: '', reason: '' }
  it('is the sum of unit price x quantity; none is 0', () => {
    expect(quoteExtras([], '', tables, 2).total).toBe(0)
    expect(quoteExtras([{ packing_item_id: 'k3', quantity: '3' }], '', tables, 2)).toMatchObject({ total: 3000, part: { state: 'catalog' } })
  })
  it('an unpriced item is missing, then manual with a message; never guessed', () => {
    const lines = [{ packing_item_id: 'k4', quantity: '1' }]
    expect(quoteExtras(lines, '', tables, 2).part.state).toBe('missing')
    expect(quoteExtras(lines, '250', tables, 2)).toMatchObject({ total: 25000, part: { state: 'manual' } })
  })
  it('keeps the saved total while the lines are unchanged', () => {
    const lines = [{ packing_item_id: 'k3', quantity: '1' }]
    expect(quoteExtras(lines, '', tables, 2, { key: extraKey(lines, ''), total: 7 }).total).toBe(7)
    expect(quoteExtras([{ packing_item_id: 'k3', quantity: '2' }], '', tables, 2, { key: extraKey(lines, ''), total: 7 }).total).toBe(2000)
  })
  it('margin applies to item prices only', () => {
    const i = quoteItem(item(), tables, 2)                      // 2520.00
    const t = quoteOrder([i], 10, quoteCourier(c, tables, 2), quoteExtras([{ packing_item_id: 'k3', quantity: '3' }], '', tables, 2))
    expect(t).toMatchObject({ subtotal: 252000, extras: 3000, margin: 25200, courier: 40000, total: 252000 + 3000 + 25200 + 40000, complete: true })
    expect(quoteOrder([i], 10, quoteCourier(c, tables, 2), quoteExtras([{ packing_item_id: 'k4', quantity: '1' }], '', tables, 2)).complete).toBe(false)
  })
})
