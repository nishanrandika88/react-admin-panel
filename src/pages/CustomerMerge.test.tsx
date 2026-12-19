import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { adminProfile, fakeAuth, renderWithAuth, staffProfile } from '../test/utils'
import { CustomersPage } from './CustomersPage'

// Fixture values are test data, not business data.
const h = vi.hoisted(() => ({ data: {} as Record<string, Record<string, unknown>[]>, rpcs: [] as { fn: string; args: Record<string, unknown> }[], error: null as null | { message: string; hint: string } }))
vi.mock('../lib/supabase', () => ({
  getSupabase: () => ({
    from: (table: string) => {
      const q: Record<string, unknown> = {}
      for (const m of ['order', 'is', 'eq', 'or', 'range', 'limit', 'ilike', 'in']) q[m] = () => q
      q.then = (f: (v: unknown) => unknown) => Promise.resolve({ data: h.data[table] ?? [], error: null, count: (h.data[table] ?? []).length }).then(f)
      return { select: () => q }
    },
    rpc: async (fn: string, args: Record<string, unknown>) => { h.rpcs.push({ fn, args }); return { data: 'm1', error: h.error } },
  }),
}))

const c = (n: number, o: Record<string, unknown> = {}) => ({ id: `c${n}`, display_id: `CUS-00000${n}`, name: `Person ${n}`, phone: `07712345${n}0`, email: null, address: `${n} Test Rd`, notes: null, archived_at: null, created_at: '2026-12-01', merged_into_id: null, ...o })
const as = (p: typeof adminProfile | typeof staffProfile) => fakeAuth({ status: 'signedIn', profile: p })
beforeEach(() => {
  h.rpcs = []; h.error = null
  h.data = {
    customers: [c(1, { name: 'Nimal Perera' }), c(2, { name: 'Nimal Perera' }), c(3), c(4, { archived_at: '2026-12-02', merged_into_id: 'c1' })],
    customer_duplicate_names: [{ name_key: 'nimal perera', customer_ids: ['c1', 'c2'], n: 2 }],
  }
})

describe('merging customers', () => {
  it('an admin merges from a row: picks the customer to keep, must give a reason, and the server does the work', async () => {
    renderWithAuth(<CustomersPage />, as(adminProfile))
    await userEvent.click(await screen.findByRole('button', { name: /Merge Person 3 into another customer/ }))
    const dlg = screen.getByRole('group', { name: 'Merge CUS-000003' })
    expect(dlg).toHaveTextContent('cannot be undone')
    await userEvent.click(screen.getByRole('button', { name: 'Merge customers' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Choose the customer to keep')
    await userEvent.click(await screen.findByLabelText(/CUS-000001/))
    await userEvent.click(screen.getByRole('button', { name: 'Merge customers' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Enter a reason')
    await userEvent.type(screen.getByLabelText('Reason'), 'same person, new number')
    await userEvent.click(screen.getByRole('button', { name: 'Merge customers' }))
    await waitFor(() => expect(h.rpcs).toHaveLength(1))
    expect(h.rpcs[0]).toMatchObject({ fn: 'merge_customers', args: { p_source: 'c3', p_target: 'c1', p_reason: 'same person, new number' } })
    expect(typeof h.rpcs[0]!.args.p_client_key).toBe('string')
  })
  it('the duplicates tab lists customers sharing a name and merges the newer into the oldest', async () => {
    renderWithAuth(<CustomersPage />, as(adminProfile))
    await userEvent.click(screen.getByRole('button', { name: 'Possible duplicates' }))
    expect(await screen.findByText('Nimal Perera (2)')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Merge CUS-000002 into CUS-000001' }))
    await userEvent.type(screen.getByLabelText('Reason'), 'duplicate entry')
    await userEvent.click(screen.getByRole('button', { name: 'Merge customers' }))
    await waitFor(() => expect(h.rpcs[0]).toMatchObject({ fn: 'merge_customers', args: { p_source: 'c2', p_target: 'c1' } }))
  })
  it("shows the server's reason when it refuses", async () => {
    h.error = { message: 'Keep an active customer: CUS-000001 is deactivated or merged.', hint: 'user' }
    renderWithAuth(<CustomersPage />, as(adminProfile))
    await userEvent.click(screen.getByRole('button', { name: 'Possible duplicates' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Merge CUS-000002 into CUS-000001' }))
    await userEvent.type(screen.getByLabelText('Reason'), 'x')
    await userEvent.click(screen.getByRole('button', { name: 'Merge customers' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Keep an active customer')
  })
  it('staff can see likely duplicates but cannot merge', async () => {
    renderWithAuth(<CustomersPage />, as(staffProfile))
    expect(screen.queryByRole('button', { name: /into another customer/ })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Possible duplicates' }))
    expect(await screen.findByText('Nimal Perera (2)')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Merge CUS/ })).not.toBeInTheDocument()
  })
  it('a merged customer is labelled Merged, and cannot be merged or reactivated again', async () => {
    renderWithAuth(<CustomersPage />, as(adminProfile))
    await userEvent.click(await screen.findByLabelText('Show deactivated'))
    const row = (await screen.findByText('CUS-000004')).closest('tr')!
    expect(row).toHaveTextContent('Merged')
    expect(row.querySelector('button')?.textContent).toMatch(/Edit/)
    expect(row).not.toHaveTextContent('Reactivate')
    expect(row).not.toHaveTextContent('Merge Person')
  })
})
