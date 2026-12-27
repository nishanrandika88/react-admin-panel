import { describe, expect, it } from 'vitest'
import { checkRows, COLUMNS, readRows, resultCsv } from './rows'

const sheet = (...rows: Record<string, unknown>[]) => readRows([[...COLUMNS], ...rows.map((r) => COLUMNS.map((c) => r[c] ?? null))])
const first = {
  'Order ref': 'O1', 'Order date': new Date('2026-10-01T00:00:00Z'), 'Customer name': 'Test', 'Contact number': '0771234567', Address: '1 Road', Status: 'Completed', 'Payment type': 'Paid',
  'Tracking number': 'T1', 'Order packing': 'Card', Quantity: 2, Type: 'T-shirt > Oversize', Colour: 'Black', Size: 'M', GSM: 220, Fabric: 'Cotton',
  'Print 1 artwork': 'Tokyo', 'Print 1 size': 'A3', 'Print 1 location': 'Front', 'Item packing': 'Tag', 'Selling price each': 2200, 'Plain item cost each': 1150, 'Print 1 cost each': 300,
}
const ctx = { digits: 2, today: '2026-12-26' }
const costs = { tag: '20', card: '40' }

describe('order sheet', () => {
  it('adds up the exact cost of one item', () => {
    const r = checkRows(sheet(first), costs, ctx)
    expect([...r.errors]).toEqual([])
    expect(r.orders[0]).toMatchObject({ date: '2026-10-01', status: 'completed' })
    // 1150 plain item + 300 print + 20 tag + 40 card shared between 2 items
    expect(r.orders[0]!.items[0]).toMatchObject({ quantity: 2, cost_minor: 149000, blank_minor: 115000, price_minor: 220000, gsm: '220' })
  })

  it('prefers the cost written in the cell, and asks for one that is missing', () => {
    expect(checkRows(sheet({ ...first, 'Item packing': 'Tag=25' }), costs, ctx).orders[0]!.items[0]!.packing).toEqual([{ name: 'Tag', cost_minor: 2500 }])
    expect(checkRows(sheet({ ...first, 'Item packing': 'Pouch', 'Print 1 cost each': '' }), costs, ctx).errors.get(2)).toEqual(['Enter the Print 1 cost each.', 'Enter what one Pouch cost.'])
  })

  it('takes several contact numbers from one cell', () => {
    const r = checkRows(sheet({ ...first, 'Contact number': '0771234567; 0711234567 (WhatsApp) / 0112345678' }), costs, ctx)
    expect(r.orders[0]).toMatchObject({ contact_number: '0771234567', extra_contacts: [{ phone: '0711234567', label: 'WhatsApp' }, { phone: '0112345678', label: null }] })
    expect(checkRows(sheet({ ...first, 'Contact number': '0771234567; +94 77 123 4567' }), costs, ctx).errors.get(2)).toContain('A contact number is listed twice.')
  })

  it('marks the rows that need fixing and holds back that order only', () => {
    const r = checkRows(sheet(first, { 'Order ref': 'O2', ...{ Quantity: 1 } }, { ...first, 'Order ref': 'O3', 'Selling price each': 100, Colour: 'White' }), costs, ctx)
    expect(r.orders.map((o) => o.ref)).toEqual(['O1'])
    expect(r.errors.get(3)).toContain('Enter the Order date.')
    expect(r.errors.get(4)!.join(' ')).toMatch(/below the cost/)
  })

  it('needs no GSM or fabric for a category that has none', () => {
    const frock = { ...first, Type: 'Frocks > Midi', GSM: null, Fabric: null }
    expect(checkRows(sheet(frock), costs, ctx).errors.get(2)!.join(' ')).toMatch(/Enter the GSM.*untick Needs GSM/)
    const r = checkRows(sheet(frock), costs, { ...ctx, noGsm: new Set(['frocks']), noFabric: new Set(['frocks']) })
    expect(r.orders[0]!.items[0]).toMatchObject({ gsm: 'N/A', fabric: 'N/A' })
  })

  it('gives each print its own print type', () => {
    const two = { ...first, 'Print 1 type': 'DTF', 'Print 2 artwork': 'Logo', 'Print 2 size': 'A4', 'Print 2 location': 'Back', 'Print 2 type': 'High build', 'Print 2 cost each': 200, 'Selling price each': 3000 }
    expect(checkRows(sheet(two), costs, ctx).orders[0]!.items[0]!.prints.map((p) => p.print_type)).toEqual(['DTF', 'High build'])
  })

  it('still reads a sheet with the earlier column names', () => {
    const old: Record<string, string> = { 'Plain item cost each': 'Shirt cost each', 'Returned item': 'Returned shirt', 'Print 1 type': 'Print type' }
    const head = COLUMNS.filter((c) => c !== 'Print 2 type').map((c) => old[c] ?? c)
    const [row] = readRows([head, head.map((h) => (h === 'Shirt cost each' ? 1150 : h === 'Print type' ? 'DTF' : null)).map((v, i) => (head[i] === 'Order ref' ? 'O1' : v))])
    expect(row!.cells).toMatchObject({ 'Plain item cost each': '1150', 'Print 1 type': 'DTF', 'Print 2 type': 'DTF' })
  })

  it('refuses a file without the columns, and never writes a formula into the results', () => {
    expect(() => readRows([['Name']])).toThrow(/Missing columns/)
    expect(resultCsv(sheet({ ...first, Note: '=1+1' }), () => ['Ready', ''])).toContain(`"'=1+1"`)
  })
})
