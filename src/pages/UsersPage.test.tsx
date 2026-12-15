import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { UsersPage } from './UsersPage'
import { adminProfile, fakeAuth, renderWithAuth } from '../test/utils'

const rows = [
  { id: 'a1', username: 'ada', display_name: 'Ada', role: 'admin', is_active: true },
  { id: 's1', username: 'sam', display_name: 'Sam', role: 'staff', is_active: true },
  { id: 'i1', username: 'ian', display_name: 'Ian', role: 'staff', is_active: false },
]
const state = vi.hoisted(() => ({ rows: [] as unknown[], listError: false, invoke: vi.fn() }))

vi.mock('../lib/supabase', () => ({
  getSupabase: () => ({
    from: () => ({ select: () => ({ order: async () => (state.listError ? { data: null, error: { message: 'x' } } : { data: state.rows, error: null }) }) }),
    functions: { invoke: state.invoke },
  }),
}))

const auth = () => fakeAuth({ status: 'signedIn', profile: adminProfile })

beforeEach(() => {
  state.rows = rows
  state.listError = false
  state.invoke.mockReset().mockResolvedValue({ data: { id: 'new' }, error: null })
})

describe('UsersPage', () => {
  it('lists users and protects the current admin from self-lockout', async () => {
    renderWithAuth(<UsersPage />, auth())
    const adaRow = (await screen.findByText('(you)')).closest('tr')!
    expect(within(adaRow).getByLabelText('Role for ada')).toBeDisabled()
    expect(within(adaRow).queryByRole('button')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Reactivate ian' })).toBeInTheDocument()
  })

  it('shows loading, then an error with retry', async () => {
    state.listError = true
    renderWithAuth(<UsersPage />, auth())
    expect(screen.getByRole('status')).toHaveTextContent('Loading users')
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load users')
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument()
  })

  it('shows an empty state', async () => {
    state.rows = []
    renderWithAuth(<UsersPage />, auth())
    expect(await screen.findByRole('heading', { name: 'No users yet' })).toBeInTheDocument()
  })

  it('create: validates, and keeps typed values when the server rejects', async () => {
    renderWithAuth(<UsersPage />, auth())
    await screen.findByText('(you)')
    await userEvent.click(screen.getByRole('button', { name: 'Send invitation' }))
    expect(await screen.findByText('Enter a valid email address')).toBeInTheDocument()
    expect(state.invoke).not.toHaveBeenCalled()

    state.invoke.mockResolvedValue({ data: null, error: Object.assign(new Error('x'), { name: 'FunctionsHttpError' }) })
    await userEvent.type(screen.getByLabelText('Username'), 'newbie')
    await userEvent.type(screen.getByLabelText('Display name'), 'New Bie')
    await userEvent.type(screen.getByLabelText('Recovery email'), 'newbie@example.test')
    await userEvent.click(screen.getByRole('button', { name: 'Send invitation' }))
    await waitFor(() => expect(state.invoke).toHaveBeenCalledWith('admin-create-user', { body: { username: 'newbie', displayName: 'New Bie', email: 'newbie@example.test', role: 'staff' } }))
    expect(await screen.findAllByRole('alert')).not.toHaveLength(0)
    expect(screen.getByLabelText('Username')).toHaveValue('newbie')
    expect(screen.getByLabelText('Recovery email')).toHaveValue('newbie@example.test')
  })

  it('create: success clears the form and reports the invitation (no password involved)', async () => {
    renderWithAuth(<UsersPage />, auth())
    await screen.findByText('(you)')
    await userEvent.type(screen.getByLabelText('Username'), 'newbie')
    await userEvent.type(screen.getByLabelText('Display name'), 'New Bie')
    await userEvent.type(screen.getByLabelText('Recovery email'), 'newbie@example.test')
    await userEvent.click(screen.getByRole('button', { name: 'Send invitation' }))
    expect(await screen.findByText(/Invitation sent to newbie@example.test/)).toBeInTheDocument()
    expect(screen.getByLabelText('Username')).toHaveValue('')
    expect(JSON.stringify(state.invoke.mock.calls)).not.toMatch(/"password"/)
  })

  it('deactivation needs a confirmation step', async () => {
    renderWithAuth(<UsersPage />, auth())
    await userEvent.click(await screen.findByRole('button', { name: 'Deactivate sam' }))
    expect(state.invoke).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Confirm deactivate sam' }))
    await waitFor(() => expect(state.invoke).toHaveBeenCalledWith('admin-update-user', { body: { id: 's1', isActive: false } }))
  })

  it('role change calls the update function', async () => {
    renderWithAuth(<UsersPage />, auth())
    await userEvent.selectOptions(await screen.findByLabelText('Role for sam'), 'admin')
    await waitFor(() => expect(state.invoke).toHaveBeenCalledWith('admin-update-user', { body: { id: 's1', role: 'admin' } }))
  })
})
