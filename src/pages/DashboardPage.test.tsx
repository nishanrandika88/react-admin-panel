import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { toReport } from '../dashboard/api'
import { DashboardPage } from './DashboardPage'
import { adminProfile, fakeAuth, renderWithAuth } from '../test/utils'
import { stockKey, blankKey } from '../inventory/stock'

const key = (id: string) => stockKey({ ...blankKey('packing'), packing_item_id: id })
const db = vi.hoisted(() => ({
  counts: {} as Record<string, number>,
  countsError: false,
  report: {} as Record<string, unknown>,
  reportError: false,
  reportArgs: [] as Record<string, unknown>[],
  open: [] as Record<string, unknown>[],
  openError: false,
  levels: [] as Record<string, unknown>[],
  alerts: [] as Record<string, unknown>[],
  transfers: [] as Record<string, unknown>[],
  stockError: false,
  role: 'admin',
}))
vi.mock('../lib/supabase', () => ({
  getSupabase: () => ({
    rpc: async (name: string, args: Record<string, unknown>) => {
      if (name === 'dashboard_report') { db.reportArgs.push(args); return db.reportError ? { data: null, error: { message: 'x' } } : { data: db.report, error: null } }
      return db.countsError ? { data: null, error: { message: 'x' } } : { data: db.counts, error: null }
    },
    from: (table: string) => {
      const rows = () => table === 'orders' ? { data: db.open, error: db.openError ? { message: 'x' } : null }
        : table === 'stock_levels' ? { data: db.levels, error: db.stockError ? { message: 'x' } : null }
        : table === 'stock_alerts' ? { data: db.alerts, error: null }
        : table === 'stock_availability' ? { data: db.transfers, error: null }
        : table === 'packing_items' ? { data: [{ id: 'k1', name: 'Bag', archived_at: null }, { id: 'k2', name: 'Tag', archived_at: null }], error: null }
        : table === 'print_sizes' ? { data: [{ id: 'ps1', name: 'A4' }], error: null }
        : table === 'designs' ? { data: [{ id: 'd1', code: 'D1', name: 'Tiger', description: null, print_type_id: null, archived_at: null }], error: null }
        : { data: [], error: null }
      const q: Record<string, unknown> = { eq: () => q, in: () => q, is: () => q, order: () => q, limit: () => q, single: async () => ({ data: { currency_code: 'LKR', currency_minor_digits: 2, margin_percent: '30.00', timezone: 'Asia/Colombo', date_format: 'dmy', business_name: 'Shop', logo_path: null }, error: null }), then: (f: (v: unknown) => unknown) => Promise.resolve(rows()).then(f) }
      return { select: () => q }
    },
  }),
}))
vi.mock('../catalog/api', () => ({ useIsAdmin: () => db.role === 'admin' }))

const admin = () => fakeAuth({ status: 'signedIn', profile: adminProfile })
const months = Array.from({ length: 12 }, (_, i) => ({ month: `2026-${String(i + 1).padStart(2, '0')}-01`, orders: i, items: i * 2, sales_minor: i * 100000, profit_minor: i * 40000 }))
const openOrder = (over: Record<string, unknown> = {}) => ({ id: 'o1', display_id: 'ORD-000001', customer_name: 'Pat Example', status: 'new', ordered_date: '2026-12-01', order_total_minor: '250000', currency_code: 'LKR', currency_minor_digits: 2, ...over })

beforeEach(() => {
  db.role = 'admin'
  db.counts = { new: 3, in_progress: 2, ready: 1, dispatched: 4, completed: 10, cancelled: 1 }
  db.countsError = false; db.reportError = false; db.openError = false; db.stockError = false; db.reportArgs = []
  db.report = {
    period: { orders: 5, items: 8, sales_minor: 1200000, profit_minor: 450000, uncosted_units: 2 },
    previous: { orders: 4, items: 4, sales_minor: 800000, profit_minor: 500000 },
    months,
    days: [{ day: '2026-12-01', orders: 1, items: 2, sales_minor: 500000, profit_minor: 100000 }, { day: '2026-12-02', orders: 0, items: 0, sales_minor: 0, profit_minor: 0 }],
    designs: [{ name: 'Tiger', units: 6 }, { name: 'Wave', units: 2 }],
    colors: [{ name: 'Black', units: 5 }], sizes: [{ name: 'M', units: 4 }], products: [{ name: 'T-shirt › oversize', units: 8 }], places: [{ name: 'left chest', units: 7 }],
  }
  db.open = [openOrder(), openOrder({ id: 'o2', display_id: 'ORD-000002', status: 'ready', ordered_date: '2026-12-20' })]
  db.levels = [{ stock_key: key('k1'), kind: 'packing', packing_item_id: 'k1', received: 5, adjusted: 0, used: 4, on_hand: 1 }, { stock_key: key('k2'), kind: 'packing', packing_item_id: 'k2', received: 0, adjusted: 0, used: 2, on_hand: -2 }]
  db.alerts = [{ stock_key: key('k1'), min_qty: 2 }]
  db.transfers = [{ stock_key: 'transfer:d1:ps1', kind: 'transfer', on_hand: 2, reserved: 5, available: -3 }, { stock_key: 'transfer:d1:ps2', kind: 'transfer', on_hand: 9, reserved: 1, available: 8 }]
})

describe('DashboardPage', () => {
  it('greets the signed-in person by first name and sums up what is waiting, including low prints', async () => {
    renderWithAuth(<DashboardPage />, admin())
    expect(screen.getByRole('heading', { level: 1, name: /^Good (morning|afternoon|evening), Ada$/ })).toBeInTheDocument()
    expect(await screen.findByText('You have 3 orders to start, 1 to dispatch, 4 with the courier and 3 low-stock lines.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'New order' })).toHaveAttribute('href', '/orders/new')
  })

  it('shows loading first', () => {
    renderWithAuth(<DashboardPage />, admin())
    expect(screen.getAllByRole('status').length).toBeGreaterThan(0)
  })

  it('headline figures: sales, estimated profit, items sold and orders, with the change against the period before', async () => {
    renderWithAuth(<DashboardPage />, admin())
    const sales = await screen.findByText('Sales', { selector: '.stat__label' })
    const kpis = sales.closest('.kpis') as HTMLElement
    expect(kpis).toHaveTextContent('LKR 12,000.00')
    expect(kpis).toHaveTextContent('+50%')            // sales 8,000 -> 12,000
    expect(kpis).toHaveTextContent('LKR 4,500.00')    // profit
    expect(kpis).toHaveTextContent('-10%')            // profit 5,000 -> 4,500
    expect(kpis).toHaveTextContent('2 units had no cost recorded')
    expect(within(kpis).getByText('Items sold').closest('.kpi')).toHaveTextContent('8')
    expect(within(kpis).getByText('Orders').closest('.kpi')).toHaveTextContent('LKR 2,400.00 average')
  })

  it('rounds a profit that arrives as a fraction, from averaged stock costs', () => {
    expect(toReport({ period: { profit_minor: 63695.454545 } }).period.profit_minor).toBe(63695)
  })

  it('staff see sales and items but no profit', async () => {
    db.role = 'staff'
    db.report = { ...db.report, period: { ...(db.report.period as object), profit_minor: null, uncosted_units: null }, previous: { ...(db.report.previous as object), profit_minor: null } }
    renderWithAuth(<DashboardPage />, admin())
    await screen.findByText('Items sold')
    expect(screen.queryByText('Estimated profit')).not.toBeInTheDocument()
    expect(screen.queryByText(/no cost recorded/)).not.toBeInTheDocument()
  })

  it('the period buttons ask for the matching dates', async () => {
    renderWithAuth(<DashboardPage />, admin())
    await screen.findByText('Items sold')
    expect(screen.getByRole('button', { name: 'This month' })).toHaveAttribute('aria-pressed', 'true')
    await userEvent.click(screen.getByRole('button', { name: 'Last month' }))
    await waitFor(() => expect(db.reportArgs.length).toBeGreaterThan(1))
    const last = db.reportArgs.at(-1)!
    expect(String(last.p_from)).toMatch(/^\d{4}-\d{2}-01$/)
    expect(String(last.p_to) > String(last.p_from)).toBe(true)
    expect(screen.getByRole('button', { name: 'Last month' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('charts a month day by day, with the tabs above as the only choice', async () => {
    renderWithAuth(<DashboardPage />, admin())
    const days = await screen.findByRole('list', { name: 'Sales by day' })
    expect(within(days).getAllByRole('listitem')).toHaveLength(2)
    expect(days).toHaveTextContent('1 Dec 26: sales LKR 5,000.00, profit LKR 1,000.00, 2 items, 1 orders.')
    expect(screen.queryByRole('navigation', { name: 'Chart range' })).not.toBeInTheDocument()
  })

  it('lists the monthly bars as text and the fast movers per artwork, colour, size, garment and place', async () => {
    db.report = { ...(db.report as object), days: [] }
    renderWithAuth(<DashboardPage />, admin())
    await userEvent.click(await screen.findByRole('button', { name: 'Last 12 months' }))
    const chart = await screen.findByRole('list', { name: 'Sales by month' })
    expect(within(chart).getAllByRole('listitem')).toHaveLength(12)
    expect(chart).toHaveTextContent('Dec 26: sales LKR 11,000.00, profit LKR 4,400.00, 22 items, 11 orders.')
    const art = screen.getByRole('heading', { name: 'Artworks' }).closest('section')!
    expect(art).toHaveTextContent('Tiger')
    expect(art).toHaveTextContent('Wave')
    expect(screen.getByRole('heading', { name: 'Colours' }).closest('section')).toHaveTextContent('Black')
    expect(screen.getByRole('heading', { name: 'Sizes' }).closest('section')).toHaveTextContent('M')
    expect(screen.getByRole('heading', { name: 'Garments' }).closest('section')).toHaveTextContent('T-shirt › oversize')
    expect(screen.getByRole('heading', { name: 'Print places' }).closest('section')).toHaveTextContent('left chest')
  })

  it('shows orders that are not completed, oldest first, each opening the order, and no recent-orders list', async () => {
    renderWithAuth(<DashboardPage />, admin())
    const list = await screen.findByRole('list', { name: 'Orders not completed' })
    const rows = within(list).getAllByRole('link')
    expect(rows).toHaveLength(2)
    expect(rows[0]).toHaveAttribute('href', '/orders/o1')
    expect(rows[0]).toHaveTextContent('ORD-000001')
    expect(rows[0]).toHaveTextContent('Pat Example')
    expect(rows[0]).toHaveTextContent('Ordered 01/12/2026')
    expect(screen.queryByText('Recently updated')).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Orders by status' })).not.toBeInTheDocument()
  })

  it('hides the not-completed section when every order is finished', async () => {
    db.open = []
    renderWithAuth(<DashboardPage />, admin())
    await screen.findByText('Items sold')
    expect(screen.queryByRole('heading', { name: /Not completed/ })).not.toBeInTheDocument()
  })

  it('low stock: blank garments, packing items and prints, each linking to the inventory', async () => {
    renderWithAuth(<DashboardPage />, admin())
    const packing = (await screen.findByRole('heading', { name: /Packing items/ })).closest('section')!
    expect(packing).toHaveTextContent('Bag')
    expect(packing).toHaveTextContent('Tag')
    expect(within(packing).getByRole('link', { name: 'Open packing items in inventory' })).toHaveAttribute('href', '/inventory?kind=packing&low=1')
    expect(screen.getByRole('link', { name: 'Open blank garments in inventory' })).toHaveAttribute('href', '/inventory?kind=blank&low=1')
    const prints = screen.getByRole('heading', { name: /Prints/ }).closest('section')!
    expect(prints).toHaveTextContent('Tiger · A4')
    expect(prints).toHaveTextContent('3 more needed than in stock')
    expect(prints).not.toHaveTextContent('8 spare')    // the healthy line is not listed
    expect(within(prints).getByRole('link', { name: 'Open prints in inventory' })).toHaveAttribute('href', '/inventory?kind=print')
  })

  it('empty states: no stock and no sales', async () => {
    db.levels = []; db.alerts = []; db.transfers = []; db.open = []
    db.report = { period: { orders: 0, items: 0, sales_minor: 0, profit_minor: 0, uncosted_units: 0 }, previous: {}, months: [], designs: [], colors: [], sizes: [], products: [], places: [] }
    renderWithAuth(<DashboardPage />, admin())
    expect(await screen.findByRole('heading', { name: 'No stock recorded yet' })).toBeInTheDocument()
    expect(await screen.findByText('No orders in this period')).toBeInTheDocument()
    expect(screen.getAllByText('Nothing yet').length).toBe(5)
  })

  it('each section reports its own error with retry; the others still show', async () => {
    db.reportError = true; db.stockError = true
    renderWithAuth(<DashboardPage />, admin())
    await waitFor(() => {
      const text = screen.getAllByRole('alert').map((a) => a.textContent).join(' ')
      expect(text).toContain('Could not load the sales figures')
      expect(text).toContain('Could not load stock')
    })
    expect(screen.getAllByRole('button', { name: 'Try again' }).length).toBe(2)
    expect(await screen.findByRole('list', { name: 'Orders not completed' })).toBeInTheDocument()
  })
})
