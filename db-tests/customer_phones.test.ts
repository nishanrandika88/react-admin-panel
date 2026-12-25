// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest'
import { addUser, asAnon, asUser, freshDb, type Db } from './harness'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>
let db: Db
let admin: string, staff: string
const one = async <T = Row>(sql: string, p: unknown[] = []) => (await db.query<T>(sql, p)).rows[0]!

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
    fabric_id: await id('fabrics', 'cotton'), size_id: await q('sizes', 'label', 'S'), prints: [], design_source: 'custom',
    unit_price_minor: 100000, margin_type: 'amount', margin_value: 0 }
  const r = await db.query<{ save_order: string }>('select public.save_order(null,$1::jsonb,$2::jsonb) as save_order', [JSON.stringify(o), JSON.stringify([item])])
  return db.query<{ id: string; customer_id: string }>('select id, customer_id from public.orders where id=$1', [r.rows[0]!.save_order])
}


const as = <T>(u: string, sql: string, p: unknown[] = []) => asUser(db, u, () => db.query<T>(sql, p))
const cust = async (phone: string, name: string) =>
  (await as<{ id: string }>(staff, 'insert into public.customers (name, phone, address) values ($1,$2,$3) returning id', [name, phone, ''])).rows[0]!.id
const add = (u: string, id: string, phone: string, label: string | null = null) => as<{ add_customer_phone: string }>(u, 'select public.add_customer_phone($1,$2,$3)', [id, phone, label])
const remove = (u: string, key: string) => as(u, 'select public.remove_customer_phone($1)', [key])
const others = async (id: string) => (await db.query<Row>('select phone, label, kind from public.customer_aliases where customer_id=$1 order by created_at, phone', [id])).rows
const found = async (u: string, phone: string) => (await as<Row>(u, 'select id, display_id from public.customer_for_phone($1)', [phone])).rows[0]

describe('other contact numbers', () => {
  it('staff add numbers with a label, and the customer is found by any of them', async () => {
    const id = await cust('0771111111', 'Nimal')
    await add(staff, id, '+94 72 222 2222', 'WhatsApp'); await add(staff, id, '0713333333')
    expect(await others(id)).toEqual([{ phone: '+94 72 222 2222', label: 'WhatsApp', kind: 'added' }, { phone: '0713333333', label: null, kind: 'added' }])
    expect((await found(staff, '0722222222'))?.id).toBe(id)
    expect((await found(staff, '0713333333'))?.id).toBe(id)
    expect((await found(staff, '0771111111'))?.id).toBe(id)
  })

  it('a new order typed with an extra number attaches to the same customer (no second customer)', async () => {
    const id = await cust('0771111111', 'Nimal')
    await add(staff, id, '0722222222', 'WhatsApp')
    const o = (await order('072 222 2222', 'Nimal P')).rows[0]!
    expect(o.customer_id).toBe(id)
    expect((await db.query<Row>('select count(*)::int n from public.customers')).rows[0]!.n).toBe(1)
  })

  it('a number belongs to one customer only', async () => {
    const a = await cust('0771111111', 'Nimal'), b = await cust('0774444444', 'Kamal')
    await add(staff, a, '0722222222')
    await expect(add(staff, b, '+94 72 222 2222')).rejects.toThrow(/belongs to CUS-/)       // another customer's extra number
    await expect(add(staff, a, '0774444444')).rejects.toThrow(/belongs to CUS-/)             // another customer's main number
    await expect(add(staff, b, '0774444444')).rejects.toThrow(/already this customer/)       // own main number
    await expect(add(staff, a, '072 222 2222')).rejects.toThrow(/already has that number/)   // repeated
    await expect(cust('0722222222', 'Someone new')).rejects.toThrow(/belongs to CUS-/)       // cannot become a new customer
  })

  it('checks the number, the label, the limit of 5, and deactivated customers', async () => {
    const id = await cust('0771111111', 'Nimal')
    await expect(add(staff, id, '12ab')).rejects.toThrow(/7 to 15 digits/)
    await expect(add(staff, id, '0722222222', 'x'.repeat(31))).rejects.toThrow()
    for (let i = 0; i < 5; i++) await add(staff, id, `07200000${i}${i}0`)
    await expect(add(staff, id, '0729999999')).rejects.toThrow(/up to 5/)
    const gone = await cust('0775555555', 'Old'); await as(admin, 'update public.customers set archived_at = now() where id=$1', [gone])
    await expect(add(staff, gone, '0726666666')).rejects.toThrow(/Reactivate/)
  })

  it('an added number can be removed (and is then free); a merged number cannot', async () => {
    const a = await cust('0771111111', 'Nimal'), b = await cust('0774444444', 'Kamal')
    const key = (await add(staff, a, '0722222222')).rows[0]!.add_customer_phone
    await remove(staff, key)
    expect(await others(a)).toEqual([])
    await add(staff, b, '0722222222')                                                         // free to use elsewhere now
    await as(admin, 'select public.merge_customers($1,$2,$3,$4)', [b, a, 'same person', crypto.randomUUID()])
    const merged = (await others(a)).map((r) => [r.phone, r.kind])
    expect(merged).toContainEqual(['0774444444', 'merged'])
    expect(merged).toContainEqual(['0722222222', 'added'])                                    // moves with the merge
    await expect(remove(staff, (await db.query<Row>("select phone_key from public.customer_aliases where kind='merged'")).rows[0]!.phone_key)).rejects.toThrow(/cannot be removed/)
  })

  it('is recorded in the audit log, and needs a signed-in active user', async () => {
    const id = await cust('0771111111', 'Nimal')
    await add(staff, id, '0722222222', 'Home')
    expect((await db.query<Row>("select action, new_data from public.audit_log where table_name='customer_phones'")).rows[0]).toMatchObject({ action: 'insert', new_data: { phone: '0722222222', label: 'Home' } })
    await expect(asAnon(db, () => db.query('select public.add_customer_phone($1,$2,null)', [id, '0723333333']))).rejects.toThrow()
  })

  it('creates a customer with their other numbers in one step, all or nothing', async () => {
    const make = (phone: string, nums: unknown[]) => as<{ create_customer: string }>(staff, 'select public.create_customer($1,$2,$3,$4,$5,$6::jsonb)', ['  Nimal ', phone, '', ' 1 Road ', '', JSON.stringify(nums)])
    const id = (await make('0771111111', [{ phone: '0722222222', label: 'WhatsApp' }, { phone: '0713333333' }])).rows[0]!.create_customer
    expect(await others(id)).toEqual([{ phone: '0713333333', label: null, kind: 'added' }, { phone: '0722222222', label: 'WhatsApp', kind: 'added' }])
    expect((await db.query<Row>('select name, email, address from public.customers where id=$1', [id])).rows[0]).toEqual({ name: 'Nimal', email: null, address: '1 Road' })
    expect((await found(staff, '0713333333'))?.id).toBe(id)
    // a refused number stops everything: no customer is left behind
    await expect(make('0774444444', [{ phone: '0725555555' }, { phone: '0722222222' }])).rejects.toThrow(/belongs to CUS-/)
    expect((await db.query<Row>("select count(*)::int n from public.customers where phone='0774444444'")).rows[0]!.n).toBe(0)
    expect((await db.query<Row>("select count(*)::int n from public.customer_aliases where phone='0725555555'")).rows[0]!.n).toBe(0)
    await expect(make('0776666666', Array.from({ length: 6 }, (_, i) => ({ phone: `07200000${i}${i}0` })))).rejects.toThrow(/up to 5/)
    await expect(as(staff, "select public.create_customer('x','0777777777',null,'',null,'{}'::jsonb)")).rejects.toThrow(/not valid/)
  })
})
