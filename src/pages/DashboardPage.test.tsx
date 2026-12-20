import { screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DashboardPage } from './DashboardPage'
import { adminProfile, fakeAuth, renderWithAuth } from '../test/utils'
import { stockKey, blankKey } from '../inventory/stock'

const key = (id: string) => stockKey({ ...blankKey('packing'), packing_item_id: id })
const db = vi.hoisted(() => ({
  counts: {} as Record<string, number>,
  countsError: false,
  recent: [] as Record<string, unknown>[],
  recentError: false,
  levels: [] as Record<string, unknown>[],
  alerts: [] as Record<string, unknown>[],
  stockError: false,
}))
vi.mock('../lib/supabase', () => ({
  getSupabase: () => ({
    rpc: async () => (db.countsError ? { data: null, error: { message: 'x' } } : { data: db.counts, error: null }),
    from: (table: string) => {
      const rows = () => table === 'orders' ? { data: db.recent, error: db.recentError ? { message: 'x' } : null }
        : table === 'stock_levels' ? { data: db.levels, error: db.stockError ? { message: 'x' } : null }
        : table === 'stock_alerts' ? { data: db.alerts, error: null }
        : table === 'packing_items' ? { data: [{ id: 'k1', name: 'Bag', archived_at: null }, { id: 'k2', name: 'Tag', archived_at: null }], error: null }
        : { data: [], error: null }
      const q: Record<string, unknown> = { eq: () => q, order: () => q, limit: () => q, single: async () => ({ data: { currency_code: 'LKR', currency_minor_digits: 2, margin_percent: '30.00', timezone: 'Asia/Colombo', date_format: 'dmy', business_name: 'Shop', logo_path: null }, error: null }), then: (f: (v: unknown) => unknown) => Promise.resolve(rows()).then(f) }
      return { select: () => q }
    },
  }),
}))

const admin = () => fakeAuth({ status: 'signedIn', profile: adminProfile })
const order = (over: Record<string, unknown> = {}) => ({ id: 'o1', display_id: 'ORD-000001', customer_name: 'Pat Example', status: 'new', order_total_minor: '250000', currency_code: 'LKR', currency_minor_digits: 2, updated_at: '2026-12-14T08:00:00Z', ...over })

beforeEach(() => {
  db.counts = { new: 3, in_progress: 2, ready: 1, dispatched: 4, completed: 10, cancelled: 1 }
  db.countsError = false; db.recentError = false; db.stockError = false
  db.recent = [order(), order({ id: 'o2', display_id: 'ORD-000002', status: 'ready' })]
  db.levels = [{ stock_key: key('k1'), kind: 'packing', packing_item_id: 'k1', received: 5, adjusted: 0, used: 4, on_hand: 1 }, { stock_key: key('k2'), kind: 'packing', packing_item_id: 'k2', received: 0, adjusted: 0, used: 2, on_hand: -2 }]
  db.alerts = [{ stock_key: key('k1'), min_qty: 2 }]
})

describe('DashboardPage', () => {
  it('greets the signed-in person by first name and sums up what is waiting, from the stored counts', async () => {
    renderWithAuth(<DashboardPage />, admin())
    expect(screen.getByRole('heading', { level: 1, name: /^Good (morning|afternoon|evening), Ada$/ })).toBeInTheDocument()
    expect(await screen.findByText('You have 3 orders to start, 1 to dispatch, 4 with the courier and 2 low-stock lines.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'New order' })).toHaveAttribute('href', '/orders/new')
  })

  it('shows loading first', () => {
    renderWithAuth(<DashboardPage />, admin())
    expect(screen.getAllByRole('status').length).toBeGreaterThan(0)
  })

  it('shows the same numbers the database returned, each card linking to its filtered list', async () => {
    renderWithAuth(<DashboardPage />, admin())
    const byStatus = await screen.findByRole('heading', { name: 'Orders by status' })
    const section = byStatus.closest('section')!
    const expected: Record<string, [number, string]> = { New: [3, 'new'], 'In progress': [2, 'in_progress'], Ready: [1, 'ready'], Dispatched: [4, 'dispatched'], Completed: [10, 'completed'], Cancelled: [1, 'cancelled'] }
    for (const [label, [n, status]] of Object.entries(expected)) {
      const link = within(section).getByRole('link', { name: `${label}: ${n}. Open the list.` })
      expect(link).toHaveAttribute('href', `/orders?status=${status}`)
    }
    const action = screen.getByRole('heading', { name: /Needs action/ }).closest('section')!
    expect(within(action).getByRole('link', { name: 'To start: 3. Open the list.' })).toHaveAttribute('href', '/orders?status=new')
    expect(within(action).getByRole('link', { name: 'To dispatch: 1. Open the list.' })).toHaveAttribute('href', '/orders?status=ready')
    expect(within(action).getByRole('link', { name: 'To complete: 4. Open the list.' })).toHaveAttribute('href', '/orders?status=dispatched')
    expect(within(action).queryByText(/In progress/)).not.toBeInTheDocument()   // being worked on, not waiting for action
  })

  it('lists recently updated orders linking to each order', async () => {
    renderWithAuth(<DashboardPage />, admin())
    const list = await screen.findByRole('list', { name: 'Recently updated orders' })
    const rows = within(list).getAllByRole('link')
    expect(rows).toHaveLength(2)
    expect(rows[0]).toHaveAttribute('href', '/orders/o1')
    expect(rows[0]).toHaveTextContent('ORD-000001')
    expect(rows[0]).toHaveTextContent('Pat Example')
    expect(rows[0]).toHaveTextContent('LKR 2,500.00')
    expect(rows[0]).toHaveTextContent('14/12/2026 13:30')     // shop time zone and date style
  })

  it('low stock: counts short and low lines per kind and links to the inventory filtered to low stock', async () => {
    renderWithAuth(<DashboardPage />, admin())
    const link = await screen.findByRole('link', { name: 'Packing items: 2. Open the list.' })
    expect(link).toHaveAttribute('href', '/inventory?kind=packing&low=1')
    expect(link).toHaveTextContent('1 short')
    expect(link).toHaveTextContent('Bag')
    expect(link).toHaveTextContent('Tag')
    expect(screen.getByRole('link', { name: 'Blank garments: 0. Open the list.' })).toHaveAttribute('href', '/inventory?kind=blank&low=1')
    expect(screen.getByRole('link', { name: 'Print work: 0. Open the list.' })).toHaveTextContent('Nothing low')
  })

  it('empty states: no orders, no stock', async () => {
    db.counts = {}; db.recent = []; db.levels = []; db.alerts = []
    renderWithAuth(<DashboardPage />, admin())
    expect(await screen.findByRole('heading', { name: 'No orders yet' })).toBeInTheDocument()
    expect(await screen.findByRole('heading', { name: 'No orders to show' })).toBeInTheDocument()
    expect(await screen.findByRole('heading', { name: 'No stock recorded yet' })).toBeInTheDocument()
  })

  it('each section reports its own error with retry; the others still show', async () => {
    db.countsError = true; db.stockError = true
    renderWithAuth(<DashboardPage />, admin())
    await waitFor(() => {
      const text = screen.getAllByRole('alert').map((a) => a.textContent).join(' ')
      expect(text).toContain('Could not load order counts')
      expect(text).toContain('Could not load stock')
    })
    expect(screen.getAllByRole('button', { name: 'Try again' }).length).toBe(2)
    expect(await screen.findByRole('list', { name: 'Recently updated orders' })).toBeInTheDocument()
  })
})
