import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { adminProfile, fakeAuth, renderWithAuth } from '../test/utils'
import { transitionBlockers } from './transitions'
import { TracksPanel } from './TracksPanel'
import type { Order } from './types'

// Fixture values are test data, not business data.
const h = vi.hoisted(() => ({ rpcs: [] as { fn: string; args: Record<string, unknown> }[], error: null as null | { message: string; hint: string } }))
vi.mock('../lib/supabase', () => ({ getSupabase: () => ({ rpc: async (fn: string, args: Record<string, unknown>) => { h.rpcs.push({ fn, args }); return { data: null, error: h.error } } }) }))

const base = { id: 'o1', payment_type: 'paid', payment_status: 'awaiting_verification', payment_reference: null, payment_verified_at: null, delivery_status: 'not_shipped', delivered_at: null, delivery_note: null, status: 'ready' }
const show = (o: Partial<Order>, admin = true) => renderWithAuth(<TracksPanel o={{ ...base, ...o } as Order} isAdmin={admin} day={(i) => i ?? '—'} setError={() => {}} />, fakeAuth({ status: 'signedIn', profile: adminProfile }))
beforeEach(() => { h.rpcs = []; h.error = null })

describe('TracksPanel', () => {
  it('verifying a bank transfer needs a reference and goes through the server', async () => {
    show({})
    const btn = screen.getByRole('button', { name: 'Verify payment' })
    expect(btn).toBeDisabled()
    await userEvent.type(screen.getByLabelText('Bank reference or slip number'), 'SLIP-9')
    await userEvent.click(btn)
    await waitFor(() => expect(h.rpcs).toEqual([{ fn: 'verify_payment', args: { p_order: 'o1', p_reference: 'SLIP-9' } }]))
  })
  it('shows a verified payment and lets an admin undo it with a reason only before dispatch', async () => {
    show({ payment_status: 'paid', payment_reference: 'SLIP-9', payment_verified_at: '2026-12-01' })
    expect(screen.getByText(/reference SLIP-9/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: /Undo payment verification/ }))
    expect(screen.getByRole('button', { name: 'Undo verification' })).toBeDisabled()
    await userEvent.type(screen.getByLabelText('Reason'), 'wrong slip')
    await userEvent.click(screen.getByRole('button', { name: 'Undo verification' }))
    await waitFor(() => expect(h.rpcs[0]).toMatchObject({ fn: 'reopen_payment_verification', args: { p_reason: 'wrong slip' } }))
  })
  it('does not offer to undo a verification once the order has been dispatched', () => {
    show({ payment_status: 'paid', payment_verified_at: '2026-12-01', status: 'dispatched', delivery_status: 'in_transit' })
    expect(screen.queryByRole('button', { name: /Undo payment verification/ })).not.toBeInTheDocument()
  })
  it('delivery: delivered, failed needs a note, retry after failure', async () => {
    const { unmount } = show({ payment_status: 'paid', payment_verified_at: '2026-12-01', status: 'dispatched', delivery_status: 'in_transit' })
    expect(screen.getByRole('button', { name: 'Delivery failed' })).toBeDisabled()
    await userEvent.type(screen.getByLabelText(/Delivery note/), 'nobody home')
    await userEvent.click(screen.getByRole('button', { name: 'Delivery failed' }))
    await waitFor(() => expect(h.rpcs[0]).toEqual({ fn: 'set_delivery', args: { p_order: 'o1', p_to: 'failed', p_note: 'nobody home' } }))
    unmount()
    show({ payment_status: 'paid', payment_verified_at: '2026-12-01', status: 'dispatched', delivery_status: 'failed', delivery_note: 'nobody home' })
    await userEvent.click(screen.getByRole('button', { name: 'Try delivery again' }))
    await waitFor(() => expect(h.rpcs[1]).toMatchObject({ fn: 'set_delivery', args: { p_to: 'in_transit' } }))
  })
  it('offers no actions on a cancelled order or a delivered one', () => {
    show({ status: 'cancelled' })
    expect(screen.queryByRole('button', { name: 'Verify payment' })).not.toBeInTheDocument()
  })
  it("shows the server's reason when it refuses", async () => {
    h.error = { message: 'This payment is already verified.', hint: 'user' }
    show({})
    await userEvent.type(screen.getByLabelText('Bank reference or slip number'), 'X')
    await userEvent.click(screen.getByRole('button', { name: 'Verify payment' }))
    await waitFor(() => expect(h.rpcs).toHaveLength(1))
  })
})

describe('dispatch blocker', () => {
  it('says to verify an unverified bank transfer; COD and verified orders are not blocked', () => {
    const o = { status: 'ready', payment_type: 'paid', tracking_number: 'T1', cod_collected_at: null, payment_status: 'awaiting_verification' } as const
    expect(transitionBlockers(o, [{ status: 'done' }], 'dispatched')).toEqual(['Verify the bank transfer before dispatching this order.'])
    expect(transitionBlockers({ ...o, payment_status: 'paid' }, [{ status: 'done' }], 'dispatched')).toEqual([])
    expect(transitionBlockers({ ...o, payment_type: 'cod', payment_status: 'cod_expected' }, [{ status: 'done' }], 'dispatched')).toEqual([])
  })
})
