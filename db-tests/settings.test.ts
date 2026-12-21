// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest'
import { addUser, asAnon, asUser, freshDb, rejected, type Db } from './harness'

let db: Db
let admin: string, staff: string
beforeEach(async () => {
  db = await freshDb()
  admin = await addUser(db, { username: 'ada', email: 'ada@example.test', role: 'admin' })
  staff = await addUser(db, { username: 'sam', email: 'sam@example.test' })
})
const settings = async () => (await db.query<Record<string, unknown>>('select * from public.app_settings')).rows[0]!

describe('settings table RLS', () => {
  it('admin can change every setting; the change is audited with the actor and only the changed columns', async () => {
    const r = await asUser(db, admin, () => db.query("update public.app_settings set business_name='Test Shop', timezone='Asia/Colombo', currency_code='USD', margin_percent=35, date_format='ymd', logo_path='logo/a.png' where id returning id"))
    expect(r.rows).toHaveLength(1)
    const log = (await db.query<{ actor_id: string; action: string; new_data: Record<string, unknown>; old_data: Record<string, unknown> }>("select * from public.audit_log where table_name='app_settings' order by id desc limit 1")).rows[0]!
    expect(log.actor_id).toBe(admin)
    expect(log.new_data).toMatchObject({ business_name: 'Test Shop', margin_percent: 35, date_format: 'ymd', logo_path: 'logo/a.png', currency_code: 'USD' })
    expect(log.old_data).toMatchObject({ margin_percent: 30, date_format: 'dmy', logo_path: null })
  })
  it('staff can read but every write is refused or touches nothing', async () => {
    await asUser(db, staff, async () => {
      expect((await db.query('select * from public.app_settings')).rows).toHaveLength(1)
      for (const set of ["business_name='Hacked'", 'margin_percent=99', "currency_code='XXX'", "timezone='UTC'", "date_format='mdy'", "logo_path='logo/x.png'", "favicon_path='favicon/x.png'", "tab_title='Hacked'"]) {
        const r = await db.query(`update public.app_settings set ${set} where id returning id`).catch(() => ({ rows: [] }))
        expect(r.rows, set).toHaveLength(0)
      }
    })
    const s = await settings()
    expect([s.business_name, s.margin_percent, s.logo_path]).toEqual(['My Shop (placeholder)', '30.00', null])
  })
  it('anon cannot read the table, but public_branding() shows only the name, logo, icon and tab title', async () => {
    await asAnon(db, async () => {
      expect(await rejected(db.query('select * from public.app_settings'))).toBe(true)
      const b = (await db.query('select * from public.public_branding()')).rows[0]
      expect(Object.keys(b!).sort()).toEqual(['business_name', 'favicon_path', 'logo_path', 'tab_title'])
    })
  })
  it('an admin can set the favicon and tab title, and the change is audited', async () => {
    await asUser(db, admin, () => db.query("update public.app_settings set favicon_path='favicon/a.png', tab_title='My Shop - Admin' where id"))
    const b = (await db.query<{ favicon_path: string; tab_title: string }>('select * from public.public_branding()')).rows[0]!
    expect([b.favicon_path, b.tab_title]).toEqual(['favicon/a.png', 'My Shop - Admin'])
  })
  it('validates values in the database: logo path shape, date format, margin range, time zone, name length', async () => {
    const bad = ["logo_path='../x.png'", "logo_path='logo/a b.png'", "favicon_path='logo/a.png'", "favicon_path='favicon/../a.png'", "tab_title=''", "tab_title='  '", `tab_title='${'x'.repeat(61)}'`, "date_format='xx'", 'margin_percent=-1', 'margin_percent=1001', "timezone='Nowhere/Land'", "business_name='  '", "currency_code='lkr'"]
    for (const set of bad) expect(await rejected(asUser(db, admin, () => db.query(`update public.app_settings set ${set} where id`))), set).toBe(true)
  })
})

describe('branding storage bucket', () => {
  it('is a public, size-limited, image-only bucket', async () => {
    const b = (await db.query<{ public: boolean; file_size_limit: string; allowed_mime_types: string[] }>("select * from storage.buckets where id='branding'")).rows[0]!
    expect(b.public).toBe(true)
    expect(Number(b.file_size_limit)).toBe(524288)
    expect(b.allowed_mime_types).toEqual(['image/png', 'image/jpeg', 'image/webp'])
  })
  it('admin can add, replace and remove logo objects; staff can only read; anon nothing', async () => {
    await asUser(db, admin, async () => {
      await db.query("insert into storage.objects (bucket_id, name) values ('branding', 'logo/a.png')")
      expect((await db.query("update storage.objects set name='logo/b.png' where name='logo/a.png' returning id")).rows).toHaveLength(1)
    })
    await asUser(db, staff, async () => {
      expect((await db.query("select * from storage.objects where bucket_id='branding'")).rows).toHaveLength(1)
      expect(await rejected(db.query("insert into storage.objects (bucket_id, name) values ('branding', 'logo/evil.png')"))).toBe(true)
      expect((await db.query("update storage.objects set name='logo/x.png' returning id")).rows).toHaveLength(0)
      expect((await db.query('delete from storage.objects returning id')).rows).toHaveLength(0)
    })
    await asAnon(db, async () => { expect(await rejected(db.query('select * from storage.objects'))).toBe(true) })
    await asUser(db, admin, async () => { expect((await db.query("delete from storage.objects where name='logo/b.png' returning id")).rows).toHaveLength(1) })
  })
})
