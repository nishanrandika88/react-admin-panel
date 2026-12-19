import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { blankOrder, blankProductItem, OrderForm } from './OrderForm'
import type { ProductCatalog } from './ProductLine'
import { tables } from './testFixtures'
import { toSavePayload, type OrderFormValues } from './validation'

// Fixture names and prices are test data, not business data.
const catalog = (over: Partial<ProductCatalog> = {}): ProductCatalog => ({
  designs: [{ id: 'd1', code: 'DES-0001', name: 'Sample Design', description: null, print_type_id: 'pt1', archived_at: null }],
  products: [{ id: 'sp1', design_id: 'd1', variant_id: 'v1', audience: 'unisex', name: 'Sample Design · Type One · Unisex', description: null, archived_at: null }],
  variants: [{ id: 'sv1', sku: 'SKU-000001', sellable_product_id: 'sp1', variant_id: 'v1', color_id: 'c1', size_id: 'z1', archived_at: null }],
  recipes: [{ id: 'r1', sellable_product_id: 'sp1', version: 1, status: 'active', note: null, activated_at: '2026-12-01' }],
  lines: [
    { id: 'l1', recipe_id: 'r1', input_kind: 'blank', gsm_id: 'g1', fabric_id: 'f1', print_size_id: null, packing_item_id: null, quantity: 1, basis: 'per_item', sort_order: 1 },
    { id: 'l2', recipe_id: 'r1', input_kind: 'transfer', gsm_id: null, fabric_id: null, print_size_id: 'ps1', packing_item_id: null, quantity: 1, basis: 'per_item', sort_order: 2 },
    { id: 'l3', recipe_id: 'r1', input_kind: 'packing', gsm_id: null, fabric_id: null, print_size_id: null, packing_item_id: 'k1', quantity: 1, basis: 'per_item', sort_order: 3 },
  ], ...over,
})

function setup(c: ProductCatalog, availability?: Map<string, number>, onSubmit: (v: OrderFormValues) => Promise<void> = async () => {}) {
  const defaults = { ...blankOrder('2026-12-12', tables), items: [blankProductItem(tables)] }
  render(<OrderForm mode="create" defaults={defaults} tables={tables} marginPercent={30} today="2026-12-12" currency={{ code: 'LKR', digits: 2 }}
    catalog={c} availability={availability} onSubmit={onSubmit} onCancel={() => {}} />)
}
const line = () => screen.getByRole('group', { name: 'Item 1' })
async function choose(c = within(line())) {
  await userEvent.selectOptions(c.getByLabelText('Design'), 'd1')
  await userEvent.selectOptions(c.getByLabelText('Product'), 'sp1')
  await userEvent.selectOptions(c.getByLabelText('Colour'), 'c1')
  await userEvent.selectOptions(c.getByLabelText('Size'), 'z1')
}

describe('product-based order line', () => {
  it('walks design > product > colour > size, then asks for the print location and prices the line from the recipe', async () => {
    setup(catalog())
    const c = within(line())
    expect(c.getByLabelText('Product')).toBeDisabled()
    await choose(c)
    await userEvent.selectOptions(await c.findByLabelText('Print location'), 'pl1')
    expect(c.getByText('Item price').closest('div')).toHaveTextContent(/2,?510\.00/)       // 2000.00 garment + 500.00 print + 10.00 packaging
  })
  it('only offers designs that have a published recipe, and says why when a product cannot be ordered', async () => {
    setup(catalog({ recipes: [] }))
    expect(within(line()).getByLabelText('Design')).toHaveTextContent('No design is ready to order yet')
  })
  it('warns about a shortage but never blocks saving', async () => {
    const submit = vi.fn(async () => {})
    setup(catalog(), new Map([['blank:v1:c1:g1:f1:z1:::', 0], ['transfer:d1:ps1', 0], ['packing::::::::k1', 5]]), submit)
    await choose()
    await userEvent.selectOptions(await within(line()).findByLabelText('Print location'), 'pl1')
    const note = (await screen.findByText(/Not enough in stock/)).closest('p')!
    expect(note).toHaveTextContent('blank garment (need 1, available 0)')
    expect(note).toHaveTextContent('print transfer (need 1, available 0)')
    expect(note).not.toHaveTextContent('Bag')
    expect(note).toHaveTextContent('You can still save the order')
    await userEvent.type(screen.getByLabelText('Customer name'), 'Test Customer')
    await userEvent.type(screen.getByLabelText('Contact number'), '+94 71 234 5678')
    await userEvent.type(screen.getByLabelText('Delivery address'), '1 Placeholder Rd')
    await userEvent.selectOptions(screen.getByLabelText('Courier partner'), 'cp1')
    await userEvent.selectOptions(screen.getByLabelText('Lane'), 'cl1')
    await userEvent.selectOptions(screen.getByLabelText('Delivery category'), 'cc1')
    await userEvent.type(screen.getByLabelText('Parcel weight (kg)'), '1.5')
    await userEvent.click(screen.getByRole('button', { name: 'Create order' }))
    await waitFor(() => expect(submit).toHaveBeenCalled())
    const values = (submit.mock.calls[0] as unknown as [OrderFormValues])[0]
    const { items } = toSavePayload(values, 2, tables, { editing: false })
    expect(items[0]).toMatchObject({ sellable_variant_id: 'sv1', gsm_id: 'g1', fabric_id: 'f1', print_size_id: 'ps1', print_location_id: 'pl1', design_id: 'DES-0001', design_source: 'in_store', packing: [{ packing_item_id: 'k1', quantity: 1 }] })
  })
  it('refuses to save while no product, colour and size is chosen', async () => {
    const submit = vi.fn(async () => {})
    setup(catalog(), undefined, submit)
    await userEvent.click(screen.getByRole('button', { name: 'Create order' }))
    expect(await screen.findByText('Choose a product, colour and size.')).toBeInTheDocument()
    expect(submit).not.toHaveBeenCalled()
  })
  it('keeps the older custom-garment line available as an advanced option', async () => {
    setup(catalog())
    await userEvent.click(screen.getByRole('button', { name: /Add a custom garment/ }))
    expect(screen.getByRole('group', { name: 'Item 2' })).toHaveTextContent('Garment')
    expect(within(screen.getByRole('group', { name: 'Item 2' })).getByLabelText('Product type')).toBeInTheDocument()
  })
})
