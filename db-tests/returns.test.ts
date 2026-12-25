// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest'
import { addUser, asAnon, asUser, freshDb, type Db } from './harness'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>
let db: Db
let admin: string, staff: string, inactive: string
// ids of reference data (seeded by migrations) used to build orders
let R: Record<string, string>

const one = async <T = Row>(sql: string, p: unknown[] = []) => (await db.query<T>(sql, p)).rows[0]!
const idOf = async (table: string, col: string, v: string) => (await one<{ id: string }>(`select id from public.${table} where ${col}=$1`, [v])).id

beforeEach(async () => {
  db = await freshDb()
  admin = await addUser(db, { username: 'ada', email: 'ada@example.test', role: 'admin' })
  staff = await addUser(db, { username: 'sam', email: 'sam@example.test' })
  inactive = await addUser(db, { username: 'ian', email: 'ian@example.test', active: false })
  const variant = await one<{ id: string; product_id: string }>("select id, product_id from public.product_variants where name='oversize'")
  const dtf = await idOf('print_types', 'name', 'DTF')
  const a4 = (await one<{ id: string }>("select id from public.print_sizes where name='A4'")).id
  const design = (await db.query<{ id: string }>("insert into public.designs (name, print_type_id) values ('Test Artwork', $1) returning id", [dtf])).rows[0]!.id
  R = {
    product: variant.product_id, variant: variant.id, white: await idOf('colors', 'name', 'White'), black: await idOf('colors', 'name', 'Black'),
    gsm190: await idOf('gsm_options', 'label', '190'), gsm220: await idOf('gsm_options', 'label', '220'), cotton: await idOf('fabrics', 'name', 'cotton'),
    S: await idOf('sizes', 'label', 'S'), M: await idOf('sizes', 'label', 'M'), L: await idOf('sizes', 'label', 'L'),
    dtf, a4, design, none: await idOf('print_types', 'name', 'no print'),
    loc: await idOf('print_locations', 'name', 'left chest'),
    fadar: await idOf('courier_partners', 'name', 'FADAR'), domestic: await idOf('courier_lanes', 'name', 'domestic'), air: await idOf('courier_lanes', 'name', 'air'),
    colombo: await idOf('courier_categories', 'name', 'Colombo 1-15'), zip: await idOf('packing_items', 'name', 'ziplock bag'), tag: await idOf('packing_items', 'name', 'cloth tag'),
  }
  // the admin-entered prices the tests rely on (placeholders, not business data)
  const price = (size: string, minor: number) => db.query(
    'insert into public.tshirt_prices (product_id,variant_id,color_id,gsm_id,fabric_id,size_id,price_minor) values ($1,$2,$3,$4,$5,$6,$7)',
    [R.product, R.variant, R.white, R.gsm190, R.cotton, size, minor])
  await price(R.S!, 150000); await price(R.M!, 160000)
  await db.query('insert into public.print_prices (print_type_id,print_size_id,price_minor) values ($1,$2,50000)', [R.dtf, R.a4])
  await db.query('update public.packing_items set unit_price_minor=2000 where id=$1', [R.zip])
})

const orderJson = (o: Row = {}) => ({
  customer_name: 'Test Customer', address: '1 Placeholder Rd', contact_number: '+94 71 234 5678', payment_type: 'paid',
  courier_partner_id: R.fadar, courier_lane_id: R.domestic, courier_category_id: R.colombo, weight_kg: 1, ...o,
})
/** A catalog item: White oversize cotton 190gsm, size S, DTF A4 left chest. Price = 1500.00 + 500.00 = 2000.00 */
const itemJson = (o: Row = {}) => ({
  product_id: R.product, variant_id: R.variant, color_id: R.white, gsm_id: R.gsm190, fabric_id: R.cotton, size_id: R.S,
  prints: [{ design_id: R.design, print_size_id: R.a4, print_location_id: R.loc }], design_source: 'custom',
  unit_price_minor: 200000, margin_type: 'amount', margin_value: 0, ...o,
})
const noPrint = (o: Row = {}) => itemJson({ prints: [], unit_price_minor: o.size_id === R.M ? 160000 : 150000, ...o })

async function save(user: string, order: unknown, items: unknown[], orderId: string | null = null, stamp: string | null = null) {
  return asUser(db, user, async () =>
    (await db.query<{ save_order: string }>('select public.save_order($1,$2::jsonb,$3::jsonb,$4) as save_order', [orderId, JSON.stringify(order), JSON.stringify(items), stamp])).rows[0]!.save_order)
}
const create = (items: unknown[] = [itemJson()], order = orderJson()) => save(staff, order, items)
const row = async (id: string) => (await db.query<Row>('select * from public.orders where id=$1', [id])).rows[0]!
const as = <T>(user: string, sql: string, p: unknown[] = []) => asUser(db, user, () => db.query<T>(sql, p))
const fails = async (p: Promise<unknown>, msg?: RegExp) => {
  const e = await p.then(() => null, (x: Error) => x)
  expect(e, 'expected the statement to be rejected').not.toBeNull()
  if (msg) expect(e!.message).toMatch(msg)
}
const setStatus = (user: string, id: string, status: string, extra = '') => as(user, `update public.orders set status='${status}'${extra} where id=$1`, [id])


const items = async (id: string) => (await db.query<Row>('select * from public.order_items where order_id=$1 order by line_no', [id])).rows
const uuid = () => crypto.randomUUID()
const n = (x: unknown) => Number(x)
const blankKey = () => `blank:${R.variant}:${R.white}:${R.gsm190}:${R.cotton}:${R.S}:::`
/** a sent order: item 1 unprinted, item 2 printed (DTF). payment_type decides how it is paid. */
async function sentOrder(o: Row = {}) {
  const id = await create([noPrint(), itemJson()], orderJson(o))
  await as(staff, "update public.order_items set status='done' where order_id=$1", [id])
  for (const s of ['in_progress', 'ready']) await setStatus(staff, id, s)
  if ((o.payment_type ?? 'paid') === 'paid') await as(staff, "select public.verify_payment($1,'SLIP-1')", [id])
  await setStatus(staff, id, 'dispatched', ", tracking_number='CN-1'")
  return id
}
const lineIds = async (id: string) => (await items(id)).map((i) => i.id as string)
const open = (orderId: string, itemIds: string[], o: { kind?: string; reason?: string; key?: string; by?: string } = {}) =>
  as<{ open_return: string }>(o.by ?? staff, 'select public.open_return($1,$2::public.return_kind,$3,$4::uuid[],$5)', [orderId, o.kind ?? 'customer_return', o.reason ?? 'too small', itemIds, o.key ?? uuid()]).then((r) => r.rows[0]!.open_return)
const retLines = async (rid: string) => (await db.query<Row>('select rl.* from public.return_lines rl join public.order_items oi on oi.id=rl.order_item_id where rl.return_id=$1 order by oi.line_no', [rid])).rows
const receive = (rid: string, lines: unknown[], on = '2026-12-10', by = staff) => as(by, 'select public.receive_return($1,$2::jsonb,$3)', [rid, JSON.stringify(lines), on])
const avail = async (key: string) => (await db.query<Row>('select on_hand, available, on_hold, reserved from public.stock_availability where stock_key=$1', [key])).rows[0]

describe('opening a return', () => {
  it('only a sent order can have a return; items must belong to it, be live, and be returned once', async () => {
    const early = await create([noPrint()])
    await fails(open(early, await lineIds(early)), /Only an order that has been sent/)
    const id = await sentOrder(); const [a, b] = await lineIds(id)
    const other = await sentOrder()
    await fails(open(id, [await lineIds(other).then((x) => x[0]!)]), /not on this order/)
    await fails(open(id, []), /Choose the items/)
    await fails(open(id, [a!], { reason: ' ' }), /reason for the return/)
    const rid = await open(id, [a!])
    await fails(open(id, [a!, b!]), /already part of a return/)
    expect((await row(id)).status).toBe('dispatched')                 // the order itself is untouched
    expect((await one('select * from public.order_returns where id=$1', [rid])).display_id).toMatch(/^RET-\d{6}$/)
  })
  it('records which pieces were printed and which blank garment each one was', async () => {
    const id = await sentOrder(); const rid = await open(id, await lineIds(id))
    const [plain, printed] = await retLines(rid)
    expect(plain).toMatchObject({ printed: false, stock_key: blankKey() })
    expect(printed).toMatchObject({ printed: true })
  })
  it('a failed-delivery return needs the delivery marked failed first', async () => {
    const id = await sentOrder({ payment_type: 'cod' }); const ids = await lineIds(id)
    await fails(open(id, ids, { kind: 'failed_delivery' }), /Mark the delivery as failed/)
    await as(staff, "select public.set_delivery($1,'failed','nobody home')", [id])
    await open(id, ids, { kind: 'failed_delivery', reason: 'nobody home' })
  })
  it('opening twice with the same key (double click) gives the same return', async () => {
    const id = await sentOrder(); const [a] = await lineIds(id); const key = uuid()
    expect(await open(id, [a!], { key })).toBe(await open(id, [a!], { key }))
    expect(Number((await one('select count(*)::int c from public.order_returns')).c)).toBe(1)
  })
  it('inactive and anonymous users cannot open one; clients cannot write the tables directly', async () => {
    const id = await sentOrder(); const [a] = await lineIds(id)
    await fails(open(id, [a!], { by: inactive }), /do not have access/)
    await fails(asAnon(db, () => db.query('select * from public.order_returns')), /permission denied/)
    await fails(as(staff, "insert into public.order_returns (display_id,client_key,order_id,kind,reason) values ('x',gen_random_uuid(),$1,'customer_return','r')", [id]), /permission denied/)
  })
})

describe('inspecting a returned parcel', () => {
  it('restock puts an unprinted blank back on the shelf exactly once; a printed piece cannot be restocked', async () => {
    const id = await sentOrder(); const [a, b] = await lineIds(id); const rid = await open(id, [a!, b!]); const [l1, l2] = await retLines(rid)
    const before = await avail(blankKey())
    await fails(receive(rid, [{ line_id: l1!.id, disposition: 'restock' }, { line_id: l2!.id, disposition: 'restock' }]), /printed piece cannot go back.*ready-made/)
    expect((await one('select status from public.order_returns where id=$1', [rid])).status).toBe('expected')       // nothing half-done
    expect(await avail(blankKey())).toEqual(before)
    await receive(rid, [{ line_id: l1!.id, disposition: 'restock' }, { line_id: l2!.id, disposition: 'scrap', note: 'ink smudged' }])
    const after = await avail(blankKey())
    expect(Number(after!.on_hand)).toBe(Number(before?.on_hand ?? 0) + 1)
    const mv = (await db.query<Row>("select * from public.stock_movements where reason like 'Returned to stock:%'")).rows
    expect(mv).toHaveLength(1); expect(mv[0]).toMatchObject({ movement_type: 'adjustment', quantity: 1 })
    expect(await one('select status, received_on::text d from public.order_returns where id=$1', [rid])).toMatchObject({ status: 'received', d: '2026-12-10' })
    await fails(receive(rid, [{ line_id: l1!.id, disposition: 'restock' }]), /already received/)                  // cannot be received twice
    expect((await db.query("select 1 from public.stock_movements where reason like 'Returned to stock:%'")).rows).toHaveLength(1)
  })
  it('every item needs a decision, scrap and hold need a reason, and the date cannot be in the future', async () => {
    const id = await sentOrder(); const rid = await open(id, await lineIds(id)); const [l1, l2] = await retLines(rid)
    await fails(receive(rid, [{ line_id: l1!.id, disposition: 'restock' }]), /Every item.*must be inspected/)
    await fails(receive(rid, [{ line_id: l1!.id, disposition: 'scrap' }, { line_id: l2!.id, disposition: 'hold', note: 'x' }]), /Say why/)
    await fails(receive(rid, [{ line_id: l1!.id, disposition: 'maybe' }, { line_id: l2!.id, disposition: 'hold', note: 'x' }]), /Choose what to do with every item/)
    await fails(receive(rid, [{ line_id: l1!.id, disposition: 'restock' }, { line_id: l2!.id, disposition: 'hold', note: 'x' }], '2999-01-01'), /not in the future/)
    await fails(receive(rid, [{ line_id: l1!.id, disposition: 'restock' }, { line_id: l1!.id, disposition: 'restock' }]), /listed twice/)
  })
  it('a held piece shows as on hold, is not available, and can later be scrapped or (if unprinted) restocked', async () => {
    const id = await sentOrder(); const [a, b] = await lineIds(id); const rid = await open(id, [a!, b!]); const [l1, l2] = await retLines(rid)
    const base = await avail(blankKey())
    await receive(rid, [{ line_id: l1!.id, disposition: 'hold', note: 'stained collar' }, { line_id: l2!.id, disposition: 'hold', note: 'print peeling' }])
    expect(Number((await avail(blankKey()))!.on_hold)).toBe(2)
    expect(Number((await avail(blankKey()))!.available)).toBe(Number(base?.available ?? 0))        // held pieces never count as available
    await fails(as(staff, "select public.resolve_hold($1,'restock','x')", [l2!.id]), /printed piece/)
    await fails(as(staff, "select public.resolve_hold($1,'restock',' ')", [l1!.id]), /Enter a note/)
    await fails(as(staff, "select public.resolve_hold($1,'hold','x')", [l1!.id]), /Choose restock, resell or scrap/)
    await as(staff, "select public.resolve_hold($1,'restock','washed, fine')", [l1!.id])
    await as(staff, "select public.resolve_hold($1,'scrap','peeling')", [l2!.id])
    const done = await avail(blankKey())
    expect(Number(done!.on_hold)).toBe(0); expect(Number(done!.on_hand)).toBe(Number(base?.on_hand ?? 0) + 1)
    await fails(as(staff, "select public.resolve_hold($1,'scrap','again')", [l1!.id]), /not on hold/)
  })
  it('a return that has not arrived can be cancelled with a reason, which frees its items', async () => {
    const id = await sentOrder(); const ids = await lineIds(id); const rid = await open(id, ids)
    await fails(as(staff, "select public.cancel_return($1,' ')", [rid]), /Enter a reason/)
    await as(staff, "select public.cancel_return($1,'customer changed mind')", [rid])
    expect((await one('select status from public.order_returns where id=$1', [rid])).status).toBe('cancelled')
    await open(id, ids)                                                                                 // the items can be returned again
    await fails(as(staff, "select public.cancel_return($1,'x')", [rid]), /not arrived/)
  })
})

describe('refunds', () => {
  const refund = (o: string, rid: string | null, amt: number | null, o2: { ref?: string; on?: string; key?: string; by?: string } = {}) =>
    as<{ record_refund: string }>(o2.by ?? admin, 'select public.record_refund($1,$2,$3,$4,$5,$6,$7)', [o, rid, amt, o2.ref ?? 'BANK-1', o2.on ?? '2026-12-10', null, o2.key ?? uuid()]).then((r) => r.rows[0]!.record_refund)
  it('only an admin refunds, and only money that was actually received', async () => {
    const id = await sentOrder(); const rid = await open(id, [(await lineIds(id))[0]!])
    await fails(refund(id, rid, 1000, { by: staff }), /Only an administrator/)
    const cod = await sentOrder({ payment_type: 'cod' })
    await fails(refund(cod, null, 1000), /nothing to refund/)                                          // COD cash not collected yet
    await as(staff, 'update public.orders set cod_collected_at=now() where id=$1', [cod])
    await refund(cod, null, 1000)
    expect(await refund(id, rid, 1000)).toBeTruthy()
  })
  it('can never exceed the order total across all refunds; the reference, date and amount are required', async () => {
    const id = await sentOrder(); const total = Number((await row(id)).order_total_minor)
    await fails(refund(id, null, 0), /more than 0/)
    await fails(refund(id, null, 1000, { ref: ' ' }), /bank reference/)
    await fails(refund(id, null, 1000, { on: '2999-01-01' }), /not in the future/)
    await refund(id, null, total - 1000)
    await fails(refund(id, null, 1001), /exceed the order total/)
    await refund(id, null, 1000)
    await fails(refund(id, null, 1), /exceed the order total/)
  })
  it('is idempotent, tied to the right order, immutable and readable by staff', async () => {
    const id = await sentOrder(); const other = await sentOrder(); const key = uuid()
    const r1 = await refund(id, null, 1000, { key }); expect(await refund(id, null, 1000, { key })).toBe(r1)
    expect(Number((await one('select count(*)::int c from public.order_refunds')).c)).toBe(1)
    const rid = await open(other, [(await lineIds(other))[0]!])
    await fails(refund(id, rid, 1000), /does not belong to this order/)
    await fails(db.query("update public.order_refunds set amount_minor=1 where id=$1", [r1]), /cannot be changed or removed/)
    await fails(db.query('delete from public.order_refunds where id=$1', [r1]), /cannot be changed or removed/)
    expect((await as(staff, 'select * from public.order_refunds')).rows).toHaveLength(1)
    await as(staff, "select public.cancel_return($1,'x')", [rid])
    await fails(refund(other, rid, 1000), /was cancelled/)
  })
})

describe('ready-made pieces', () => {
  const fin = async () => (await db.query<Row>('select stock_key from public.finished_movements')).rows.map((x) => x.stock_key as string)
  it('a printed piece in good condition can be kept as ready-made; an unprinted one cannot, and a printed one never goes back as a blank', async () => {
    const id = await sentOrder(); const rid = await open(id, await lineIds(id))
    const [plain, printed] = await retLines(rid)
    await fails(receive(rid, [{ line_id: plain!.id, disposition: 'resell' }, { line_id: printed!.id, disposition: 'scrap', note: 'x' }]), /Only a printed piece/)
    await fails(receive(rid, [{ line_id: plain!.id, disposition: 'restock' }, { line_id: printed!.id, disposition: 'restock' }]), /printed piece cannot go back.*ready-made/)
    const blankBefore = n((await avail(blankKey()))!.on_hand)
    await receive(rid, [{ line_id: plain!.id, disposition: 'restock' }, { line_id: printed!.id, disposition: 'resell' }])
    const keys = await fin()
    expect(keys).toHaveLength(1)
    expect(keys[0]).toMatch(/^finished:/)
    expect(n((await avail(keys[0]!))!.on_hand)).toBe(1)
    expect(n((await avail(blankKey()))!.on_hand)).toBe(blankBefore + 1)                  // only the unprinted shirt went back as a blank
  })
  it('a held piece can later be resold; an admin can write ready-made pieces off with a reason', async () => {
    const id = await sentOrder(); const rid = await open(id, [(await lineIds(id))[1]!])
    const [printed] = await retLines(rid)
    await receive(rid, [{ line_id: printed!.id, disposition: 'hold', note: 'check the print' }])
    await as(staff, "select public.resolve_hold($1,'resell','print is fine')", [printed!.id])
    const key = (await fin())[0]!
    await fails(as(staff, "select public.adjust_ready_made($1,-1,'peeling')", [key]), /administrator/)
    await as(admin, "select public.adjust_ready_made($1,-1,'peeling')", [key])
    expect(n((await avail(key))!.on_hand)).toBe(0)
    await fails(as(admin, "select public.adjust_ready_made($1,-1,'')", [key]))
  })
  it('an order line can use a ready-made piece: it is held at save instead of a blank shirt and new prints, and used up at dispatch', async () => {
    const id = await sentOrder(); const rid = await open(id, [(await lineIds(id))[1]!])
    const [printed] = await retLines(rid)
    await receive(rid, [{ line_id: printed!.id, disposition: 'resell' }])
    const key = (await fin())[0]!
    const before = n((await avail(blankKey()))?.reserved ?? 0)
    const id2 = await create([itemJson({ use_ready_made: true })])
    expect(n((await avail(key))!.reserved)).toBe(1)
    expect(n((await avail(blankKey()))?.reserved ?? 0)).toBe(before)             // no blank shirt held
    expect((await db.query('select * from public.stock_reservations where order_id=$1 and kind=$2', [id2, 'transfer'])).rows).toHaveLength(0)
    await fails(create([noPrint({ use_ready_made: true })]), /has prints/)
    await as(staff, "update public.order_items set status='done' where order_id=$1", [id2])
    for (const s of ['in_progress', 'ready']) await setStatus(staff, id2, s)
    await as(staff, "select public.verify_payment($1,'SLIP-2')", [id2])
    await setStatus(staff, id2, 'dispatched', ", tracking_number='CN-2'")
    expect(n((await avail(key))!.on_hand)).toBe(0)
  })
})
