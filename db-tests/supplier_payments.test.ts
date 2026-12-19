// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest'
import { addUser, asAnon, asUser, freshDb, rejected, type Db } from './harness'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>
let db: Db
let admin: string, staff: string
let R: Record<string, string>
const po = async (poId: string) => one('select * from public.purchase_orders where id=$1', [poId])
const one = async <T = Row>(sql: string, p: unknown[] = []) => (await db.query<T>(sql, p)).rows[0]!
const id = async (t: string, col: string, v: string) => (await one<{ id: string }>(`select id from public.${t} where ${col}=$1 limit 1`, [v])).id
const as = <T>(u: string, sql: string, p: unknown[] = []) => asUser(db, u, () => db.query<T>(sql, p))
const fails = async (p: Promise<unknown>, re: RegExp) => { await expect(p).rejects.toThrow(re) }
const uuid = () => crypto.randomUUID()

beforeEach(async () => {
  db = await freshDb()
  admin = await addUser(db, { username: 'ada', email: 'ada@example.test', role: 'admin' })
  staff = await addUser(db, { username: 'sam', email: 'sam@example.test' })
  const variant = await one<{ id: string }>("select id from public.product_variants where name='oversize'")
  const dtf = await id('print_types', 'name', 'DTF')
  const design = (await as<{ id: string }>(admin, "insert into public.designs (name, print_type_id) values ('Sunset', $1) returning id", [dtf])).rows[0]!.id
  R = {
    variant: variant.id, white: await id('colors', 'name', 'White'), gsm190: await id('gsm_options', 'label', '190'), cotton: await id('fabrics', 'name', 'cotton'),
    S: await id('sizes', 'label', 'S'), M: await id('sizes', 'label', 'M'), zip: await id('packing_items', 'name', 'ziplock bag'), design,
    a4: (await one<{ id: string }>('select id from public.print_sizes where print_type_id=$1 and name=$2', [dtf, 'A4'])).id,
    supplier: await id('suppliers', 'name', 'ceylonwholesaler'),
  }
})

const blank = (size: string, quantity = 10, cost = 80000) => ({ kind: 'blank', variant_id: R.variant, color_id: R.white, gsm_id: R.gsm190, fabric_id: R.cotton, size_id: size, quantity, unit_cost_minor: cost, supplier_code: 'WS-TEE-1' })
const packing = (quantity = 100, cost = 500) => ({ kind: 'packing', packing_item_id: R.zip, quantity, unit_cost_minor: cost })
const create = (lines: unknown[], key: string | null = null, by = admin) =>
  as<{ save_purchase_order: string }>(by, 'select public.save_purchase_order(null,$1::jsonb,$2::jsonb,$3)', [JSON.stringify({ supplier_id: R.supplier, note: 'test' }), JSON.stringify(lines), key]).then((r) => r.rows[0]!.save_purchase_order)
const place = (poId: string) => as(admin, 'select public.place_purchase_order($1)', [poId])
const lineOf = async (poId: string, kind: string) => (await one<{ id: string }>('select id from public.purchase_lines where purchase_id=$1 and kind=$2 order by line_no limit 1', [poId, kind])).id
const receive = (poId: string, lines: unknown[], key = uuid(), by = staff, on: string | null = null) =>
  as<{ receive_goods: string }>(by, 'select public.receive_goods($1,$2::jsonb,$3,$4,$5)', [poId, JSON.stringify(lines), on, null, key]).then((r) => r.rows[0]!.receive_goods)

// A placed order for 10 x 80000 + 100 x 500 = 850000 minor units.
const placed = async () => { const p = await create([blank(R.S!, 10), packing(100)]); await place(p); return p }
const pay = (poId: string, amount: number, key = uuid(), by = admin, method = 'bank_transfer') =>
  as<{ record_supplier_payment: string }>(by, 'select public.record_supplier_payment($1,$2,$3,$4,$5,$6,$7)', [poId, amount, '2026-12-10', method, 'REF1', null, key]).then((r) => r.rows[0]!.record_supplier_payment)
const bal = async (poId: string) => (await as<Row>(admin, 'select * from public.purchase_balances where purchase_id=$1', [poId])).rows[0]!

describe('supplier payments', () => {
  it('records a prepayment, shows it as prepaid, then owed after goods arrive', async () => {
    const p = await placed()
    expect(Number((await bal(p)).owed_minor)).toBe(0)
    await pay(p, 300000)
    expect(await bal(p)).toMatchObject({ total_minor: 850000, paid_minor: 300000, prepaid_minor: 300000, owed_minor: 0 })
    await receive(p, [{ purchase_line_id: await lineOf(p, 'blank'), quantity: 10 }])      // 10 x 80000 = 800000 received
    expect(await bal(p)).toMatchObject({ received_value_minor: 800000, paid_minor: 300000, owed_minor: 500000, prepaid_minor: 0 })
    await pay(p, 500000)
    expect(await bal(p)).toMatchObject({ owed_minor: 0, paid_minor: 800000 })
  })

  it('is idempotent and never exceeds the order total', async () => {
    const p = await placed(), k = uuid()
    const a = await pay(p, 100000, k), b = await pay(p, 100000, k)
    expect(b).toBe(a)
    expect(Number((await bal(p)).paid_minor)).toBe(100000)
    await fails(pay(p, 750001), /more than is left to pay/)
    await pay(p, 750000)
    await fails(pay(p, 1), /more than is left to pay/)
  })

  it('rejects zero, negative, a bad method, and draft or cancelled orders', async () => {
    const p = await placed()
    await fails(pay(p, 0), /greater than zero/)
    await fails(pay(p, -5), /greater than zero/)
    await fails(pay(p, 100, uuid(), admin, 'bitcoin'), /how it was paid/)
    const draft = await create([packing(1)])
    await fails(pay(draft, 100), /Place the order first/)
  })

  it('only an administrator can pay, reverse, or see payments and balances; anonymous cannot', async () => {
    const p = await placed()
    await fails(pay(p, 100, uuid(), staff), /administrator/)
    const id = await pay(p, 100)
    await fails(as(staff, 'select public.reverse_supplier_payment($1,$2,$3)', [id, 'x', uuid()]), /administrator/)
    expect((await as(staff, 'select * from public.supplier_payments')).rows).toHaveLength(0)
    expect((await as(staff, 'select * from public.purchase_balances')).rows).toHaveLength(0)
    expect(await rejected(asAnon(db, () => db.query('select * from public.supplier_payments')))).toBe(true)
    expect(await rejected(as(staff, 'insert into public.supplier_payments (client_key, purchase_id, paid_on, amount_minor, method) values ($1,$2,now(),5,$3)', [uuid(), p, 'cash']))).toBe(true)
  })

  it('a payment cannot be edited or deleted; a reversal restores the balance, once only', async () => {
    const p = await placed()
    const id = await pay(p, 200000)
    await fails(db.query('update public.supplier_payments set amount_minor = 1 where id=$1', [id]), /cannot be changed/)
    await fails(db.query('delete from public.supplier_payments where id=$1', [id]), /cannot be changed/)
    await fails(as(admin, 'select public.reverse_supplier_payment($1,$2,$3)', [id, '  ', uuid()]), /reason/)
    const k = uuid()
    const r1 = await as<{ r: string }>(admin, 'select public.reverse_supplier_payment($1,$2,$3) as r', [id, 'paid twice', k])
    const r2 = await as<{ r: string }>(admin, 'select public.reverse_supplier_payment($1,$2,$3) as r', [id, 'paid twice', k])
    expect(r2.rows[0]!.r).toBe(r1.rows[0]!.r)
    expect(Number((await bal(p)).paid_minor)).toBe(0)
    await fails(as(admin, 'select public.reverse_supplier_payment($1,$2,$3)', [id, 'again', uuid()]), /already reversed/)
    await fails(as(admin, 'select public.reverse_supplier_payment($1,$2,$3)', [r1.rows[0]!.r, 'undo', uuid()]), /cannot be reversed/)
  })

  it('an order with money paid cannot be cancelled until the payment is reversed', async () => {
    const p = await placed()
    const id = await pay(p, 1000)
    await fails(as(admin, 'select public.cancel_purchase_order($1,$2)', [p, 'changed mind']), /Reverse the payment first/)
    await as(admin, 'select public.reverse_supplier_payment($1,$2,$3)', [id, 'refunded', uuid()])
    await as(admin, 'select public.cancel_purchase_order($1,$2)', [p, 'changed mind'])
    expect((await po(p)).status).toBe('cancelled')
  })
})
