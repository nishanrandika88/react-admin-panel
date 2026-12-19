import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { adminProfile, fakeAuth, renderWithAuth, staffProfile } from '../test/utils'
import { CodPage } from './CodPage'

// Fixture values are test data, not business data.
const h = vi.hoisted(() => ({ rpcs: [] as { fn: string; args: Record<string, unknown> }[], error: null as null | { message: string; hint: string } }))
vi.mock('../lib/supabase', () => ({ getSupabase: () => ({ rpc: async (fn: string, args: Record<string, unknown>) => { h.rpcs.push({ fn, args }); return h.error ? { data: null, error: h.error } : { data: 'r1', error: null } } }) }))
vi.mock('../cod/api', async (orig) => ({ ...(await orig<typeof import('../cod/api')>()), useCod: () => ({ isPending: false, isError: false, data: {
  open: [
    { id: 'a', display_id: 'ORD-000001', ordered_date: '2026-12-01', customer_name: 'Customer A', order_total_minor: 300000, status: 'completed', payment_status: 'cod_collected', delivery_status: 'delivered', cod_collected_at: 'x', currency_code: 'LKR', currency_minor_digits: 2 },
    { id: 'b', display_id: 'ORD-000002', ordered_date: '2026-12-02', customer_name: 'Customer B', order_total_minor: 250000, status: 'dispatched', payment_status: 'cod_collected', delivery_status: 'delivered', cod_collected_at: 'x', currency_code: 'LKR', currency_minor_digits: 2 },
    { id: 'c', display_id: 'ORD-000003', ordered_date: '2026-12-03', customer_name: 'Customer C', order_total_minor: 100000, status: 'dispatched', payment_status: 'cod_expected', delivery_status: 'in_transit', cod_collected_at: null, currency_code: 'LKR', currency_minor_digits: 2 },
  ],
  remittances: [{ id: 'r0', display_id: 'REM-000001', reference: 'STMT-0', received_on: '2026-11-30', expected_minor: 100000, received_minor: 95000, variance_minor: -5000, note: 'courier fee', currency_code: 'LKR', created_at: 'x' }],
} }) }))
vi.mock('../orders/api', async (orig) => ({ ...(await orig<typeof import('../orders/api')>()), useShopSettings: () => ({ isPending: false, isError: false, data: { timezone: 'UTC', currency_code: 'LKR', currency_minor_digits: 2 } }) }))

const as = (p: typeof adminProfile | typeof staffProfile) => fakeAuth({ status: 'signedIn', profile: p })
beforeEach(() => { h.rpcs = []; h.error = null })

describe('CodPage', () => {
  it('shows what the courier owes you and lets an admin record a payment for the ticked orders', async () => {
    renderWithAuth(<CodPage />, as(adminProfile))
    expect(screen.getByText(/Courier owes you: LKR 5,500.00/)).toBeInTheDocument()
    await userEvent.click(screen.getByLabelText('Select ORD-000001'))
    expect(screen.getByLabelText(/Amount received/)).toHaveValue('3000.00')                // defaults to the expected total
    await userEvent.type(screen.getByLabelText('Statement or bank reference'), 'STMT-9')
    await userEvent.click(screen.getByRole('button', { name: 'Record payment' }))
    await waitFor(() => expect(h.rpcs).toHaveLength(1))
    expect(h.rpcs[0]).toMatchObject({ fn: 'record_cod_remittance', args: { p_orders: ['a'], p_reference: 'STMT-9', p_received_minor: 300000, p_note: null } })
    expect(typeof h.rpcs[0]!.args.p_client_key).toBe('string')
    expect(await screen.findByText('Recorded 1 order.')).toBeInTheDocument()
  })
  it('will not send a different amount without a note, or nothing selected', async () => {
    renderWithAuth(<CodPage />, as(adminProfile))
    await userEvent.type(screen.getByLabelText('Statement or bank reference'), 'S')
    await userEvent.click(screen.getByRole('button', { name: 'Record payment' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Tick the orders')
    await userEvent.click(screen.getByLabelText('Select ORD-000001'))
    const amt = screen.getByLabelText(/Amount received/)
    await userEvent.clear(amt); await userEvent.type(amt, '2950.00')
    await userEvent.click(screen.getByRole('button', { name: 'Record payment' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('explaining why')
    expect(h.rpcs).toHaveLength(0)
    await userEvent.type(screen.getByLabelText(/^Note/), 'courier fee')
    await userEvent.click(screen.getByRole('button', { name: 'Record payment' }))
    await waitFor(() => expect(h.rpcs[0]).toMatchObject({ args: { p_received_minor: 295000, p_note: 'courier fee' } }))
  })
  it('staff can see the cash but cannot record payments', () => {
    renderWithAuth(<CodPage />, as(staffProfile))
    expect(screen.getByText(/Courier owes you: LKR/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Record payment' })).not.toBeInTheDocument()
    expect(screen.getByText(/Only an administrator records payments/)).toBeInTheDocument()
  })
  it('lists cash not yet collected and the payments already received, with the difference', async () => {
    renderWithAuth(<CodPage />, as(adminProfile))
    await userEvent.click(screen.getByRole('button', { name: /Not collected yet/ }))
    expect(screen.getByText('ORD-000003')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Payments received' }))
    expect(screen.getByText('REM-000001').closest('tr')).toHaveTextContent('courier fee')
  })
  it("shows the server's explanation when it refuses", async () => {
    h.error = { message: 'ORD-000001 is not a collected COD order waiting for payment from the courier.', hint: 'user' }
    renderWithAuth(<CodPage />, as(adminProfile))
    await userEvent.click(screen.getByLabelText('Select ORD-000001'))
    await userEvent.type(screen.getByLabelText('Statement or bank reference'), 'S')
    await userEvent.click(screen.getByRole('button', { name: 'Record payment' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('not a collected COD order')
  })
})
