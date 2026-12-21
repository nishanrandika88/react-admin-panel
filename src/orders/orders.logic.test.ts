import { describe, expect, it } from 'vitest'
import { cleanSearchText, DEFAULT_PARAMS, parseListParams, rangeError, searchFilter, toSearchParams } from './search'
import { itemsTotal, orderTotal, parseMoney } from './totals'
import { canTransition, itemChangeBlocker, offeredMoves, ORDER_TRANSITIONS, transitionBlockers } from './transitions'
import { isValidPhone, makeOrderSchema, toSavePayload, type OrderFormValues } from './validation'
import { priceKey as priceKeyOf } from './quote'
import { form, item, tables } from './testFixtures'
import { ORDER_STATUSES } from './types'

describe('totals', () => {
  it('order total = subtotal (non-cancelled items) + margin + courier charge', () => {
    const items = [{ price_minor: 250000, status: 'todo' as const }, { price_minor: 100000, status: 'done' as const }, { price_minor: 999999, status: 'cancelled' as const }]
    expect(itemsTotal(items)).toBe(350000)
    expect(orderTotal(itemsTotal(items), 105000, 35000)).toBe(490000)
  })
  it('is zero for no items and has no float drift', () => {
    expect(itemsTotal([])).toBe(0)
    expect(itemsTotal([{ price_minor: 10 }, { price_minor: 20 }])).toBe(30)
  })
  it('parses money strictly: non-negative, within digits, capped', () => {
    expect(parseMoney('2,500.50', 2)).toBe(250050)
    expect(parseMoney('-1', 2)).toBeNull()
    expect(parseMoney('1.234', 2)).toBeNull()
    expect(parseMoney('', 2)).toBeNull()
    expect(parseMoney('abc', 2)).toBeNull()
    expect(parseMoney('999999999999', 2)).toBeNull()
    expect(parseMoney('0', 2)).toBe(0)
  })
})

describe('order transitions', () => {
  const base = { status: 'new' as const, payment_type: 'paid' as const, tracking_number: null, cod_collected_at: null }
  const done = [{ status: 'done' as const }]
  it('matches the allowed table and nothing leaves a finished order', () => {
    expect(canTransition('new', 'in_progress')).toBe(true)
    expect(canTransition('new', 'ready')).toBe(true)          // no In progress step needed
    expect(canTransition('in_progress', 'new')).toBe(false)
    expect(canTransition('ready', 'in_progress')).toBe(true)
    expect(canTransition('ready', 'new')).toBe(true)
    expect(offeredMoves('new')).toEqual(['ready'])
    expect(offeredMoves('ready')).toEqual(['new', 'dispatched'])
    expect(offeredMoves('in_progress')).toEqual(['ready'])    // an order already in progress can still go on
    for (const s of ORDER_STATUSES) {
      expect(ORDER_TRANSITIONS[s].includes(s)).toBe(false)
      expect(canTransition('completed', s) || canTransition('cancelled', s)).toBe(false)
    }
  })
  it('blocks illegal moves with a message', () => {
    expect(transitionBlockers(base, done, 'completed')[0]).toMatch(/cannot move from new to completed/)
  })
  it('Ready needs all active items Done; cancelled items do not count', () => {
    const o = { ...base, status: 'in_progress' as const }
    expect(transitionBlockers(o, [{ status: 'done' }, { status: 'todo' }], 'ready')[0]).toMatch(/1 still To Do/)
    expect(transitionBlockers(o, [{ status: 'done' }, { status: 'cancelled' }], 'ready')).toEqual([])
    expect(transitionBlockers(o, [{ status: 'cancelled' }], 'ready')[0]).toMatch(/at least one item/)
  })
  it('Dispatch needs a tracking number; COD completion needs collected cash; cancel needs a reason', () => {
    const ready = { ...base, status: 'ready' as const }
    expect(transitionBlockers(ready, done, 'dispatched')[0]).toMatch(/tracking/)
    expect(transitionBlockers({ ...ready, tracking_number: '  ' }, done, 'dispatched')).toHaveLength(1)
    expect(transitionBlockers({ ...ready, tracking_number: 'CN1' }, done, 'dispatched')).toEqual([])
    const sent = { ...base, status: 'dispatched' as const, tracking_number: 'CN1' }
    expect(transitionBlockers(sent, done, 'completed')).toEqual([])
    expect(transitionBlockers({ ...sent, payment_type: 'cod' }, done, 'completed')[0]).toMatch(/COD cash/)
    expect(transitionBlockers({ ...sent, payment_type: 'cod', cod_collected_at: '2026-01-01' }, done, 'completed')).toEqual([])
    expect(transitionBlockers(base, done, 'cancelled')[0]).toMatch(/reason/)
    expect(transitionBlockers(base, done, 'cancelled', 'Changed mind')).toEqual([])
  })
  it('an order whose delivery failed cannot be completed', () => {
    const o = { ...base, status: 'dispatched' as const, delivery_status: 'failed' as const }
    expect(transitionBlockers(o, done, 'completed')[0]).toMatch(/delivery failed/)
    expect(transitionBlockers({ ...o, delivery_status: 'in_transit' }, done, 'completed')).toEqual([])
  })
  it('item changes are blocked outside New / In progress and for the last open item', () => {
    expect(itemChangeBlocker('in_progress', { status: 'todo' }, 'done', 2)).toBeNull()
    expect(itemChangeBlocker('in_progress', { status: 'done' }, 'todo', 2)).toBeNull()
    expect(itemChangeBlocker('ready', { status: 'todo' }, 'done', 2)).toMatch(/back to New/)
    expect(itemChangeBlocker('completed', { status: 'todo' }, 'done', 2)).toMatch(/completed/)
    expect(itemChangeBlocker('new', { status: 'cancelled' }, 'todo', 2)).toMatch(/not allowed/)
    expect(itemChangeBlocker('new', { status: 'todo' }, 'cancelled', 1)).toMatch(/last open item/)
    expect(itemChangeBlocker('new', { status: 'todo' }, 'cancelled', 2)).toBeNull()
  })
})

describe('phone validation', () => {
  it.each(['+94 71 234 5678', '0712345678', '(011) 234-5678', '+1 555 010 9999'])('accepts %s', (p) => expect(isValidPhone(p)).toBe(true))
  it.each(['', 'abc', '12345', '+', '07123 abc', '1234567890123456', '++94712345678', '071-234-567-890-123-456-789'])('rejects %j', (p) => expect(isValidPhone(p)).toBe(false))
})

const schema = (editing = false, extra = {}) => makeOrderSchema({ minorDigits: 2, tables, today: '2026-12-12', editing, ...extra })
const errs = (v: OrderFormValues, editing = false, extra = {}) => {
  const r = schema(editing, extra).safeParse(v)
  return r.success ? {} : Object.fromEntries(r.error.issues.map((i) => [i.path.join('.'), i.message]))
}

describe('order form validation', () => {
  it('accepts a valid, fully priced order', () => expect(errs(form())).toEqual({}))
  it('requires name, address, phone', () => {
    const e = errs(form({ customer_name: ' ', address: '', contact_number: '12' }))
    expect(Object.keys(e).sort()).toEqual(['address', 'contact_number', 'customer_name'])
  })
  it('requires every selection and constrains print choices', () => {
    const e = errs(form({ items: [item({ product_id: '', variant_id: '', color_id: '', gsm_id: '', fabric_id: '', size_id: '' })] }))
    expect(Object.keys(e).sort()).toEqual(['items.0.color_id', 'items.0.fabric_id', 'items.0.gsm_id', 'items.0.product_id', 'items.0.size_id', 'items.0.variant_id'])
    expect(errs(form({ items: [item({ prints: [{ design_id: '', print_size_id: '', print_location_id: '' }] })] }))).toMatchObject({ 'items.0.prints.0.design_id': expect.any(String), 'items.0.prints.0.print_size_id': expect.any(String), 'items.0.prints.0.print_location_id': expect.any(String) })
    expect(errs(form({ items: [item({ prints: [] })] }))).toEqual({})   // a plain shirt
    const p = { design_id: 'd1', print_size_id: 'ps1', print_location_id: 'pl1' }
    expect(errs(form({ items: [item({ prints: [p, { ...p, print_size_id: 'ps1' }] })] }))['items.0.prints.1.print_location_id']).toMatch(/already/)
  })
  it('a missing catalog price needs a manual price and a reason; never guessed', () => {
    const noPrice = item({ size_id: 'z2' })   // no price row for L
    const e = errs(form({ items: [noPrice] }))
    expect(e['items.0.tshirt_manual']).toMatch(/No t-shirt price/)
    expect(errs(form({ items: [item({ ...noPrice, tshirt_manual: '1500' })] }))['items.0.manual_reason']).toBeTruthy()
    expect(errs(form({ items: [item({ ...noPrice, tshirt_manual: '1500', manual_reason: 'Quoted by phone' })] }))).toEqual({})
    expect(errs(form({ items: [item({ ...noPrice, tshirt_manual: '-1', manual_reason: 'x' })] }))['items.0.tshirt_manual']).toBeTruthy()
    expect(errs(form({ items: [item({ prints: [{ design_id: 'd1', print_size_id: 'ps2', print_location_id: 'pl1' }] })] }))['items.0.print_manual']).toMatch(/No print price/)
    expect(errs(form({ items: [item({ packing: [{ packing_item_id: 'k2', quantity: '1' }] })] }))['items.0.packaging_manual']).toBeTruthy()
  })
  it('validates packing lines', () => {
    expect(errs(form({ items: [item({ packing: [{ packing_item_id: 'k1', quantity: '0' }] })] }))['items.0.packing.0.quantity']).toBeTruthy()
    expect(errs(form({ items: [item({ packing: [{ packing_item_id: 'k1', quantity: '1' }, { packing_item_id: 'k1', quantity: '1' }] })] }))['items.0.packing.1.packing_item_id']).toMatch(/once/)
    expect(errs(form({ items: [item({ packing: [] })] }))).toEqual({})
  })
  it('courier: needs rate inputs or a manual charge with a reason', () => {
    expect(errs(form({ courier_partner_id: '' }))['courier_partner_id']).toBeTruthy()
    expect(errs(form({ weight_kg: '' }))['weight_kg']).toBeTruthy()
    expect(errs(form({ courier_category_id: 'cc9' }))['courier_override']).toMatch(/No courier rate/)
    expect(errs(form({ courier_override: '350' }))['courier_reason']).toBeTruthy()
    expect(errs(form({ courier_override: '350', courier_reason: 'Hand delivery', courier_partner_id: '', weight_kg: '' }))).toEqual({})
    expect(errs(form({ courier_override: '-1', courier_reason: 'x' }))['courier_override']).toBeTruthy()
  })
  it('needs at least one item that is not being cancelled, and ignores errors on cancelled items', () => {
    expect(errs(form({ items: [] }))['items']).toBeTruthy()
    expect(errs(form({ items: [item({ id: 'a', cancel: true })] }))['items']).toBeTruthy()
    expect(errs(form({ items: [item(), item({ id: 'a', cancel: true, size_id: '', tshirt_manual: 'garbage' })] }), true)).toEqual({})
  })
  it('an unchanged saved item keeps its snapshot and needs no price lookup', () => {
    const saved = item({ id: 'a', size_id: 'z2', tshirt_manual: '1500', manual_reason: 'Quoted' })
    const withSnap = { ...saved, snapshot: { key: priceKeyOf(saved), tshirt: 150000, print: 50000, packaging: 2000 } }
    expect(errs(form({ items: [withSnap] }), true)).toEqual({})
  })
  it('ordered date: valid and not in the future when creating; ignored when editing', () => {
    expect(errs(form({ ordered_date: '2026-12-13' }))['ordered_date']).toBeTruthy()
    expect(errs(form({ ordered_date: '' }))['ordered_date']).toBeTruthy()
    expect(errs(form({ ordered_date: '2026-13-45' }))['ordered_date']).toBeTruthy()
    expect(errs(form({ ordered_date: '2026-12-12' }))).toEqual({})
    expect(errs(form({ ordered_date: '' }), true)).toEqual({})
  })
  it('extra packing: needs valid lines, a manual price for an unpriced item, and a reason', () => {
    const tagLine = [{ packing_item_id: 'k4', quantity: '1' }]
    expect(errs(form({ extra_packing: [{ packing_item_id: 'k3', quantity: '2' }] }))).toEqual({})
    expect(errs(form({ extra_packing: [{ packing_item_id: '', quantity: '1' }] }))['extra_packing.0.packing_item_id']).toBeTruthy()
    expect(errs(form({ extra_packing: [{ packing_item_id: 'k3', quantity: '0' }] }))['extra_packing.0.quantity']).toBeTruthy()
    expect(errs(form({ extra_packing: [{ packing_item_id: 'k3', quantity: '1' }, { packing_item_id: 'k3', quantity: '1' }] }))['extra_packing.1.packing_item_id']).toMatch(/once/)
    expect(errs(form({ extra_packing: tagLine }))['extra_packing_manual']).toMatch(/No unit price/)
    expect(errs(form({ extra_packing: tagLine, extra_packing_manual: '250' }))['extra_packing_reason']).toBeTruthy()
    expect(errs(form({ extra_packing: tagLine, extra_packing_manual: '250', extra_packing_reason: 'Quoted' }))).toEqual({})
    expect(errs(form({ extra_packing: tagLine, extra_packing_manual: '-1' }))['extra_packing_manual']).toBeTruthy()
  })
  it('extra packing goes into the save payload as ids and quantities, with a manual amount only when needed', () => {
    const p = toSavePayload(form({ extra_packing: [{ packing_item_id: 'k3', quantity: '2' }] }), 2, tables, { editing: false })
    expect(p.order).toMatchObject({ extra_packing: [{ packing_item_id: 'k3', quantity: 2 }], extra_packing_manual_minor: null, extra_packing_reason: null })
    const m = toSavePayload(form({ extra_packing: [{ packing_item_id: 'k4', quantity: '1' }], extra_packing_manual: '250', extra_packing_reason: ' Quoted ' }), 2, tables, { editing: false })
    expect(m.order).toMatchObject({ extra_packing_manual_minor: 25000, extra_packing_reason: 'Quoted' })
    expect(toSavePayload(form(), 2, tables, { editing: true, legacy: true }).order).not.toHaveProperty('extra_packing')
  })
  it('other contact numbers: blank rows are ignored; filled ones must be valid, not repeated and not the main number', () => {
    expect(errs(form({ extra_contacts: [{ phone: '', label: '' }] }))).toEqual({})
    expect(errs(form({ extra_contacts: [{ phone: '0722222222', label: 'WhatsApp' }, { phone: '+94 71 333 3333', label: '' }] }))).toEqual({})
    expect(errs(form({ extra_contacts: [{ phone: 'abc', label: '' }] }))['extra_contacts.0.phone']).toMatch(/valid contact number/)
    expect(errs(form({ extra_contacts: [{ phone: '071 234 5678', label: '' }] }))['extra_contacts.0.phone']).toMatch(/already listed/)      // same as the main +94 71 234 5678
    expect(errs(form({ extra_contacts: [{ phone: '0722222222', label: '' }, { phone: '072 222 2222', label: '' }] }))['extra_contacts.1.phone']).toMatch(/already listed/)
    expect(errs(form({ extra_contacts: [{ phone: '0722222222', label: 'x'.repeat(31) }] }))['extra_contacts.0.label']).toBeTruthy()
    expect(errs(form({ extra_contacts: Array.from({ length: 5 }, (_, i) => ({ phone: `07200000${i}${i}0`, label: '' })) }))['extra_contacts']).toMatch(/Up to 4/)
  })
  it('other contact numbers go into the save payload trimmed, without blank rows, for legacy orders too', () => {
    const rows = [{ phone: ' 0722222222 ', label: ' WhatsApp ' }, { phone: '', label: 'ignored' }, { phone: '0713333333', label: '' }]
    const expected = [{ phone: '0722222222', label: 'WhatsApp' }, { phone: '0713333333', label: null }]
    expect(toSavePayload(form({ extra_contacts: rows }), 2, tables, { editing: false }).order).toMatchObject({ extra_contact_numbers: expected })
    expect(toSavePayload(form({ extra_contacts: rows }), 2, tables, { editing: true, legacy: true }).order).toMatchObject({ extra_contact_numbers: expected })
    expect(toSavePayload(form(), 2, tables, { editing: false }).order).toMatchObject({ extra_contact_numbers: [] })
  })
  it('legacy orders only validate their details', () => {
    expect(errs(form({ items: [], courier_partner_id: '', weight_kg: '' }), true, { legacy: true })).toEqual({})
    expect(errs(form({ items: [], customer_name: '' }), true, { legacy: true })).toHaveProperty('customer_name')
  })
  it('builds the save payload: ids, integer minor units, trimmed, no prices sent for catalog-priced parts', () => {
    const p = toSavePayload(form({ note: '  ', customer_name: ' Test Customer ', items: [item({ design_id: ' D-1 ' })] }), 2, tables, { editing: false })
    expect(p.order).toMatchObject({ customer_name: 'Test Customer', note: null, tracking_number: null, ordered_date: '2026-12-10', courier_partner_id: 'cp1', weight_kg: 1.5, courier_override_minor: null, courier_reason: null })
    expect(p.order).not.toHaveProperty('courier_charge_minor')
    expect(p.items[0]).toMatchObject({ variant_id: 'v1', size_id: 'z1', design_id: 'D-1', design_option: null, packing: [{ packing_item_id: 'k1', quantity: 2 }], tshirt_manual_minor: null, print_manual_minor: null, packaging_manual_minor: null, manual_reason: null })
    expect(p.items[0]).not.toHaveProperty('price_minor')
    expect(toSavePayload(form({ items: [item({ id: 'a', cancel: true })] }), 2, tables, { editing: true }).items[0]).toEqual({ id: 'a', cancel: true })
    expect(toSavePayload(form(), 2, tables, { editing: true }).order).not.toHaveProperty('ordered_date')
  })
  it('sends a manual amount only for the part that needs it, and the courier override with its reason', () => {
    const p = toSavePayload(form({ courier_override: '1,250.50', courier_reason: ' Hand delivery ', items: [item({ size_id: 'z2', tshirt_manual: '1500', print_manual: '999', manual_reason: ' Quoted ' })] }), 2, tables, { editing: false })
    expect(p.items[0]).toMatchObject({ tshirt_manual_minor: 150000, print_manual_minor: null, manual_reason: 'Quoted' })
    expect(p.order).toMatchObject({ courier_override_minor: 125050, courier_reason: 'Hand delivery' })
  })
  it('a legacy order saves details only', () => {
    const p = toSavePayload(form({ items: [] }), 2, tables, { editing: true, legacy: true })
    expect(p.items).toEqual([])
  })
})

describe('list params and search', () => {
  it('round-trips only non-default values and rejects junk', () => {
    expect(toSearchParams(DEFAULT_PARAMS).toString()).toBe('')
    const p = { ...DEFAULT_PARAMS, q: 'ord', status: 'ready' as const, payment: 'cod' as const, from: '2026-01-01', sort: 'order_total_minor' as const, dir: 'asc' as const, page: 3 }
    expect(parseListParams(toSearchParams(p))).toEqual(p)
    const junk = parseListParams(new URLSearchParams('status=hacked&payment=x&sort=password&from=nope&page=-4&dir=sideways'))
    expect(junk).toEqual(DEFAULT_PARAMS)
  })
  it('neutralises filter syntax and wildcards in the search box', () => {
    expect(cleanSearchText('a,b)(c"d\\e:f*g%h_i')).toBe('a b c d e f g h i')
    expect(searchFilter('   ')).toBeNull()
    expect(searchFilter('%,%')).toBeNull()
    expect(searchFilter('Ord 12')).toBe(['display_id', 'customer_name', 'contact_number', 'tracking_number'].map((c) => `${c}.ilike."*Ord 12*"`).join(','))
    expect(searchFilter('x),id.eq.1')).not.toMatch(/\),id/)
  })
  it('flags an inverted date range', () => {
    expect(rangeError({ from: '2026-02-01', to: '2026-01-01' })).toMatch(/after/)
    expect(rangeError({ from: '2026-01-01', to: '' })).toBeNull()
  })
})

describe('money input', () => {
  it('minorToInput round-trips with parseMoney', async () => {
    const { minorToInput } = await import('./totals')
    expect(minorToInput(250000, 2)).toBe('2500.00')
    expect(minorToInput(5, 2)).toBe('0.05')
    expect(minorToInput(7, 0)).toBe('7')
    expect(parseMoney(minorToInput(123456, 2), 2)).toBe(123456)
  })
})
