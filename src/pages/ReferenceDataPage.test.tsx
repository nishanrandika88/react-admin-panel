import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { adminProfile, fakeAuth, renderWithAuth, staffProfile } from '../test/utils'
import { ReferenceDataPage } from './ReferenceDataPage'

// Fixture values are test data, not business data.
const db = vi.hoisted(() => ({
  data: {} as Record<string, Record<string, unknown>[]>,
  settings: { currency_code: 'LKR', currency_minor_digits: 2, margin_percent: '30.00' } as Record<string, unknown>,
  fail: false,
  writes: [] as { kind: string; table: string; values: unknown }[],
  rpc: [] as { fn: string; args: unknown }[],
  writeError: null as null | { code?: string; message?: string; hint?: string },
}))

vi.mock('../lib/supabase', () => ({
  getSupabase: () => ({
    from: (table: string) => {
      const res = () => db.fail ? { data: null, error: { message: 'x' } } : { data: db.data[table] ?? [], error: null }
      const q = { order: () => q, single: async () => ({ data: db.settings, error: db.fail ? { message: 'x' } : null }), then: (f: (v: unknown) => unknown) => Promise.resolve(res()).then(f) }
      return {
        select: () => q,
        insert: async (values: unknown) => { db.writes.push({ kind: 'insert', table, values }); return { error: db.writeError } },
        upsert: async (values: unknown) => { db.writes.push({ kind: 'upsert', table, values }); return { error: db.writeError } },
        update: (values: unknown) => ({ eq: () => ({ select: async () => { db.writes.push({ kind: 'update', table, values }); return db.writeError ? { data: null, error: db.writeError } : { data: [{ id: 'x' }], error: null } } }) }),
      }
    },
    rpc: async (fn: string, args: unknown) => { db.rpc.push({ fn, args }); return { error: db.writeError } },
  }),
}))

beforeEach(() => {
  db.fail = false; db.writes = []; db.rpc = []; db.writeError = null
  db.settings = { currency_code: 'LKR', currency_minor_digits: 2, margin_percent: '30.00' }
  db.data = {
    categories: [{ id: 'k1', name: 'cat one', sort_order: 1, archived_at: null }, { id: 'k2', name: 'cat old', sort_order: 2, archived_at: '2026-01-01' }],
    products: [{ id: 'p1', name: 'Prod A', sort_order: 1, archived_at: null }],
    product_variants: [{ id: 'v1', product_id: 'p1', name: 'Type X', sort_order: 1, archived_at: null }],
    sizes: [{ id: 'z1', product_id: 'p1', variant_id: 'v1', label: 'S', sort_order: 1, archived_at: null }, { id: 'z2', product_id: 'p1', variant_id: 'v1', label: 'M', sort_order: 2, archived_at: null }],
    measurement_types: [{ id: 't1', name: 'chest', sort_order: 1, archived_at: null }],
    measurements: [{ id: 'm1', variant_id: 'v1', size_id: 'z1', type_id: 't1', value_in: '19.7500', archived_at: null }],
    materials: [{ id: 'mat1', name: 'fibre one' }, { id: 'mat2', name: 'fibre two' }],
    fabrics: [{ id: 'f1', name: 'Fabric A', sort_order: 1, archived_at: null }],
    fabric_compositions: [{ id: 'c1', fabric_id: 'f1', material_id: 'mat1', percent: '65.00', archived_at: null }, { id: 'c2', fabric_id: 'f1', material_id: 'mat2', percent: '35.00', archived_at: null }],
    packing_items: [{ id: 'pk1', name: 'Bag', group_name: 'Bag', variant: null, unit_price_minor: null, sort_order: 1, archived_at: null }],
    suppliers: [], colors: [], gsm_options: [], importers: [], print_types: [], print_sizes: [], print_locations: [],
    courier_partners: [{ id: 'cp1', name: 'Partner A', sort_order: 1, archived_at: null }], courier_lanes: [{ id: 'cl1', name: 'Lane A', sort_order: 1, archived_at: null }],
    courier_categories: [{ id: 'cc1', name: 'Zone A', sort_order: 1, archived_at: null }],
    courier_rates: [{ id: 'cr1', partner_id: 'cp1', lane_id: 'cl1', category_id: 'cc1', first_kg_minor: null, additional_kg_minor: null, note: null, archived_at: null }], tshirt_prices: [], print_prices: [],
  }
})
const admin = () => fakeAuth({ status: 'signedIn', profile: adminProfile })
const staff = () => fakeAuth({ status: 'signedIn', profile: staffProfile })
const tab = (n: string) => userEvent.click(screen.getByRole('button', { name: n }))
/** the page opens on Categories; the tests that use the plain list of names switch to Audiences */
const openAudiences = async () => { await screen.findByRole('cell', { name: 'Prod A' }); await tab('Audiences'); await screen.findByRole('cell', { name: 'cat one' }) }

describe('ReferenceDataPage', () => {
  it('staff can read but see no edit controls', async () => {
    renderWithAuth(<ReferenceDataPage />, staff())
    await openAudiences()
    expect(screen.queryByRole('button', { name: /Add audience|Deactivate|Edit/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Margin' })).not.toBeInTheDocument()   // the margin lives in Settings now
  })

  it('hides deactivated entries until asked, and labels them', async () => {
    renderWithAuth(<ReferenceDataPage />, admin())
    await openAudiences()
    expect(screen.queryByRole('cell', { name: 'cat old' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('checkbox', { name: /Show 1 deactivated/ }))
    expect(screen.getByRole('cell', { name: 'cat old' }).closest('tr')).toHaveTextContent('Deactivated')
    expect(screen.getByRole('button', { name: /Reactivate/ })).toBeInTheDocument()
  })

  it('admin adds an entry; blank name is blocked inline; a server rejection keeps what was typed', async () => {
    renderWithAuth(<ReferenceDataPage />, admin())
    await openAudiences()
    await userEvent.click(screen.getByRole('button', { name: 'Add audience' }))
    expect(await screen.findByText('Enter name.')).toBeInTheDocument()
    expect(db.writes).toHaveLength(0)
    db.writeError = { code: '23505' }
    await userEvent.type(screen.getByLabelText('Name'), 'cat one')
    await userEvent.click(screen.getByRole('button', { name: 'Add audience' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('already exists')
    expect(screen.getByLabelText('Name')).toHaveValue('cat one')
    db.writeError = null
    await userEvent.clear(screen.getByLabelText('Name'))
    await userEvent.type(screen.getByLabelText('Name'), '  kids  ')
    await userEvent.click(screen.getByRole('button', { name: 'Add audience' }))
    await waitFor(() => expect(db.writes.at(-1)).toMatchObject({ kind: 'insert', table: 'categories', values: { name: 'kids', sort_order: 3 } }))
    await waitFor(() => expect(screen.getByLabelText('Name')).toHaveValue(''))
  })

  it('a category chooses its sizes, and needs GSM and fabric unless unticked', async () => {
    renderWithAuth(<ReferenceDataPage />, admin())
    await screen.findByRole('cell', { name: 'Prod A' })
    expect(screen.getByRole('cell', { name: 'All sizes' })).toBeInTheDocument()
    await userEvent.type(screen.getByLabelText('Name'), 'Frocks')
    await userEvent.click(screen.getByRole('checkbox', { name: 'M' }))
    expect(screen.getByRole('checkbox', { name: 'Needs GSM' })).toBeChecked()
    await userEvent.click(screen.getByRole('checkbox', { name: 'Needs GSM' }))
    await userEvent.click(screen.getByRole('button', { name: 'Add category' }))
    await waitFor(() => expect(db.writes.at(-1)).toMatchObject({ kind: 'insert', table: 'products', values: { name: 'Frocks', size_ids: ['z2'], needs_gsm: false, needs_fabric: true } }))
  })

  it('deactivating sets archived_at instead of deleting', async () => {
    renderWithAuth(<ReferenceDataPage />, admin())
    await openAudiences()
    await userEvent.click(screen.getByRole('button', { name: 'Deactivate cat one' }))
    await waitFor(() => expect(db.writes.at(-1)).toMatchObject({ kind: 'update', table: 'categories', values: { archived_at: expect.any(String) } }))
  })

  it('dependent choices: a size belongs to a product type; money is parsed to minor units', async () => {
    renderWithAuth(<ReferenceDataPage />, admin())
    await openAudiences()
    await tab('Courier')
    await userEvent.click(screen.getByRole('button', { name: 'Courier rates' }))
    await userEvent.click(await screen.findByRole('button', { name: /^Edit / }))
    await userEvent.type(screen.getByLabelText('First kg (LKR)'), '-5')
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(await screen.findByText(/Enter an amount of 0 or more/)).toBeInTheDocument()
    await userEvent.clear(screen.getByLabelText('First kg (LKR)'))
    await userEvent.type(screen.getByLabelText('First kg (LKR)'), '12.50')
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(db.writes.at(-1)).toMatchObject({ table: 'courier_rates', values: { first_kg_minor: 1250 } }))
  })

  it('packing items are definitions only: no price or stock fields', async () => {
    renderWithAuth(<ReferenceDataPage />, admin())
    await openAudiences()
    await tab('Packing')
    await userEvent.click(await screen.findByRole('button', { name: 'Edit Bag' }))
    expect(screen.getByLabelText('Item')).toBeInTheDocument()
    expect(screen.getByLabelText('Size / variation')).toBeInTheDocument()
    expect(screen.queryByRole('textbox', { name: /price/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('textbox', { name: /stock/i })).not.toBeInTheDocument()
    expect(screen.getByText(/Receive stock/)).toBeInTheDocument()
  })

  it('a size is added on its own, not tied to a product type', async () => {
    renderWithAuth(<ReferenceDataPage />, admin())
    await openAudiences()
    await tab('Sizes')
    await userEvent.type(await screen.findByLabelText('Size'), 'XL')
    expect(screen.queryByLabelText('Type')).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Add size' }))
    await waitFor(() => expect(db.writes.at(-1)).toMatchObject({ table: 'sizes', values: { label: 'XL' } }))
  })

  it('fabric composition: shows the total, blocks a bad sum, saves a valid one through the RPC', async () => {
    renderWithAuth(<ReferenceDataPage />, admin())
    await openAudiences()
    await tab('Fabric')
    await userEvent.click(await screen.findByRole('button', { name: 'Composition' }))
    expect(screen.getByText('fibre one 65% · fibre two 35%')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: /Edit composition/ }))
    await userEvent.clear(screen.getByLabelText('Percent 1'))
    await userEvent.type(screen.getByLabelText('Percent 1'), '60')
    expect(screen.getByRole('status')).toHaveTextContent('add up to 95%, not 100%')
    await userEvent.click(screen.getByRole('button', { name: 'Save composition' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('not 100%')
    expect(db.rpc).toHaveLength(0)
    expect(screen.getByLabelText('Percent 1')).toHaveValue('60')
    await userEvent.clear(screen.getByLabelText('Percent 2'))
    await userEvent.type(screen.getByLabelText('Percent 2'), '40')
    expect(screen.getByRole('status')).toHaveTextContent('Adds up to 100%')
    await userEvent.click(screen.getByRole('button', { name: 'Save composition' }))
    await waitFor(() => expect(db.rpc).toEqual([{ fn: 'save_fabric_composition', args: { p_fabric: 'f1', p_lines: [{ material_id: 'mat1', percent: 60 }, { material_id: 'mat2', percent: 40 }] } }]))
  })

  it('measurements show mixed fractions, accept fractions, and reject junk without losing input', async () => {
    renderWithAuth(<ReferenceDataPage />, admin())
    await openAudiences()
    await tab('Sizes')
    await userEvent.click(await screen.findByRole('button', { name: 'Measurements' }))
    await userEvent.selectOptions(screen.getByLabelText('Type'), 'v1')
    expect(screen.getByLabelText('S chest (inches)')).toHaveValue('19 3/4')
    const m = screen.getByLabelText('M chest (inches)')
    await userEvent.type(m, '9 3/7')
    await userEvent.click(screen.getByRole('button', { name: 'Save measurements' }))
    expect(await screen.findByText(/Use inches like/)).toBeInTheDocument()
    expect(m).toHaveValue('9 3/7')
    expect(db.writes).toHaveLength(0)
    await userEvent.clear(m)
    await userEvent.type(m, '20 3/8')
    await userEvent.click(screen.getByRole('button', { name: 'Save measurements' }))
    await waitFor(() => expect(db.writes.at(-1)).toMatchObject({ kind: 'upsert', table: 'measurements', values: [{ variant_id: 'v1', size_id: 'z2', type_id: 't1', value_in: 20.375, archived_at: null }] }))
  })

  it('shows an error state with retry', async () => {
    db.fail = true
    renderWithAuth(<ReferenceDataPage />, staff())
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load the reference data')
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument()
  })

  it('has an empty state', async () => {
    db.data.categories = []
    renderWithAuth(<ReferenceDataPage />, staff())
    await screen.findByRole('cell', { name: 'Prod A' }); await tab('Audiences')
    expect(await screen.findByText(/No audiences yet/)).toBeInTheDocument()
  })
})
