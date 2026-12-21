import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { blankKey, stockKey } from '../inventory/stock'
import { blankOrder, OrderForm } from './OrderForm'
import { form, item, tables } from './testFixtures'
import { priceKey } from './quote'
import type { OrderFormValues } from './validation'

// Fixture names and prices are test data, not business data. Margin used here: 30%.
function setup(over: { onSubmit?: (v: OrderFormValues) => Promise<void>; defaults?: OrderFormValues } = {}) {
  const onSubmit = over.onSubmit ?? vi.fn(async () => {})
  render(<OrderForm mode="create" defaults={over.defaults ?? blankOrder('2026-12-12')} tables={tables} marginPercent={30} today="2026-12-12"
    currency={{ code: 'LKR', digits: 2 }} onSubmit={onSubmit} onCancel={() => {}} />)
  return { onSubmit }
}
const print = (c: ReturnType<typeof within>, n = 1) => within(c.getByRole('group', { name: `Print ${n}` }))
const card = (n: number) => screen.getByRole('group', { name: `Item ${n}` })
const totals = () => screen.getByRole('status', { name: 'Totals' })

async function fillOrder() {
  await userEvent.type(screen.getByLabelText('Customer name'), 'Test Customer')
  await userEvent.type(screen.getByLabelText('Contact number'), '+94 71 234 5678')
  await userEvent.type(screen.getByLabelText('Delivery address'), '1 Placeholder Rd')
}
async function fillCourier(weight = '1.5') {
  await userEvent.selectOptions(screen.getByLabelText('Courier partner'), 'cp1')
  await userEvent.selectOptions(screen.getByLabelText('Shipping method'), 'cl1')
  await userEvent.selectOptions(screen.getByLabelText('Delivery area'), 'cc1')
  await userEvent.type(screen.getByLabelText('Parcel weight (kg)'), weight)
}
async function fillItem(n: number, size = 'z1') {
  const c = within(card(n))
  await userEvent.selectOptions(c.getByLabelText('Category'), 'p1')
  await userEvent.selectOptions(c.getByLabelText('Type'), 'v1')
  if (size !== 'z1') await userEvent.click(c.getByRole('button', { name: 'Show all options' }))   // an unpriced size is hidden until asked for
  await userEvent.selectOptions(c.getByLabelText('Colour'), 'c1')
  await userEvent.selectOptions(c.getByLabelText('GSM'), 'g1')
  await userEvent.selectOptions(c.getByLabelText('Fabric'), 'f1')
  await userEvent.selectOptions(c.getByLabelText('Size'), size)
  await userEvent.click(c.getByRole('button', { name: 'Add a print' }))
  await userEvent.selectOptions(print(c).getByLabelText('Artwork'), 'd1')
  await userEvent.selectOptions(print(c).getByLabelText('Print size'), 'ps1')
  await userEvent.selectOptions(print(c).getByLabelText('Location'), 'pl1')
}

describe('OrderForm', () => {
  it('sections collapse, keep what was typed, and a failed submit reopens the section with the problem', async () => {
    setup()
    await userEvent.type(screen.getByLabelText('Customer name'), 'Test Customer')
    const details = screen.getByRole('button', { name: 'Order details' })
    await userEvent.click(details)
    expect(details).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getByText('Test Customer')).toBeInTheDocument()          // the closed panel's summary
    await userEvent.click(screen.getByRole('button', { name: 'Create order' }))   // contact and address are still empty
    await waitFor(() => expect(details).toHaveAttribute('aria-expanded', 'true'))
    expect(screen.getByLabelText('Customer name')).toHaveValue('Test Customer')
    expect(totals()).toBeInTheDocument()                                        // totals are never collapsible
    expect(screen.queryByRole('button', { name: /^Totals/ })).not.toBeInTheDocument()
  })

  it('labels the courier reference clearly', () => {
    setup()
    expect(screen.getByLabelText('Courier tracking / consignment no.')).toBeInTheDocument()
  })

  it('offers only the choices that belong together, and resets a dependent choice when its parent changes', async () => {
    setup()
    const c = within(card(1))
    expect(c.getByLabelText('Type')).toBeDisabled()
    expect(c.getByLabelText('Size')).toBeDisabled()
    await userEvent.selectOptions(c.getByLabelText('Category'), 'p1')
    await userEvent.selectOptions(c.getByLabelText('Type'), 'v1')
    expect(within(c.getByLabelText('Size')).getAllByRole('option').map((o) => o.textContent)).toEqual(['Choose a size…', 'M'])   // only M has a price
    await userEvent.click(c.getByRole('button', { name: 'Show all options' }))
    expect(within(c.getByLabelText('Size')).getAllByRole('option').map((o) => o.textContent)).toEqual(['Choose a size…', 'L', 'M'])
    await userEvent.selectOptions(c.getByLabelText('Size'), 'z1')
    await userEvent.selectOptions(c.getByLabelText('Category'), 'p2')
    expect(c.getByLabelText('Type')).toHaveValue('')
    expect(c.getByLabelText('Size')).toBeDisabled()
    expect(c.getByLabelText('Size')).toHaveValue('')
    await userEvent.click(c.getByRole('button', { name: 'Add a print' }))
    expect(print(c).getByLabelText('Print size')).toBeDisabled()                     // choose the artwork first
    await userEvent.selectOptions(print(c).getByLabelText('Artwork'), 'd1')
    await userEvent.selectOptions(print(c).getByLabelText('Print size'), 'ps1')
    await userEvent.selectOptions(print(c).getByLabelText('Location'), 'pl1')
    await userEvent.selectOptions(print(c).getByLabelText('Print size'), 'ps2')      // another size: the place has to be chosen again
    expect(print(c).getByLabelText('Location')).toHaveValue('')
    await userEvent.click(c.getByRole('button', { name: 'Remove print 1' }))    // a plain shirt again
    expect(c.queryByRole('group', { name: 'Print 1' })).not.toBeInTheDocument()
  })

  it('shows the price breakdown and live totals: subtotal, margin, courier, total', async () => {
    const d = blankOrder('2026-12-12')
    d.items[0]!.packing = [{ packing_item_id: 'k1', quantity: '2' }]          // a saved line with 2 keeps its quantity box
    setup({ defaults: d })
    await fillItem(1)
    expect(within(card(1)).getByLabelText('Quantity of Bag')).toHaveValue('2')
    await fillCourier()
    expect(card(1)).toHaveTextContent('Item priceLKR 2,520.00')          // 2000 + 500 + 2 x 10
    expect(screen.getByText(/Courier charge:/)).toHaveTextContent('LKR 500.00')   // 400 + 1 extra kg x 100
    expect(totals()).toHaveTextContent('Subtotal (1 item)LKR 2,520.00')
    expect(totals()).toHaveTextContent('Margin (30%)LKR 756.00')
    expect(totals()).toHaveTextContent('Courier chargeLKR 500.00')
    expect(totals()).toHaveTextContent('Order totalLKR 3,776.00')
  })

  it('colours, GSMs, fabrics and sizes are limited to what has a price for the type, with a way to see all', async () => {
    setup()
    const c = within(card(1))
    await userEvent.selectOptions(c.getByLabelText('Category'), 'p1')
    await userEvent.selectOptions(c.getByLabelText('Type'), 'v1')
    const colours = () => within(c.getByLabelText('Colour')).getAllByRole('option').map((o) => o.textContent)
    expect(colours()).toEqual(['Choose a colour…', 'Sand'])            // Ink has no price for this type
    expect(c.getByText(/Showing only the sizes, colours, GSMs and fabrics that have a price/)).toBeInTheDocument()
    await userEvent.click(c.getByRole('button', { name: 'Show all options' }))
    expect(colours()).toEqual(['Choose a colour…', 'Ink', 'Sand'])
    await userEvent.click(c.getByRole('button', { name: 'Show priced options only' }))
    expect(colours()).toEqual(['Choose a colour…', 'Sand'])
  })

  it('a type with no prices at all offers everything and shows no filter note', async () => {
    setup()
    const c = within(card(1))
    await userEvent.selectOptions(c.getByLabelText('Category'), 'p2')
    await userEvent.selectOptions(c.getByLabelText('Type'), 'v2')
    expect(within(c.getByLabelText('Colour')).getAllByRole('option').map((o) => o.textContent)).toEqual(['Choose a colour…', 'Ink', 'Sand'])
    expect(c.queryByRole('button', { name: 'Show all options' })).not.toBeInTheDocument()
  })

  it('a missing price shows a clear message and asks for a manual price and reason instead of guessing', async () => {
    setup()
    await fillItem(1, 'z2')                                              // no price row for size L
    const c = within(card(1))
    expect(c.getByText(/No t-shirt price is set/)).toBeInTheDocument()
    expect(c.getByLabelText(/Manual t-shirt price/)).toBeInTheDocument()
    expect(card(1)).toHaveTextContent('Item priceNot complete yet')
    await userEvent.type(c.getByLabelText(/Manual t-shirt price/), '1500')
    expect(c.getByLabelText('Reason for the manual price')).toBeInTheDocument()
    expect(card(1)).toHaveTextContent('T-shirtLKR 1,500.00 (manual)')
    expect(c.queryByLabelText(/Manual print price/)).not.toBeInTheDocument()   // print has a catalog price
  })

  it('courier: a missing rate is explained, and a manual charge needs a reason', async () => {
    setup()
    await fillCourier('2')
    await userEvent.selectOptions(screen.getByLabelText('Delivery area'), '')
    expect(screen.getByText(/Choose the courier partner, shipping method and delivery area/)).toBeInTheDocument()
    await userEvent.type(screen.getByLabelText(/Manual courier charge/), '350')
    expect(screen.getByLabelText('Reason for the manual courier charge')).toBeInTheDocument()
    await userEvent.type(screen.getByLabelText('Reason for the manual courier charge'), 'Hand delivery')
    expect(screen.getByText(/Courier charge:/)).toHaveTextContent('LKR 350.00')
    expect(totals()).toHaveTextContent('Courier chargeLKR 350.00')
  })

  it('cancelled-before-save items do not count; the only item cannot be removed', async () => {
    setup()
    expect(screen.getByRole('button', { name: 'Remove item 1' })).toBeDisabled()
    await fillItem(1)
    await userEvent.click(screen.getByRole('button', { name: 'Add another item' }))
    await fillItem(2)
    expect(totals()).toHaveTextContent('Subtotal (2 items)LKR 5,000.00')
    await userEvent.click(screen.getByRole('button', { name: 'Remove item 2' }))
    expect(screen.queryByRole('group', { name: 'Item 2' })).not.toBeInTheDocument()
    expect(totals()).toHaveTextContent('Subtotal (1 item)LKR 2,500.00')
  })

  it('adds, labels and removes other contact numbers (up to 4) and sends them with the order', async () => {
    const { onSubmit } = setup()
    expect(screen.queryByLabelText('Other number 1')).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Add another number' }))
    await userEvent.type(screen.getByLabelText('Other number 1'), '0722222222')
    await userEvent.type(screen.getByLabelText('Label for other number 1 (optional)'), 'WhatsApp')
    await userEvent.click(screen.getByRole('button', { name: 'Add another number' }))
    await userEvent.type(screen.getByLabelText('Other number 2'), '0713333333')
    await userEvent.click(screen.getByRole('button', { name: 'Remove other number 2' }))
    expect(screen.queryByLabelText('Other number 2')).not.toBeInTheDocument()
    for (let i = 0; i < 3; i++) await userEvent.click(screen.getByRole('button', { name: 'Add another number' }))
    expect(screen.queryByRole('button', { name: 'Add another number' })).not.toBeInTheDocument()   // 4 is the limit
    for (const n of [4, 3, 2]) await userEvent.click(screen.getByRole('button', { name: `Remove other number ${n}` }))
    await fillOrder()
    await userEvent.click(screen.getByRole('button', { name: 'Create order' }))
    expect(await screen.findByText('Choose a category.')).toBeInTheDocument()                          // the rest of the form still has to be valid
    expect(onSubmit).not.toHaveBeenCalled()
    expect(screen.getByLabelText('Other number 1')).toHaveValue('0722222222')
  })
  it('a repeated number is flagged next to the field', async () => {
    setup()
    await fillOrder()
    await userEvent.click(screen.getByRole('button', { name: 'Add another number' }))
    await userEvent.type(screen.getByLabelText('Other number 1'), '071 234 5678')
    await userEvent.click(screen.getByRole('button', { name: 'Create order' }))
    expect(await screen.findByText('That number is already listed on this order.')).toBeInTheDocument()
    expect(screen.getByLabelText('Other number 1')).toHaveAttribute('aria-invalid', 'true')
  })

  it('shows inline errors, submits nothing, and keeps everything typed', async () => {
    const { onSubmit } = setup()
    await userEvent.type(screen.getByLabelText('Customer name'), 'Test Customer')
    await userEvent.type(screen.getByLabelText('Contact number'), 'abc')
    await userEvent.click(screen.getByRole('button', { name: 'Create order' }))
    expect(await screen.findByText(/valid contact number/)).toBeInTheDocument()
    expect(screen.getByText('Enter the delivery address.')).toBeInTheDocument()
    expect(screen.getByText('Choose a category.')).toBeInTheDocument()
    expect(screen.getByLabelText('Contact number')).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByLabelText('Customer name')).toHaveValue('Test Customer')
    expect(screen.getByLabelText('Contact number')).toHaveValue('abc')
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('submits the selections, and keeps all data when the server rejects the save', async () => {
    const onSubmit = vi.fn<(v: OrderFormValues) => Promise<void>>()
      .mockRejectedValueOnce(new Error('That size does not belong to the chosen product type.'))
      .mockResolvedValueOnce(undefined)
    setup({ onSubmit })
    await fillOrder()
    await fillCourier()
    await fillItem(1)
    await userEvent.click(screen.getByRole('button', { name: 'Create order' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('does not belong')
    expect(screen.getByLabelText('Customer name')).toHaveValue('Test Customer')
    expect(within(card(1)).getByLabelText('Size')).toHaveValue('z1')
    expect(screen.getByLabelText('Parcel weight (kg)')).toHaveValue('1.5')
    await userEvent.click(screen.getByRole('button', { name: 'Create order' }))
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(2))
    expect(onSubmit.mock.calls[1]![0]).toMatchObject({ customer_name: 'Test Customer', courier_partner_id: 'cp1', items: [{ variant_id: 'v1', size_id: 'z1', prints: [{ design_id: 'd1', print_size_id: 'ps1', print_location_id: 'pl1' }], design_id: '' }] })
  })

  it('edit mode: saved items keep their saved prices, are cancelled (undoable) never removed; ordered date is read-only', async () => {
    const mk = (id: string, tshirt: number) => { const i = item({ id }); return { ...i, snapshot: { key: priceKey(i), tshirt, print: 0, packaging: 0 } } }
    const defaults: OrderFormValues = { ...form({ ordered_date: '2026-12-01' }), items: [mk('a', 10000), mk('b', 5000)] }
    const onSubmit = vi.fn(async () => {})
    render(<OrderForm mode="edit" defaults={defaults} tables={tables} marginPercent={10} today="2026-12-12" currency={{ code: 'LKR', digits: 2 }}
      courierSaved={{ key: 'x', charge: 0 }} onSubmit={onSubmit} onCancel={() => {}} />)
    expect(screen.queryByLabelText('Ordered date')).not.toBeInTheDocument()
    expect(totals()).toHaveTextContent('Subtotal (2 items)LKR 150.00')
    expect(totals()).toHaveTextContent('Margin (10%)LKR 15.00')
    expect(screen.getByText(/keeps the margin it was saved with/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Cancel item 2' }))
    expect(totals()).toHaveTextContent('Subtotal (1 item)LKR 100.00')
    expect(screen.getByText(/will be cancelled when you save/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Keep this item' }))
    expect(totals()).toHaveTextContent('Subtotal (2 items)LKR 150.00')
    await userEvent.click(screen.getByRole('button', { name: 'Cancel item 2' }))
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(onSubmit).toHaveBeenCalled())
    expect((onSubmit.mock.calls[0] as unknown as [OrderFormValues])[0].items.map((i) => [i.id, !!i.cancel])).toEqual([['a', false], ['b', true]])
  })

  it('extra packing panel: tick items, see the price, margin does not; unpriced items ask for a manual price and reason', async () => {
    setup()
    await fillItem(1)
    await fillCourier()
    const extra = () => within(screen.getByRole('group', { name: 'Extra packing choices' }))
    expect(extra().getByRole('checkbox', { name: 'Courier bag' })).not.toBeChecked()
    await userEvent.click(extra().getByRole('checkbox', { name: 'Courier bag' }))
    expect(screen.getByText(/Extra packing:/)).toHaveTextContent('LKR 10.00')
    expect(totals()).toHaveTextContent('Extra packingLKR 10.00')
    expect(totals()).toHaveTextContent('Margin (30%)LKR 750.00')          // 30% of the item prices only (2500.00)
    await userEvent.click(extra().getByRole('checkbox', { name: 'Courier bag' }))
    await userEvent.click(extra().getByRole('checkbox', { name: 'Label' }))   // no price set
    expect(screen.getByText(/No unit price is set/)).toBeInTheDocument()
    await userEvent.type(screen.getByLabelText(/Manual extra packing price/), '250')
    expect(screen.getByLabelText('Reason for the manual extra packing price')).toBeInTheDocument()
    await userEvent.click(extra().getByRole('checkbox', { name: 'Label' }))
    expect(screen.queryByLabelText(/Manual extra packing price/)).not.toBeInTheDocument()
  })

  it('packing scope: items offer only per-item packing, the order panel only per-order packing', async () => {
    setup()
    const names = (g: HTMLElement) => within(g).getAllByRole('checkbox').map((c) => c.parentElement!.textContent!.trim())
    expect(names(within(card(1)).getByRole('group', { name: 'Packing choices for item 1' }))).toEqual(['Bag', 'Tag'])
    expect(names(screen.getByRole('group', { name: 'Extra packing choices' }))).toEqual(['Courier bag', 'Label'])
  })

  it('sizes of one packing item are radio buttons behind a tick box; only one size can be on an item', async () => {
    const sized = { ...tables, packing_items: [...tables.packing_items!,
      { id: 'k5', name: 'Zip bag · 10 x 14', group_name: 'Zip bag', variant: '10 x 14', unit_price_minor: 100, per_order: false, add_by_default: true, sort_order: 1, archived_at: null } as never,
      { id: 'k6', name: 'Zip bag · 12 x 16', group_name: 'Zip bag', variant: '12 x 16', unit_price_minor: 100, per_order: false, add_by_default: true, sort_order: 2, archived_at: null } as never] }
    const d = blankOrder('2026-12-12', sized)
    expect(d.items[0]!.packing.filter((l) => ['k5', 'k6'].includes(l.packing_item_id))).toEqual([{ packing_item_id: 'k5', quantity: '1' }])   // the first ticked size
    render(<OrderForm mode="create" defaults={d} tables={sized} marginPercent={30} today="2026-12-12" currency={{ code: 'LKR', digits: 2 }} onSubmit={async () => {}} onCancel={() => {}} />)
    const g = within(within(card(1)).getByRole('group', { name: 'Zip bag' }))
    expect(g.getByRole('checkbox', { name: 'Zip bag' })).toBeChecked()
    expect(g.getByRole('radio', { name: '10 x 14' })).toBeChecked()
    await userEvent.click(g.getByRole('radio', { name: '12 x 16' }))
    expect(g.getByRole('radio', { name: '12 x 16' })).toBeChecked()
    expect(g.getByRole('radio', { name: '10 x 14' })).not.toBeChecked()
    await userEvent.click(g.getByRole('checkbox', { name: 'Zip bag' }))          // not wanted on this item: sizes are switched off
    expect(g.getByRole('radio', { name: '12 x 16' })).toBeDisabled()
    await userEvent.click(g.getByRole('checkbox', { name: 'Zip bag' }))          // ticking again brings back the size last chosen
    expect(g.getByRole('radio', { name: '12 x 16' })).toBeChecked()
  })

  it('default packing is pre-filled: per-order defaults once on the order, per-item defaults on every new item', async () => {
    const withDefault = { ...tables, packing_items: tables.packing_items!.map((r) => (r.id === 'k1' ? { ...r, add_by_default: true } : r)) }
    const d = blankOrder('2026-12-12', withDefault)
    expect(d.extra_packing).toEqual([{ packing_item_id: 'k3', quantity: '1' }])       // one courier bag for the whole order
    expect(d.items[0]!.packing).toEqual([{ packing_item_id: 'k1', quantity: '1' }])
    render(<OrderForm mode="create" defaults={d} tables={withDefault} marginPercent={30} today="2026-12-12" currency={{ code: 'LKR', digits: 2 }} onSubmit={async () => {}} onCancel={() => {}} />)
    await userEvent.click(screen.getByRole('button', { name: 'Add another item' }))
    expect(within(card(2)).getByRole('checkbox', { name: 'Bag' })).toBeChecked()
    expect(within(screen.getByRole('group', { name: 'Extra packing choices' })).getByRole('checkbox', { name: 'Courier bag' })).toBeChecked()   // one courier bag with two items
    expect(blankOrder('2026-12-12').extra_packing).toEqual([])                        // nothing without reference data
  })

  it('each print line picks from in-house or custom artworks, and has an add-new option; the old design boxes are gone', async () => {
    const withCustom = { ...tables, designs: [...tables.designs!, { id: 'd2', name: 'Customer Logo', print_type_id: 'pt1', source: 'custom', customer_id: null, archived_at: null } as never] }
    render(<OrderForm mode="create" defaults={blankOrder('2026-12-12')} tables={withCustom} marginPercent={30} today="2026-12-12" currency={{ code: 'LKR', digits: 2 }} onSubmit={async () => {}} onCancel={() => {}} />)
    await userEvent.click(within(card(1)).getByRole('button', { name: 'Add a print' }))
    expect(within(card(1)).queryByLabelText('Design ID')).not.toBeInTheDocument()
    expect(print(within(card(1))).getByLabelText('Type')).toHaveValue('in_house')
    const art = print(within(card(1))).getByLabelText('Artwork')
    expect(within(art).getByRole('option', { name: 'Artwork One' })).toBeInTheDocument()
    expect(within(art).queryByRole('option', { name: 'Customer Logo' })).not.toBeInTheDocument()
    expect(within(art).getByRole('option', { name: /Add a new in-house artwork/ })).toBeInTheDocument()
  })

  it('an item can be collapsed to a one-line summary and opened again', async () => {
    setup()
    await fillItem(1)
    const c = within(card(1))
    expect(c.getByLabelText('Category')).toBeVisible()
    await userEvent.click(c.getByRole('button', { name: 'Item 1' }))
    expect(c.getByLabelText('Category')).not.toBeVisible()
    expect(card(1)).toHaveTextContent('Type One · M · Sand')
    await userEvent.click(c.getByRole('button', { name: 'Item 1' }))
    expect(c.getByLabelText('Category')).toBeVisible()
  })

  it('warns when something is not in stock while choosing, without blocking', async () => {
    const stock = new Map([[stockKey({ ...blankKey('blank'), variant_id: 'v1', color_id: 'c1', gsm_id: 'g1', fabric_id: 'f1', size_id: 'z1' }), 0], ['transfer:d1:ps1', 5]])
    render(<OrderForm mode="create" defaults={blankOrder('2026-12-12')} tables={tables} marginPercent={30} today="2026-12-12" currency={{ code: 'LKR', digits: 2 }} stock={stock} onSubmit={async () => {}} onCancel={() => {}} />)
    await fillItem(1)
    expect(screen.getByText(/Not enough in stock for/)).toBeInTheDocument()
    expect(screen.getByText(/You can still save the order/)).toBeInTheDocument()
    expect(screen.queryByText(/Artwork One prints/)).not.toBeInTheDocument()       // 5 prints are in stock
  })

  it('locks the item cards on a Ready/Dispatched order but not the order details', () => {
    const defaults = { ...form({ ordered_date: '2026-12-01' }), items: [item({ id: 'a' })] }
    render(<OrderForm mode="edit" itemsLocked defaults={defaults} tables={tables} marginPercent={30} today="2026-12-12" currency={{ code: 'LKR', digits: 2 }} onSubmit={async () => {}} onCancel={() => {}} />)
    expect(within(card(1)).getByLabelText('Size')).toBeDisabled()
    expect(screen.getByLabelText('Customer name')).toBeEnabled()
  })

  it('legacy orders show a notice and only the order details', () => {
    render(<OrderForm mode="edit" legacy defaults={{ ...form({ ordered_date: '2026-12-01' }), items: [] }} tables={tables} marginPercent={0} today="2026-12-12"
      currency={{ code: 'LKR', digits: 2 }} onSubmit={async () => {}} onCancel={() => {}} />)
    expect(screen.getByText(/created before automatic pricing/)).toBeInTheDocument()
    expect(screen.queryByRole('group', { name: 'Item 1' })).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Courier partner')).not.toBeInTheDocument()
    expect(screen.getByLabelText('Customer name')).toBeEnabled()
  })
})
