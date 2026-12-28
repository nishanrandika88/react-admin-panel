import { screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { adminProfile, fakeAuth, renderWithAuth } from '../test/utils'
import { FinancePage } from './FinancePage'

// Fixture values are test data, not business data.
const row = (o: Record<string, unknown>) => ({ ordered_date: '2026-12-10', customer_name: 'Customer', status: 'completed', payment_status: 'paid', billed_minor: 0,
  courier_charged_minor: 0, stock_cost_minor: 0, uncosted_units: 0, free_courier_minor: 0, return_courier_minor: 0, refunded_minor: 0, ...o })
vi.mock('../lib/supabase', () => ({
  getSupabase: () => ({
    rpc: async () => ({ error: null, data: { currency_code: 'LKR', currency_minor_digits: 2, stock_bought_minor: 500000, orders: [
      row({ id: 'a', display_id: 'ORD-000001', billed_minor: 240000, courier_charged_minor: 40000, stock_cost_minor: 80000 }),
      row({ id: 'b', display_id: 'ORD-000002', billed_minor: 200000, payment_status: 'cod_collected', stock_cost_minor: 80000, free_courier_minor: 45000 }),
      row({ id: 'c', display_id: 'ORD-000003', status: 'cancelled', payment_status: 'cod_expected', return_courier_minor: 30000 }),
      row({ id: 'd', display_id: 'ORD-000004', billed_minor: 100000, payment_status: 'cod_expected' }),
    ] } }),
    from: () => ({ select: () => ({ single: async () => ({ data: { currency_code: 'LKR', currency_minor_digits: 2, timezone: 'Asia/Colombo' }, error: null }) }) }),
  }),
}))

const line = (name: string) => screen.getByRole('rowheader', { name }).closest('tr')!

describe('FinancePage', () => {
  it('adds up sales, costs, profit and where the money is', async () => {
    renderWithAuth(<FinancePage />, fakeAuth({ status: 'signedIn', profile: adminProfile }))
    await screen.findByRole('rowheader', { name: 'Billed to customers' })
    expect(line('Billed to customers')).toHaveTextContent('LKR 5,400.00')
    expect(line('Sales')).toHaveTextContent('LKR 5,000.00')
    expect(line('Cost of stock used')).toHaveTextContent('1,600.00')
    expect(line('Courier charges we paid: free deliveries')).toHaveTextContent('450.00')
    expect(line('Courier charges we paid: returns')).toHaveTextContent('300.00')
    expect(line('Profit')).toHaveTextContent('LKR 2,650.00')
    expect(line('Received (bank transfers and COD paid to you)')).toHaveTextContent('2,400.00')
    expect(line('Collected by the courier, not yet paid to you')).toHaveTextContent('2,000.00')
    expect(line('Cash on delivery still to be collected')).toHaveTextContent('1,000.00')
  })
  it('points at orders with no courier charge and no amount paid', async () => {
    renderWithAuth(<FinancePage />, fakeAuth({ status: 'signedIn', profile: adminProfile }))
    const note = (await screen.findByText(/No courier charge on this order/)).closest('p')!
    expect(note).toHaveTextContent('ORD-000004')
    expect(note).not.toHaveTextContent('ORD-000002')
  })
})
