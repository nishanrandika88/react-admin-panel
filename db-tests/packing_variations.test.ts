// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest'
import { addUser, asUser, freshDb, type Db } from './harness'

let db: Db
let admin: string, staff: string
const as = <T>(user: string, sql: string, p: unknown[] = []) => asUser(db, user, () => db.query<T>(sql, p))
type Row = Record<string, unknown>
const add = async (g: string | null, v: string | null, extra = '') => (await as<Row>(admin, `insert into public.packing_items (group_name, variant${extra ? ',' + extra.split('=')[0] : ''}) values ($1,$2${extra ? ',' + extra.split('=')[1] : ''}) returning *`, [g, v])).rows[0]!

beforeEach(async () => {
  db = await freshDb()
  admin = await addUser(db, { username: 'ada', email: 'ada@example.test', role: 'admin' })
  staff = await addUser(db, { username: 'sam', email: 'sam@example.test' })
})

describe('packing item variations', () => {
  it('builds the full name from the item and the size, and keeps each size as its own item', async () => {
    const a = await add('Zip lock bag', '10 x 14'), b = await add('Zip lock bag', '12 x 16'), c = await add('Hang tag', null)
    expect(a.name).toBe('Zip lock bag · 10 x 14')
    expect(b.name).toBe('Zip lock bag · 12 x 16')
    expect(c.name).toBe('Hang tag')
    expect(a.id).not.toBe(b.id)
  })

  it('each size has its own price', async () => {
    const a = await add('Courier bag', 'Small'), b = await add('Courier bag', 'Large')
    await as(admin, 'update public.packing_items set unit_price_minor=1500 where id=$1', [a.id])
    await as(admin, 'update public.packing_items set unit_price_minor=2500 where id=$1', [b.id])
    const r = (await as<Row>(admin, 'select name, unit_price_minor from public.packing_items where group_name=$1 order by unit_price_minor', ['Courier bag'])).rows
    expect(r.map((x) => [x.name, Number(x.unit_price_minor)])).toEqual([['Courier bag · Small', 1500], ['Courier bag · Large', 2500]])
  })

  it('the same size twice is refused; changing the size renames the item; blank size drops the suffix', async () => {
    const a = await add('Zip lock bag', '10 x 14')
    await expect(add('zip lock bag', ' 10 x 14 ')).rejects.toThrow(/duplicate|unique/i)
    await as(admin, "update public.packing_items set variant='11 x 15' where id=$1", [a.id])
    expect((await as<Row>(admin, 'select name from public.packing_items where id=$1', [a.id])).rows[0]!.name).toBe('Zip lock bag · 11 x 15')
    await as(admin, "update public.packing_items set variant='  ' where id=$1", [a.id])
    expect((await as<Row>(admin, 'select name, variant from public.packing_items where id=$1', [a.id])).rows[0]).toEqual({ name: 'Zip lock bag', variant: null })
  })

  it('older callers that set only the name still work, and existing items became their own group', async () => {
    const r = (await as<Row>(admin, "insert into public.packing_items (name) values ('Tissue paper') returning name, group_name, variant")).rows[0]!
    expect(r).toEqual({ name: 'Tissue paper', group_name: 'Tissue paper', variant: null })
    const seeded = (await as<Row>(admin, "select name, group_name from public.packing_items where name='courier bag'")).rows[0]!
    expect(seeded.group_name).toBe('courier bag')
  })

  it('only admins can add or change packing items', async () => {
    await expect(as(staff, "insert into public.packing_items (group_name) values ('Nope')")).rejects.toThrow()
  })
})
