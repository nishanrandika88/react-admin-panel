import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render } from '@testing-library/react'
import type { ReactElement } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { vi } from 'vitest'
import { AuthContext, type AuthApi, type AuthState } from '../auth/AuthContext'

export const staffProfile = { id: 's1', username: 'sam', display_name: 'Sam', role: 'staff', is_active: true } as const
export const adminProfile = { id: 'a1', username: 'ada', display_name: 'Ada', role: 'admin', is_active: true } as const

export function fakeAuth(state: AuthState, over: Partial<AuthApi> = {}): AuthApi {
  return { state, signIn: vi.fn(async () => ({})), signOut: vi.fn(async () => {}), retry: vi.fn(), ...over }
}

export function renderWithAuth(ui: ReactElement, auth: AuthApi, path = '/') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <AuthContext.Provider value={auth}>
        <MemoryRouter initialEntries={[path]}>{ui}</MemoryRouter>
      </AuthContext.Provider>
    </QueryClientProvider>,
  )
}
