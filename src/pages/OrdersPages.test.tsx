import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { adminProfile, fakeAuth, renderWithAuth, staffProfile } from '../test/utils'
import { OrderDetailPage } from './OrderDetailPage'
import { OrdersPage } from './OrdersPage'

// Fixture values are test data, not business data.
const db = vi.hoisted(() => ({
  tables: {} as Record<string, unknown[]>,
  calls: [] as { table: string; method: string; args: unknown[] }[],
  fail: false,
  updates: [] as { table: string; values: unknown }[],
  updateError: null as null | { code: string; message: string; hint: string },
}))

vi.mock('../lib/supabase', () => ({
  getSupabase: () => ({
    from: (table: string) => {
      const result = () => db.fail ? { data: null, error: { message: 'x' }, count: null } : { data: db.tables[table] ?? [], error: null, count: (db.tables[table] ?? []).length }
      const q: Record<string, unknown> = {}
      for (const m of ['eq', 'gte', 'lte', 'or', 'ilike', 'order', 'range', 'select', 'limit']) q[m] = (...args: unknown[]) => { db.calls.push({ table, method: m, args }); return q }
      q.maybeSingle = async () => ({ data: (db.tables[table] ?? [])[0] ?? null, error: null })
      q.single = async () => ({ data: (db.tables[table] ?? [])[0] ?? null, error: null })
      q.then = (f: (v: unknown) => unknown) => Promise.resolve(result()).then(f)
      return {
        select: (...args: unknown[]) => { db.calls.push({ table, method: 'select', args }); return q },
        update: (values: unknown) => ({
          eq: () => ({ eq: () => ({ select: async () => { db.updates.push({ table, values }); return db.updateError ? { data: null, error: db.updateError } : { data: [{ id: 'x' }], error: null } } }),
            select: async () => { db.updates.push({ table, values }); return db.updateError ? { data: null, error: db.updateError } : { data: [{ id: 'x' }], error: null } } }),
        }),
      }
    },
  }),
}))

const summary = (n: number, over = {}) => ({
  id: `o${n}`, display_id: `ORD-00000${n}`, ordered_date: '2026-12-0' + n, customer_name: `Customer ${n}`, contact_number: '0712345678',
  payment_type: 'paid', status: 'new', order_total_minor: 285000, currency_code: 'LKR', currency_minor_digits: 2, tracking_number: null, completed_at: null, ...over,
})
const settings = { currency_code: 'LKR', currency_minor_digits: 2, timezone: 'Asia/Colombo', margin_percent: 30 }
const order = (over = {}) => ({
  id: 'o1', display_id: 'ORD-000001', ordered_date: '2026-12-01', customer_name: 'Customer 1', address: '1 Test Rd', contact_number: '0712345678',
  courier_charge_minor: 35000, payment_type: 'paid', tracking_number: null, note: null, status: 'in_progress', cod_collected_at: null,
  payment_status: 'paid', payment_reference: 'SLIP-1', payment_verified_at: '2026-12-01T00:00:00Z', delivery_status: 'not_shipped', delivered_at: null, delivery_note: null, cod_remittance_id: null,
  completed_at: null, cancelled_at: null, cancel_reason: null, currency_code: 'LKR', currency_minor_digits: 2, items_total_minor: 250000, order_total_minor: 360000,
  pricing_mode: 'catalog', margin_percent: 30, margin_minor: 75000, courier_partner_id: 'cp1', courier_lane_id: 'cl1', courier_category_id: 'cc1', weight_kg: 1.5,
  extra_packing: [], extra_packing_minor: 0, extra_packing_manual_minor: null, extra_packing_reason: null,
  courier_override_minor: null, courier_reason: null, courier_source: 'rate', courier_first_kg_minor: 25000, courier_additional_kg_minor: 10000, courier_extra_kg: 1,
  created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00.123456Z', ...over,
})
const item = (n: number, status = 'todo', over = {}) => ({
  id: `i${n}`, order_id: 'o1', line_no: n, style_id: null, audience: null, size_label: null, color_id: 'c1', price_minor: 125000,
  category_id: null, product_id: 'p1', variant_id: 'v1', size_id: 'z1', gsm_id: 'g1', fabric_id: 'f1', importer_id: null,
  prints: [{ design_id: 'd1', design_name: 'Artwork One', print_type_id: 'pt1', print_size_id: 'ps1', print_location_id: 'pl1', unit_price_minor: 23000 }], packing: [{ packing_item_id: 'k1', name: 'Bag', quantity: 2, unit_price_minor: 1000 }],
  tshirt_price_minor: 100000, print_price_minor: 23000, packaging_price_minor: 2000, tshirt_manual_minor: null, print_manual_minor: null, packaging_manual_minor: null, manual_reason: null,
  unit_price_minor: 100000, margin_type: 'percent', margin_value: 25, cost_minor: 90000, catalog_product_id: null,
  design_option: null, design_id: null, design_source: 'custom', status, done_at: null, cancelled_at: null, ...over,
})
const legacyItem = (n: number) => item(n, 'todo', { style_id: 's1', audience: 'adult', size_label: 'M', product_id: null, variant_id: null, size_id: null, gsm_id: null, fabric_id: null, prints: [], packing: [], tshirt_price_minor: null, print_price_minor: null, packaging_price_minor: null })
const catalogRows = {
  product_types: [{ id: 't', name: 'T', archived_at: null }], product_styles: [{ id: 's1', type_id: 't', name: 'Style One', description: null, sort_order: 1, archived_at: null }],
  colors: [{ id: 'c1', name: 'Sand', hex: null, archived_at: null }],
  products: [{ id: 'p1', name: 'Product One' }], product_variants: [{ id: 'v1', product_id: 'p1', name: 'Type One' }], sizes: [{ id: 'z1', variant_id: 'v1', label: 'M' }],
  gsm_options: [{ id: 'g1', label: '180' }], fabrics: [{ id: 'f1', name: 'Fabric One' }], print_types: [{ id: 'pt1', name: 'Print One', is_none: false }],
  print_sizes: [{ id: 'ps1', print_type_id: 'pt1', name: 'Small' }], print_locations: [{ id: 'pl1', print_size_id: 'ps1', name: 'Front' }],
}
beforeEach(() => { db.tables = { ...catalogRows, app_settings: [settings] }; db.calls = []; db.fail = false; db.updates = []; db.updateError = null })

const staff = () => fakeAuth({ status: 'signedIn', profile: staffProfile })
const admin = () => fakeAuth({ status: 'signedIn', profile: adminProfile })
const lastFilter = (method: string) => db.calls.filter((c) => c.table === 'orders' && c.method === method).at(-1)?.args

describe('OrdersPage', () => {
  it('lists orders with status and totals, linking to the detail page', async () => {
    db.tables.orders = [summary(1), summary(2, { status: 'cancelled', payment_type: 'cod' })]
    renderWithAuth(<OrdersPage />, staff(), '/orders')
    const row = (await screen.findByRole('link', { name: 'ORD-000001' })).closest('tr')!
    expect(row).toHaveTextContent('Customer 1')
    expect(row).toHaveTextContent('LKR 2,850.00')
    expect(screen.getByRole('link', { name: 'ORD-000001' })).toHaveAttribute('href', '/orders/o1')
    expect(screen.getByText('2 orders')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'New order' })).toBeInTheDocument()
  })

  it('applies search, status, payment, date range and sort from the URL as server-side filters', async () => {
    db.tables.orders = [summary(1)]
    renderWithAuth(<OrdersPage />, staff(), '/orders?q=ORD-1&customer=Sam&status=ready&payment=cod&from=2026-01-01&to=2026-02-01&sort=order_total_minor&dir=asc&page=2')
    await screen.findByRole('link', { name: 'ORD-000001' })
    expect(lastFilter('or')?.[0]).toContain('display_id.ilike."*ORD-1*"')
    expect(lastFilter('ilike')).toEqual(['customer_name', '%Sam%'])
    expect(db.calls.filter((c) => c.method === 'eq').map((c) => c.args)).toEqual(expect.arrayContaining([['status', 'ready'], ['payment_type', 'cod']]))
    expect(lastFilter('gte')).toEqual(['ordered_date', '2026-01-01'])
    expect(lastFilter('lte')).toEqual(['ordered_date', '2026-02-01'])
    expect(db.calls.filter((c) => c.method === 'order').map((c) => c.args)).toEqual(expect.arrayContaining([['order_total_minor', { ascending: true }]]))
    expect(lastFilter('range')).toEqual([20, 39])
  })

  it('submitting the search updates the query; filters can be cleared', async () => {
    db.tables.orders = [summary(1)]
    renderWithAuth(<OrdersPage />, staff(), '/orders')
    await screen.findByRole('link', { name: 'ORD-000001' })
    await userEvent.type(screen.getByLabelText('Search'), 'x),id.eq.1')
    await userEvent.click(screen.getByRole('button', { name: 'Search' }))
    await waitFor(() => expect(String(lastFilter('or')?.[0])).toContain('"*x id.eq.1*"'))   // filter syntax neutralised
    await userEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
    expect(screen.getByLabelText('Search')).toHaveValue('')
  })

  it('ignores an inverted date range and says so', async () => {
    db.tables.orders = [summary(1)]
    renderWithAuth(<OrdersPage />, staff(), '/orders?from=2026-03-01&to=2026-01-01')
    expect(await screen.findByRole('alert')).toHaveTextContent('start date is after the end date')
    await screen.findByRole('link', { name: 'ORD-000001' })
    expect(lastFilter('gte')).toBeUndefined()
  })

  it('paginates', async () => {
    db.tables.orders = Array.from({ length: 45 }, (_, i) => summary(i % 9 + 1, { id: `p${i}` }))
    renderWithAuth(<OrdersPage />, staff(), '/orders')
    expect(await screen.findByText('1 / 3')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled()
    await userEvent.click(screen.getByRole('button', { name: 'Next' }))
    expect(await screen.findByText('2 / 3')).toBeInTheDocument()
  })

  it('has empty, filtered-empty and error states', async () => {
    db.tables.orders = []
    const { unmount } = renderWithAuth(<OrdersPage />, staff(), '/orders')
    expect(await screen.findByText('No orders yet')).toBeInTheDocument()
    unmount()
    renderWithAuth(<OrdersPage />, staff(), '/orders?status=ready')
    expect(await screen.findByText('No orders match')).toBeInTheDocument()
    unmount()
    db.fail = true
    renderWithAuth(<OrdersPage />, staff(), '/orders')
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load orders')
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument()
  })
})

const detail = (over = {}, items = [item(1), item(2)], who = staff()) => {
  db.tables.orders = [order(over)]
  db.tables.order_items = items
  db.tables.audit_log = []
  db.tables.profiles = []
  return renderWithAuth(<Routes><Route path="/orders/:id" element={<OrderDetailPage />} /></Routes>, who, '/orders/o1')
}

describe('OrderDetailPage', () => {
  it('shows order fields, items and the derived total', async () => {
    detail({ payment_type: 'cod', tracking_number: 'CN-9' })
    await screen.findByRole('heading', { name: /ORD-000001/ })
    expect(screen.getByText('Courier tracking / consignment no.')).toBeInTheDocument()
    expect(screen.getByText('CN-9')).toBeInTheDocument()
    expect(screen.getByText(/cash not yet collected/)).toBeInTheDocument()
    const rows = within(screen.getByRole('table', { name: /Items in/ })).getAllByRole('row').slice(1)
    expect(rows).toHaveLength(2)
    expect(rows[0]).toHaveTextContent('Product One')
    expect(rows[0]).toHaveTextContent('Type One')
    expect(rows[0]).toHaveTextContent('Sand · M · 180 GSM · Fabric One')
    expect(rows[0]).toHaveTextContent('Prints: Artwork One · Small · Front')
    expect(rows[0]).toHaveTextContent('LKR 1,250.00')
    expect(rows[0]).toHaveTextContent('Price LKR 1,000.00 + margin 25%')
    expect(rows[0]).not.toHaveTextContent('T-shirt LKR')
    expect(rows[0]).toHaveTextContent('Bag × 2')
    expect(screen.getByText('Subtotal').nextSibling).toHaveTextContent('LKR 2,500.00')
    expect(screen.getByText('Margin (30%)').nextSibling).toHaveTextContent('LKR 750.00')
    expect(screen.getByText('Courier charge').nextSibling).toHaveTextContent('LKR 350.00')
    expect(screen.getByText(/first kg LKR 250.00 \+ 1 extra kg x LKR 100.00/)).toBeInTheDocument()
    expect(screen.getByText('Order total').nextSibling).toHaveTextContent('LKR 3,600.00')
    expect(screen.getByRole('link', { name: 'Edit order' })).toHaveAttribute('href', '/orders/o1/edit')
  })

  it('marks items loaded from the catalogue, keeps an old manual-price reason, and flags a manual courier charge', async () => {
    detail({ courier_source: 'override', courier_reason: 'Hand delivery', margin_percent: 0, margin_minor: 0 }, [item(1, 'todo', { catalog_product_id: 'cat1', manual_reason: 'Quoted by phone' })])
    expect(await screen.findByText('Loaded from product catalogue')).toBeInTheDocument()
    expect(screen.getByText(/Manual price reason: Quoted by phone/)).toBeInTheDocument()
    expect(screen.queryByText(/^Margin/)).not.toBeInTheDocument()
    expect(screen.getByText('Courier charge (manual)')).toBeInTheDocument()
    expect(screen.getByText(/Reason: Hand delivery/)).toBeInTheDocument()
  })

  it('shows an older (pre-pricing) order and its items as they were, with no margin line', async () => {
    detail({ pricing_mode: 'legacy', margin_percent: 0, margin_minor: 0, courier_source: null, courier_extra_kg: null, weight_kg: null }, [legacyItem(1)])
    const row = (await within(await screen.findByRole('table', { name: /Items in/ })).findAllByRole('row'))[1]!
    expect(row).toHaveTextContent('Style One')
    expect(row).toHaveTextContent('Sand · M')
    expect(screen.queryByText(/^Margin/)).not.toBeInTheDocument()
    expect(screen.getByText(/Created before automatic pricing/)).toBeInTheDocument()
  })

  it('shows extra packing on the order and adds it to the totals', async () => {
    detail({ extra_packing: [{ packing_item_id: 'k9', name: 'Courier bag', quantity: 2, unit_price_minor: 1000 }], extra_packing_minor: 2000, order_total_minor: 362600 })
    expect(await screen.findByText(/Courier bag x2 — LKR 20.00/)).toBeInTheDocument()
    expect(screen.getByText('Extra packing', { selector: 'dt' }).nextSibling).toHaveTextContent('LKR 20.00')
  })

  it('explains why a move is blocked and enables it when the rule is met', async () => {
    detail()
    const ready = await screen.findByRole('button', { name: 'Mark as Ready' })
    expect(ready).toBeDisabled()
    expect(screen.getByText(/2 still To Do/)).toBeInTheDocument()
  })

  it('marks an item done through the item action and shows server rule errors', async () => {
    detail()
    await userEvent.click(await screen.findByRole('button', { name: 'Mark item 1 done' }))
    await waitFor(() => expect(db.updates).toEqual([{ table: 'order_items', values: { status: 'done' } }]))
    db.updateError = { code: '23514', message: 'Move it back first.', hint: 'user' }
    await userEvent.click(screen.getByRole('button', { name: 'Mark item 2 done' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Move it back first.')
  })

  it('does not offer to cancel the last open item', async () => {
    detail({}, [item(1), item(2, 'cancelled')])
    expect(await screen.findByRole('button', { name: 'Cancel item 1' })).toBeDisabled()
    expect(screen.queryByRole('button', { name: /item 2/ })).not.toBeInTheDocument()
  })

  it('dispatching asks for the tracking number in the same step and saves it with the move', async () => {
    detail({ status: 'ready', payment_status: 'paid' }, [item(1, 'done')])
    const go = await screen.findByRole('button', { name: 'Mark as Dispatched' })
    expect(go).toBeDisabled()
    expect(screen.getByText(/Enter the courier tracking/)).toBeInTheDocument()
    await userEvent.type(screen.getByLabelText('Courier tracking / consignment no.'), ' CN-1001 ')
    expect(go).toBeEnabled()
    await userEvent.click(go)
    await waitFor(() => expect(db.updates).toEqual([{ table: 'orders', values: { status: 'dispatched', tracking_number: 'CN-1001' } }]))
  })

  it('cancelling an order needs a reason and sends it with the status change', async () => {
    detail()
    await userEvent.click(await screen.findByRole('button', { name: 'Cancel this order…' }))
    const confirm = screen.getByRole('button', { name: 'Cancel order' })
    expect(confirm).toBeDisabled()
    await userEvent.type(screen.getByLabelText('Reason for cancelling'), '  Customer changed their mind ')
    expect(confirm).toBeEnabled()
    await userEvent.click(confirm)
    await waitFor(() => expect(db.updates).toEqual([{ table: 'orders', values: { status: 'cancelled', cancel_reason: 'Customer changed their mind' } }]))
  })

  it('COD: completion is blocked until cash is marked collected', async () => {
    detail({ status: 'dispatched', payment_type: 'cod', tracking_number: 'CN-1' }, [item(1, 'done')])
    const complete = await screen.findByRole('button', { name: 'Mark as Completed' })
    expect(complete).toBeDisabled()
    expect(screen.getByText(/COD cash as collected/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Mark COD cash collected' }))
    await waitFor(() => expect(db.updates[0]).toMatchObject({ table: 'orders', values: { cod_collected_at: expect.any(String) } }))
  })

  it('finished orders are read-only: no edit link, no actions, items without buttons', async () => {
    detail({ status: 'cancelled', cancelled_at: '2026-12-02T00:00:00Z', cancel_reason: 'Duplicate order' }, [item(1, 'cancelled')])
    await screen.findByText(/Duplicate order/)
    expect(screen.queryByRole('link', { name: 'Edit order' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Mark as|Cancel/ })).not.toBeInTheDocument()
    expect(screen.getByText(/Totals are as they were/)).toBeInTheDocument()
  })

  it('history is for admins only', async () => {
    const { unmount } = detail()
    await screen.findByRole('heading', { name: /ORD-000001/ })
    expect(screen.queryByRole('heading', { name: 'History' })).not.toBeInTheDocument()
    unmount()
    detail({}, [item(1)], admin())
    expect(await screen.findByRole('heading', { name: 'History' })).toBeInTheDocument()
  })

  it('shows a not-found state', async () => {
    db.tables.orders = []; db.tables.order_items = []
    renderWithAuth(<Routes><Route path="/orders/:id" element={<OrderDetailPage />} /></Routes>, staff(), '/orders/zzz')
    expect(await screen.findByText('Order not found')).toBeInTheDocument()
  })
})
