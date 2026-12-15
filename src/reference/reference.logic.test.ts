import { describe, expect, it } from 'vitest'
import { validateComposition } from './composition'
import { formatInches, parseInches } from './fractions'
import { courierCharge, extraKg, marginMinor, orderTotal, packagingTotal, printPrice, tshirtPrice, type CourierRateRow, type TshirtPriceRow } from './pricing'

describe('fraction parsing', () => {
  it.each([
    ['19 3/4', 19.75], ['20 3/4', 20.75], ['27 1/2', 27.5], ['9 3/8', 9.375], ['9 5/8', 9.625], ['10 5/8', 10.625],
    ['9', 9], ['20', 20], ['19.75', 19.75], ['3/4', 0.75], ['19-3/4', 19.75], ['  19   3/4 ', 19.75], ['9 1/16', 9.0625], ['1 2/4', 1.5],
  ])('parses %j as %d', (s, n) => expect(parseInches(s)).toBeCloseTo(n, 6))
  it.each(['', 'abc', '0', '-5', '19 3/5', '19 7/4', '1/0', '1/3', '1000', '19.12345', '19,5', '3/4/5', '9 3 / 8'])('rejects %j', (s) => expect(parseInches(s)).toBeNull())
  it('shows mixed fractions, exact to 1/16, decimals otherwise', () => {
    expect(formatInches(19.75)).toBe('19 3/4')
    expect(formatInches(9.375)).toBe('9 3/8')
    expect(formatInches(10.625)).toBe('10 5/8')
    expect(formatInches(20)).toBe('20')
    expect(formatInches(0.5)).toBe('1/2')
    expect(formatInches(9.0625)).toBe('9 1/16')
    expect(formatInches(9.3)).toBe('9.3')
  })
  it('round-trips every value in the owner-provided data', () => {
    for (const v of [19.75, 20.75, 21.75, 22.75, 20, 21, 22, 23, 27.5, 28.5, 29.5, 30.5, 9, 9.375, 9.625, 10.625]) expect(parseInches(formatInches(v))).toBe(v)
  })
})

describe('composition must total 100', () => {
  const l = (...p: (string | number)[]) => p.map((percent, i) => ({ material_id: `m${i}`, percent }))
  it('accepts the three owner compositions', () => {
    expect(validateComposition(l(65, 35))).toEqual({ ok: true, sum: 100 })
    expect(validateComposition(l(100))).toEqual({ ok: true, sum: 100 })
    expect(validateComposition(l(20, 80))).toEqual({ ok: true, sum: 100 })
  })
  it('uses exact decimal math', () => expect(validateComposition(l('33.33', '66.67')).ok).toBe(true))
  it('rejects under, over, zero, negative, junk, empty and repeats', () => {
    expect(validateComposition(l(60, 30))).toMatchObject({ ok: false, sum: 90, error: expect.stringContaining('90%') })
    expect(validateComposition(l(70, 40))).toMatchObject({ ok: false, sum: 110 })
    expect(validateComposition(l(0, 100)).ok).toBe(false)
    expect(validateComposition(l(-5, 105)).ok).toBe(false)
    expect(validateComposition(l('abc', 100)).ok).toBe(false)
    expect(validateComposition(l('50.555', '49.445')).ok).toBe(false)
    expect(validateComposition([]).ok).toBe(false)
    expect(validateComposition([{ material_id: 'a', percent: 50 }, { material_id: 'a', percent: 50 }])).toMatchObject({ ok: false, error: expect.stringContaining('only once') })
    expect(validateComposition([{ material_id: '', percent: 100 }]).ok).toBe(false)
  })
})

describe('price and rate lookup', () => {
  // Test fixtures, not business data.
  const row = (o: Partial<TshirtPriceRow> = {}): TshirtPriceRow => ({ variant_id: 'v', color_id: 'c', gsm_id: 'g', fabric_id: 'f', size_id: 's', price_minor: 150000, archived_at: null, ...o })
  const key = { variantId: 'v', colorId: 'c', gsmId: 'g', fabricId: 'f', sizeId: 's' }

  it('t-shirt: exact combination only; any differing part or an archived row is missing', () => {
    expect(tshirtPrice([row()], key)).toEqual({ status: 'ok', priceMinor: 150000 })
    for (const k of ['variantId', 'colorId', 'gsmId', 'fabricId', 'sizeId'] as const) expect(tshirtPrice([row()], { ...key, [k]: 'other' }).status).toBe('missing')
    expect(tshirtPrice([row({ archived_at: '2026-01-01' })], key).status).toBe('missing')
    expect(tshirtPrice([], key)).toMatchObject({ status: 'missing', message: expect.stringContaining('manual price with a reason') })
  })
  it('print: type + size; no print is 0; location is not an input; unknown size is missing', () => {
    const types = [{ id: 'dtf', is_none: false }, { id: 'none', is_none: true }]
    const prices = [{ print_type_id: 'dtf', print_size_id: 'a4', price_minor: 50000, archived_at: null }]
    expect(printPrice(types, prices, 'dtf', 'a4')).toEqual({ status: 'ok', priceMinor: 50000 })
    expect(printPrice(types, prices, 'none', null)).toEqual({ status: 'ok', priceMinor: 0 })
    expect(printPrice(types, prices, 'dtf', 'a3').status).toBe('missing')
    expect(printPrice(types, prices, 'dtf', null).status).toBe('missing')
    expect(printPrice(types, prices, 'zzz', 'a4').status).toBe('missing')
  })
  it('packaging: sum of unit price x quantity; reports items with no price', () => {
    expect(packagingTotal([{ name: 'tag', unit_price_minor: 500, quantity: 2 }, { name: 'bag', unit_price_minor: 1200, quantity: 1 }])).toEqual({ status: 'ok', totalMinor: 2200 })
    expect(packagingTotal([{ name: 'tag', unit_price_minor: null, quantity: 0 }])).toEqual({ status: 'ok', totalMinor: 0 })   // unused item with no price is fine
    expect(packagingTotal([{ name: 'tag', unit_price_minor: null, quantity: 1 }, { name: 'bag', unit_price_minor: null, quantity: 3 }])).toMatchObject({ status: 'missing', items: ['tag', 'bag'] })
  })

  const rate = (o: Partial<CourierRateRow> = {}): CourierRateRow => ({ partner_id: 'p', lane_id: 'dom', category_id: 'c1', first_kg_minor: 40000, additional_kg_minor: 10000, archived_at: null, ...o })
  const q = { partnerId: 'p', laneId: 'dom', categoryId: 'c1' }
  it('extra kilograms are rounded up to a whole kg', () => {
    expect([0.5, 1, 1.001, 1.5, 2, 2.2, 3].map(extraKg)).toEqual([0, 0, 1, 1, 1, 2, 2])
  })
  it('courier: first kg + additional kg x extra kg (owner example 400 / 100)', () => {
    const c = (w: number) => courierCharge([rate()], { ...q, weightKg: w })
    expect(c(1)).toMatchObject({ status: 'ok', chargeMinor: 40000, extraKg: 0 })
    expect(c(0.3)).toMatchObject({ chargeMinor: 40000 })
    expect(c(2.5)).toMatchObject({ chargeMinor: 40000 + 2 * 10000, extraKg: 2 })
    expect(c(3)).toMatchObject({ chargeMinor: 60000 })
  })
  it('courier: missing, unset (air) and archived rates are reported, not guessed', () => {
    expect(courierCharge([rate()], { ...q, laneId: 'air', weightKg: 1 }).status).toBe('missing')
    expect(courierCharge([rate({ first_kg_minor: null, additional_kg_minor: null })], { ...q, weightKg: 1 }).status).toBe('missing')
    expect(courierCharge([rate({ additional_kg_minor: null })], { ...q, weightKg: 1 }).status).toBe('missing')
    expect(courierCharge([rate({ archived_at: 'x' })], { ...q, weightKg: 1 }).status).toBe('missing')
  })
  it('courier: weight must be positive; override needs a reason and a non-negative amount, and works without a rate', () => {
    for (const w of [0, -1, NaN]) expect(courierCharge([rate()], { ...q, weightKg: w }).status).toBe('invalid')
    expect(courierCharge([], { ...q, weightKg: 1, override: { amountMinor: 55000, reason: '  ' } }).status).toBe('invalid')
    expect(courierCharge([], { ...q, weightKg: 1, override: { amountMinor: -1, reason: 'x' } }).status).toBe('invalid')
    expect(courierCharge([], { ...q, weightKg: 1, override: { amountMinor: 55000, reason: ' special ' } })).toEqual({ status: 'ok', source: 'override', chargeMinor: 55000, reason: 'special' })
  })
  it('margin is a percentage of the subtotal, half-up, integer math; total = subtotal + margin + courier', () => {
    expect(marginMinor(100000, 30)).toBe(30000)
    expect(marginMinor(333, 30)).toBe(100)       // 99.9 -> 100
    expect(marginMinor(335, 30)).toBe(101)       // 100.5 -> 101
    expect(marginMinor(100000, 12.5)).toBe(12500)
    expect(marginMinor(0, 30)).toBe(0)
    const t = orderTotal([{ tshirtMinor: 150000, printMinor: 50000, packagingMinor: 5000 }, { tshirtMinor: 150000, printMinor: 0, packagingMinor: 5000 }], 30, 40000)
    expect(t).toEqual({ subtotalMinor: 360000, marginMinor: 108000, courierMinor: 40000, totalMinor: 508000 })
  })
})
