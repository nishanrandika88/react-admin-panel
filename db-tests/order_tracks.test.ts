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
const n = (v: unknown) => Number(v)


const verify = (user: string, id: string, ref = 'SLIP-1') => as(user, 'select public.verify_payment($1,$2)', [id, ref])
const readyOrder = async (o: Row = {}) => {
  const id = await create([noPrint()], orderJson(o))
  await as(staff, "update public.order_items set status='done' where order_id=$1", [id])
  for (const s of ['in_progress', 'ready']) await setStatus(staff, id, s)
  return id
}
const dispatch = (id: string, trk = 'CN-1') => setStatus(staff, id, 'dispatched', `, tracking_number='${trk}'`)
const uuid = () => crypto.randomUUID()
const remit = (orders: string[], received: number | null, o: { ref?: string; note?: string | null; key?: string; by?: string; on?: string } = {}) =>
  as<{ record_cod_remittance: string }>(o.by ?? admin, 'select public.record_cod_remittance($1::uuid[],$2,$3,$4,$5,$6)',
    [orders, o.ref ?? 'STMT-1', o.on ?? '2026-12-01', received, o.note ?? null, o.key ?? uuid()]).then((r) => r.rows[0]!.record_cod_remittance)
const collectedCod = async () => { const id = await readyOrder({ payment_type: 'cod' }); await dispatch(id); await as(staff, 'update public.orders set cod_collected_at=now() where id=$1', [id]); return id }

describe('payment track: bank transfers', () => {
  it('a new bank-transfer order awaits verification and a new COD order is expected; clients cannot set the track themselves', async () => {
    expect((await row(await create())).payment_status).toBe('awaiting_verification')
    expect((await row(await create([noPrint()], orderJson({ payment_type: 'cod' })))).payment_status).toBe('cod_expected')
    const id = await create()
    await fails(as(staff, "update public.orders set payment_status='paid' where id=$1", [id]), /permission denied/)
    await fails(as(staff, "update public.orders set delivery_status='delivered' where id=$1", [id]), /permission denied/)
  })
  it('cannot be dispatched until verified; verifying needs a reference; a staff member can verify, once', async () => {
    const id = await readyOrder()
    await fails(dispatch(id), /Verify the bank transfer/)
    await fails(verify(staff, id, '  '), /bank reference/)
    await verify(staff, id, ' SLIP-77 ')
    const o = await row(id)
    expect(o).toMatchObject({ payment_status: 'paid', payment_reference: 'SLIP-77', payment_verified_by: staff })
    expect(o.payment_verified_at).not.toBeNull()
    await fails(verify(staff, id), /already verified/)
    await dispatch(id)
    expect((await row(id)).delivery_status).toBe('in_transit')
  })
  it('only bank-transfer orders are verified; anonymous and inactive users cannot', async () => {
    const cod = await create([noPrint()], orderJson({ payment_type: 'cod' }))
    await fails(verify(staff, cod), /Only bank-transfer/)
    const id = await create()
    await fails(verify(inactive, id), /do not have access/)
    await fails(asAnon(db, () => db.query('select public.verify_payment($1,$2)', [id, 'x'])), /permission denied/)
  })
  it('an admin can reopen a mistaken verification before dispatch, with a reason, and it is audited; staff cannot; not after dispatch', async () => {
    const id = await readyOrder()
    await verify(staff, id)
    await fails(as(staff, "select public.reopen_payment_verification($1,'oops')", [id]), /Only an administrator/)
    await fails(as(admin, "select public.reopen_payment_verification($1,' ')", [id]), /reason/)
    await as(admin, "select public.reopen_payment_verification($1,'wrong slip')", [id])
    expect(await row(id)).toMatchObject({ payment_status: 'awaiting_verification', payment_reference: null, payment_verified_at: null })
    const log = await db.query<Row>("select new_data from public.audit_log where table_name='orders' and row_id=$1 and new_data ->> 'event' = 'payment_verification_reopened'", [id])
    expect(log.rows).toHaveLength(1)
    await verify(staff, id, 'SLIP-2'); await dispatch(id)
    await fails(as(admin, "select public.reopen_payment_verification($1,'late')", [id]), /already left the shop/)
  })
  it('the payment type cannot be switched once money has been recorded', async () => {
    const id = await create()
    await as(staff, "update public.orders set payment_type='cod' where id=$1", [id])      // still awaiting verification: fine
    expect((await row(id)).payment_status).toBe('cod_expected')
    await as(staff, "update public.orders set payment_type='paid' where id=$1", [id])
    await verify(staff, id)
    await fails(as(staff, "update public.orders set payment_type='cod' where id=$1", [id]), /payment type cannot be changed/)
  })
})

describe('payment track: cash on delivery', () => {
  it('collecting cash moves it to collected and un-collecting moves it back', async () => {
    const id = await readyOrder({ payment_type: 'cod' }); await dispatch(id)
    await as(staff, 'update public.orders set cod_collected_at=now() where id=$1', [id])
    expect((await row(id)).payment_status).toBe('cod_collected')
    await as(staff, 'update public.orders set cod_collected_at=null where id=$1', [id])
    expect((await row(id)).payment_status).toBe('cod_expected')
  })
  it('a COD order needs no verification to dispatch', async () => {
    await dispatch(await readyOrder({ payment_type: 'cod' }))
  })
  it('only an admin records a remittance; it covers collected orders only and marks them remitted', async () => {
    const a = await collectedCod(), b = await collectedCod()
    const pending = await readyOrder({ payment_type: 'cod' })
    await fails(remit([a], 1, { by: staff }), /Only an administrator/)
    await fails(remit([a, pending], 1, { note: 'x' }), /not a collected COD order/)
    const total = n((await row(a)).order_total_minor) + n((await row(b)).order_total_minor)
    const rid = await remit([a, b], total)
    expect(await row(a)).toMatchObject({ payment_status: 'cod_remitted', cod_remittance_id: rid })
    const r = await one('select * from public.cod_remittances where id=$1', [rid])
    expect([n(r.expected_minor), n(r.received_minor), n(r.variance_minor)]).toEqual([total, total, 0])
    expect(r.display_id).toMatch(/^REM-\d{6}$/)
    await fails(remit([a], 1, { note: 'again' }), /not a collected COD order/)           // cannot be paid twice
    await fails(as(staff, 'update public.orders set cod_collected_at=null where id=$1', [a]), /already paid/)
  })
  it('a difference between what was expected and received must be explained; the shortfall is recorded', async () => {
    const a = await collectedCod()
    const total = n((await row(a)).order_total_minor)
    await fails(remit([a], total - 5000), /explaining the difference/)
    const rid = await remit([a], total - 5000, { note: 'courier fee' })
    expect(n((await one('select variance_minor from public.cod_remittances where id=$1', [rid])).variance_minor)).toBe(-5000)
  })
  it('recording the same remittance twice (double click) does nothing the second time', async () => {
    const a = await collectedCod(); const total = n((await row(a)).order_total_minor); const key = uuid()
    const r1 = await remit([a], total, { key }); const r2 = await remit([a], total, { key })
    expect(r2).toBe(r1)
    expect(n((await one('select count(*)::int c from public.cod_remittances')).c)).toBe(1)
  })
  it('validates the reference, the date and the amount; a remittance can never be edited or deleted', async () => {
    const a = await collectedCod(); const total = n((await row(a)).order_total_minor)
    await fails(remit([a], total, { ref: ' ' }), /statement or bank reference/)
    await fails(remit([a], total, { on: '2999-01-01' }), /not in the future/)
    await fails(remit([], total), /Choose the COD orders/)
    await fails(remit([a], -1), /amount you actually received/)
    const rid = await remit([a], total)
    await fails(db.query('update public.cod_remittances set reference=$2 where id=$1', [rid, 'x']), /cannot be changed or removed/)
    await fails(db.query('delete from public.cod_remittances where id=$1', [rid]), /cannot be changed or removed/)
    expect((await as(staff, 'select * from public.cod_remittances')).rows).toHaveLength(1)          // staff can read the record
    await fails(as(staff, "insert into public.cod_remittances (display_id,client_key,reference,received_on,expected_minor,received_minor,currency_code) values ('x',gen_random_uuid(),'r','2026-12-01',0,0,'LKR')"), /permission denied/)
  })
  it('a remitted order is still finished and its totals are untouched', async () => {
    const a = await collectedCod(); await setStatus(staff, a, 'completed')
    const before = await row(a)
    await remit([a], n(before.order_total_minor))
    const after = await row(a)
    expect(after).toMatchObject({ status: 'completed', payment_status: 'cod_remitted', order_total_minor: before.order_total_minor, items_total_minor: before.items_total_minor })
    await fails(as(staff, "update public.orders set note='x' where id=$1", [a]), /completed order cannot be changed/)
  })
})

describe('delivery track', () => {
  it('dispatch puts it in transit; delivered, failed (with a reason) and retry follow the rules', async () => {
    const id = await readyOrder({ payment_type: 'cod' })
    await fails(as(staff, "select public.set_delivery($1,'delivered')", [id]), /Only a dispatched order/)
    await dispatch(id)
    expect((await row(id)).delivery_status).toBe('in_transit')
    await fails(as(staff, "select public.set_delivery($1,'failed',' ')", [id]), /why the delivery failed/)
    await as(staff, "select public.set_delivery($1,'failed','nobody home')", [id])
    expect(await row(id)).toMatchObject({ delivery_status: 'failed', delivery_note: 'nobody home' })
    await as(staff, "select public.set_delivery($1,'in_transit','second try')", [id])
    await as(staff, "select public.set_delivery($1,'delivered')", [id])
    const o = await row(id)
    expect(o.delivery_status).toBe('delivered'); expect(o.delivered_at).not.toBeNull()
    await fails(as(staff, "select public.set_delivery($1,'failed','late')", [id]), /cannot be set to/)
  })
  it('completing an order that is still in transit marks it delivered', async () => {
    const id = await readyOrder({ payment_type: 'cod' }); await dispatch(id)
    await as(staff, 'update public.orders set cod_collected_at=now() where id=$1', [id])
    await setStatus(staff, id, 'completed')
    expect(await row(id)).toMatchObject({ delivery_status: 'delivered' })
  })
  it('an order whose delivery failed cannot be completed until it is tried again', async () => {
    const id = await readyOrder({ payment_type: 'cod' }); await dispatch(id)
    await as(staff, 'update public.orders set cod_collected_at=now() where id=$1', [id])
    await as(staff, "select public.set_delivery($1,'failed','nobody home')", [id])
    await fails(setStatus(staff, id, 'completed'), /delivery failed/)
    await as(staff, "select public.set_delivery($1,'in_transit','second try')", [id])
    await setStatus(staff, id, 'completed')
    expect(await row(id)).toMatchObject({ status: 'completed', delivery_status: 'delivered' })
  })
  it('a new order starts not shipped, with nothing delivered or remitted', async () => {
    expect(await row(await create())).toMatchObject({ delivery_status: 'not_shipped', delivered_at: null, cod_remittance_id: null })
  })
})
