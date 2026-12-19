// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest'
import { addUser, asAnon, asUser, freshDb, type Db } from './harness'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>
let db: Db
let admin: string, staff: string
const one = async <T = Row>(sql: string, p: unknown[] = []) => (await db.query<T>(sql, p)).rows[0]!
const uuid = () => crypto.randomUUID()

beforeEach(async () => {
  db = await freshDb()
  admin = await addUser(db, { username: 'ada', email: 'ada@example.test', role: 'admin' })
  staff = await addUser(db, { username: 'sam', email: 'sam@example.test' })
})

// Orders are created through save_order (the app's only path); no items are needed to test customer linking.
const order = async (phone: string, name = 'Test Buyer', address = '1 Test Road') => {
  const id = async (t: string, n: string) => (await one<{ id: string }>(`select id from public.${t} where name=$1`, [n])).id
  const o = { customer_name: name, address, contact_number: phone, payment_type: 'cod', weight_kg: 1,
    courier_partner_id: await id('courier_partners', 'FADAR'), courier_lane_id: await id('courier_lanes', 'domestic'), courier_category_id: await id('courier_categories', 'Colombo 1-15') }
  const q = async (t: string, c: string, v: string) => (await one<{ id: string }>(`select id from public.${t} where ${c}=$1 limit 1`, [v])).id
  const item = { product_id: (await one<{ product_id: string }>("select product_id from public.product_variants where name='oversize'")).product_id,
    variant_id: await id('product_variants', 'oversize'), color_id: await id('colors', 'White'), gsm_id: await q('gsm_options', 'label', '190'),
    fabric_id: await id('fabrics', 'cotton'), size_id: await q('sizes', 'label', 'S'), print_type_id: await id('print_types', 'no print'), design_source: 'custom',
    tshirt_manual_minor: 100000, manual_reason: 'test' }
  const r = await db.query<{ save_order: string }>('select public.save_order(null,$1::jsonb,$2::jsonb) as save_order', [JSON.stringify(o), JSON.stringify([item])])
  return db.query<{ id: string; customer_id: string }>('select id, customer_id from public.orders where id=$1', [r.rows[0]!.save_order])
}


const as = <T>(u: string, sql: string, p: unknown[] = []) => asUser(db, u, () => db.query<T>(sql, p))
const fails = async (p: Promise<unknown>, re: RegExp) => { await expect(p).rejects.toThrow(re) }
const cust = async (phone: string, name: string, extra: Row = {}) =>
  (await as<{ id: string }>(admin, 'insert into public.customers (name, phone, email, address, notes) values ($1,$2,$3,$4,$5) returning id', [name, phone, extra.email ?? null, extra.address ?? '', extra.notes ?? null])).rows[0]!.id
const merge = (src: string, tgt: string, reason = 'same person', key = uuid(), by = admin) =>
  as<{ merge_customers: string }>(by, 'select public.merge_customers($1,$2,$3,$4)', [src, tgt, reason, key]).then((r) => r.rows[0]!.merge_customers)
const get = (id: string) => one('select * from public.customers where id=$1', [id])

describe('merging customers', () => {
  it('merges the source into the kept customer: source deactivated and marked, nothing deleted, details kept in a record', async () => {
    const keep = await cust('0771111111', 'Nimal Perera'); const dup = await cust('0772222222', 'Nimal P.', { email: 'n@example.test', address: '5 Old Road', notes: 'likes red' })
    const mid = await merge(dup, keep)
    const s = await get(dup); const t = await get(keep)
    expect(s.merged_into_id).toBe(keep); expect(s.archived_at).not.toBeNull(); expect(s.merged_at).not.toBeNull()
    expect(t.merged_into_id).toBeNull(); expect(t.archived_at).toBeNull()
    expect([t.email, t.address]).toEqual(['n@example.test', '5 Old Road'])                    // blanks filled from the source
    const rec = await one('select * from public.customer_merges where id=$1', [mid])
    expect(rec.source_details).toMatchObject({ name: 'Nimal P.', notes: 'likes red', phone: '0772222222' })
    expect(Number((await one('select count(*)::int c from public.customers')).c)).toBe(2)       // nothing deleted
  })
  it('never overwrites what the kept customer already has', async () => {
    const keep = await cust('0771111111', 'Kept', { email: 'keep@example.test', address: '1 Keep Rd' }); const dup = await cust('0772222222', 'Dup', { email: 'dup@example.test', address: '2 Dup Rd' })
    await merge(dup, keep)
    expect(await get(keep)).toMatchObject({ email: 'keep@example.test', address: '1 Keep Rd', name: 'Kept' })
  })
  it('the merged number now leads to the kept customer: a new order does not create a new customer', async () => {
    const keep = await cust('0771111111', 'Nimal Perera'); const dup = await cust('0772222222', 'Nimal P.')
    await merge(dup, keep)
    const o = (await order('0772222222', 'Nimal', '9 New Rd')).rows[0]!
    expect(o.customer_id).toBe(keep)
    expect(Number((await one('select count(*)::int c from public.customers')).c)).toBe(2)
    expect((await as(staff, 'select * from public.customer_for_phone($1)', ['+94 77 222 2222'])).rows[0]).toMatchObject({ id: keep })   // another way of writing it
    expect((await as(staff, 'select * from public.customer_for_phone($1)', ['0771111111'])).rows[0]).toMatchObject({ id: keep })
    expect((await as(staff, 'select * from public.customer_for_phone($1)', ['0779999999'])).rows).toHaveLength(0)
  })
  it('the old orders stay as they were and still point at the source, which is merged into the kept customer', async () => {
    const keep = await cust('0771111111', 'Nimal Perera')
    const old = (await order('0772222222', 'Nimal P.')).rows[0]!
    const dup = old.customer_id
    await merge(dup, keep)
    expect((await one('select customer_id, customer_name from public.orders where id=$1', [old.id]))).toMatchObject({ customer_id: dup, customer_name: 'Nimal P.' })
    expect((await one('select count(*)::int c from public.orders o join public.customers c on c.id=o.customer_id where c.merged_into_id=$1', [keep])).c).toBe(1)
    expect((await one('select source_orders from public.customer_merges')).source_orders).toBe(1)
  })
  it('a merged number cannot be added as a new customer, and a merged customer cannot be reactivated or edited back', async () => {
    const keep = await cust('0771111111', 'Keep'); const dup = await cust('0772222222', 'Dup')
    await merge(dup, keep)
    await fails(as(staff, "insert into public.customers (name, phone) values ('Someone','077 222 2222')"), /now belongs to CUS-\d+ \(Keep\)/)
    await fails(as(admin, 'update public.customers set archived_at=null where id=$1', [dup]), /cannot be reactivated/)
    const other = await cust('0774444444', 'Other')
    await fails(as(staff, "update public.customers set phone='0772222222' where id=$1", [other]), /now belongs to CUS-\d+ \(Keep\)/)     // nobody else can take a merged number
    // the kept customer may move to or keep the number it absorbed, because it owns that alias
    await as(staff, "update public.customers set phone='0772222222' where id=$1", [keep])
    expect((await get(keep)).phone).toBe('0772222222')
  })
  it('chains: merging the kept customer onward carries its aliases with it', async () => {
    const a = await cust('0771111111', 'A'); const b = await cust('0772222222', 'B'); const c = await cust('0773333333', 'C')
    await merge(b, a); await merge(a, c)
    expect((await one("select customer_id from public.customer_aliases where phone_key=public.phone_key('0772222222')")).customer_id).toBe(c)
    expect((await one("select customer_id from public.customer_aliases where phone_key=public.phone_key('0771111111')")).customer_id).toBe(c)
    expect((await order('0772222222')).rows[0]!.customer_id).toBe(c)
  })
  it('refuses bad merges: yourself, twice, into something deactivated or merged, no reason; staff and anonymous cannot', async () => {
    const a = await cust('0771111111', 'A'); const b = await cust('0772222222', 'B'); const c = await cust('0773333333', 'C')
    await fails(merge(a, a), /two different customers/)
    await fails(merge(a, b, ' '), /reason/)
    await fails(merge(a, b, 'x', uuid(), staff), /Only an administrator/)
    await fails(asAnon(db, () => db.query('select public.merge_customers($1,$2,$3,$4)', [a, b, 'x', uuid()])), /permission denied/)
    await merge(a, b)
    await fails(merge(a, c), /already merged/)
    await fails(merge(c, a), /Keep an active customer/)
    await as(admin, 'update public.customers set archived_at=now() where id=$1', [c])
    await fails(merge(b, c), /Keep an active customer/)
    await fails(merge(uuid(), b), /does not exist/)
  })
  it('is idempotent (a double click merges once) and the record can never be changed or deleted', async () => {
    const keep = await cust('0771111111', 'Keep'); const dup = await cust('0772222222', 'Dup'); const key = uuid()
    const m1 = await merge(dup, keep, 'same', key); const m2 = await merge(dup, keep, 'same', key)
    expect(m2).toBe(m1)
    expect(Number((await one('select count(*)::int c from public.customer_merges')).c)).toBe(1)
    await fails(db.query("update public.customer_merges set reason='x'"), /cannot be changed or removed/)
    await fails(db.query('delete from public.customer_merges'), /cannot be changed or removed/)
    await fails(db.query('delete from public.customer_aliases'), /cannot be changed or removed/)
    await fails(as(staff, "insert into public.customer_aliases (phone_key, phone, customer_id) values ('1','1',$1)", [keep]), /permission denied/)
    expect((await as(staff, 'select * from public.customer_merges')).rows).toHaveLength(1)
  })
  it('the duplicate finder lists live customers that share a name, ignoring case and spacing', async () => {
    const a = await cust('0771111111', 'Nimal Perera'); const b = await cust('0772222222', ' nimal  perera'.replace('  ', ' ')); await cust('0773333333', 'Kamal')
    const rows = (await as(staff, 'select * from public.customer_duplicate_names')).rows
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ n: 2 }); expect((rows[0] as Row).customer_ids).toEqual([a, b])
    await merge(b, a)
    expect((await as(staff, 'select * from public.customer_duplicate_names')).rows).toHaveLength(0)
  })
})
