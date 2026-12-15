// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest'
import { addUser, asAnon, asService, asUser, freshDb, rejected, type Db } from './harness'

let db: Db
let admin: string, staff: string, inactive: string

beforeEach(async () => {
  db = await freshDb()
  admin = await addUser(db, { username: 'ada', email: 'ada@example.test', role: 'admin' })
  staff = await addUser(db, { username: 'sam', email: 'sam@example.test' })
  inactive = await addUser(db, { username: 'ian', email: 'ian@example.test', active: false })
})

const count = async (sql: string) => (await db.query<{ n: number }>(`select count(*)::int n from ${sql}`)).rows[0]!.n

describe('profiles RLS', () => {
  it('anon sees nothing and cannot write', async () => {
    await asAnon(db, async () => {
      expect(await rejected(db.query('select * from public.profiles'))).toBe(true)
      expect(await rejected(db.query("update public.profiles set display_name='x'"))).toBe(true)
    })
  })
  it('active users can read all profiles', async () => {
    expect(await asUser(db, staff, () => count('public.profiles'))).toBe(3)
  })
  it('inactive users see nothing', async () => {
    expect(await asUser(db, inactive, () => count('public.profiles'))).toBe(0)
  })
  it('staff can rename only themselves', async () => {
    await asUser(db, staff, async () => {
      await db.query("update public.profiles set display_name='Sam S' where id=$1", [staff])
      const other = await db.query("update public.profiles set display_name='Hax' where id=$1 returning id", [admin])
      expect(other.rows).toHaveLength(0)
    })
    expect((await db.query<{ display_name: string }>('select display_name from public.profiles where id=$1', [admin])).rows[0]!.display_name).toBe('ada')
  })
  it('nobody can self-promote or change is_active/username via the API', async () => {
    for (const who of [staff, admin]) {
      await asUser(db, who, async () => {
        expect(await rejected(db.query("update public.profiles set role='admin' where id=$1", [who]))).toBe(true)
        expect(await rejected(db.query('update public.profiles set is_active=false where id=$1', [who]))).toBe(true)
        expect(await rejected(db.query("update public.profiles set username='zzz' where id=$1", [who]))).toBe(true)
      })
    }
  })
  it('no client can insert or delete profiles', async () => {
    const { rows } = await db.query<{ id: string }>("insert into auth.users (email) values ('n@example.test') returning id")
    await asUser(db, admin, async () => {
      expect(await rejected(db.query("insert into public.profiles (id, username, display_name) values ($1,'newbie','N')", [rows[0]!.id]))).toBe(true)
      expect(await rejected(db.query('delete from public.profiles where id=$1', [staff]))).toBe(true)
    })
  })
  it('username must be lowercase [a-z0-9._-]{3,32}', async () => {
    for (const bad of ['Ab1', 'ab', 'has space', 'x'.repeat(33), 'bad@name']) {
      const { rows } = await db.query<{ id: string }>('insert into auth.users (email) values ($1) returning id', [`${Math.random()}@example.test`])
      expect(await rejected(db.query("insert into public.profiles (id, username, display_name) values ($1,$2,'x')", [rows[0]!.id, bad]))).toBe(true)
    }
  })
})

describe('last-admin guard', () => {
  it('blocks demoting or deactivating the only active admin', async () => {
    await asService(db, async () => {
      expect(await rejected(db.query('select public.admin_update_profile($1,$1,null,$2,null)', [admin, 'staff']))).toBe(true)
      expect(await rejected(db.query('select public.admin_update_profile($1,$1,null,null,false)', [admin]))).toBe(true)
    })
  })
  it('allows it once a second admin exists', async () => {
    const admin2 = await addUser(db, { username: 'bea', email: 'bea@example.test', role: 'admin' })
    await asService(db, () => db.query('select public.admin_update_profile($1,$2,null,$3,null)', [admin2, admin, 'staff']))
    expect((await db.query<{ role: string }>('select role from public.profiles where id=$1', [admin])).rows[0]!.role).toBe('staff')
  })
})

describe('service-only RPCs', () => {
  it('are not executable by anon/authenticated', async () => {
    const calls = [
      "select public.admin_update_profile(gen_random_uuid(), gen_random_uuid(), 'x', null, null)",
      "select public.resolve_account_email('ada')",
    ]
    for (const sql of calls) {
      await asAnon(db, async () => expect(await rejected(db.query(sql))).toBe(true))
      await asUser(db, admin, async () => expect(await rejected(db.query(sql))).toBe(true))
    }
  })
  it('admin_create_profile requires an active admin actor', async () => {
    const { rows } = await db.query<{ id: string }>("insert into auth.users (email) values ('c@example.test') returning id")
    await asService(db, async () => {
      expect(await rejected(db.query("select public.admin_create_profile($1,$2,'carl','Carl','staff')", [staff, rows[0]!.id]))).toBe(true)
      await db.query("select public.admin_create_profile($1,$2,'Carl','Carl C','staff')", [admin, rows[0]!.id])
    })
    expect((await db.query<{ username: string }>('select username from public.profiles where id=$1', [rows[0]!.id])).rows[0]!.username).toBe('carl')
  })
  it('resolve_account_email maps active usernames only, emails only when allowed', async () => {
    const r = async (a: string, allow = false) =>
      asService(db, async () => (await db.query<{ e: string | null }>('select public.resolve_account_email($1,$2) e', [a, allow])).rows[0]!.e)
    expect(await r('SAM')).toBe('sam@example.test')
    expect(await r('ian')).toBeNull()                       // inactive
    expect(await r('nobody')).toBeNull()
    expect(await r('sam@example.test')).toBeNull()          // email not allowed for login
    expect(await r('sam@example.test', true)).toBe('sam@example.test')
  })
  it('does not resolve an account whose email is not verified (invite not yet accepted)', async () => {
    await addUser(db, { username: 'newbie', email: 'newbie@example.test', verified: false })
    const r = async (a: string, allow: boolean) =>
      asService(db, async () => (await db.query<{ e: string | null }>('select public.resolve_account_email($1,$2) e', [a, allow])).rows[0]!.e)
    expect(await r('newbie', false)).toBeNull()
    expect(await r('newbie@example.test', true)).toBeNull()
  })
})

describe('app_settings', () => {
  it('has exactly one row with the LKR default; staff read, only admin write', async () => {
    expect(await count('public.app_settings')).toBe(1)
    await asUser(db, staff, async () => {
      expect((await db.query<{ c: string }>('select currency_code c from public.app_settings')).rows[0]!.c).toBe('LKR')
      const upd = await db.query("update public.app_settings set business_name='Hax' returning id")
      expect(upd.rows).toHaveLength(0)
    })
    await asUser(db, admin, () => db.query("update public.app_settings set business_name='Renamed'"))
    expect((await db.query<{ b: string }>('select business_name b from public.app_settings')).rows[0]!.b).toBe('Renamed')
  })
  it('rejects a second row, bad currency and unknown time zone', async () => {
    expect(await rejected(db.query('insert into public.app_settings (id) values (false)'))).toBe(true)
    expect(await rejected(db.query("update public.app_settings set currency_code='lk'"))).toBe(true)
    expect(await rejected(db.query("update public.app_settings set timezone='Mars/Base'"))).toBe(true)
  })
})

describe('audit_log', () => {
  it('records who changed what, readable by admin only', async () => {
    await asUser(db, staff, () => db.query("update public.profiles set display_name='Sam S' where id=$1", [staff]))
    const rows = await asUser(db, admin, async () =>
      (await db.query<{ actor_id: string; old_data: Record<string, string>; new_data: Record<string, string> }>(
        "select actor_id, old_data, new_data from public.audit_log where table_name='profiles' and action='update'")).rows)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ actor_id: staff, old_data: { display_name: 'sam' }, new_data: { display_name: 'Sam S' } })
    expect(Object.keys(rows[0]!.new_data)).toEqual(['display_name'])  // only changed columns, no updated_at
    await asUser(db, staff, async () => expect(await count('public.audit_log')).toBe(0))
    await asAnon(db, async () => expect(await rejected(db.query('select * from public.audit_log'))).toBe(true))
  })
  it('attributes RPC changes to the acting admin', async () => {
    await asService(db, () => db.query("select public.admin_update_profile($1,$2,null,null,false)", [admin, staff]))
    const { rows } = await db.query<{ actor_id: string }>("select actor_id from public.audit_log where action='update' and new_data ? 'is_active'")
    expect(rows[0]!.actor_id).toBe(admin)
  })
  it('is append-only for everyone, including writes by clients', async () => {
    await asUser(db, admin, async () => {
      expect(await rejected(db.query("insert into public.audit_log (table_name, action) values ('x','insert')"))).toBe(true)
      expect(await rejected(db.query('update public.audit_log set action=\'update\''))).toBe(true)
      expect(await rejected(db.query('delete from public.audit_log'))).toBe(true)
    })
    expect(await rejected(db.query('delete from public.audit_log'))).toBe(true)     // even the owner
    expect(await rejected(db.query('truncate public.audit_log'))).toBe(true)
  })
  it('stores no email or password anywhere in its payloads', async () => {
    const { rows } = await db.query<{ s: string }>('select coalesce(string_agg(old_data::text || new_data::text, \' \'), \'\') s from public.audit_log')
    expect(rows[0]!.s).not.toMatch(/example\.test|password/i)
  })
})
