import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { adminProfile, fakeAuth, renderWithAuth, staffProfile } from '../test/utils'
import { ProductionPage } from './ProductionPage'

// Fixture values are test data, not business data.
const h = vi.hoisted(() => ({ rpcs: [] as { fn: string; args: Record<string, unknown> }[], error: null as null | { message: string; hint: string }, tracking: true }))
vi.mock('../lib/supabase', () => ({ getSupabase: () => ({ rpc: async (fn: string, args: Record<string, unknown>) => { h.rpcs.push({ fn, args }); return { data: null, error: h.error } } }) }))
vi.mock('../reference/api', async (orig) => ({ ...(await orig<typeof import('../reference/api')>()), useReference: () => ({ isPending: false, isError: false, data: { settings: {}, tables: { colors: [{ id: 'c1', name: 'Sand' }], sizes: [{ id: 'z1', label: 'M' }] } } }) }))
vi.mock('../production/api', async (orig) => {
  const real = await orig<typeof import('../production/api')>()
  const job = (id: string, status: string, n: number, o = {}) => ({ id, order_id: 'o1', order_item_id: `i${n}`, attempt_no: 1, status, operator_id: null, rework_count: 0, qc_note: null, created_at: 'x',
    order_items: { line_no: n, color_id: 'c1', size_id: 'z1', size_label: null, sku_snapshot: null, product_name_snapshot: 'Tee' }, orders: { display_id: 'ORD-000001', customer_name: 'Customer A' }, ...o })
  return { ...real, useProduction: () => ({ isPending: false, isError: false, data: {
    tracking: h.tracking, operators: [{ id: 'a1', display_name: 'Ada' }, { id: 's1', display_name: 'Sam' }],
    jobs: [job('j1', 'queued', 1), job('j2', 'pressing', 2, { operator_id: 's1' }), job('j3', 'qc', 3), job('j4', 'rework', 4, { rework_count: 1, qc_note: 'edge peeling', attempt_no: 2 })],
  } }) }
})

const as = (p: typeof adminProfile | typeof staffProfile) => fakeAuth({ status: 'signedIn', profile: p })
beforeEach(() => { h.rpcs = []; h.error = null; h.tracking = true })

describe('ProductionPage', () => {
  it('starting a queued piece sends the chosen operator (defaulting to the signed-in user)', async () => {
    renderWithAuth(<ProductionPage />, as(staffProfile))
    expect(screen.getByRole('button', { name: /Queued \(1\)/ })).toBeInTheDocument()
    const sel = screen.getByLabelText(/Operator, item 1/) as HTMLSelectElement
    expect(sel.value).toBe('s1')
    await userEvent.selectOptions(sel, 'a1')
    await userEvent.click(screen.getByRole('button', { name: 'Start pressing' }))
    await waitFor(() => expect(h.rpcs).toEqual([{ fn: 'start_production', args: { p_job: 'j1', p_operator: 'a1' } }]))
  })
  it('walks a piece through the stages', async () => {
    renderWithAuth(<ProductionPage />, as(staffProfile))
    await userEvent.click(screen.getByRole('button', { name: /In the press/ }))
    await userEvent.click(screen.getByRole('button', { name: 'Finished pressing: send to QC' }))
    await waitFor(() => expect(h.rpcs[0]).toEqual({ fn: 'finish_press', args: { p_job: 'j2' } }))
  })
  it('QC: pass needs nothing, rework and scrap need a note', async () => {
    renderWithAuth(<ProductionPage />, as(staffProfile))
    await userEvent.click(screen.getByRole('button', { name: /Waiting for QC/ }))
    expect(screen.getByRole('button', { name: 'Needs rework' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Scrap' })).toBeDisabled()
    await userEvent.type(screen.getByLabelText(/QC note, item 3/), 'burn mark')
    await userEvent.click(screen.getByRole('button', { name: 'Scrap' }))
    await waitFor(() => expect(h.rpcs[0]).toEqual({ fn: 'qc_result', args: { p_job: 'j3', p_result: 'scrap', p_note: 'burn mark' } }))
    await userEvent.click(screen.getByRole('button', { name: 'Pass' }))
    await waitFor(() => expect(h.rpcs[1]).toMatchObject({ fn: 'qc_result', args: { p_result: 'pass' } }))
  })
  it('a rework piece shows its history and can be pressed again', async () => {
    renderWithAuth(<ProductionPage />, as(staffProfile))
    await userEvent.click(screen.getByRole('button', { name: /Needs rework \(1\)/ }))
    expect(screen.getByText(/reworked 1×/)).toBeInTheDocument()
    expect(screen.getByText(/edge peeling/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Press again' }))
    await waitFor(() => expect(h.rpcs[0]).toMatchObject({ fn: 'start_production', args: { p_job: 'j4' } }))
  })
  it("shows the server's reason when it refuses", async () => {
    h.error = { message: 'The order is cancelled now. Production only runs while an order is In progress.', hint: 'user' }
    renderWithAuth(<ProductionPage />, as(staffProfile))
    await userEvent.click(screen.getByRole('button', { name: 'Start pressing' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Production only runs')
  })
  it('only an admin can switch tracking; while off it says orders work as before', async () => {
    h.tracking = false
    const { unmount } = renderWithAuth(<ProductionPage />, as(staffProfile))
    expect(screen.getByText(/Orders work as before/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Turn production tracking/ })).not.toBeInTheDocument()
    unmount()
    renderWithAuth(<ProductionPage />, as(adminProfile))
    await userEvent.click(screen.getByRole('button', { name: 'Turn production tracking on' }))
    await waitFor(() => expect(h.rpcs[0]).toEqual({ fn: 'set_production_tracking', args: { p_on: true } }))
  })
})
