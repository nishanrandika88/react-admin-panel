// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest'
import { addUser, asAnon, asUser, freshDb, type Db } from './harness'

let db: Db
let admin: string, staff: string
const uuid = () => crypto.randomUUID()
const path = (owner: string = uuid()) => `design/${owner}/${uuid()}.jpg`
const file = (name: string, ageDays: number) =>
  db.query("insert into storage.objects (bucket_id, name, created_at) values ('product-images', $1, now() - make_interval(days => $2))", [name, ageDays])
const list = (u: string) => asUser(db, u, () => db.query<{ name: string }>('select * from public.list_orphan_images()')).then((r) => r.rows.map((x) => x.name))

beforeEach(async () => {
  db = await freshDb()
  admin = await addUser(db, { username: 'ada', email: 'ada@example.test', role: 'admin' })
  staff = await addUser(db, { username: 'sam', email: 'sam@example.test' })
})

describe('orphan pictures', () => {
  it('lists only old files with no picture record; live and archived records protect their files; new files are left alone', async () => {
    const d = (await db.query<{ id: string }>("insert into public.designs (name) values ('Tiger') returning id")).rows[0]!.id
    const d2 = (await db.query<{ id: string }>("insert into public.designs (name) values ('Panther') returning id")).rows[0]!.id
    const orphan = path(d), live = path(d), archived = path(d2), fresh = path(d)
    for (const p of [orphan, live, archived]) await file(p, 3)
    await file(fresh, 0)
    await db.query("insert into public.product_images (design_id, storage_path, mime_type, size_bytes) values ($1,$2,'image/jpeg',10)", [d, live])
    const arch = (await db.query<{ id: string }>("insert into public.product_images (design_id, storage_path, mime_type, size_bytes) values ($1,$2,'image/jpeg',10) returning id", [d2, archived])).rows[0]!.id
    await db.query('update public.product_images set archived_at = now() where id = $1', [arch])
    expect(await list(admin)).toEqual([orphan])
  })

  it('ignores files in other buckets', async () => {
    await db.query("insert into storage.buckets (id, name) values ('branding','branding') on conflict do nothing")
    await db.query("insert into storage.objects (bucket_id, name, created_at) values ('branding','logo.png', now() - interval '9 days')")
    expect(await list(admin)).toEqual([])
  })

  it('only an administrator may look or confirm; anonymous and staff are refused', async () => {
    await expect(list(staff)).rejects.toThrow(/administrator/)
    await expect(asUser(db, staff, () => db.query("select public.confirm_orphan_images(array['x'])"))).rejects.toThrow(/administrator/)
    await expect(asAnon(db, () => db.query('select * from public.list_orphan_images()'))).rejects.toThrow()
  })

  it('confirm returns only paths that are still orphans, so a file attached in the meantime is kept', async () => {
    const d = (await db.query<{ id: string }>("insert into public.designs (name) values ('Lion') returning id")).rows[0]!.id
    const a = path(d), b = path(d), unknown = path(d)
    await file(a, 5); await file(b, 5)
    await db.query("insert into public.product_images (design_id, storage_path, mime_type, size_bytes) values ($1,$2,'image/jpeg',10)", [d, b])
    const r = await asUser(db, admin, () => db.query<{ c: string[] }>('select public.confirm_orphan_images($1::text[]) as c', [[a, b, unknown]]))
    expect(r.rows[0]!.c).toEqual([a])
  })

  it('refuses more than 500 paths at once and never changes any data', async () => {
    const many = Array.from({ length: 501 }, () => path())
    await expect(asUser(db, admin, () => db.query('select public.confirm_orphan_images($1::text[])', [many]))).rejects.toThrow(/at most 500/)
    const before = (await db.query<{ n: string }>('select count(*) as n from storage.objects')).rows[0]!.n
    await list(admin)
    expect((await db.query<{ n: string }>('select count(*) as n from storage.objects')).rows[0]!.n).toBe(before)
  })
})
