import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AvailabilityPanel } from '../inventory/AvailabilityPanel'
import { RecipePanel } from '../products/RecipePanel'
import type { SellableProduct } from '../products/api'
import type { Recipe, RecipeLine } from '../products/resolve'
import { adminProfile, fakeAuth, renderWithAuth } from '../test/utils'

// Fixture values are test data, not business data.
const db = vi.hoisted(() => ({ data: {} as Record<string, Record<string, unknown>[]>, inserts: [] as { table: string; values: unknown }[], rpcs: [] as { fn: string; args: unknown }[] }))
vi.mock('../lib/supabase', () => ({
  getSupabase: () => ({
    from: (table: string) => {
      const q: Record<string, unknown> = {}
      for (const m of ['order', 'is', 'eq', 'limit']) q[m] = () => q
      q.then = (f: (v: unknown) => unknown) => Promise.resolve({ data: db.data[table] ?? [], error: null }).then(f)
      return { select: () => q, insert: async (values: unknown) => { db.inserts.push({ table, values }); return { error: null } } }
    },
    rpc: async (fn: string, args: unknown) => { db.rpcs.push({ fn, args }); return { error: null } },
  }),
}))

const product = { id: 'sp1', design_id: 'd1', variant_id: 'v1', audience: 'unisex', name: 'Sample Product' } as SellableProduct
const lk = { gsm_options: [{ id: 'g1', label: '190' }], fabrics: [{ id: 'f1', name: 'Cotton' }], print_sizes: [{ id: 'ps1', print_type_id: 'pt1', name: 'A4' }], print_types: [], packing_items: [{ id: 'k1', name: 'Bag', per_order: false }, { id: 'k2', name: 'Courier bag', per_order: true }] }
const rec = (status: Recipe['status'], version = 1): Recipe => ({ id: `r${version}`, sellable_product_id: 'sp1', version, status, note: null, activated_at: status === 'draft' ? null : '2026-12-01' })
const L = (o: Partial<RecipeLine>): RecipeLine => ({ id: 'l', recipe_id: 'r1', input_kind: 'blank', gsm_id: 'g1', fabric_id: 'f1', print_size_id: null, packing_item_id: null, quantity: 1, basis: 'per_item', sort_order: 1, ...o })
const admin = () => fakeAuth({ status: 'signedIn', profile: adminProfile })

beforeEach(() => { db.inserts = []; db.rpcs = []; db.data = {} })

describe('RecipePanel', () => {
  it('shows the published recipe to everyone but only offers editing to admins', () => {
    const lines = [L({}), L({ id: 'b', input_kind: 'transfer', gsm_id: null, fabric_id: null, print_size_id: 'ps1', sort_order: 2 }), L({ id: 'c', input_kind: 'packing', gsm_id: null, fabric_id: null, packing_item_id: 'k2', basis: 'per_order', sort_order: 3 })]
    const { unmount } = renderWithAuth(<RecipePanel product={product} designPrintTypeId="pt1" recipes={[rec('active')]} lines={lines} lk={lk} isAdmin={false} />, admin())
    expect(screen.getByText('Version 1 published')).toBeInTheDocument()
    expect(screen.getByText(/190 GSM, Cotton/)).toBeInTheDocument()
    expect(screen.getByText(/A4 transfer of this design/)).toBeInTheDocument()
    expect(screen.getByText(/Courier bag/).closest('li')).toHaveTextContent('Once per order')
    expect(screen.queryByRole('button', { name: /Start/ })).not.toBeInTheDocument()
    unmount()
    renderWithAuth(<RecipePanel product={product} designPrintTypeId="pt1" recipes={[rec('active')]} lines={lines} lk={lk} isAdmin />, admin())
    expect(screen.getByRole('button', { name: 'Start a new version' })).toBeInTheDocument()
  })
  it('says a product with no recipe cannot be ordered yet', () => {
    renderWithAuth(<RecipePanel product={product} designPrintTypeId="pt1" recipes={[]} lines={[]} lk={lk} isAdmin={false} />, admin())
    expect(screen.getByText(/cannot be ordered/)).toBeInTheDocument()
    expect(screen.getByText(/An administrator adds it/)).toBeInTheDocument()
  })
  it('an admin saves a draft and publishes it; the server does the work and explains any refusal', async () => {
    renderWithAuth(<RecipePanel product={product} designPrintTypeId="pt1" recipes={[rec('draft')]} lines={[L({ recipe_id: 'r1', gsm_id: null, fabric_id: null })]} lk={lk} isAdmin />, admin())
    await userEvent.click(screen.getByRole('button', { name: 'Add packing' }))
    await userEvent.selectOptions(screen.getByLabelText('GSM'), 'g1')
    await userEvent.selectOptions(screen.getByLabelText('Fabric'), 'f1')
    await userEvent.selectOptions(screen.getByLabelText('Packing item'), 'k2')
    expect((screen.getByLabelText('Used') as HTMLSelectElement).value).toBe('per_order')      // follows how the item is set up
    await userEvent.click(screen.getByRole('button', { name: 'Publish this version' }))
    await waitFor(() => expect(db.rpcs.map((r) => r.fn)).toEqual(['save_recipe_lines', 'activate_recipe']))
    expect(db.rpcs[0]!.args).toMatchObject({ p_recipe: 'r1', p_lines: [{ input_kind: 'blank', gsm_id: 'g1', fabric_id: 'f1', quantity: 1 }, { input_kind: 'packing', packing_item_id: 'k2', basis: 'per_order', quantity: 1 }] })
    expect(await screen.findByText(/Published\. New orders use this version/)).toBeInTheDocument()
  })
})

describe('AvailabilityPanel', () => {
  const tables = { print_sizes: [{ id: 'ps1', print_type_id: 'pt1', name: 'A4' }], packing_items: [{ id: 'k1', name: 'Bag' }], product_variants: [], sizes: [], colors: [], gsm_options: [], fabrics: [] }
  beforeEach(() => {
    db.data = {
      designs: [{ id: 'd1', code: 'DES-0001', name: 'Sample Design', description: null, print_type_id: 'pt1', archived_at: null }], sellable_products: [], sellable_variants: [], product_images: [],
      stock_availability: [
        { stock_key: 'packing::::::::k1', kind: 'packing', on_hand: '10', reserved: '3', available: '7', inbound: '0', on_hold: '0' },
        { stock_key: 'transfer:d1:ps1', kind: 'transfer', on_hand: '1', reserved: '3', available: '-2', inbound: '0', on_hold: '0' },
      ],
    }
  })
  it('shows on hand, reserved, available, inbound and on hold, and flags short lines', async () => {
    renderWithAuth(<AvailabilityPanel tables={tables} today="2026-12-19" />, admin())
    expect(await screen.findByRole('rowheader', { name: 'Bag' })).toBeInTheDocument()
    const short = screen.getByRole('rowheader', { name: 'Print transfer · Sample Design · A4' }).closest('tr')!
    expect(short).toHaveTextContent('-2')
    expect(short).toHaveTextContent('Short')
    expect(screen.getByRole('columnheader', { name: 'On hold' })).toBeInTheDocument()
    await userEvent.click(screen.getByLabelText('Only lines that are short'))
    expect(screen.queryByRole('rowheader', { name: 'Bag' })).not.toBeInTheDocument()
  })
  it('receives print transfers by design and size, with plain validation', async () => {
    renderWithAuth(<AvailabilityPanel tables={tables} today="2026-12-19" />, admin())
    await screen.findByRole('rowheader', { name: 'Bag' })
    await userEvent.click(screen.getByRole('button', { name: 'Add transfers' }))
    expect(await screen.findByText('Choose a design.')).toBeInTheDocument()
    await userEvent.selectOptions(screen.getByLabelText('Design'), 'd1')
    await userEvent.selectOptions(screen.getByLabelText('Print size'), 'ps1')
    await userEvent.type(screen.getByLabelText('Quantity'), '12')
    await userEvent.click(screen.getByRole('button', { name: 'Add transfers' }))
    await waitFor(() => expect(db.inserts).toEqual([{ table: 'transfer_movements', values: { design_id: 'd1', print_size_id: 'ps1', quantity: 12, movement_type: 'receipt', moved_on: '2026-12-19' } }]))
  })
})
