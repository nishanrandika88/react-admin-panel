import type { SupabaseClient } from '@supabase/supabase-js'
import { describe, expect, it, vi } from 'vitest'
import { handleCreateUser, handleLogin, handleResetRequest, handleUpdateUser, type Deps } from './handlers.ts'

const SITE = 'https://app.example.test'
const ADMIN_ID = '11111111-1111-4111-8111-111111111111'
const USER_ID = '22222222-2222-4222-8222-222222222222'

interface Opts {
  resolvedEmail?: string | null
  signIn?: { data: { session: unknown }; error: unknown }
  jwtUser?: string | null
  actorProfile?: { id: string; role: string; is_active: boolean } | null
  usernameTaken?: boolean
  invite?: { data: { user: { id: string } | null }; error: { code?: string; message?: string } | null }
  rpcError?: { code?: string; message: string } | null
}

function setup(o: Opts = {}) {
  const calls = { rpc: [] as [string, unknown][], signIn: vi.fn(), reset: vi.fn(), invite: vi.fn(), del: vi.fn(), ban: vi.fn() }
  const profilesQuery = (table: string) => ({
    select: () => ({
      eq: (col: string) => ({
        maybeSingle: async () => ({
          data: col === 'username' ? (o.usernameTaken ? { id: 'x' } : null) : (o.actorProfile ?? null),
          error: null, table,
        }),
      }),
    }),
  })
  const admin = {
    rpc: async (name: string, args: unknown) => {
      calls.rpc.push([name, args])
      if (name === 'resolve_account_email') return { data: o.resolvedEmail ?? null, error: null }
      return { data: null, error: o.rpcError ?? null }
    },
    from: profilesQuery,
    auth: { admin: {
      inviteUserByEmail: async (...a: unknown[]) => { calls.invite(...a); return o.invite ?? { data: { user: { id: USER_ID } }, error: null } },
      deleteUser: async (...a: unknown[]) => { calls.del(...a); return { error: null } },
      updateUserById: async (...a: unknown[]) => { calls.ban(...a); return { error: null } },
    } },
  } as unknown as SupabaseClient
  const anon = () => ({ auth: {
    signInWithPassword: async (...a: unknown[]) => { calls.signIn(...a); return o.signIn ?? { data: { session: null }, error: { message: 'bad' } } },
    resetPasswordForEmail: async (...a: unknown[]) => { calls.reset(...a); return { error: null } },
  } }) as unknown as SupabaseClient
  const deps: Deps = { admin, anon, siteUrl: SITE, userIdFromJwt: async () => (o.jwtUser === undefined ? ADMIN_ID : o.jwtUser) }
  return { deps, calls }
}
const post = (body: unknown, token?: string) =>
  new Request('https://fn.test', { method: 'POST', body: JSON.stringify(body), headers: token ? { Authorization: `Bearer ${token}` } : {} })
const adminProfile = { id: ADMIN_ID, role: 'admin', is_active: true }

describe('username-login', () => {
  const session = { access_token: 'a', refresh_token: 'r', expires_in: 3600, expires_at: 1, token_type: 'bearer', user: { email: 'secret@example.test' } }
  it('returns only tokens, never the email or user object', async () => {
    const { deps, calls } = setup({ resolvedEmail: 'sam@example.test', signIn: { data: { session }, error: null } })
    const res = await handleLogin(post({ username: 'Sam', password: 'pw' }), deps)
    expect(res.status).toBe(200)
    const text = await res.text()
    expect(text).not.toContain('example.test')
    expect(JSON.parse(text).session).toEqual({ access_token: 'a', refresh_token: 'r', expires_in: 3600, expires_at: 1, token_type: 'bearer' })
    expect(calls.signIn).toHaveBeenCalledWith({ email: 'sam@example.test', password: 'pw' })
  })
  it('gives the same 401 body for unknown user and wrong password, and still attempts a sign-in', async () => {
    const unknown = setup({ resolvedEmail: null })
    const wrong = setup({ resolvedEmail: 'sam@example.test' })
    const a = await handleLogin(post({ username: 'ghost', password: 'pw' }), unknown.deps)
    const b = await handleLogin(post({ username: 'sam', password: 'bad' }), wrong.deps)
    expect([a.status, b.status]).toEqual([401, 401])
    expect(await a.text()).toBe(await b.text())
    expect(unknown.calls.signIn).toHaveBeenCalledTimes(1)
  })
  it('malformed username is the same generic 401; missing fields are 400', async () => {
    const { deps } = setup()
    expect((await handleLogin(post({ username: '!!', password: 'pw' }), deps)).status).toBe(401)
    expect((await handleLogin(post({ username: 'sam' }), deps)).status).toBe(400)
    expect((await handleLogin(new Request('https://fn.test', { method: 'POST', body: 'not json' }), deps)).status).toBe(400)
  })
  it('rejects non-POST and answers preflight with the site origin only', async () => {
    const { deps } = setup()
    expect((await handleLogin(new Request('https://fn.test'), deps)).status).toBe(405)
    const pre = await handleLogin(new Request('https://fn.test', { method: 'OPTIONS' }), deps)
    expect(pre.status).toBe(204)
    expect(pre.headers.get('Access-Control-Allow-Origin')).toBe(SITE)
  })
})

describe('request-password-reset', () => {
  it('sends for a known account and answers identically for an unknown one', async () => {
    const known = setup({ resolvedEmail: 'sam@example.test' })
    const unknown = setup({ resolvedEmail: null })
    const a = await handleResetRequest(post({ identifier: 'Sam' }), known.deps)
    const b = await handleResetRequest(post({ identifier: 'ghost' }), unknown.deps)
    expect([a.status, b.status]).toEqual([200, 200])
    expect(await a.text()).toBe(await b.text())
    expect(known.calls.reset).toHaveBeenCalledWith('sam@example.test', { redirectTo: `${SITE}/reset-password` })
    expect(unknown.calls.reset).not.toHaveBeenCalled()
  })
})

describe('admin-create-user', () => {
  const body = { username: 'sam', displayName: 'Sam', email: 'sam@example.test', role: 'staff' }
  it('requires a valid JWT and an active admin', async () => {
    expect((await handleCreateUser(post(body), setup().deps)).status).toBe(401)
    expect((await handleCreateUser(post(body, 't'), setup({ jwtUser: null }).deps)).status).toBe(401)
    expect((await handleCreateUser(post(body, 't'), setup({ actorProfile: { id: ADMIN_ID, role: 'staff', is_active: true } }).deps)).status).toBe(403)
    expect((await handleCreateUser(post(body, 't'), setup({ actorProfile: { id: ADMIN_ID, role: 'admin', is_active: false } }).deps)).status).toBe(403)
    expect((await handleCreateUser(post(body, 't'), setup({ actorProfile: null }).deps)).status).toBe(403)
  })
  it('invites by email (no password) then creates the profile attributed to the admin', async () => {
    const { deps, calls } = setup({ actorProfile: adminProfile })
    const res = await handleCreateUser(post(body, 't'), deps)
    expect(res.status).toBe(201)
    expect(await res.json()).toEqual({ id: USER_ID })
    expect(calls.invite).toHaveBeenCalledWith('sam@example.test', { redirectTo: `${SITE}/reset-password` })
    expect(calls.rpc).toContainEqual(['admin_create_profile', { p_actor: ADMIN_ID, p_id: USER_ID, p_username: 'sam', p_display_name: 'Sam', p_role: 'staff' }])
    expect(JSON.stringify(calls.invite.mock.calls)).not.toContain('"password"')
  })
  it('409s on a taken username before sending any invite', async () => {
    const { deps, calls } = setup({ actorProfile: adminProfile, usernameTaken: true })
    expect((await handleCreateUser(post(body, 't'), deps)).status).toBe(409)
    expect(calls.invite).not.toHaveBeenCalled()
  })
  it('409s on an existing email', async () => {
    const { deps } = setup({ actorProfile: adminProfile, invite: { data: { user: null }, error: { code: 'email_exists' } } })
    const res = await handleCreateUser(post(body, 't'), deps)
    expect([res.status, (await res.json()).error]).toEqual([409, 'email_taken'])
  })
  it('deletes the new Auth user if the profile insert fails', async () => {
    const { deps, calls } = setup({ actorProfile: adminProfile, rpcError: { code: 'XX000', message: 'boom' } })
    const res = await handleCreateUser(post(body, 't'), deps)
    expect(res.status).toBe(500)
    expect(calls.del).toHaveBeenCalledWith(USER_ID)
  })
  it('validates input with 400', async () => {
    const { deps } = setup({ actorProfile: adminProfile })
    expect((await handleCreateUser(post({ ...body, email: 'x' }, 't'), deps)).status).toBe(400)
  })
})

describe('admin-update-user', () => {
  it('guards, updates, and bans/unbans Auth when activation changes', async () => {
    expect((await handleUpdateUser(post({ id: USER_ID, role: 'admin' }), setup().deps)).status).toBe(401)
    const { deps, calls } = setup({ actorProfile: adminProfile })
    expect((await handleUpdateUser(post({ id: USER_ID, isActive: false }, 't'), deps)).status).toBe(200)
    expect(calls.ban).toHaveBeenCalledWith(USER_ID, { ban_duration: '876000h' })
    await handleUpdateUser(post({ id: USER_ID, isActive: true }, 't'), deps)
    expect(calls.ban).toHaveBeenLastCalledWith(USER_ID, { ban_duration: 'none' })
  })
  it('does not touch Auth when only the role changes', async () => {
    const { deps, calls } = setup({ actorProfile: adminProfile })
    await handleUpdateUser(post({ id: USER_ID, role: 'admin' }, 't'), deps)
    expect(calls.ban).not.toHaveBeenCalled()
  })
  it('maps the last-admin and not-found database errors', async () => {
    const last = setup({ actorProfile: adminProfile, rpcError: { message: 'Cannot demote or deactivate the last active admin' } })
    const res = await handleUpdateUser(post({ id: USER_ID, role: 'staff' }, 't'), last.deps)
    expect([res.status, (await res.json()).error]).toEqual([409, 'last_admin'])
    const nf = setup({ actorProfile: adminProfile, rpcError: { code: 'P0002', message: 'profile not found' } })
    expect((await handleUpdateUser(post({ id: USER_ID, role: 'staff' }, 't'), nf.deps)).status).toBe(404)
  })
})
