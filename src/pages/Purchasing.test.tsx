import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { adminProfile, fakeAuth, renderWithAuth } from '../test/utils'
import { PurchasingPage } from './PurchasingPage'

// Fixture values are test data, not business data.
const h = vi.hoisted(() => ({ rpcs: [] as { fn: string; args: Record<string, unknown> }[], rpcError: null as null | { message: string; hint: string } }))
vi.mock('../lib/supabase', () => ({
  getSupabase: () => ({ from: () => { const q: Record<string, unknown> = { select: () => q, order: () => q, then: (f: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(f) }; return q }, rpc: async (fn: string, args: Record<string, unknown>) => { h.rpcs.push({ fn, args }); return h.rpcError ? { data: null, error: h.rpcError } : { data: 'new-id', error: null } } }),
}))
vi.mock('../reference/api', async (orig) => ({
  ...(await orig<typeof import('../reference/api')>()),
  useReference: () => ({ isPending: false, isError: false, data: {
    settings: { currency_code: 'LKR', currency_minor_digits: 2, margin_percent: 0 },
    tables: { suppliers: [{ id: 's1', name: 'Supplier One' }], packing_items: [{ id: 'k1', name: 'Ziplock bag' }], print_sizes: [], product_variants: [], sizes: [], colors: [], gsm_options: [], fabrics: [] },
  } }),
}))
vi.mock('../products/api', async (orig) => ({ ...(await orig<typeof import('../products/api')>()), useCatalog: () => ({ isPending: false, isError: false, data: { designs: [], products: [], variants: [], images: [] } }) }))
vi.mock('../orders/api', async (orig) => ({ ...(await orig<typeof import('../orders/api')>()), useShopSettings: () => ({ isPending: false, isError: false, data: { timezone: 'UTC', currency_code: 'LKR', currency_minor_digits: 2 } }) }))
const order = { id: 'p1', display_id: 'PO-000001', supplier_id: 's1', status: 'ordered', expected_on: null, note: null, currency_code: 'LKR', currency_minor_digits: 2, total_minor: 100000, placed_at: '2026-12-01', cancel_reason: null, closed_short: false, closed_reason: null, created_at: '2026-12-01' }
const line = { id: 'l1', purchase_id: 'p1', line_no: 1, kind: 'packing', packing_item_id: 'k1', quantity: 10, received_qty: 4, unit_cost_minor: 10000, supplier_code: 'ZB-1' }
vi.mock('../purchasing/api', async (orig) => ({ ...(await orig<typeof import('../purchasing/api')>()), usePurchasing: () => ({ isPending: false, isError: false, data: { orders: [order], lines: [line], receipts: [], supplierItems: [] } }) }))

const admin = () => fakeAuth({ status: 'signedIn', profile: adminProfile })
beforeEach(() => { h.rpcs = []; h.rpcError = null })

describe('PurchasingPage', () => {
  it('lists purchase orders and opens one with ordered, received and outstanding', async () => {
    renderWithAuth(<PurchasingPage />, admin())
    expect(screen.getByText('PO-000001')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Open PO-000001' }))
    expect(screen.getAllByText('Ziplock bag', { selector: 'td' }).length).toBe(2)       // items table + receive form
    expect(screen.getByText('ZB-1')).toBeInTheDocument()
    expect(screen.getByLabelText('Arrived now, line 1')).toHaveValue('6')      // defaults to what is still outstanding
  })
  it('receives goods through the server, once, with a duplicate-protection key', async () => {
    renderWithAuth(<PurchasingPage />, admin())
    await userEvent.click(screen.getByRole('button', { name: 'Open PO-000001' }))
    const q = screen.getByLabelText('Arrived now, line 1')
    await userEvent.clear(q); await userEvent.type(q, '5')
    await userEvent.click(screen.getByRole('button', { name: /Receive these items/ }))
    await waitFor(() => expect(h.rpcs).toHaveLength(1))
    expect(h.rpcs[0]!.fn).toBe('receive_goods')
    expect(h.rpcs[0]!.args).toMatchObject({ p_purchase: 'p1', p_lines: [{ purchase_line_id: 'l1', quantity: 5 }] })
    expect(typeof h.rpcs[0]!.args.p_client_key).toBe('string')
    expect(await screen.findByText(/Received 5 items/)).toBeInTheDocument()
  })
  it('will not send more than is outstanding', async () => {
    renderWithAuth(<PurchasingPage />, admin())
    await userEvent.click(screen.getByRole('button', { name: 'Open PO-000001' }))
    const q = screen.getByLabelText('Arrived now, line 1')
    await userEvent.clear(q); await userEvent.type(q, '7')
    await userEvent.click(screen.getByRole('button', { name: /Receive these items/ }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/more than is still outstanding/)
    expect(h.rpcs).toHaveLength(0)
  })
  it("shows the server's explanation when a receipt is refused", async () => {
    h.rpcError = { message: 'This purchase order is cancelled.', hint: 'user' }
    renderWithAuth(<PurchasingPage />, admin())
    await userEvent.click(screen.getByRole('button', { name: 'Open PO-000001' }))
    await userEvent.click(screen.getByRole('button', { name: /Receive these items/ }))
    expect(await screen.findByRole('alert')).toHaveTextContent('This purchase order is cancelled.')
  })
  it('requires a reason to cancel', async () => {
    renderWithAuth(<PurchasingPage />, admin())
    await userEvent.click(screen.getByRole('button', { name: 'Open PO-000001' }))
    await userEvent.click(screen.getByRole('button', { name: 'Cancel this order' }))
    await userEvent.type(screen.getByLabelText('Reason for cancelling'), 'Supplier out of stock')
    await userEvent.click(screen.getByRole('button', { name: 'Confirm cancel' }))
    await waitFor(() => expect(h.rpcs[0]).toMatchObject({ fn: 'cancel_purchase_order', args: { p_id: 'p1', p_reason: 'Supplier out of stock' } }))
  })
})
