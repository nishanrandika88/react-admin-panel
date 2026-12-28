import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { adminProfile, fakeAuth, renderWithAuth } from '../test/utils'
import type { OrderItem } from '../orders/types'
import type { OrderReturn, ReturnLine } from './api'
import { ReturnCard } from './ReturnCard'
import { StartReturn } from './StartReturn'

// Fixture values are test data, not business data.
const h = vi.hoisted(() => ({ rpcs: [] as { fn: string; args: Record<string, unknown> }[], error: null as null | { message: string; hint: string } }))
vi.mock('../lib/supabase', () => ({ getSupabase: () => ({ rpc: async (fn: string, args: Record<string, unknown>) => { h.rpcs.push({ fn, args }); return { data: null, error: h.error } } }) }))

const tables = { colors: [{ id: 'c1', name: 'Sand' }], sizes: [{ id: 'z1', label: 'M' }], products: [{ id: 'p1', name: 'Product One' }] }
const ret = (o: Partial<OrderReturn> = {}): OrderReturn => ({ id: 'r1', display_id: 'RET-000001', order_id: 'o1', kind: 'customer_return', status: 'expected', reason: 'too small', received_on: null, cancel_reason: null, created_at: 'x',
  orders: { display_id: 'ORD-000001', customer_name: 'Customer A', order_total_minor: 300000, currency_code: 'LKR', currency_minor_digits: 2, payment_status: 'paid' }, ...o })
const line = (n: number, o: Partial<ReturnLine> = {}): ReturnLine => ({ id: `l${n}`, return_id: 'r1', order_item_id: `i${n}`, stock_key: 'blank:k', printed: false, disposition: null, condition_note: null,
  hold_resolved_at: null, hold_resolved_to: null, hold_note: null, voided_at: null, order_items: { line_no: n, color_id: 'c1', size_id: 'z1', size_label: null, product_id: 'p1', variant_id: null }, ...o })
const card = (r: OrderReturn, lines: ReturnLine[], admin = true) => renderWithAuth(
  <ReturnCard ret={r} lines={lines} refunds={[]} tables={tables} isAdmin={admin} today="2026-12-10" digits={2} />, fakeAuth({ status: 'signedIn', profile: adminProfile }))
beforeEach(() => { h.rpcs = []; h.error = null })

describe('ReturnCard', () => {
  it('inspects every piece: a printed piece cannot be put back on the shelf, scrap needs a note', async () => {
    card(ret(), [line(1), line(2, { printed: true })])
    expect(screen.getByRole('option', { name: /not for printed pieces/ })).toBeDisabled()
    await userEvent.click(screen.getByRole('button', { name: 'Parcel received: save inspection' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Choose what to do with every item')
    await userEvent.selectOptions(screen.getByLabelText('What to do with item 1'), 'restock')
    await userEvent.selectOptions(screen.getByLabelText('What to do with item 2'), 'scrap')
    await userEvent.type(screen.getByLabelText(/Condition note, item 2/), 'ink smudged')
    await userEvent.click(screen.getByRole('button', { name: 'Parcel received: save inspection' }))
    await waitFor(() => expect(h.rpcs).toHaveLength(1))
    expect(h.rpcs[0]).toEqual({ fn: 'receive_return', args: { p_return: 'r1', p_received_on: '2026-12-10', p_lines: [{ line_id: 'l1', disposition: 'restock', note: '' }, { line_id: 'l2', disposition: 'scrap', note: 'ink smudged' }] } })
  })
  it("shows the server's reason when it refuses", async () => {
    h.error = { message: 'Say why an item is scrapped or held (e.g. stained, wrong size sent).', hint: 'user' }
    card(ret(), [line(1)])
    await userEvent.selectOptions(screen.getByLabelText('What to do with item 1'), 'hold')
    await userEvent.click(screen.getByRole('button', { name: 'Parcel received: save inspection' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Say why')
  })
  it('a held piece can be decided with a note; unprinted ones can go back on the shelf, printed ones only scrapped', async () => {
    card(ret({ status: 'received', received_on: '2026-12-09' }), [line(1, { disposition: 'hold', condition_note: 'stained' }), line(2, { printed: true, disposition: 'hold', condition_note: 'peeling' })])
    expect(screen.getAllByRole('button', { name: /^Scrap item/ })).toHaveLength(2)
    expect(screen.getAllByRole('button', { name: /back on the shelf/ })).toHaveLength(1)
    const btn = screen.getByRole('button', { name: 'Put item 1 back on the shelf' })
    expect(btn).toBeDisabled()
    await userEvent.type(screen.getByLabelText('Decision note, item 1'), 'washed')
    await userEvent.click(btn)
    await waitFor(() => expect(h.rpcs[0]).toEqual({ fn: 'resolve_hold', args: { p_line: 'l1', p_to: 'restock', p_note: 'washed' } }))
  })
  it('cancelling needs a reason; refunds are for admins and go through the server in minor units', async () => {
    const { unmount } = card(ret(), [line(1)])
    await userEvent.click(screen.getByRole('button', { name: 'Cancel this return' }))
    expect(screen.getByRole('button', { name: 'Confirm cancel' })).toBeDisabled()
    await userEvent.type(screen.getByLabelText('Reason for cancelling'), 'customer kept it')
    await userEvent.click(screen.getByRole('button', { name: 'Confirm cancel' }))
    await waitFor(() => expect(h.rpcs[0]).toMatchObject({ fn: 'cancel_return', args: { p_reason: 'customer kept it' } }))
    unmount()
    card(ret({ status: 'received', received_on: '2026-12-09' }), [line(1, { disposition: 'restock' })])
    await userEvent.type(screen.getByLabelText(/Refund amount/), '1500.50')
    await userEvent.type(screen.getByLabelText('Bank reference'), 'BANK-7')
    await userEvent.click(screen.getByRole('button', { name: 'Record refund' }))
    await waitFor(() => expect(h.rpcs[1]).toMatchObject({ fn: 'record_refund', args: { p_order: 'o1', p_return: 'r1', p_amount_minor: 150050, p_reference: 'BANK-7' } }))
    expect(typeof h.rpcs[1]!.args.p_client_key).toBe('string')
  })
  it('staff cannot record refunds', () => {
    card(ret({ status: 'received', received_on: '2026-12-09' }), [line(1, { disposition: 'restock' })], false)
    expect(screen.queryByRole('button', { name: 'Record refund' })).not.toBeInTheDocument()
    expect(screen.getByText(/Only an administrator records refunds/)).toBeInTheDocument()
  })
  it('an admin records the courier charge in minor units; staff only see it', async () => {
    const { unmount } = card(ret({ status: 'received', received_on: '2026-12-09' }), [line(1, { disposition: 'restock' })])
    await userEvent.type(screen.getByLabelText(/Courier charge we paid/), '450')
    await userEvent.click(screen.getByRole('button', { name: 'Save courier charge' }))
    await waitFor(() => expect(h.rpcs[0]).toEqual({ fn: 'set_return_courier_cost', args: { p_return: 'r1', p_amount_minor: 45000 } }))
    unmount()
    card(ret({ status: 'received', courier_cost_minor: 45000 }), [line(1, { disposition: 'restock' })], false)
    expect(screen.queryByRole('button', { name: 'Save courier charge' })).not.toBeInTheDocument()
    expect(screen.getByText(/Courier charge we paid: LKR 450.00/)).toBeInTheDocument()
  })
})

describe('StartReturn', () => {
  const items = [1, 2].map((n) => ({ id: `i${n}`, line_no: n, status: 'done', product_id: 'p1', color_id: 'c1', product_name_snapshot: null })) as unknown as OrderItem[]
  const start = (taken = new Set<string>(), failed = false) => renderWithAuth(<StartReturn orderId="o1" items={items} taken={taken} deliveryFailed={failed} tables={tables} />, fakeAuth({ status: 'signedIn', profile: adminProfile }))
  it('opens a return for the ticked items and sends a duplicate-protection key', async () => {
    start()
    await userEvent.click(screen.getByRole('button', { name: 'Start a return…' }))
    await userEvent.click(screen.getByRole('button', { name: 'Open return' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Tick the items')
    await userEvent.click(screen.getByLabelText(/Item 2/))
    await userEvent.type(screen.getByLabelText('Reason'), 'wrong size')
    await userEvent.click(screen.getByRole('button', { name: 'Open return' }))
    await waitFor(() => expect(h.rpcs).toHaveLength(1))
    expect(h.rpcs[0]).toMatchObject({ fn: 'open_return', args: { p_order: 'o1', p_kind: 'customer_return', p_reason: 'wrong size', p_items: ['i2'] } })
    expect(typeof h.rpcs[0]!.args.p_client_key).toBe('string')
  })
  it('does not offer items already in a return, and a failed-delivery return needs the delivery failed', async () => {
    start(new Set(['i1']))
    await userEvent.click(screen.getByRole('button', { name: 'Start a return…' }))
    expect(screen.queryByLabelText(/Item 1/)).not.toBeInTheDocument()
    expect(screen.getByRole('option', { name: /mark the delivery failed first/ })).toBeDisabled()
  })
  it('shows nothing when every item is already being returned', () => {
    start(new Set(['i1', 'i2']))
    expect(screen.queryByRole('button', { name: 'Start a return…' })).not.toBeInTheDocument()
  })
})
