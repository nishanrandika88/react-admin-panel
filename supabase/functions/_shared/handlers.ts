// Request handlers with injected dependencies, so they are unit-tested without Deno or a network.
// The thin index.ts files wire real clients. Request bodies (which hold passwords) are never logged.
import type { SupabaseClient } from '@supabase/supabase-js'
import { json, preflight, readJson } from './http.ts'
import { parseCreateUser, parseLogin, parseResetRequest, parseUpdateUser } from './validate.ts'

export interface Deps {
  /** Service-role client. Exists only inside Edge Functions. */
  admin: SupabaseClient
  /** A fresh anon-key client with no session persistence (for sign-in and reset emails). */
  anon: () => SupabaseClient
  /** Verifies a user JWT with Supabase Auth and returns the user id, or null. */
  userIdFromJwt: (jwt: string) => Promise<string | null>
  /** Public site URL, used for CORS and email redirect links. */
  siteUrl: string
}

const DUMMY_EMAIL = 'no-such-user@invalid.example'
type Handler = (req: Request, deps: Deps) => Promise<Response>

function guard(handler: Handler): Handler {
  return async (req, deps) => {
    if (req.method === 'OPTIONS') return preflight(deps.siteUrl)
    if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405, deps.siteUrl)
    try {
      return await handler(req, deps)
    } catch {
      return json({ error: 'internal_error' }, 500, deps.siteUrl) // no details: could echo sensitive input
    }
  }
}

async function requireAdmin(req: Request, deps: Deps): Promise<{ actor: string } | Response> {
  const token = /^Bearer (.+)$/i.exec(req.headers.get('Authorization') ?? '')?.[1]
  const userId = token ? await deps.userIdFromJwt(token) : null
  if (!userId) return json({ error: 'unauthorized' }, 401, deps.siteUrl)
  const { data } = await deps.admin.from('profiles').select('id, role, is_active').eq('id', userId).maybeSingle()
  if (!data || !data.is_active || data.role !== 'admin') return json({ error: 'forbidden' }, 403, deps.siteUrl)
  return { actor: userId }
}

export const handleLogin = guard(async (req, deps) => {
  const parsed = parseLogin(await readJson(req))
  if (!parsed.ok) return json({ error: 'bad_request', message: parsed.error }, 400, deps.siteUrl)
  const { username, password } = parsed.value

  let email: string | null = null
  if (username) {
    const { data } = await deps.admin.rpc('resolve_account_email', { p_identifier: username, p_allow_email: false })
    email = typeof data === 'string' ? data : null
  }
  // Always attempt a sign-in so unknown users cost about the same as wrong passwords.
  const { data, error } = await deps.anon().auth.signInWithPassword({ email: email ?? DUMMY_EMAIL, password })
  if (!email || error || !data.session) {
    return json({ error: 'invalid_credentials', message: 'Invalid username or password' }, 401, deps.siteUrl)
  }
  const { access_token, refresh_token, expires_in, expires_at, token_type } = data.session
  return json({ session: { access_token, refresh_token, expires_in, expires_at, token_type } }, 200, deps.siteUrl)
})

export const handleResetRequest = guard(async (req, deps) => {
  const parsed = parseResetRequest(await readJson(req))
  if (!parsed.ok) return json({ error: 'bad_request', message: parsed.error }, 400, deps.siteUrl)
  const { identifier } = parsed.value
  try {
    const { data } = await deps.admin.rpc('resolve_account_email', {
      p_identifier: identifier.toLowerCase(),
      p_allow_email: true,
    })
    if (typeof data === 'string') {
      await deps.anon().auth.resetPasswordForEmail(data, { redirectTo: `${deps.siteUrl}/reset-password` })
    }
  } catch {
    // Swallow: the response must not reveal whether the account exists or the email send failed.
  }
  return json({ ok: true }, 200, deps.siteUrl)
})

export const handleCreateUser = guard(async (req, deps) => {
  const auth = await requireAdmin(req, deps)
  if (auth instanceof Response) return auth
  const parsed = parseCreateUser(await readJson(req))
  if (!parsed.ok) return json({ error: 'bad_request', message: parsed.error }, 400, deps.siteUrl)
  const { username, displayName, email, role } = parsed.value

  const { data: taken } = await deps.admin.from('profiles').select('id').eq('username', username).maybeSingle()
  if (taken) return json({ error: 'username_taken' }, 409, deps.siteUrl)

  // The invitee sets their own password from the emailed link; no admin ever types or sees one.
  const { data: invited, error: inviteError } = await deps.admin.auth.admin.inviteUserByEmail(email, {
    redirectTo: `${deps.siteUrl}/reset-password`,
  })
  if (inviteError || !invited.user) {
    const exists = inviteError?.code === 'email_exists' || /already/i.test(inviteError?.message ?? '')
    return json({ error: exists ? 'email_taken' : 'invite_failed' }, exists ? 409 : 502, deps.siteUrl)
  }
  const id = invited.user.id
  const { error: profileError } = await deps.admin.rpc('admin_create_profile', {
    p_actor: auth.actor, p_id: id, p_username: username, p_display_name: displayName, p_role: role,
  })
  if (profileError) {
    await deps.admin.auth.admin.deleteUser(id) // roll back the just-created Auth user
    const dup = profileError.code === '23505'
    return json({ error: dup ? 'username_taken' : 'create_failed' }, dup ? 409 : 500, deps.siteUrl)
  }
  return json({ id }, 201, deps.siteUrl)
})

export const handleUpdateUser = guard(async (req, deps) => {
  const auth = await requireAdmin(req, deps)
  if (auth instanceof Response) return auth
  const parsed = parseUpdateUser(await readJson(req))
  if (!parsed.ok) return json({ error: 'bad_request', message: parsed.error }, 400, deps.siteUrl)
  const { id, displayName, role, isActive } = parsed.value

  const { error } = await deps.admin.rpc('admin_update_profile', {
    p_actor: auth.actor, p_id: id,
    p_display_name: displayName ?? null, p_role: role ?? null, p_is_active: isActive ?? null,
  })
  if (error) {
    if (/last active admin/i.test(error.message)) return json({ error: 'last_admin' }, 409, deps.siteUrl)
    if (error.code === 'P0002') return json({ error: 'not_found' }, 404, deps.siteUrl)
    return json({ error: 'update_failed' }, 500, deps.siteUrl)
  }
  if (isActive !== undefined) {
    // DB flag is authoritative (RLS rejects inactive users at once); the Auth ban also stops token refresh.
    const { error: banError } = await deps.admin.auth.admin.updateUserById(id, {
      ban_duration: isActive ? 'none' : '876000h',
    })
    if (banError) return json({ error: 'ban_sync_failed', message: 'Profile updated; Auth sync failed. Retry.' }, 502, deps.siteUrl)
  }
  return json({ ok: true }, 200, deps.siteUrl)
})
