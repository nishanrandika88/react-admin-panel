// @vitest-environment node
import { beforeAll, describe, expect, it } from 'vitest'
import { addUser, asUser, freshDb } from './harness'

let db: Awaited<ReturnType<typeof freshDb>>
let admin: string
beforeAll(async () => { db = await freshDb(); admin = await addUser(db, { username: 'ada', email: 'ada@example.test', role: 'admin' }) })

describe('colours can be arranged', () => {
  it('has a sort_order, and an admin can reorder colours (audited)', async () => {
    await asUser(db, admin, async () => {
      await db.query("insert into public.colors (name, sort_order) values ('Zz Test A', 1), ('Zz Test B', 2)")
      await db.query("update public.colors set sort_order = 9 where name = 'Zz Test A'")
    })
    const r = await db.query<{ name: string }>("select name from public.colors where name like 'Zz Test%' order by sort_order")
    expect(r.rows.map((x) => x.name)).toEqual(['Zz Test B', 'Zz Test A'])
    const log = await db.query("select 1 from public.audit_log where table_name = 'colors' and actor_id is not null")
    expect(log.rows.length).toBeGreaterThan(0)
  })
})
