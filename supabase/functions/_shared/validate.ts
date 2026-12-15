// Pure input validation. No Deno- or Supabase-specific imports, so it is unit-tested under Node.

export type Role = 'admin' | 'staff'

const USERNAME = /^[a-z0-9._-]{3,32}$/
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string }
const fail = (error: string): { ok: false; error: string } => ({ ok: false, error })
const isObj = (b: unknown): b is Record<string, unknown> => typeof b === 'object' && b !== null && !Array.isArray(b)

export function normalizeUsername(v: unknown): string | null {
  if (typeof v !== 'string') return null
  const u = v.trim().toLowerCase()
  return USERNAME.test(u) ? u : null
}

export function parseLogin(b: unknown): Parsed<{ username: string | null; password: string }> {
  if (!isObj(b) || typeof b.username !== 'string' || typeof b.password !== 'string') return fail('username and password are required')
  if (b.password.length === 0 || b.password.length > 256) return fail('invalid password length')
  return { ok: true, value: { username: normalizeUsername(b.username), password: b.password } }
}

export function parseResetRequest(b: unknown): Parsed<{ identifier: string }> {
  if (!isObj(b) || typeof b.identifier !== 'string') return fail('identifier is required')
  const identifier = b.identifier.trim()
  if (identifier.length < 3 || identifier.length > 254) return fail('invalid identifier')
  return { ok: true, value: { identifier } }
}

export function parseCreateUser(b: unknown): Parsed<{ username: string; displayName: string; email: string; role: Role }> {
  if (!isObj(b)) return fail('invalid body')
  const username = normalizeUsername(b.username)
  if (!username) return fail('username must be 3-32 characters: a-z, 0-9, dot, underscore, hyphen')
  const displayName = typeof b.displayName === 'string' ? b.displayName.trim() : ''
  if (displayName.length < 1 || displayName.length > 80) return fail('display name must be 1-80 characters')
  const email = typeof b.email === 'string' ? b.email.trim().toLowerCase() : ''
  if (email.length > 254 || !EMAIL.test(email)) return fail('a valid recovery email is required')
  if (b.role !== 'admin' && b.role !== 'staff') return fail('role must be admin or staff')
  return { ok: true, value: { username, displayName, email, role: b.role } }
}

export function parseUpdateUser(
  b: unknown,
): Parsed<{ id: string; displayName?: string; role?: Role; isActive?: boolean }> {
  if (!isObj(b)) return fail('invalid body')
  if (typeof b.id !== 'string' || !UUID.test(b.id)) return fail('invalid id')
  const value: { id: string; displayName?: string; role?: Role; isActive?: boolean } = { id: b.id }
  if (b.displayName !== undefined) {
    const d = typeof b.displayName === 'string' ? b.displayName.trim() : ''
    if (d.length < 1 || d.length > 80) return fail('display name must be 1-80 characters')
    value.displayName = d
  }
  if (b.role !== undefined) {
    if (b.role !== 'admin' && b.role !== 'staff') return fail('role must be admin or staff')
    value.role = b.role
  }
  if (b.isActive !== undefined) {
    if (typeof b.isActive !== 'boolean') return fail('isActive must be boolean')
    value.isActive = b.isActive
  }
  if (value.displayName === undefined && value.role === undefined && value.isActive === undefined) return fail('nothing to update')
  return { ok: true, value }
}
