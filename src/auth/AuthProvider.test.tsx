import type { SupabaseClient } from '@supabase/supabase-js'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { authStorage } from '../lib/authStorage'
import { AuthProvider, useAuth } from './AuthContext'

function fakeClient(o: { session?: unknown; profile?: unknown; profileError?: boolean; invoke?: unknown } = {}) {
  const c = {
    auth: {
      getSession: vi.fn(async () => ({ data: { session: o.session ?? null } })),
      onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
      setSession: vi.fn(async () => ({ error: null })),
      signOut: vi.fn(async () => ({ error: null })),
    },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => (o.profileError ? { data: null, error: { message: 'x' } } : { data: o.profile ?? null, error: null }) }) }) }),
    functions: { invoke: vi.fn(async () => o.invoke ?? { data: null, error: null }) },
  }
  return { c, client: c as unknown as SupabaseClient }
}

function Probe() {
  const { state, signIn } = useAuth()
  return (
    <div>
      <span data-testid="s">{state.status === 'signedOut' && state.notice ? `signedOut:${state.notice}` : state.status}</span>
      <button onClick={() => void signIn('sam', 'pw').then((r) => { document.title = r.error ?? 'ok' })}>go</button>
    </div>
  )
}
const session = { user: { id: 's1' } }
const profile = { id: 's1', username: 'sam', display_name: 'Sam', role: 'staff', is_active: true }

describe('AuthProvider', () => {
  it('is signedOut without a session', async () => {
    render(<AuthProvider client={fakeClient().client}><Probe /></AuthProvider>)
    await waitFor(() => expect(screen.getByTestId('s')).toHaveTextContent('signedOut'))
  })
  it('is signedIn with an active profile', async () => {
    render(<AuthProvider client={fakeClient({ session, profile }).client}><Probe /></AuthProvider>)
    await waitFor(() => expect(screen.getByTestId('s')).toHaveTextContent('signedIn'))
  })
  it('signs out and explains when the profile is inactive or missing', async () => {
    const { c, client } = fakeClient({ session, profile: { ...profile, is_active: false } })
    render(<AuthProvider client={client}><Probe /></AuthProvider>)
    await waitFor(() => expect(screen.getByTestId('s')).toHaveTextContent('not active'))
    expect(c.auth.signOut).toHaveBeenCalled()
  })
  it('surfaces profile load failures as an error state', async () => {
    render(<AuthProvider client={fakeClient({ session, profileError: true }).client}><Probe /></AuthProvider>)
    await waitFor(() => expect(screen.getByTestId('s')).toHaveTextContent('error'))
  })
  it('signIn records the remember-me choice before writing the session', async () => {
    const order: string[] = []
    const { c, client } = fakeClient({ invoke: { data: { session: { access_token: 'a', refresh_token: 'r' } }, error: null } })
    c.auth.setSession.mockImplementation(async () => { order.push(`setSession:${authStorage.isRemembered()}`); return { error: null } })
    function P() { const { signIn } = useAuth(); return <button onClick={() => void signIn('sam', 'pw', true)}>remember</button> }
    render(<AuthProvider client={client}><P /></AuthProvider>)
    await userEvent.click(await screen.findByRole('button', { name: 'remember' }))
    await waitFor(() => expect(order).toEqual(['setSession:true']))
    authStorage.setRemember(false)
  })
  it('signIn calls the username-login function then setSession with tokens only', async () => {
    const tokens = { access_token: 'a', refresh_token: 'r' }
    const { c, client } = fakeClient({ invoke: { data: { session: tokens }, error: null } })
    render(<AuthProvider client={client}><Probe /></AuthProvider>)
    await userEvent.click(await screen.findByRole('button', { name: 'go' }))
    await waitFor(() => expect(c.auth.setSession).toHaveBeenCalledWith(tokens))
    expect(c.functions.invoke).toHaveBeenCalledWith('username-login', { body: { username: 'sam', password: 'pw' } })
  })
})
