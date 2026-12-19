import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { adminProfile, fakeAuth, renderWithAuth, staffProfile } from '../test/utils'
import { PriceListPage } from './PriceListPage'

// Fixture values are test data, not business data.
const db = vi.hoisted(() => ({
  data: {} as Record<string, Record<string, unknown>[]>,
  writes: [] as { kind: string; table: string; id?: string; values: unknown }[],
  writeError: null as null | { code?: string; message?: string; hint?: string },
}))
vi.mock('../lib/supabase', () => ({
  getSupabase: () => ({
    from: (table: string) => {
      const q = { order: () => q, single: async () => ({ data: { currency_code: 'LKR', currency_minor_digits: 2, margin_percent: '30.00' }, error: null }), then: (f: (v: unknown) => unknown) => Promise.resolve({ data: db.data[table] ?? [], error: null }).then(f) }
      return {
        select: () => q,
        insert: async (values: unknown) => { db.writes.push({ kind: 'insert', table, values }); return { error: db.writeError } },
        update: (values: unknown) => ({ eq: (_c: string, id: string) => ({ select: async () => { db.writes.push({ kind: 'update', table, id, values }); return db.writeError ? { data: null, error: db.writeError } : { data: [{ id }], error: null } } }) }),
      }
    },
  }),
}))

beforeEach(() => {
  db.writes = []; db.writeError = null
  db.data = {
    products: [{ id: 'p1', name: 'Prod A' }],
    product_variants: [{ id: 'v1', product_id: 'p1', name: 'Type X', sort_order: 1, archived_at: null }],
    sizes: [{ id: 'z1', variant_id: 'v1', label: 'S', sort_order: 1, archived_at: null }, { id: 'z2', variant_id: 'v1', label: 'M', sort_order: 2, archived_at: null }],
    colors: [{ id: 'c1', name: 'Sand', archived_at: null }, { id: 'c2', name: 'Ink', archived_at: null }],
    gsm_options: [{ id: 'g1', label: '190', sort_order: 1, archived_at: null }],
    fabrics: [{ id: 'f1', name: 'Cotton', sort_order: 1, archived_at: null }],
    tshirt_prices: [{ id: 'tp1', product_id: 'p1', variant_id: 'v1', color_id: 'c1', gsm_id: 'g1', fabric_id: 'f1', size_id: 'z1', price_minor: '150000', archived_at: null }],
    print_types: [{ id: 'pt1', name: 'DTF', is_none: false, sort_order: 1, archived_at: null }, { id: 'pt0', name: 'No print', is_none: true, sort_order: 2, archived_at: null }],
    print_sizes: [{ id: 'ps1', print_type_id: 'pt1', name: 'A4', sort_order: 1, archived_at: null }],
    print_prices: [],
    packing_items: [{ id: 'k1', name: 'Bag', unit_price_minor: null, sort_order: 1, archived_at: null }, { id: 'k2', name: 'Tag', unit_price_minor: '250', sort_order: 2, archived_at: null }],
  }
})
const admin = () => fakeAuth({ status: 'signedIn', profile: adminProfile })
const staff = () => fakeAuth({ status: 'signedIn', profile: staffProfile })
const tab = (n: string) => userEvent.click(screen.getByRole('button', { name: n }))
const cell = (n: string) => screen.getByLabelText(n)

describe('PriceListPage', () => {
  it('staff can read prices but cannot edit', async () => {
    renderWithAuth(<PriceListPage />, staff())
    expect(await screen.findByText('LKR 1500.00')).toBeInTheDocument()
    expect(screen.getAllByText('No price').length).toBeGreaterThan(0)
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Save/ })).not.toBeInTheDocument()
  })

  it('shows existing prices in a colour x size grid and saves only the cells that changed', async () => {
    renderWithAuth(<PriceListPage />, admin())
    expect(await screen.findByLabelText('Sand S price')).toHaveValue('1500.00')
    expect(cell('Sand M price')).toHaveValue('')
    await userEvent.type(cell('Sand M price'), '1,600')
    await userEvent.type(cell('Ink S price'), '1450.50')
    await userEvent.clear(cell('Sand S price')); await userEvent.type(cell('Sand S price'), '1550')
    await userEvent.click(screen.getByRole('button', { name: 'Save 3 prices' }))
    await waitFor(() => expect(db.writes).toHaveLength(3))
    expect(db.writes).toEqual(expect.arrayContaining([
      { kind: 'update', table: 'tshirt_prices', id: 'tp1', values: { price_minor: 155000 } },
      { kind: 'insert', table: 'tshirt_prices', values: { product_id: 'p1', variant_id: 'v1', color_id: 'c1', gsm_id: 'g1', fabric_id: 'f1', size_id: 'z2', price_minor: 160000 } },
      { kind: 'insert', table: 'tshirt_prices', values: { product_id: 'p1', variant_id: 'v1', color_id: 'c2', gsm_id: 'g1', fabric_id: 'f1', size_id: 'z1', price_minor: 145050 } },
    ]))
    expect(await screen.findByRole('status')).toHaveTextContent('Saved')
  })

  it('clearing a price deactivates it instead of deleting; an invalid amount blocks saving', async () => {
    renderWithAuth(<PriceListPage />, admin())
    await screen.findByLabelText('Sand S price')
    await userEvent.type(cell('Ink M price'), '-5')
    expect(screen.getByRole('alert')).toHaveTextContent('Fix the highlighted prices')
    expect(screen.getByRole('button', { name: 'Save prices' })).toBeDisabled()
    await userEvent.clear(cell('Ink M price'))
    await userEvent.clear(cell('Sand S price'))
    await userEvent.click(screen.getByRole('button', { name: 'Save 1 price' }))
    await waitFor(() => expect(db.writes.at(-1)).toMatchObject({ kind: 'update', table: 'tshirt_prices', id: 'tp1', values: { archived_at: expect.any(String) } }))
  })

  it('"Fill" copies a column\'s first price into its empty cells only', async () => {
    renderWithAuth(<PriceListPage />, admin())
    await screen.findByLabelText('Sand S price')
    await userEvent.type(cell('Ink S price'), '99')
    await userEvent.click(screen.getByRole('button', { name: 'Fill empty cells in the S column' }))
    expect(cell('Ink S price')).toHaveValue('99')
    expect(cell('Sand S price')).toHaveValue('1500.00')
    await userEvent.click(screen.getByRole('button', { name: 'Fill empty cells in the M column' }))   // nothing to copy: unchanged
    expect(cell('Sand M price')).toHaveValue('')
  })

  it('a server error is shown and the typed prices stay', async () => {
    db.writeError = { hint: 'user', message: 'Only an admin can change this.' }
    renderWithAuth(<PriceListPage />, admin())
    await userEvent.type(await screen.findByLabelText('Sand M price'), '10')
    await userEvent.click(screen.getByRole('button', { name: 'Save 1 price' }))
    expect(await screen.findByText(/stopped: Only an admin can change this/)).toBeInTheDocument()
    expect(cell('Sand M price')).toHaveValue('10')
  })

  it('print prices are per print type and size; "no print" has no grid', async () => {
    renderWithAuth(<PriceListPage />, admin())
    await screen.findByLabelText('Sand S price')
    await tab('Prints')
    expect(screen.queryByRole('heading', { name: 'No print' })).not.toBeInTheDocument()
    await userEvent.type(await screen.findByLabelText('Price A4 price'), '500')
    await userEvent.click(screen.getByRole('button', { name: 'Save 1 price' }))
    await waitFor(() => expect(db.writes.at(-1)).toEqual({ kind: 'insert', table: 'print_prices', values: { print_type_id: 'pt1', print_size_id: 'ps1', price_minor: 50000 } }))
  })

  it('packing prices: set, change and clear the price charged', async () => {
    renderWithAuth(<PriceListPage />, admin())
    await screen.findByLabelText('Sand S price')
    await tab('Packing')
    expect(await screen.findByLabelText('Tag Price charged per unit price')).toHaveValue('2.50')
    await userEvent.type(screen.getByLabelText('Bag Price charged per unit price'), '12')
    await userEvent.clear(screen.getByLabelText('Tag Price charged per unit price'))
    await userEvent.click(screen.getByRole('button', { name: 'Save 2 prices' }))
    await waitFor(() => expect(db.writes).toHaveLength(2))
    expect(db.writes).toEqual(expect.arrayContaining([
      { kind: 'update', table: 'packing_items', id: 'k1', values: { unit_price_minor: 1200 } },
      { kind: 'update', table: 'packing_items', id: 'k2', values: { unit_price_minor: null } },
    ]))
    void within
  })

  it('shows the History tab to admins only', async () => {
    const a = renderWithAuth(<PriceListPage />, admin())
    expect(await screen.findByRole('button', { name: 'History' })).toBeInTheDocument()
    a.unmount()
    renderWithAuth(<PriceListPage />, staff())
    await screen.findByRole('button', { name: 'Prints' })
    expect(screen.queryByRole('button', { name: 'History' })).toBeNull()
  })
})
