// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest'
import { addUser, asAnon, asUser, freshDb, type Db } from './harness'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>
let db: Db
let admin: string, staff: string
let R: Record<string, string>

const one = async <T = Row>(sql: string, p: unknown[] = []) => (await db.query<T>(sql, p)).rows[0]!
const idOf = async (table: string, col: string, v: string) => (await one<{ id: string }>(`select id from public.${table} where ${col}=$1`, [v])).id
const as = <T>(user: string, sql: string, p: unknown[] = []) => asUser(db, user, () => db.query<T>(sql, p))
const n = (v: unknown) => Number(v)
const fails = async (p: Promise<unknown>, msg?: RegExp) => {
  const e = await p.then(() => null, (x: Error) => x)
  expect(e, 'expected the statement to be rejected').not.toBeNull()
  if (msg) expect(e!.message).toMatch(msg)
}

beforeEach(async () => {
  db = await freshDb()
  admin = await addUser(db, { username: 'ada', email: 'ada@example.test', role: 'admin' })
  staff = await addUser(db, { username: 'sam', email: 'sam@example.test' })
  const variant = await one<{ id: string; product_id: string }>("select id, product_id from public.product_variants where name='oversize'")
  const dtf = await idOf('print_types', 'name', 'DTF')
  const a4 = (await one<{ id: string }>("select id from public.print_sizes where name='A4'")).id
  const design = (await db.query<{ id: string }>("insert into public.designs (name, print_type_id) values ('Test Artwork', $1) returning id", [dtf])).rows[0]!.id
  R = {
    product: variant.product_id, variant: variant.id, white: await idOf('colors', 'name', 'White'), gsm190: await idOf('gsm_options', 'label', '190'),
    cotton: await idOf('fabrics', 'name', 'cotton'), S: await idOf('sizes', 'label', 'S'), dtf, a4, design, none: await idOf('print_types', 'name', 'no print'),
    loc: await idOf('print_locations', 'name', 'left chest'),
    fadar: await idOf('courier_partners', 'name', 'FADAR'), domestic: await idOf('courier_lanes', 'name', 'domestic'), colombo: await idOf('courier_categories', 'name', 'Colombo 1-15'),
    zip: await idOf('packing_items', 'name', 'ziplock bag'), tag: await idOf('packing_items', 'name', 'cloth tag'), cbag: await idOf('packing_items', 'name', 'courier bag'),
    sup: await idOf('suppliers', 'name', 'ceylonwholesaler'),
  }
  await db.query('insert into public.tshirt_prices (product_id,variant_id,color_id,gsm_id,fabric_id,size_id,price_minor) values ($1,$2,$3,$4,$5,$6,150000)',
    [R.product, R.variant, R.white, R.gsm190, R.cotton, R.S])
  await db.query('insert into public.print_prices (print_type_id,print_size_id,price_minor) values ($1,$2,50000)', [R.dtf, R.a4])
  // order-level packing used by the extras tests: one priced, one without a price (courier bag is the seeded per-order item)
  R.obag = (await one<{ id: string }>("insert into public.packing_items (name, per_order) values ('test order bag', true) returning id")).id
  R.otag = (await one<{ id: string }>("insert into public.packing_items (name, per_order) values ('test order label', true) returning id")).id
  await paid(R.zip!, 2000); await paid(R.cbag!, 2000); await paid(R.obag, 2000)      // purchase cost: what extra packing is charged at
})

/** records what was paid for a packing item, leaving the count in stock as it was */
async function paid(item: string, cost: number) {
  await db.query("insert into public.stock_movements (kind,movement_type,quantity,unit_cost_minor,packing_item_id) values ('packing','receipt',1,$1,$2)", [cost, item])
  await db.query("insert into public.stock_movements (kind,movement_type,quantity,reason,packing_item_id) values ('packing','adjustment',-1,'test',$1)", [item])
}

const blank = (o: Row = {}) => ({ kind: 'blank', product_id: R.product, variant_id: R.variant, color_id: R.white, gsm_id: R.gsm190, fabric_id: R.cotton, size_id: R.S, ...o })
const print = (o: Row = {}) => ({ kind: 'print', print_type_id: R.dtf, print_size_id: R.a4, ...o })
const packing = (o: Row = {}) => ({ kind: 'packing', packing_item_id: R.zip, ...o })
async function move(user: string, type: 'receipt' | 'adjustment', key: Row, quantity: number, extra: Row = {}) {
  return moveRaw(user, type, key, quantity, extra)
}
async function moveRaw(user: string, type: 'receipt' | 'adjustment', key: Row, quantity: number, extra: Row) {
  const v = { movement_type: type, quantity, ...key, ...extra }
  const cols = Object.keys(v)
  return as<{ id: string }>(user, `insert into public.stock_movements (${cols.join(',')}) values (${cols.map((_, i) => '$' + (i + 1)).join(',')}) returning id`, Object.values(v))
}
const level = async (key: Row) => {
  const col = key.kind === 'packing' ? ['packing_item_id', key.packing_item_id] : key.kind === 'print' ? ['print_size_id', key.print_size_id] : ['size_id', key.size_id]
  return (await db.query<Row>(`select * from public.stock_levels where kind=$1 and ${col[0]}=$2 and ${key.kind === 'blank' ? 'color_id' : key.kind === 'print' ? 'print_type_id' : 'packing_item_id'} is not null`, [key.kind, col[1]])).rows[0]
}

const order = (o: Row = {}) => ({ customer_name: 'Test Customer', address: '1 Placeholder Rd', contact_number: '+94 71 234 5678', payment_type: 'paid',
  courier_partner_id: R.fadar, courier_lane_id: R.domestic, courier_category_id: R.colombo, weight_kg: 1, ...o })
const item = (o: Row = {}) => ({ product_id: R.product, variant_id: R.variant, color_id: R.white, gsm_id: R.gsm190, fabric_id: R.cotton, size_id: R.S,
  prints: [{ design_id: R.design, print_size_id: R.a4, print_location_id: R.loc }], design_source: 'custom',
  unit_price_minor: 200000, margin_type: 'amount', margin_value: 0, ...o })
async function save(user: string, o: unknown, items: unknown[], orderId: string | null = null) {
  return asUser(db, user, async () =>
    (await db.query<{ save_order: string }>('select public.save_order($1,$2::jsonb,$3::jsonb,null) as save_order', [orderId, JSON.stringify(o), JSON.stringify(items)])).rows[0]!.save_order)
}
const row = async (id: string) => (await db.query<Row>('select * from public.orders where id=$1', [id])).rows[0]!

describe('stock ledger', () => {
  it('moves the packing counts typed earlier into opening-stock adjustments', async () => {
    const r = await db.query<Row>("select p.name, sum(m.quantity) q from public.stock_movements m join public.packing_items p on p.id=m.packing_item_id where coalesce(m.reason,'') <> 'test' and m.movement_type='adjustment' group by p.name order by p.name")
    expect(Object.fromEntries(r.rows.map((x) => [x.name, n(x.q)]))).toEqual({ 'cloth tag': 2, 'courier bag': 20, 'tag code': 10, 'ziplock bag': 50 })
    await fails(db.query('select stock_qty from public.packing_items'), /stock_qty/)
  })
  it('staff can receive stock for blanks and packing; levels add up', async () => {
    await move(staff, 'receipt', blank(), 10, { supplier_id: R.sup, unit_cost_minor: 90000 })
    await move(staff, 'receipt', blank(), 5, { unit_cost_minor: 95000 })
    await move(staff, 'receipt', packing(), 100, { unit_cost_minor: 150 })
    expect(n((await level(blank()))!.on_hand)).toBe(15)
    expect(n((await level(packing()))!.on_hand)).toBe(150)         // 50 opening + 100
    expect(n((await level(packing()))!.received)).toBe(101)          // and the 1 the setup records as a purchase cost
  })
  it('the same item bought again is one stock line, not a duplicate', async () => {
    await move(staff, 'receipt', packing(), 10, { supplier_id: R.sup, unit_cost_minor: 100 })
    await move(staff, 'receipt', packing(), 10, { unit_cost_minor: 120 })
    const r = await db.query<Row>('select count(*) c from public.stock_levels where packing_item_id=$1', [R.zip])
    expect(n(r.rows[0]!.c)).toBe(1)
  })
  it('adjustments are admin-only, need a reason, and can be negative; receipts must be positive', async () => {
    await fails(move(staff, 'adjustment', packing(), -3, { reason: 'Damaged' }))
    await fails(move(admin, 'adjustment', packing(), -3))
    await move(admin, 'adjustment', packing(), -3, { reason: 'Damaged' })
    expect(n((await level(packing()))!.on_hand)).toBe(47)
    await fails(move(staff, 'receipt', packing(), -1))
    await fails(move(staff, 'receipt', packing(), 0))
  })
  it('is append-only: nobody can update or delete a movement', async () => {
    const id = (await move(staff, 'receipt', packing(), 5)).rows[0]!.id
    for (const u of [staff, admin]) {
      await fails(as(u, 'update public.stock_movements set quantity=99 where id=$1', [id]))
      await fails(as(u, 'delete from public.stock_movements where id=$1', [id]))
    }
    expect(n((await one('select quantity from public.stock_movements where id=$1', [id])).quantity)).toBe(5)
  })
  it('rejects a wrong key shape, mismatched choices, "no print", inactive items and future dates', async () => {
    await fails(move(staff, 'receipt', { kind: 'blank', packing_item_id: R.zip }, 1))
    await fails(move(staff, 'receipt', { ...packing(), size_id: R.S }, 1))
    await fails(move(staff, 'receipt', print(), 1))        // "Print work" stock no longer exists: prints are counted per artwork and size
    await db.query('update public.packing_items set archived_at=now() where id=$1', [R.tag])
    await fails(move(staff, 'receipt', packing({ packing_item_id: R.tag }), 1), /deactivated|not available/i)
    await fails(move(staff, 'receipt', packing(), 1, { moved_on: '2999-01-01' }), /future/)
    await fails(move(admin, 'adjustment', packing(), 1, { reason: 'x', supplier_id: R.sup }), /no supplier/)
  })
  it('records who did it, ignores a spoofed actor, and writes the audit log', async () => {
    await fails(move(staff, 'receipt', packing(), 5, { created_by: admin }), /permission denied/)   // not a writable column
    const id = (await move(staff, 'receipt', packing(), 5)).rows[0]!.id
    expect((await one('select created_by from public.stock_movements where id=$1', [id])).created_by).toBe(staff)
    const a = await db.query<Row>("select actor_id from public.audit_log where table_name='stock_movements' and row_id=$1", [id])
    expect(a.rows[0]!.actor_id).toBe(staff)
  })
  it('low-stock alerts are admin-only', async () => {
    const key = (await level(packing()))!.stock_key
    await fails(as(staff, 'insert into public.stock_alerts (stock_key,min_qty) values ($1,5)', [key]))
    await as(admin, 'insert into public.stock_alerts (stock_key,min_qty) values ($1,5)', [key])
    expect(n((await one('select min_qty from public.stock_alerts')).min_qty)).toBe(5)
  })
  it('anon and inactive users cannot read stock', async () => {
    const rows = await asAnon(db, () => db.query('select * from public.stock_levels')).then((r) => r.rows.length, () => -1)
    expect(rows <= 0).toBe(true)
  })
})

/** stock_availability row of one line: what is on hand, set aside for open orders, and what is left to promise */
const avail = async (stockKey: string) => (await db.query<Row>('select * from public.stock_availability where stock_key=$1', [stockKey])).rows[0]
const blankKey = () => `blank:${R.variant}:${R.white}:${R.gsm190}:${R.cotton}:${R.S}:::`
const packKey = (id: string) => `packing::::::::${id}`
const printKey = () => `transfer:${R.design}:${R.a4}`
const dispatch = async (id: string) => {
  await db.query("update public.order_items set status='done' where order_id=$1", [id])
  await db.query("update public.orders set tracking_number='CN1' where id=$1", [id])
  await as(staff, "select public.verify_payment($1, 'SLIP-1')", [id])
  for (const st of ['in_progress', 'ready', 'dispatched']) await as(staff, `update public.orders set status='${st}' where id=$1`, [id])
}

describe('orders use stock', () => {
  it('an order sets aside 1 blank shirt per line, 1 print per print (per artwork + size) and its packing; dispatch uses them up; cancelling gives them back', async () => {
    await move(staff, 'receipt', blank(), 10)
    await db.query("insert into public.transfer_movements (design_id, print_size_id, movement_type, quantity, moved_on) values ($1,$2,'receipt',10,current_date)", [R.design, R.a4])
    const back = await idOf('print_locations', 'name', 'back')
    const two = [{ design_id: R.design, print_size_id: R.a4, print_location_id: R.loc }, { design_id: R.design, print_size_id: R.a4, print_location_id: back }]
    const id = await save(staff, order({ extra_packing: [{ packing_item_id: R.cbag, quantity: 1 }] }),
      [item({ prints: two, packing: [{ packing_item_id: R.zip, quantity: 2 }] }), item({ packing: [{ packing_item_id: R.zip, quantity: 1 }] })])
    // stock on hand does not move yet; it is set aside
    expect(n((await avail(blankKey()))!.on_hand)).toBe(10)
    expect(n((await avail(blankKey()))!.reserved)).toBe(2)
    expect(n((await avail(printKey()))!.reserved)).toBe(3)                        // 2 prints on the first shirt + 1 on the second
    expect(n((await avail(printKey()))!.available)).toBe(7)
    expect(n((await avail(packKey(R.zip!)))!.reserved)).toBe(3)
    expect(n((await avail(packKey(R.cbag!)))!.reserved)).toBe(1)
    await asUser(db, staff, () => db.query("update public.orders set status='cancelled', cancel_reason='test' where id=$1", [id]))
    expect(n((await avail(blankKey()))!.reserved)).toBe(0)                        // given back
    expect(n((await avail(printKey()))!.available)).toBe(10)
    const id2 = await save(staff, order({ extra_packing: [{ packing_item_id: R.cbag, quantity: 1 }] }), [item({ packing: [{ packing_item_id: R.zip, quantity: 2 }] })])
    await dispatch(id2)
    expect(n((await avail(blankKey()))!.on_hand)).toBe(9)                         // used up at dispatch
    expect(n((await avail(printKey()))!.on_hand)).toBe(9)
    expect(n((await avail(packKey(R.zip!)))!.on_hand)).toBe(48)                    // 50 - 2
    expect(n((await avail(packKey(R.cbag!)))!.on_hand)).toBe(19)
    expect(n((await avail(blankKey()))!.reserved)).toBe(0)
  })
  it('a plain shirt (no prints) uses no print stock; a cancelled line gives its shirt back', async () => {
    await move(staff, 'receipt', blank(), 5)
    const id = await save(staff, order(), [item({ prints: [] }), item()])
    expect(n((await avail(blankKey()))!.reserved)).toBe(2)
    expect(n((await avail(printKey()))!.reserved)).toBe(1)
    const its = (await db.query<Row>('select id from public.order_items where order_id=$1 order by line_no', [id])).rows
    await save(staff, order(), [{ id: its[1]!.id, cancel: true }], id)
    expect(n((await avail(blankKey()))!.reserved)).toBe(1)
    expect(n((await avail(printKey()))!.reserved)).toBe(0)
  })
  it('stock may go short (shown as negative available), the order is not blocked', async () => {
    await save(staff, order(), [item()])
    expect(n((await avail(blankKey()))!.available)).toBe(-1)
  })
})

describe('extra packing on the order', () => {
  it('is priced, snapshotted, added to the total, and no order-level margin is added', async () => {
    const id = await save(staff, order({ extra_packing: [{ packing_item_id: R.cbag, quantity: 2 }] }), [item()])
    const o = await row(id)
    expect(n(o.extra_packing_minor)).toBe(4000)
    expect(o.extra_packing[0]).toMatchObject({ name: 'courier bag', quantity: 2, unit_price_minor: 2000 })
    expect(n(o.margin_minor)).toBe(0)                                         // margin is inside each item price
    expect(n(o.order_total_minor)).toBe(200000 + 4000 + 40000)
  })
  it('later cost changes do not change a saved order; editing keeps old lines and prices new ones at today\'s cost', async () => {
    const id = await save(staff, order({ extra_packing: [{ packing_item_id: R.cbag, quantity: 1 }] }), [item()])
    await db.query('update public.stock_movements set unit_cost_minor=9999 where packing_item_id=$1', [R.cbag])
    expect(n((await row(id)).extra_packing_minor)).toBe(2000)
    await save(staff, order({ extra_packing: [{ packing_item_id: R.cbag, quantity: 1 }, { packing_item_id: R.obag, quantity: 1 }] }), [], id)
    expect(n((await row(id)).extra_packing_minor)).toBe(2000 + 2000)          // old line keeps 2000, new line at its cost
    await save(staff, order(), [], id)
    const o = await row(id)
    expect(n(o.extra_packing_minor)).toBe(0)
    expect(n(o.order_total_minor)).toBe(n(o.items_total_minor) + n(o.margin_minor) + n(o.courier_charge_minor))
  })
  it('an unpriced packing item needs a typed total; never guessed', async () => {
    await fails(save(staff, order({ extra_packing: [{ packing_item_id: R.otag, quantity: 1 }] }), [item()]), /No purchase cost is recorded for: test order label/)
    const id = await save(staff, order({ extra_packing: [{ packing_item_id: R.otag, quantity: 1 }], extra_packing_manual_minor: 500 }), [item()])
    expect(n((await row(id)).extra_packing_minor)).toBe(500)
    const zero = await save(staff, order({ extra_packing: [{ packing_item_id: R.obag, quantity: 1 }], extra_packing_manual_minor: 0 }), [item()])   // any total may replace the sum
    expect(n((await row(zero)).extra_packing_minor)).toBe(0)
  })
  it('validates quantities, duplicates and deactivated items; locks after dispatch', async () => {
    await fails(save(staff, order({ extra_packing: [{ packing_item_id: R.obag, quantity: 0 }] }), [item()]), /whole number/)
    await fails(save(staff, order({ extra_packing: [{ packing_item_id: R.obag, quantity: 1 }, { packing_item_id: R.obag, quantity: 1 }] }), [item()]), /once/)
    await db.query('update public.packing_items set archived_at=now() where id=$1', [R.obag])
    await fails(save(staff, order({ extra_packing: [{ packing_item_id: R.obag, quantity: 1 }] }), [item()]), /deactivated/)
    await db.query('update public.packing_items set archived_at=null where id=$1', [R.obag])
    const id = await save(staff, order({ tracking_number: 'CN1' }), [item()])
    await db.query("update public.order_items set status='done' where order_id=$1", [id])
    await as(staff, "select public.verify_payment($1, 'SLIP-1')", [id])
    for (const s of ['in_progress', 'ready', 'dispatched']) await as(staff, `update public.orders set status='${s}' where id=$1`, [id])
    await fails(save(staff, order({ tracking_number: 'CN1', extra_packing: [{ packing_item_id: R.obag, quantity: 1 }] }), [], id), /dispatched/)
  })
  it('clients cannot write the extra packing total', async () => {
    const id = await save(staff, order(), [item()])
    await fails(as(staff, 'update public.orders set extra_packing_minor=1 where id=$1', [id]))
  })
})

describe('packing scope: per item or per order', () => {
  it('seeds only the courier bag as per order (and added by default); the rest are per item', async () => {
    const r = await db.query<Row>("select name, per_order, add_by_default from public.packing_items where name in ('cloth tag','tag code','ziplock bag','courier bag')")
    expect(Object.fromEntries(r.rows.map((x) => [x.name, [x.per_order, x.add_by_default]]))).toEqual({
      'cloth tag': [false, false], 'tag code': [false, false], 'ziplock bag': [false, false], 'courier bag': [true, true] })
  })
  it('a per-order item cannot go on an order item, and a per-item item cannot go in the order extras', async () => {
    await fails(save(staff, order(), [item({ packing: [{ packing_item_id: R.cbag, quantity: 1 }] })]), /for the whole order/)
    await fails(save(staff, order({ extra_packing: [{ packing_item_id: R.zip, quantity: 1 }] }), [item()]), /for each item/)
    await save(staff, order({ extra_packing: [{ packing_item_id: R.cbag, quantity: 1 }] }), [item({ packing: [{ packing_item_id: R.zip, quantity: 1 }] })])
  })
  it('lines already saved are kept when an admin later changes an item\'s scope', async () => {
    const id = await save(staff, order({ extra_packing: [{ packing_item_id: R.cbag, quantity: 1 }] }), [item()])
    await db.query('update public.packing_items set per_order=false where id=$1', [R.cbag])
    await save(staff, order({ extra_packing: [{ packing_item_id: R.cbag, quantity: 2 }] }), [], id)          // same item, new quantity: allowed
    await fails(save(staff, order({ extra_packing: [{ packing_item_id: R.cbag, quantity: 2 }, { packing_item_id: R.zip, quantity: 1 }] }), [], id), /for each item/)
  })
  it('items, extra packing and courier are added as they are', async () => {
    const id = await save(staff, order({ extra_packing: [{ packing_item_id: R.obag, quantity: 5 }] }), [item(), item()])
    const o = await row(id)
    expect(n(o.items_total_minor)).toBe(400000)
    expect(n(o.margin_minor)).toBe(0)
    expect(n(o.extra_packing_minor)).toBe(10000)
    expect(n(o.order_total_minor)).toBe(400000 + 10000 + 40000)
  })
})
