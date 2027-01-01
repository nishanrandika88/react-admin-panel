import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { adminProfile, fakeAuth, renderWithAuth, staffProfile } from '../test/utils'
import { InventoryPage } from './InventoryPage'

// Fixture values are test data, not business data.
const db = vi.hoisted(() => ({
  data: {} as Record<string, Record<string, unknown>[]>,
  writes: [] as { kind: string; table: string; values: unknown }[],
  writeError: null as null | { code?: string; message?: string; hint?: string },
}))
vi.mock('../lib/supabase', () => ({
  getSupabase: () => ({
    from: (table: string) => {
      const q = { eq: () => q, is: () => q, order: () => q, limit: () => q, single: async () => ({ data: { currency_code: 'LKR', currency_minor_digits: 2, margin_percent: '30', timezone: 'Asia/Colombo' }, error: null }),
        then: (f: (v: unknown) => unknown) => Promise.resolve({ data: db.data[table] ?? [], error: null }).then(f) }
      return {
        select: () => q,
        insert: async (values: unknown) => { db.writes.push({ kind: 'insert', table, values }); return { error: db.writeError } },
        upsert: async (values: unknown) => { db.writes.push({ kind: 'upsert', table, values }); return { error: db.writeError } },
      }
    },
  }),
}))

beforeEach(() => {
  db.writes = []; db.writeError = null
  db.data = {
    products: [{ id: 'p1', name: 'Prod A' }], product_variants: [{ id: 'v1', product_id: 'p1', name: 'Type X', archived_at: null }],
    sizes: [{ id: 'z1', variant_id: 'v1', label: 'M', archived_at: null }], colors: [{ id: 'c1', name: 'Sand', archived_at: null }],
    gsm_options: [{ id: 'g1', label: '190', archived_at: null }], fabrics: [{ id: 'f1', name: 'Cotton', archived_at: null }],
    print_types: [{ id: 'pt1', name: 'DTF', is_none: false, archived_at: null }], print_sizes: [{ id: 'ps1', print_type_id: 'pt1', name: 'A4', archived_at: null }],
    packing_items: [{ id: 'k1', name: 'Bag', archived_at: null }, { id: 'k2', name: 'Tag', archived_at: null }, { id: 'k3', name: 'Cap', archived_at: null }],
    suppliers: [{ id: 's1', name: 'Supplier A', supplies_products: false, supplies_prints: false, supplies_packing: true, archived_at: null }, { id: 's2', name: 'Supplier B', supplies_products: true, supplies_prints: false, supplies_packing: false, archived_at: null }],
    stock_levels: [
      { stock_key: 'packing::::::::k1', kind: 'packing', packing_item_id: 'k1', received: '10', adjusted: '5', used: '12', on_hand: '3' },
      { stock_key: 'packing::::::::k2', kind: 'packing', packing_item_id: 'k2', received: '4', adjusted: '0', used: '0', on_hand: '4' },
      { stock_key: 'blank:v1:c1:g1:f1:z1:::', kind: 'blank', product_id: 'p1', variant_id: 'v1', color_id: 'c1', gsm_id: 'g1', fabric_id: 'f1', size_id: 'z1', received: '2', adjusted: '0', used: '3', on_hand: '-1' },
    ],
    designs: [{ id: 'd1', code: 'D1', name: 'Design One', description: null, print_type_id: 'pt1', archived_at: null }],
    stock_availability: [{ stock_key: 'packing::::::::k1', kind: 'packing', on_hand: '3', reserved: '2' }, { stock_key: 'transfer:d1:ps1', kind: 'transfer', on_hand: '48', reserved: '1' }],
    stock_reservations: [{ id: 'r1', kind: 'packing', stock_key: 'packing::::::::k1', quantity: 2, resolved_at: '2026-12-12T09:00:00Z', orders: { display_id: 'ORD-000007' } }],
    transfer_movements: [{ id: 'tm1', design_id: 'd1', print_size_id: 'ps1', movement_type: 'receipt', moved_on: '2026-12-11', quantity: '30', supplier_id: null, unit_cost_minor: '120', reason: null, note: null, created_at: '2026-12-11T09:00:00Z' }],
    stock_alerts: [{ stock_key: 'packing::::::::k1', min_qty: 5 }],
    stock_movements: [{ id: 'm1', kind: 'packing', movement_type: 'receipt', moved_on: '2026-12-10', quantity: '10', supplier_id: 's1', unit_cost_minor: '150', reason: null, note: 'First box', packing_item_id: 'k1' }],
  }
})
const admin = () => fakeAuth({ status: 'signedIn', profile: adminProfile })
const staff = () => fakeAuth({ status: 'signedIn', profile: staffProfile })
const tab = (n: string) => userEvent.click(screen.getByRole('button', { name: n }))

describe('InventoryPage', () => {
  it('prints: each line has Receive and Adjust that open the form on that artwork and print size', async () => {
    renderWithAuth(<InventoryPage />, admin(), '/inventory?kind=blank')
    await userEvent.click(await screen.findByRole('button', { name: 'Prints (by artwork)' }))
    await userEvent.click(await screen.findByRole('button', { name: /^Receive stock for / }))
    expect(screen.getByLabelText('Stock type')).toHaveValue('prints')
    expect(screen.getByLabelText('Artwork')).toHaveValue('d1')
    expect(screen.getByLabelText(/Print size/)).toHaveValue('ps1')
    await tab('Stock levels')
    await userEvent.click(await screen.findByRole('button', { name: /^Adjust stock for / }))
    expect(screen.getByLabelText('Artwork')).toHaveValue('d1')
    expect(screen.getByLabelText(/Print size/)).toHaveValue('ps1')
  })

  it('prints: staff get Receive but not Adjust on a print line', async () => {
    renderWithAuth(<InventoryPage />, staff(), '/inventory?kind=blank')
    await userEvent.click(await screen.findByRole('button', { name: 'Prints (by artwork)' }))
    expect(await screen.findByRole('button', { name: /^Receive stock for / })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Adjust stock for / })).not.toBeInTheDocument()
  })

  it('the Receive and Adjust forms start on the stock type you were looking at: packing items and prints too', async () => {
    renderWithAuth(<InventoryPage />, admin(), '/inventory?kind=blank')
    await userEvent.click(await screen.findByRole('button', { name: 'Packing items' }))
    await tab('Receive stock')
    expect(screen.getByLabelText('Stock type')).toHaveValue('packing')
    await tab('Stock levels')
    await userEvent.click(screen.getByRole('button', { name: 'Prints (by artwork)' }))
    await tab('Receive stock')
    expect(screen.getByLabelText('Stock type')).toHaveValue('prints')
    expect(screen.getByLabelText(/Artwork/)).toBeInTheDocument()
    await tab('Adjust stock')
    expect(screen.getByLabelText('Stock type')).toHaveValue('prints')
    await tab('Stock levels')
    await userEvent.click(screen.getByRole('button', { name: 'Blank garments' }))
    await tab('Receive stock')
    expect(screen.getByLabelText('Stock type')).toHaveValue('blank')
  })

  it('opens on Blank garments, and the Receive and Adjust forms also start on Blank garments', async () => {
    renderWithAuth(<InventoryPage />, admin(), '/inventory?kind=blank')
    expect(await screen.findByRole('button', { name: 'Blank garments' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Packing items' })).toHaveAttribute('aria-pressed', 'false')
    await tab('Receive stock')
    expect(screen.getByLabelText('Stock type')).toHaveValue('blank')
    await tab('Adjust stock')
    expect(screen.getByLabelText('Stock type')).toHaveValue('blank')
  })

  it('lists packing stock only for items that have had stock, flags low stock, and shows how on hand adds up', async () => {
    renderWithAuth(<InventoryPage />, staff(), '/inventory?kind=packing')
    const bag = (await screen.findByRole('rowheader', { name: 'Bag' })).closest('tr')!
    expect(bag).toHaveTextContent('10')           // received
    expect(bag).toHaveTextContent('12')           // used
    expect(within(bag).getByText('3').closest('td')).toHaveTextContent('Low')    // 3 <= alert 5
    expect(screen.queryByRole('rowheader', { name: 'Cap' })).not.toBeInTheDocument()   // no stock received yet, so not listed
  })

  it('opened from the dashboard (?kind=packing&low=1) it lists only short or low lines, and "Show all lines" restores the rest', async () => {
    renderWithAuth(<InventoryPage />, staff(), '/inventory?kind=packing&low=1')
    expect(await screen.findByRole('rowheader', { name: 'Bag' })).toBeInTheDocument()
    expect(screen.queryByRole('rowheader', { name: 'Tag' })).not.toBeInTheDocument()      // Tag: nothing on hand but no alert, so not low
    await userEvent.click(screen.getByRole('button', { name: 'Show all lines' }))
    expect(await screen.findByRole('rowheader', { name: 'Tag' })).toBeInTheDocument()
  })

  it('?kind=blank&low=1 opens the garments list with the short line; with nothing low it says so', async () => {
    const first = renderWithAuth(<InventoryPage />, staff(), '/inventory?kind=blank&low=1')
    expect(await screen.findByRole('rowheader', { name: /Prod A › Type X/ })).toBeInTheDocument()
    first.unmount()
    db.data.stock_levels = db.data.stock_levels!.map((l) => l.kind === 'blank' ? { ...l, on_hand: '9' } : l)
    renderWithAuth(<InventoryPage />, staff(), '/inventory?kind=blank&low=1')
    expect(await screen.findByRole('heading', { name: 'No low blank garments' })).toBeInTheDocument()
  })

  it('blank garments have their own list; negative stock is shown as Short', async () => {
    renderWithAuth(<InventoryPage />, staff(), '/inventory?kind=packing')
    await screen.findByRole('rowheader', { name: 'Bag' })
    await tab('Blank garments')
    const row = (await screen.findByRole('rowheader', { name: /Prod A › Type X · Sand · 190 GSM · Cotton · M/ })).closest('tr')!
    expect(row).toHaveTextContent('Short')
  })

  it('staff can receive stock but not adjust or set alerts', async () => {
    renderWithAuth(<InventoryPage />, staff(), '/inventory?kind=packing')
    await screen.findByRole('rowheader', { name: 'Bag' })
    expect(screen.queryByRole('button', { name: 'Adjust stock' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Set alert' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Receive stock' })).toBeInTheDocument()
  })

  it('receiving: the item is chosen once, suppliers are filtered to those supplying it, money becomes minor units, and the form stays for the next one', async () => {
    renderWithAuth(<InventoryPage />, staff(), '/inventory?kind=packing')
    await userEvent.click(await screen.findByRole('button', { name: 'Receive stock for Bag' }))     // prefills the item
    expect(screen.getByLabelText('Packing item')).toHaveValue('k1')
    const sup = screen.getByLabelText('Supplier (optional)')
    expect(within(sup).getAllByRole('option').map((o) => o.textContent)).toEqual(['Not recorded', 'Supplier A'])      // only packing suppliers
    await userEvent.click(screen.getByRole('button', { name: 'Record receipt' }))
    expect(await screen.findByText(/Enter how many arrived/)).toBeInTheDocument()
    expect(db.writes).toHaveLength(0)
    await userEvent.type(screen.getByLabelText('Quantity received'), '100')
    await userEvent.selectOptions(sup, 's1')
    await userEvent.type(screen.getByLabelText(/Cost per unit/), '1.50')
    await userEvent.click(screen.getByRole('button', { name: 'Record receipt' }))
    await waitFor(() => expect(db.writes).toHaveLength(1))
    expect(db.writes[0]).toMatchObject({ kind: 'insert', table: 'stock_movements', values: { kind: 'packing', packing_item_id: 'k1', movement_type: 'receipt', quantity: 100, supplier_id: 's1', unit_cost_minor: 150, reason: null } })
    expect(await screen.findByRole('status')).toHaveTextContent('Received 100 × Bag')
    expect(screen.getByLabelText('Packing item')).toHaveValue('k1')       // kept for the next receipt
    expect(screen.getByLabelText('Quantity received')).toHaveValue('')
  })

  it('receiving several items: they are queued, can be removed, and are saved in one insert', async () => {
    renderWithAuth(<InventoryPage />, staff(), '/inventory?kind=packing')
    await screen.findByRole('rowheader', { name: 'Bag' })
    await tab('Receive stock')
    const add = async (item: string, qty: string) => {
      await userEvent.selectOptions(screen.getByLabelText('Packing item'), item)
      await userEvent.type(screen.getByLabelText('Quantity received'), qty)
      await userEvent.click(screen.getByRole('button', { name: 'Add to list' }))
    }
    await add('k1', '100')
    await add('k2', '20')
    await add('k3', '3')
    await userEvent.click(screen.getByRole('button', { name: 'Remove Cap' }))
    expect(db.writes).toHaveLength(0)
    await userEvent.selectOptions(screen.getByLabelText('Supplier (optional)'), 's1')
    await userEvent.click(screen.getByRole('button', { name: 'Record receipt' }))
    await waitFor(() => expect(db.writes).toHaveLength(1))
    expect(db.writes[0]).toMatchObject({ table: 'stock_movements', values: [{ packing_item_id: 'k1', quantity: 100, supplier_id: 's1' }, { packing_item_id: 'k2', quantity: 20, supplier_id: 's1' }] })
    expect(await screen.findByRole('status')).toHaveTextContent('Received 2 items: 100 × Bag, 20 × Tag.')
    expect(screen.queryByRole('button', { name: /^Remove / })).not.toBeInTheDocument()
  })

  it('a server rejection keeps what was typed', async () => {
    db.writeError = { hint: 'user', message: 'The packing item "Bag" is deactivated.' }
    renderWithAuth(<InventoryPage />, staff(), '/inventory?kind=packing')
    await userEvent.click(await screen.findByRole('button', { name: 'Receive stock for Bag' }))
    await userEvent.type(screen.getByLabelText('Quantity received'), '7')
    await userEvent.click(screen.getByRole('button', { name: 'Record receipt' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('is deactivated')
    expect(screen.getByLabelText('Quantity received')).toHaveValue('7')
  })

  it('blank garment receipts need the whole key and send the product from the product type', async () => {
    renderWithAuth(<InventoryPage />, admin(), '/inventory?kind=packing')
    await screen.findByRole('rowheader', { name: 'Bag' })
    await tab('Receive stock')
    await userEvent.selectOptions(screen.getByLabelText('Stock type'), 'blank')
    expect(screen.getByLabelText('Size')).toBeEnabled()                  // sizes do not depend on the type
    await userEvent.type(screen.getByLabelText('Quantity received'), '5')
    await userEvent.click(screen.getByRole('button', { name: 'Record receipt' }))
    expect(await screen.findByText('Choose every field for the item.')).toBeInTheDocument()
    await userEvent.selectOptions(screen.getByLabelText('Type'), 'v1')
    await userEvent.selectOptions(screen.getByLabelText('Colour'), 'c1')
    await userEvent.selectOptions(screen.getByLabelText('GSM'), 'g1')
    await userEvent.selectOptions(screen.getByLabelText('Fabric'), 'f1')
    await userEvent.selectOptions(screen.getByLabelText('Size'), 'z1')
    await userEvent.click(screen.getByRole('button', { name: 'Record receipt' }))
    await waitFor(() => expect(db.writes[0]).toMatchObject({ values: { kind: 'blank', product_id: 'p1', variant_id: 'v1', size_id: 'z1', quantity: 5 } }))
  })

  it('prints are received in the same form: choose Prints, then the artwork and print size', async () => {
    renderWithAuth(<InventoryPage />, staff(), '/inventory?kind=packing')
    await screen.findByRole('rowheader', { name: 'Bag' })
    await tab('Receive stock')
    await userEvent.selectOptions(screen.getByLabelText('Stock type'), 'prints')
    expect(screen.getByLabelText('Print size')).toBeDisabled()
    await userEvent.type(screen.getByLabelText('Quantity received'), '10')
    await userEvent.click(screen.getByRole('button', { name: 'Record receipt' }))
    expect(await screen.findByText('Choose the artwork and the print size.')).toBeInTheDocument()
    await userEvent.selectOptions(screen.getByLabelText('Artwork'), 'd1')
    await userEvent.selectOptions(screen.getByLabelText('Print size'), 'ps1')
    await userEvent.click(screen.getByRole('button', { name: 'Record receipt' }))
    await waitFor(() => expect(db.writes[0]).toMatchObject({ table: 'transfer_movements', values: { design_id: 'd1', print_size_id: 'ps1', movement_type: 'receipt', quantity: 10 } }))
    expect(await screen.findByText(/Received 10 × Design One prints \(A4\)/)).toBeInTheDocument()
  })
  it('admin adjustments need a reason and allow a negative change', async () => {
    renderWithAuth(<InventoryPage />, admin(), '/inventory?kind=packing')
    await userEvent.click(await screen.findByRole('button', { name: 'Adjust stock for Bag' }))
    await userEvent.type(screen.getByLabelText(/Change by/), '-3')
    await userEvent.click(screen.getByRole('button', { name: 'Save adjustment' }))
    expect(await screen.findByText('Enter a reason for the adjustment.')).toBeInTheDocument()
    expect(db.writes).toHaveLength(0)
    await userEvent.type(screen.getByLabelText('Reason'), 'Damaged in storage')
    await userEvent.click(screen.getByRole('button', { name: 'Save adjustment' }))
    await waitFor(() => expect(db.writes[0]).toMatchObject({ values: { movement_type: 'adjustment', quantity: -3, reason: 'Damaged in storage', supplier_id: null } }))
  })

  it('admin sets a low-stock alert', async () => {
    renderWithAuth(<InventoryPage />, admin(), '/inventory?kind=packing')
    const row = (await screen.findByRole('rowheader', { name: 'Tag' })).closest('tr')!
    await userEvent.click(within(row).getByRole('button', { name: 'Set alert' }))
    await userEvent.clear(within(row).getByLabelText(/Alert when on hand/)); await userEvent.type(within(row).getByLabelText(/Alert when on hand/), '4')
    await userEvent.click(within(row).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(db.writes[0]).toMatchObject({ kind: 'upsert', table: 'stock_alerts', values: { stock_key: 'packing::::::::k2', min_qty: 4 } }))
  })

  it('history shows what came in, from whom, at what cost', async () => {
    renderWithAuth(<InventoryPage />, staff(), '/inventory?kind=packing')
    await screen.findByRole('rowheader', { name: 'Bag' })
    await tab('History')
    const row = (await screen.findByText('2026-12-10')).closest('tr')!
    expect(row).toHaveTextContent('Received')
    expect(row).toHaveTextContent('Supplier A')
    expect(row).toHaveTextContent('LKR 1.50')
    expect(row).toHaveTextContent('First box')
  })

  it('stock taken by a product order counts: on hand, used and reserved follow the availability view, not just the older order lines', async () => {
    db.data.stock_availability = [{ stock_key: 'packing::::::::k1', on_hand: '1', reserved: '2' }]     // an order dispatched 2 more than stock_levels knows about
    renderWithAuth(<InventoryPage />, staff(), '/inventory?kind=packing')
    const bag = (await screen.findByRole('rowheader', { name: 'Bag' })).closest('tr')!
    expect(within(bag).getByText('1').closest('td')).toHaveTextContent('Low')               // on hand 1
    expect(bag.querySelector('td[data-label="Used by orders"]')).toHaveTextContent('14')       // 10 received + 5 adjusted - 1 on hand
    expect(bag.querySelector('td[data-label="Reserved"]')).toHaveTextContent('2')
  })

  it('prints (kept per artwork and size) are listed on Stock levels too, read-only', async () => {
    renderWithAuth(<InventoryPage />, staff(), '/inventory?kind=packing')
    await screen.findByRole('rowheader', { name: 'Bag' })
    await tab('Prints (by artwork)')
    const row = (await screen.findByRole('rowheader', { name: /Prints · Design One · A4/ })).closest('tr')!
    expect(row).toHaveTextContent('48')
    expect(row.querySelector('td[data-label="Reserved"]')).toHaveTextContent('1')
    expect(row.querySelector('td[data-label="Available"]')).toHaveTextContent('47')
    expect(screen.queryByRole('rowheader', { name: 'Bag' })).not.toBeInTheDocument()      // the other kinds are hidden while this one is shown
    await tab('Packing items')
    expect(await screen.findByRole('rowheader', { name: 'Bag' })).toBeInTheDocument()
  })

  it('history lists print receipts (kept per artwork and size) with the other deliveries', async () => {
    renderWithAuth(<InventoryPage />, staff(), '/inventory?kind=packing')
    await screen.findByRole('rowheader', { name: 'Bag' })
    await tab('History')
    const row = (await screen.findByText('Prints · Design One · A4')).closest('tr')!
    expect(row).toHaveTextContent('Received')
    expect(row).toHaveTextContent('+30')
  })
  it('history also lists each time a dispatched order used stock, with the order number', async () => {
    renderWithAuth(<InventoryPage />, staff(), '/inventory?kind=packing')
    await screen.findByRole('rowheader', { name: 'Bag' })
    await tab('History')
    const row = (await screen.findByText('Used by order')).closest('tr')!
    expect(row).toHaveTextContent('Bag')
    expect(row).toHaveTextContent('−2')
    expect(row).toHaveTextContent('ORD-000007 was dispatched')
    expect(row).toHaveTextContent('2026-12-12')
  })
  it('opens on the stock overview: colours by sizes with what is available, reserved and on the way', async () => {
    db.data.sizes = [{ id: 'z1', label: 'M', sort_order: 1, archived_at: null }, { id: 'z2', label: 'L', sort_order: 2, archived_at: null }]
    db.data.stock_availability = [
      { stock_key: 'blank:v1:c1:g1:f1:z1:::', kind: 'blank', on_hand: '7', reserved: '2', available: '5', inbound: '10', on_hold: '0' },
      { stock_key: 'blank:v1:c1:g1:f1:z2:::', kind: 'blank', on_hand: '0', reserved: '3', available: '-3', inbound: '0', on_hold: '0' },
    ]
    renderWithAuth(<InventoryPage />, staff())
    expect(await screen.findByRole('button', { name: 'Stock overview' })).toHaveAttribute('aria-pressed', 'true')
    const row = (await screen.findByRole('rowheader', { name: 'Sand' })).closest('tr')!
    const [m, l, total] = within(row).getAllByRole('cell')
    expect(m).toHaveTextContent('5+10 coming')
    expect(l).toHaveTextContent('-3')
    expect(total).toHaveTextContent('5')          // a shortage in L does not cancel the M pieces
    expect(screen.getByText('Short for orders').closest('div')).toHaveTextContent('3')
  })
  it('the overview lists ready-made pieces apart from blank stock, with their print', async () => {
    db.data.print_locations = [{ id: 'l1', name: 'front' }]
    db.data.stock_availability = [{ stock_key: 'finished:v1:c1:g1:f1:z1:d1.ps1.l1', kind: 'finished', on_hand: '2', reserved: '0', available: '2', inbound: '0', on_hold: '0' }]
    renderWithAuth(<InventoryPage />, staff())
    const row = (await screen.findByRole('rowheader', { name: 'Design One (A4, front)' })).closest('tr')!
    expect(row).toHaveTextContent('Type X')
    expect(row).toHaveTextContent('Sand')
    expect(row.querySelector('td[data-label="Available"]')).toHaveTextContent('2')
    expect(screen.getByText('Ready-made to sell').closest('div')).toHaveTextContent('2')
    expect(screen.getByText('Available now').closest('div')).toHaveTextContent('0')
  })
})
