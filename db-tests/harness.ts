import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { citext } from '@electric-sql/pglite/contrib/citext'

const root = new URL('..', import.meta.url).pathname

export type Db = PGlite

/** Fresh in-memory Postgres with the stub auth schema and every migration applied in order. */
export async function freshDb(): Promise<Db> {
  const db = new PGlite({ extensions: { citext } })
  await db.exec(readFileSync(join(root, 'db-tests/auth-stub.sql'), 'utf8'))
  const dir = join(root, 'supabase/migrations')
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.sql')).sort()) {
    await db.exec(readFileSync(join(dir, f), 'utf8'))
  }
  return db
}

export async function addUser(
  db: Db,
  o: { username: string; email: string; role?: 'admin' | 'staff'; active?: boolean; name?: string; verified?: boolean },
): Promise<string> {
  const { rows } = await db.query<{ id: string }>('insert into auth.users (email, email_confirmed_at) values ($1, $2) returning id', [o.email, (o.verified ?? true) ? new Date().toISOString() : null])
  const id = rows[0]!.id
  await db.query('insert into public.profiles (id, username, display_name, role, is_active) values ($1,$2,$3,$4,$5)', [
    id, o.username, o.name ?? o.username, o.role ?? 'staff', o.active ?? true,
  ])
  return id
}

export async function asUser<T>(db: Db, userId: string, fn: () => Promise<T>): Promise<T> {
  await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${userId}', false);`)
  try { return await fn() } finally { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false);`) }
}
export async function asAnon<T>(db: Db, fn: () => Promise<T>): Promise<T> {
  await db.exec('set role anon')
  try { return await fn() } finally { await db.exec('reset role') }
}
export async function asService<T>(db: Db, fn: () => Promise<T>): Promise<T> {
  await db.exec('set role service_role')
  try { return await fn() } finally { await db.exec('reset role') }
}

/** Resolves true if the statement is rejected (permission, RLS or constraint), false if it succeeds. */
export async function rejected(p: Promise<unknown>): Promise<boolean> {
  try { await p; return false } catch { return true }
}
