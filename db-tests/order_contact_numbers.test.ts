// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest'
import { addUser, asUser, freshDb, type Db } from './harness'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>
let db: Db
let staff: string
const one = async <T = Row>(sql: string, p: unknown[] = []) => (await db.query<T>(sql, p)).rows[0]!

beforeEach(async () => {
  db = await freshDb()
  staff = await addUser(db, { username: 'sam', email: 'sam@example.test' })
})

// Orders are created through save_order (the app's only path); no items are needed to test customer linking.
const order = async (phone: string, extra: unknown[] = [], name = 'Test Buyer', address = '1 Test Road', orderId: string | null = null) => {
  const id = async (t: string, n: string) => (await one<{ id: string }>(`select id from public.${t} where name=$1`, [n])).id
  const o = { customer_name: name, address, contact_number: phone, payment_type: 'cod', weight_kg: 1, extra_contact_numbers: extra,
    courier_partner_id: await id('courier_partners', 'FADAR'), courier_lane_id: await id('courier_lanes', 'domestic'), courier_category_id: await id('courier_categories', 'Colombo 1-15') }
  const q = async (t: string, c: string, v: string) => (await one<{ id: string }>(`select id from public.${t} where ${c}=$1 limit 1`, [v])).id
  const item = { product_id: (await one<{ product_id: string }>("select product_id from public.product_variants where name='oversize'")).product_id,
    variant_id: await id('product_variants', 'oversize'), color_id: await id('colors', 'White'), gsm_id: await q('gsm_options', 'label', '190'),
    fabric_id: await id('fabrics', 'cotton'), size_id: await q('sizes', 'label', 'S'), prints: [], design_source: 'custom',
    unit_price_minor: 100000, margin_type: 'amount', margin_value: 0 }
  const r = await asUser(db, staff, () => db.query<{ save_order: string }>('select public.save_order($3,$1::jsonb,$2::jsonb) as save_order', [JSON.stringify(o), JSON.stringify(orderId ? [] : [item]), orderId]))
  return db.query<{ id: string; customer_id: string }>('select id, customer_id from public.orders where id=$1', [r.rows[0]!.save_order])
}


const as = <T>(u: string, sql: string, p: unknown[] = []) => asUser(db, u, () => db.query<T>(sql, p))
const stored = async (id: string) => (await db.query<Row>('select extra_contact_numbers e, customer_id from public.orders where id=$1', [id])).rows[0]!
const others = async (cid: string) => (await db.query<Row>('select phone, label, kind from public.customer_aliases where customer_id=$1 order by phone', [cid])).rows

describe('several contact numbers on an order', () => {
  it('saves the other numbers (trimmed, with labels) and adds them to the customer', async () => {
    const r = (await order('0771111111', [{ phone: ' 0722222222 ', label: ' WhatsApp ' }, { phone: '+94 71 333 3333' }])).rows[0]!
    const s = await stored(r.id)
    expect(s.e).toEqual([{ phone: '0722222222', label: 'WhatsApp' }, { phone: '+94 71 333 3333', label: null }])
    expect(await others(r.customer_id)).toEqual([{ phone: '+94 71 333 3333', label: null, kind: 'added' }, { phone: '0722222222', label: 'WhatsApp', kind: 'added' }])
  })

  it('refuses bad numbers, a repeat, the main number again, a label that is too long, and more than 4', async () => {
    await expect(order('0771111111', [{ phone: 'abc' }])).rejects.toThrow(/7 to 15 digits/)
    await expect(order('0771111111', [{ phone: '0722222222' }, { phone: '072 222 2222' }])).rejects.toThrow(/twice/)
    await expect(order('0771111111', [{ phone: '+94 77 111 1111' }])).rejects.toThrow(/already the main/)
    await expect(order('0771111111', [{ phone: '0722222222', label: 'x'.repeat(31) }])).rejects.toThrow(/30 characters/)
    await expect(order('0771111111', [1, 2, 3, 4, 5].map((i) => ({ phone: `07200000${i}${i}0` })))).rejects.toThrow(/up to 4/)
  })

  it('a number that belongs to another customer stays on the order but does not move to this customer', async () => {
    const other = (await order('0774444444')).rows[0]!
    await as(staff, 'select public.add_customer_phone($1,$2,null)', [other.customer_id, '0725555555'])
    const r = (await order('0771111111', [{ phone: '0725555555', label: 'Friend' }, { phone: '0726666666' }])).rows[0]!
    expect((await stored(r.id)).e).toHaveLength(2)
    expect((await others(r.customer_id)).map((x) => x.phone)).toEqual(['0726666666'])
    expect((await others(other.customer_id)).map((x) => x.phone)).toEqual(['0725555555'])
  })

  it('can be changed while the order is open, and is locked once it is completed', async () => {
    const r = (await order('0771111111', [{ phone: '0722222222' }])).rows[0]!
    await order('0771111111', [{ phone: '0727777777', label: 'Home' }], 'Test Buyer', '1 Test Road', r.id)
    expect((await stored(r.id)).e).toEqual([{ phone: '0727777777', label: 'Home' }])
    await order('0771111111', [], 'Test Buyer', '1 Test Road', r.id)
    expect((await stored(r.id)).e).toEqual([])
    await db.query("update public.orders set status='cancelled', cancel_reason='test' where id=$1", [r.id])
    await expect(db.query("update public.orders set extra_contact_numbers='[{\"phone\":\"0728888888\"}]'::jsonb where id=$1", [r.id])).rejects.toThrow(/cannot be changed/)
  })

  it('orders created without the field still work (empty list)', async () => {
    const r = (await order('0771111111')).rows[0]!
    expect((await stored(r.id)).e).toEqual([])
  })
})
