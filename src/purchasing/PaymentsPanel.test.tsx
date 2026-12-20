import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { adminProfile, fakeAuth, renderWithAuth } from '../test/utils'
import { PaymentsPanel } from './PaymentsPanel'

const db = vi.hoisted(() => ({
  payments: [] as Record<string, unknown>[], balances: [] as Record<string, unknown>[],
  calls: [] as { fn: string; args: Record<string, unknown> }[], rpcError: null as null | { code: string; message: string; hint?: string },
}))
vi.mock('../lib/supabase', () => ({
  getSupabase: () => ({
    from: (t: string) => { const q: Record<string, unknown> = { select: () => q, order: () => q, then: (f: (v: unknown) => unknown) => Promise.resolve({ data: t === 'supplier_payments' ? db.payments : db.balances, error: null }).then(f) }; return q },
    rpc: async (fn: string, args: Record<string, unknown>) => { db.calls.push({ fn, args }); return { data: null, error: db.rpcError } },
  }),
}))

const money = (n: number) => `LKR ${(n / 100).toFixed(2)}`
const show = () => renderWithAuth(<PaymentsPanel poId="po1" today="2026-12-10" digits={2} money={money} />, fakeAuth({ status: 'signedIn', profile: adminProfile }))
beforeEach(() => {
  db.calls = []; db.rpcError = null
  db.balances = [{ purchase_id: 'po1', total_minor: 850000, received_value_minor: 800000, paid_minor: 300000, owed_minor: 500000, prepaid_minor: 0 }]
  db.payments = [{ id: 's1', display_id: 'SP-000001', purchase_id: 'po1', paid_on: '2026-12-09', amount_minor: 300000, method: 'bank_transfer', reference: 'R1', note: null, reverses_id: null }]
})

describe('PaymentsPanel', () => {
  it('shows paid and owed, and the payments', async () => {
    show()
    expect(await screen.findByText(/Owed for goods received LKR 5000.00/)).toBeInTheDocument()
    expect(screen.getByText(/SP-000001/)).toBeInTheDocument()
  })

  it('records a payment with a duplicate-protection key, and rejects a bad amount before calling the server', async () => {
    show()
    await userEvent.click(await screen.findByRole('button', { name: 'Record payment' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('greater than zero')
    expect(db.calls).toEqual([])
    await userEvent.type(screen.getByLabelText('Amount'), '1,250.50')
    await userEvent.click(screen.getByRole('button', { name: 'Record payment' }))
    await waitFor(() => expect(db.calls).toHaveLength(1))
    expect(db.calls[0]).toMatchObject({ fn: 'record_supplier_payment', args: { p_purchase: 'po1', p_amount: 125050, p_method: 'bank_transfer', p_paid_on: '2026-12-10' } })
    expect(typeof db.calls[0]!.args.p_client_key).toBe('string')
  })

  it('shows the server message when a payment is refused', async () => {
    db.rpcError = { code: '23514', message: 'That is more than is left to pay on PO-1.', hint: 'user' }
    show()
    await userEvent.type(await screen.findByLabelText('Amount'), '100')
    await userEvent.click(screen.getByRole('button', { name: 'Record payment' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('more than is left to pay')
  })

  it('explains in money, before calling the server, when the amount is more than is left to pay', async () => {
    show()
    await userEvent.type(await screen.findByLabelText('Amount'), '6000')
    await userEvent.click(screen.getByRole('button', { name: 'Record payment' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('The order total is LKR 8500.00 and LKR 3000.00 is already paid, so at most LKR 5500.00 can still be paid.')
    expect(db.calls).toEqual([])
  })

  it('asks for a reason before reversing, then reverses', async () => {
    show()
    await userEvent.click(await screen.findByRole('button', { name: 'Reverse' }))
    await userEvent.click(screen.getByRole('button', { name: 'Confirm reversal' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('reason')
    expect(db.calls).toEqual([])
    await userEvent.type(screen.getByLabelText('Reason'), 'paid twice')
    await userEvent.click(screen.getByRole('button', { name: 'Confirm reversal' }))
    await waitFor(() => expect(db.calls[0]).toMatchObject({ fn: 'reverse_supplier_payment', args: { p_payment: 's1', p_reason: 'paid twice' } }))
  })

  it('hides Reverse for a payment that was already reversed and for the reversal itself', async () => {
    db.payments.push({ id: 's2', display_id: 'SP-000002', purchase_id: 'po1', paid_on: '2026-12-10', amount_minor: -300000, method: 'bank_transfer', reference: 'SP-000001', note: 'oops', reverses_id: 's1' })
    show()
    await screen.findByText(/SP-000002/)
    expect(screen.queryByRole('button', { name: 'Reverse' })).toBeNull()
    expect(screen.getByText(/\(reversal\)/)).toBeInTheDocument()
  })
})
