import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { LoginPage } from './LoginPage'
import { fakeAuth, renderWithAuth, staffProfile } from '../test/utils'

describe('LoginPage', () => {
  it('validates required fields with accessible errors and does not submit', async () => {
    const auth = fakeAuth({ status: 'signedOut' })
    renderWithAuth(<LoginPage />, auth, '/login')
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }))
    expect(await screen.findByText('Enter your username')).toBeInTheDocument()
    expect(screen.getByLabelText('Username')).toHaveAttribute('aria-invalid', 'true')
    expect(auth.signIn).not.toHaveBeenCalled()
  })

  it('on a failed sign-in shows an alert, keeps the username and clears only the password', async () => {
    const signIn = vi.fn(async () => ({ error: 'Invalid username or password.' }))
    renderWithAuth(<LoginPage />, fakeAuth({ status: 'signedOut' }, { signIn }), '/login')
    await userEvent.type(screen.getByLabelText('Username'), 'sam')
    await userEvent.type(screen.getByLabelText('Password'), 'wrong-password')
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Invalid username or password.')
    expect(signIn).toHaveBeenCalledWith('sam', 'wrong-password', false)
    expect(screen.getByLabelText('Username')).toHaveValue('sam')
    await waitFor(() => expect(screen.getByLabelText('Password')).toHaveValue(''))
  })

  it('remember me is unticked by default and is passed to signIn when ticked', async () => {
    const signIn = vi.fn(async () => ({}))
    renderWithAuth(<LoginPage />, fakeAuth({ status: 'signedOut' }, { signIn }), '/login')
    const box = screen.getByRole('checkbox', { name: 'Remember me on this device' })
    expect(box).not.toBeChecked()
    await userEvent.type(screen.getByLabelText('Username'), 'sam')
    await userEvent.type(screen.getByLabelText('Password'), 'pw')
    await userEvent.click(box)
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }))
    await waitFor(() => expect(signIn).toHaveBeenCalledWith('sam', 'pw', true))
  })

  it('shows the inactive-account notice', () => {
    renderWithAuth(<LoginPage />, fakeAuth({ status: 'signedOut', notice: 'This account is not active.' }), '/login')
    expect(screen.getByRole('status')).toHaveTextContent('not active')
  })

  it('offers password recovery', () => {
    renderWithAuth(<LoginPage />, fakeAuth({ status: 'signedOut' }), '/login')
    expect(screen.getByRole('link', { name: 'Forgot your password?' })).toHaveAttribute('href', '/forgot-password')
  })

  it('does not render the form when already signed in', () => {
    renderWithAuth(<LoginPage />, fakeAuth({ status: 'signedIn', profile: staffProfile }), '/login')
    expect(screen.queryByRole('button', { name: 'Sign in' })).not.toBeInTheDocument()
  })
})
