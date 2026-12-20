// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest'
import { addUser, asAnon, asUser, freshDb, rejected, type Db } from './harness'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>
let db: Db
let admin: string, staff: string, inactive: string
let R: Record<string, string>
const one = async <T = Row>(sql: string, p: unknown[] = []) => (await db.query<T>(sql, p)).rows[0]!
const id = async (t: string, col: string, v: string) => (await one<{ id: string }>(`select id from public.${t} where ${col}=$1 limit 1`, [v])).id
const as = <T>(u: string, sql: string, p: unknown[] = []) => asUser(db, u, () => db.query<T>(sql, p))
const fails = async (p: Promise<unknown>, re: RegExp) => { await expect(p).rejects.toThrow(re) }
const uuid = () => crypto.randomUUID()

beforeEach(async () => {
  db = await freshDb()
  admin = await addUser(db, { username: 'ada', email: 'ada@example.test', role: 'admin' })
  staff = await addUser(db, { username: 'sam', email: 'sam@example.test' })
  inactive = await addUser(db, { username: 'ian', email: 'ian@example.test', active: false })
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
const transfer = (quantity = 20, cost = 3000) => ({ kind: 'transfer', design_id: R.design, print_size_id: R.a4, quantity, unit_cost_minor: cost })
const create = (lines: unknown[], key: string | null = null, by = admin) =>
  as<{ save_purchase_order: string }>(by, 'select public.save_purchase_order(null,$1::jsonb,$2::jsonb,$3)', [JSON.stringify({ supplier_id: R.supplier, note: 'test' }), JSON.stringify(lines), key]).then((r) => r.rows[0]!.save_purchase_order)
const place = (poId: string) => as(admin, 'select public.place_purchase_order($1)', [poId])
const receive = (poId: string, lines: unknown[], key = uuid(), by = staff, on: string | null = null) =>
  as<{ receive_goods: string }>(by, 'select public.receive_goods($1,$2::jsonb,$3,$4,$5)', [poId, JSON.stringify(lines), on, null, key]).then((r) => r.rows[0]!.receive_goods)
const lineOf = async (poId: string, kind: string) => (await one<{ id: string }>('select id from public.purchase_lines where purchase_id=$1 and kind=$2 order by line_no limit 1', [poId, kind])).id
const avail = async (key: string) => (await db.query<Row>('select on_hand, reserved, available, inbound from public.stock_availability where stock_key=$1', [key])).rows[0]
const OPENING_ZIP = 50          // ziplock bags start with 50 in the ledger (opening stock from the reference data)
const keys = () => ({ blankS: `blank:${R.variant}:${R.white}:${R.gsm190}:${R.cotton}:${R.S}:::`, zip: `packing::::::::${R.zip}`, transfer: `transfer:${R.design}:${R.a4}` })
const po = async (poId: string) => one('select * from public.purchase_orders where id=$1', [poId])

describe('remembering supplier codes and costs', () => {
  it('placing an order saves the supplier code and cost for each item, and a later order updates them', async () => {
    const a = await create([blank(R.S!, 10, 80000), packing(100, 500)]); await place(a)
    const saved = (await db.query<Row>('select kind, supplier_code, unit_cost_minor from public.supplier_items order by kind')).rows
    expect(saved.map((x) => [x.kind, x.supplier_code, Number(x.unit_cost_minor)])).toEqual([['blank', 'WS-TEE-1', 80000], ['packing', null, 500]])
    const b = await create([blank(R.S!, 5, 85000)]); await place(b)
    expect((await db.query<Row>("select unit_cost_minor from public.supplier_items where kind='blank'")).rows.map((x) => Number(x.unit_cost_minor))).toEqual([85000])   // updated, not duplicated
  })
})

describe('supplier items', () => {
  const item = (o: Row = {}) => ({ supplier_id: R.supplier, kind: 'packing', packing_item_id: R.zip, supplier_code: 'ZB-1', unit_cost_minor: 450, ...o })
  const add = (by: string, o: Row = {}) => { const v = item(o); const cols = Object.keys(v); return as(by, `insert into public.supplier_items (${cols.join(',')}) values (${cols.map((_, i) => `$${i + 1}`).join(',')}) returning id`, Object.values(v)) }
  it('admins keep each supplier\'s code and cost for an item; staff can read but not write; one live entry per supplier and item', async () => {
    await add(admin)
    expect((await as(staff, 'select * from public.supplier_items')).rows).toHaveLength(1)
    expect(await rejected(add(staff))).toBe(true)
    expect(await rejected(add(admin))).toBe(true)                                          // same supplier + item again
    await add(admin, { supplier_id: await id('suppliers', 'name', 'online thoga kade') })    // another supplier is fine
    expect(await rejected(add(admin, { kind: 'packing', packing_item_id: null }))).toBe(true)   // shape: packing needs an item
    expect(await rejected(add(admin, { kind: 'transfer', packing_item_id: null }))).toBe(true)
    expect(await rejected(asAnon(db, () => db.query('select * from public.supplier_items')))).toBe(true)
    await as(admin, "update public.supplier_items set unit_cost_minor=500, archived_at=now() where true")
    await add(admin)                                                                         // an archived entry frees the slot
  })
})

describe('purchase orders do not change stock', () => {
  it('a draft or placed order leaves on hand alone; placing shows the quantities as inbound', async () => {
    const k = keys()
    const draft = await create([blank(R.S!, 10), packing(100), transfer(20)])
    expect(await po(draft)).toMatchObject({ status: 'draft', display_id: 'PO-000001' })
    expect(Number((await po(draft)).total_minor)).toBe(10 * 80000 + 100 * 500 + 20 * 3000)
    expect(await avail(k.blankS)).toBeUndefined()                                           // a draft is not even inbound
    await place(draft)
    expect(await avail(k.blankS)).toMatchObject({ on_hand: 0, inbound: 10 })
    expect(await avail(k.zip)).toMatchObject({ on_hand: OPENING_ZIP, inbound: 100 })
    expect(await avail(k.transfer)).toMatchObject({ on_hand: 0, inbound: 20 })
    expect((await one('select count(*)::int n from public.stock_movements where movement_type = \'receipt\'')).n).toBe(0)
    expect((await one('select count(*)::int n from public.transfer_movements')).n).toBe(0)
  })
  it('only admins create and change drafts; a placed order is locked; repeated saves with one key make one order', async () => {
    await fails(create([packing()], null, staff), /administrator/)
    const key = uuid()
    const a = await create([packing()], key), b = await create([packing()], key)
    expect(a).toBe(b)
    expect((await one('select count(*)::int n from public.purchase_orders')).n).toBe(1)
    await as(admin, "select public.save_purchase_order($1,$2::jsonb,$3::jsonb)", [a, JSON.stringify({ supplier_id: R.supplier }), JSON.stringify([packing(200), blank(R.S!, 5)])])
    expect(Number((await po(a)).total_minor)).toBe(200 * 500 + 5 * 80000)
    expect((await db.query('select * from public.purchase_lines where purchase_id=$1', [a])).rows).toHaveLength(2)
    await place(a)
    await fails(as(admin, 'select public.save_purchase_order($1,$2::jsonb,$3::jsonb)', [a, JSON.stringify({ supplier_id: R.supplier }), JSON.stringify([packing()])]), /Only a draft/)
    await fails(place(a), /already ordered/)
    expect(await rejected(as(admin, "update public.purchase_orders set status='received' where true"))).toBe(true)      // no direct writes
    expect(await rejected(as(admin, 'delete from public.purchase_lines'))).toBe(true)
  })
  it('validates lines in plain words', async () => {
    await fails(create([]), /at least one item/)
    await fails(create([{ ...packing(), quantity: 0 }]), /whole quantity/)
    await fails(create([{ ...packing(), unit_cost_minor: -1 }]), /cost per unit/)
    await fails(create([packing(), packing(5)]), /already on this purchase order/)
    await fails(create([{ kind: 'packing' }]), /cost per unit|quantity/)
    await fails(create([{ ...packing(), packing_item_id: uuid() }]), /does not exist/)
    const puffSize = (await one<{ id: string }>("select s.id from public.print_sizes s join public.print_types t on t.id=s.print_type_id where t.name='puff print' limit 1")).id
    await fails(create([{ ...transfer(), print_size_id: puffSize }]), /different print technique/)
    await as(admin, 'update public.suppliers set archived_at=now() where id=$1', [R.supplier])
    await fails(create([packing()]), /deactivated/)
    const po0 = await as(admin, 'select count(*)::int n from public.purchase_orders'); expect((po0.rows[0] as { n: number }).n).toBe(0)
  })
})

describe('receiving goods', () => {
  it('adds stock only when received, with the supplier and cost, and moves inbound to on hand', async () => {
    const k = keys()
    const p = await create([blank(R.S!, 10), packing(100), transfer(20)]); await place(p)
    await receive(p, [{ purchase_line_id: await lineOf(p, 'blank'), quantity: 4 }, { purchase_line_id: await lineOf(p, 'packing'), quantity: 100 }])
    expect(await avail(k.blankS)).toMatchObject({ on_hand: 4, inbound: 6 })
    expect(await avail(k.zip)).toMatchObject({ on_hand: OPENING_ZIP + 100, inbound: 0 })
    expect(await avail(k.transfer)).toMatchObject({ on_hand: 0, inbound: 20 })
    expect((await po(p)).status).toBe('partly_received')
    const m = await one("select * from public.stock_movements where kind='blank'")
    expect(m).toMatchObject({ movement_type: 'receipt', quantity: 4, supplier_id: R.supplier, note: 'PO-000001', created_by: staff })
    expect(Number(m.unit_cost_minor)).toBe(80000)
    await receive(p, [{ purchase_line_id: await lineOf(p, 'blank'), quantity: 6 }, { purchase_line_id: await lineOf(p, 'transfer'), quantity: 20 }])
    expect(await avail(k.blankS)).toMatchObject({ on_hand: 10, inbound: 0 })
    expect(await avail(k.transfer)).toMatchObject({ on_hand: 20, inbound: 0 })
    expect((await po(p)).status).toBe('received')
    expect((await one('select count(*)::int n from public.goods_receipts')).n).toBe(2)
  })
  it('is idempotent: the same key twice adds stock once', async () => {
    const p = await create([packing(100)]); await place(p)
    const key = uuid(), line = await lineOf(p, 'packing')
    const a = await receive(p, [{ purchase_line_id: line, quantity: 30 }], key), b = await receive(p, [{ purchase_line_id: line, quantity: 30 }], key)
    expect(a).toBe(b)
    expect(await avail(keys().zip)).toMatchObject({ on_hand: OPENING_ZIP + 30, inbound: 70 })
    expect((await one('select count(*)::int n from public.stock_movements where movement_type = \'receipt\'')).n).toBe(1)
  })
  it('cannot receive more than is still to come, an unplaced/cancelled order, or another order\'s line; failed receipts leave nothing behind', async () => {
    const p = await create([packing(10), blank(R.S!, 5)])
    await fails(receive(p, [{ purchase_line_id: await lineOf(p, 'packing'), quantity: 1 }]), /not been placed/)
    await place(p)
    const line = await lineOf(p, 'packing'), other = await create([packing(10)]); await place(other)
    await fails(receive(p, [{ purchase_line_id: line, quantity: 11 }]), /Only 10 more/)
    await fails(receive(p, [{ purchase_line_id: line, quantity: 0 }]), /whole quantity/)
    await fails(receive(p, [{ purchase_line_id: await lineOf(other, 'packing'), quantity: 1 }]), /not on this purchase order/)
    await fails(receive(p, [{ purchase_line_id: line, quantity: 5 }, { purchase_line_id: await lineOf(p, 'blank'), quantity: 99 }]), /Only 5 more/)   // second line bad: the first is rolled back too
    expect((await one('select count(*)::int n from public.stock_movements where movement_type = \'receipt\'')).n).toBe(0)
    expect((await one('select count(*)::int n from public.goods_receipts')).n).toBe(0)
    expect(Number((await one('select received_qty from public.purchase_lines where id=$1', [line])).received_qty)).toBe(0)
    await fails(receive(p, []), /at least one line/)
    await as(admin, "select public.cancel_purchase_order($1, 'changed mind')", [other])
    await fails(receive(other, [{ purchase_line_id: await lineOf(other, 'packing'), quantity: 1 }]), /cancelled/)
  })
  it('staff and admins can receive; inactive users and anonymous visitors cannot; receipts can never be edited', async () => {
    const p = await create([packing(10)]); await place(p)
    const line = await lineOf(p, 'packing')
    await fails(receive(p, [{ purchase_line_id: line, quantity: 1 }], uuid(), inactive), /Not allowed/)
    expect(await rejected(asAnon(db, () => db.query('select public.receive_goods($1,$2::jsonb,null,null,$3)', [p, '[]', uuid()])))).toBe(true)
    await receive(p, [{ purchase_line_id: line, quantity: 1 }], uuid(), admin)
    await receive(p, [{ purchase_line_id: line, quantity: 1 }], uuid(), staff)
    await fails(db.query("update public.goods_receipts set note='x'"), /cannot be changed/)
    await fails(db.query('delete from public.goods_receipt_lines'), /cannot be changed/)
    expect(await rejected(as(admin, "insert into public.goods_receipts (client_key, purchase_id, received_on) values ($1,$2,current_date)", [uuid(), p]))).toBe(true)
    expect((await as(staff, 'select * from public.goods_receipts')).rows).toHaveLength(2)
    expect((await as(inactive, 'select * from public.purchase_orders')).rows).toHaveLength(0)
  })
  it('refuses a receipt dated in the future', async () => {
    const p = await create([packing(10)]); await place(p)
    await fails(receive(p, [{ purchase_line_id: await lineOf(p, 'packing'), quantity: 1 }], uuid(), staff, '2999-01-01'), /future/)
    expect((await one('select count(*)::int n from public.goods_receipts')).n).toBe(0)
  })
})

describe('cancelling and closing', () => {
  it('cancel needs a reason and nothing received; a part-delivered order can be closed short with a reason', async () => {
    const a = await create([packing(10)])
    await fails(as(admin, "select public.cancel_purchase_order($1, '  ')", [a]), /reason/)
    await fails(as(staff, "select public.cancel_purchase_order($1, 'x')", [a]), /administrator/)
    await as(admin, "select public.cancel_purchase_order($1, 'ordered by mistake')", [a])
    expect(await po(a)).toMatchObject({ status: 'cancelled', cancel_reason: 'ordered by mistake' })
    await fails(as(admin, "select public.cancel_purchase_order($1, 'again')", [a]), /already cancelled/)
    const b = await create([packing(10)]); await place(b)
    await fails(as(admin, 'select public.close_purchase_order($1, $2)', [b, 'x']), /part-delivered/)
    await receive(b, [{ purchase_line_id: await lineOf(b, 'packing'), quantity: 4 }])
    await fails(as(admin, "select public.cancel_purchase_order($1, 'x')", [b]), /already been received/)
    await fails(as(admin, "select public.close_purchase_order($1, '')", [b]), /reason/)
    await as(admin, "select public.close_purchase_order($1, 'supplier out of stock')", [b])
    expect(await po(b)).toMatchObject({ status: 'received', closed_short: true })
    expect(await avail(keys().zip)).toMatchObject({ on_hand: OPENING_ZIP + 4, inbound: 0 })              // the missing 6 are no longer expected
  })
  it('a cancelled placed order stops being inbound', async () => {
    const p = await create([packing(10)]); await place(p)
    expect(await avail(keys().zip)).toMatchObject({ inbound: 10 })
    await as(admin, "select public.cancel_purchase_order($1, 'no longer needed')", [p])
    expect(await avail(keys().zip)).toMatchObject({ on_hand: OPENING_ZIP, inbound: 0 })
  })
})

describe('what purchasing leaves alone', () => {
  it('receipts feed the same ledgers the order screens use (older stock view and reservations see them)', async () => {
    const p = await create([blank(R.S!, 3)]); await place(p)
    await receive(p, [{ purchase_line_id: await lineOf(p, 'blank'), quantity: 3 }])
    expect(Number((await one('select on_hand from public.stock_levels where stock_key=$1', [keys().blankS])).on_hand)).toBe(3)
    expect((await one("select count(*)::int n from public.audit_log where table_name in ('purchase_orders','goods_receipts')")).n).toBeGreaterThan(2)
  })
})
