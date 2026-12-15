import type { Session, SupabaseClient } from '@supabase/supabase-js'
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { authStorage } from '../lib/authStorage'
import { callFunction } from '../lib/functions'

export type Role = 'admin' | 'staff'
export interface Profile {
  id: string
  username: string
  display_name: string
  role: Role
  is_active: boolean
}
export type AuthState =
  | { status: 'loading' }
  | { status: 'signedOut'; notice?: string }
  | { status: 'error'; message: string }
  | { status: 'signedIn'; profile: Profile }

export interface AuthApi {
  state: AuthState
  signIn: (username: string, password: string, remember?: boolean) => Promise<{ error?: string }>
  signOut: () => Promise<void>
  /** Re-reads the session/profile (e.g. after the error state). */
  retry: () => void
}

export const AuthContext = createContext<AuthApi | null>(null)

export function useAuth(): AuthApi {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>')
  return ctx
}

const INACTIVE = 'This account is not active. Ask an administrator for access.'

export function AuthProvider({ client, children }: { client: SupabaseClient; children: ReactNode }) {
  const [state, setState] = useState<AuthState>({ status: 'loading' })
  const alive = useRef(true)

  const sync = useCallback(
    async (session: Session | null) => {
      if (!session) {
        if (alive.current) setState({ status: 'signedOut' })
        return
      }
      const { data, error } = await client
        .from('profiles')
        .select('id, username, display_name, role, is_active')
        .eq('id', session.user.id)
        .maybeSingle()
      if (!alive.current) return
      if (error) return setState({ status: 'error', message: 'Could not load your profile. Check your connection.' })
      if (!data || !data.is_active) {
        await client.auth.signOut()
        return setState({ status: 'signedOut', notice: INACTIVE })
      }
      setState({ status: 'signedIn', profile: data as Profile })
    },
    [client],
  )

  const fetchSession = useCallback(() => {
    void client.auth.getSession().then(({ data }) => sync(data.session))
  }, [client, sync])

  const retry = useCallback(() => {
    setState({ status: 'loading' })
    fetchSession()
  }, [fetchSession])

  useEffect(() => {
    alive.current = true
    fetchSession()
    const { data } = client.auth.onAuthStateChange((event, session) => {
      if (event === 'INITIAL_SESSION') return // handled by fetchSession()
      // supabase-js docs: never await client calls inside this callback; defer them.
      setTimeout(() => void sync(session), 0)
    })
    return () => {
      alive.current = false
      data.subscription.unsubscribe()
    }
  }, [client, fetchSession, sync])

  const signIn = useCallback<AuthApi['signIn']>(
    async (username, password, remember = false) => {
      const res = await callFunction<{ session: { access_token: string; refresh_token: string } }>(client, 'username-login', { username, password })
      if (res.error) {
        return { error: res.error.status === 401 ? 'Invalid username or password.' : res.error.message }
      }
      authStorage.setRemember(remember) // must be set before the session is written
      const { error } = await client.auth.setSession(res.data.session)
      return error ? { error: 'Could not start your session. Try again.' } : {}
    },
    [client],
  )

  const signOut = useCallback(async () => {
    await client.auth.signOut()
    setState({ status: 'signedOut' })
  }, [client])

  const value = useMemo<AuthApi>(() => ({ state, signIn, signOut, retry }), [state, signIn, signOut, retry])
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}
