// @vitest-environment node
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { citext } from '@electric-sql/pglite/contrib/citext'
import { beforeEach, describe, expect, it } from 'vitest'
import { addUser, asAnon, asUser, freshDb, type Db } from './harness'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>
interface AuditRow { actor_id: string; action: string; old_data: Record<string, unknown>; new_data: Record<string, unknown> }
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
  const a4 = (await one<{ id: string }>('select id from public.print_sizes where print_type_id=$1 and name=$2', [dtf, 'A4'])).id
  const design = (await db.query<{ id: string }>("insert into public.designs (name, print_type_id) values ('Test Artwork', $1) returning id", [dtf])).rows[0]!.id
  R = {
    product: variant.product_id, variant: variant.id, white: await idOf('colors', 'name', 'White'), black: await idOf('colors', 'name', 'Black'),
    gsm190: await idOf('gsm_options', 'label', '190'), gsm220: await idOf('gsm_options', 'label', '220'), cotton: await idOf('fabrics', 'name', 'cotton'),
    S: await idOf('sizes', 'label', 'S'), M: await idOf('sizes', 'label', 'M'), L: await idOf('sizes', 'label', 'L'),
    dtf, a4, design, none: await idOf('print_types', 'name', 'no print'),
    loc: (await one<{ id: string }>("select id from public.print_locations where print_size_id=$1 and name='left chest'", [a4])).id,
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
  prints: [{ design_id: R.design, print_size_id: R.a4, print_location_id: R.loc }], design_source: 'custom', ...o,
})
const noPrint = (o: Row = {}) => itemJson({ prints: [], ...o })

async function save(user: string, order: unknown, items: unknown[], orderId: string | null = null, stamp: string | null = null) {
  return asUser(db, user, async () =>
    (await db.query<{ save_order: string }>('select public.save_order($1,$2::jsonb,$3::jsonb,$4) as save_order', [orderId, JSON.stringify(order), JSON.stringify(items), stamp])).rows[0]!.save_order)
}
const create = (items: unknown[] = [itemJson()], order = orderJson()) => save(staff, order, items)
const row = async (id: string) => (await db.query<Row>('select * from public.orders where id=$1', [id])).rows[0]!
const items = async (id: string) => (await db.query<Row>('select * from public.order_items where order_id=$1 order by line_no', [id])).rows
const as = <T>(user: string, sql: string, p: unknown[] = []) => asUser(db, user, () => db.query<T>(sql, p))
const fails = async (p: Promise<unknown>, msg?: RegExp) => {
  const e = await p.then(() => null, (x: Error) => x)
  expect(e, 'expected the statement to be rejected').not.toBeNull()
  if (msg) expect(e!.message).toMatch(msg)
}
const setStatus = (user: string, id: string, status: string, extra = '') => as(user, `update public.orders set status='${status}'${extra} where id=$1`, [id])
const n = (v: unknown) => Number(v)

describe('pricing: item = t-shirt + print + packaging; order = subtotal + margin + courier', () => {
  it('prices an order from the tables and stores the breakdown', async () => {
    const id = await create([itemJson(), noPrint({ size_id: R.M })])
    const [a, b] = await items(id)
    expect([n(a!.tshirt_price_minor), n(a!.print_price_minor), n(a!.packaging_price_minor), n(a!.price_minor)]).toEqual([150000, 50000, 0, 200000])
    expect([n(b!.tshirt_price_minor), n(b!.print_price_minor), n(b!.price_minor)]).toEqual([160000, 0, 160000])   // "no print" costs 0
    const o = await row(id)
    expect(o.pricing_mode).toBe('catalog')
    expect(n(o.items_total_minor)).toBe(360000)                       // subtotal
    expect(n(o.margin_percent)).toBe(30)
    expect(n(o.margin_minor)).toBe(108000)                            // 30% of subtotal
    expect(n(o.courier_charge_minor)).toBe(40000)                     // first kg, 1 kg parcel
    expect(n(o.order_total_minor)).toBe(360000 + 108000 + 40000)
    expect(o.courier_source).toBe('rate')
    expect(o.display_id).toBe('ORD-000001')
    expect(o.created_by).toBe(staff)
  })
  it('packaging is the sum of unit price x quantity, snapshotted with names and prices', async () => {
    await db.query('update public.packing_items set unit_price_minor=500 where id=$1', [R.tag])
    const id = await create([noPrint({ packing: [{ packing_item_id: R.zip, quantity: 2 }, { packing_item_id: R.tag, quantity: 3 }] })])
    const [it] = await items(id)
    expect(n(it!.packaging_price_minor)).toBe(2 * 2000 + 3 * 500)
    expect(n(it!.price_minor)).toBe(150000 + 5500)
    expect(it!.packing).toEqual(expect.arrayContaining([{ packing_item_id: R.zip, name: 'ziplock bag', quantity: 2, unit_price_minor: 2000 }]))
  })
  it('margin is half-up on the subtotal', async () => {
    await db.query('update public.tshirt_prices set price_minor=335 where size_id=$1', [R.S])
    const id = await create([noPrint()])
    expect(n((await row(id)).margin_minor)).toBe(101)                 // 30% of 335 = 100.5 -> 101
  })
  it('the margin snapshot is taken at creation and survives later margin changes', async () => {
    const id = await create()
    const before = await row(id)
    await db.query('update public.app_settings set margin_percent=50')
    const id2 = await create()
    expect(n((await row(id2)).margin_percent)).toBe(50)
    await as(staff, "update public.orders set note='touch' where id=$1", [id])
    const after = await row(id)
    expect([n(after.margin_percent), n(after.margin_minor), n(after.order_total_minor)]).toEqual([30, n(before.margin_minor), n(before.order_total_minor)])
  })
  it('later price changes do not change a saved order, even when it is edited', async () => {
    const id = await create()
    const before = (await items(id))[0]!
    await db.query('update public.tshirt_prices set price_minor=999999')
    await db.query('update public.print_prices set price_minor=999999')
    await db.query('update public.courier_rates set first_kg_minor=999999')
    const [it] = await items(id)
    await save(staff, orderJson({ customer_name: 'Renamed' }), [{ ...itemJson(), id: it!.id, design_id: 'D-1' }], id)   // unrelated edit
    const after = (await items(id))[0]!
    expect([n(after.price_minor), n(after.tshirt_price_minor), n(after.print_price_minor)]).toEqual([n(before.price_minor), 150000, 50000])
    expect(n((await row(id)).courier_charge_minor)).toBe(40000)
    // changing what is bought reprices at today's price
    await save(staff, orderJson(), [{ ...noPrint(), id: it!.id }], id)
    expect(n((await items(id))[0]!.tshirt_price_minor)).toBe(999999)
  })
  it('a deactivated packing item or price row does not alter saved snapshots', async () => {
    const id = await create([noPrint({ packing: [{ packing_item_id: R.zip, quantity: 1 }] })])
    await db.query('update public.packing_items set unit_price_minor=9999, archived_at=now() where id=$1', [R.zip])
    await fails(create([noPrint({ packing: [{ packing_item_id: R.zip, quantity: 1 }] })]), /deactivated/)   // cannot be used on a new item
    await db.query('update public.tshirt_prices set archived_at=now()')
    const [it] = await items(id)
    await save(staff, orderJson(), [{ ...noPrint({ packing: [{ packing_item_id: R.zip, quantity: 1 }] }), id: it!.id, design_id: 'x' }], id)
    expect(n((await items(id))[0]!.packaging_price_minor)).toBe(2000)
  })
})

describe('missing prices: clear message, then a manual price with a reason', () => {
  it('missing t-shirt price is refused with a message that says what to do', async () => {
    await fails(create([itemJson({ size_id: R.L })]), /No t-shirt price is set.*manual price with a reason/)
    await fails(create([itemJson({ color_id: R.black })]), /No t-shirt price/)
    await fails(create([itemJson({ gsm_id: R.gsm220 })]), /No t-shirt price/)
  })
  it('manual t-shirt price needs a reason and is flagged on the item', async () => {
    await fails(create([itemJson({ size_id: R.L, tshirt_manual_minor: 170000 })]), /reason for the manual price/)
    const id = await create([itemJson({ size_id: R.L, tshirt_manual_minor: 170000, manual_reason: 'quoted by phone' })])
    const [it] = await items(id)
    expect([n(it!.tshirt_price_minor), n(it!.price_minor), it!.manual_reason]).toEqual([170000, 220000, 'quoted by phone'])
    expect(n(it!.tshirt_manual_minor)).toBe(170000)
  })
  it('a manual price is refused when the catalog has one', async () => {
    await fails(create([itemJson({ tshirt_manual_minor: 1, manual_reason: 'x' })]), /catalog price now exists/)
    await fails(create([itemJson({ print_manual_minor: 1, manual_reason: 'x' })]), /manual print price is not allowed/)
  })
  it('missing print price', async () => {
    await db.query('update public.print_prices set archived_at=now()')
    await fails(create([itemJson()]), /No print price is set/)
    const id = await create([itemJson({ print_manual_minor: 30000, manual_reason: 'special' })])
    expect(n((await items(id))[0]!.print_price_minor)).toBe(30000)
  })
  it('missing packing unit price', async () => {
    await fails(create([noPrint({ packing: [{ packing_item_id: R.tag, quantity: 1 }] })]), /No unit price is set for: cloth tag/)
    const id = await create([noPrint({ packing: [{ packing_item_id: R.tag, quantity: 1 }], packaging_manual_minor: 700, manual_reason: 'bought locally' })])
    expect(n((await items(id))[0]!.packaging_price_minor)).toBe(700)
    await fails(create([noPrint({ packing: [{ packing_item_id: R.zip, quantity: 1 }], packaging_manual_minor: 1, manual_reason: 'x' })]), /not allowed/)
  })
  it('negative manual prices and bad quantities are rejected', async () => {
    await fails(create([itemJson({ size_id: R.L, tshirt_manual_minor: -1, manual_reason: 'x' })]), /check/)
    await fails(create([noPrint({ packing: [{ packing_item_id: R.zip, quantity: 0 }] })]), /quantity/)
    await fails(create([noPrint({ packing: [{ packing_item_id: R.zip, quantity: 1 }, { packing_item_id: R.zip, quantity: 1 }] })]), /once/)
  })
})

describe('print rules', () => {
  it('prints: any number, each needs artwork, size and place; the place must belong to the size; one print per place', async () => {
    await fails(create([itemJson({ prints: [{ design_id: R.design, print_size_id: R.a4 }] })]), /where every print goes/)
    await fails(create([itemJson({ prints: [{ design_id: R.design, print_location_id: R.loc }] })]), /print size for every print/)
    await fails(create([itemJson({ prints: [{ print_size_id: R.a4, print_location_id: R.loc }] })]), /artwork for every print/)
    const a3 = (await one<{ id: string }>("select id from public.print_sizes where print_type_id=$1 and name='A3'", [R.dtf])).id
    await fails(create([itemJson({ prints: [{ design_id: R.design, print_size_id: a3, print_location_id: R.loc }] })]), /location is not available/)       // left chest belongs to A4, not A3
    const puff = await idOf('print_types', 'name', 'puff print')
    const puffSize = (await one<{ id: string }>('select id from public.print_sizes where print_type_id=$1 limit 1', [puff])).id
    await fails(create([itemJson({ prints: [{ design_id: R.design, print_size_id: puffSize, print_location_id: R.loc }] })]), /print size does not belong/)    // a puff size on a DTF artwork
    const p = { design_id: R.design, print_size_id: R.a4, print_location_id: R.loc }
    await fails(create([itemJson({ prints: [p, p] })]), /same place/)
    await db.query('insert into public.designs (name) values ($1)', ['No technique yet'])
    const bare = (await one<{ id: string }>("select id from public.designs where name='No technique yet'")).id
    await fails(create([itemJson({ prints: [{ ...p, design_id: bare }] })]), /no print technique/)
  })
  it('two prints on one shirt are priced one by one and stored with the price each had', async () => {
    const back = (await one<{ id: string }>("select id from public.print_locations where print_size_id=$1 and name='back'", [R.a4])).id
    const id = await create([itemJson({ prints: [{ design_id: R.design, print_size_id: R.a4, print_location_id: R.loc }, { design_id: R.design, print_size_id: R.a4, print_location_id: back }] })])
    const it = (await items(id))[0]!
    expect(n(it.print_price_minor)).toBe(100000)
    expect(n(it.price_minor)).toBe(150000 + 100000)
    expect((it.prints as Row[]).map((x) => n(x.unit_price_minor))).toEqual([50000, 50000])
    expect((it.prints as Row[])[0]!.design_name).toBe('Test Artwork')
    expect((await items(await create([noPrint()])))[0]!.prints).toEqual([])
  })
  it('one unpriced print needs a manual print price for the print part; a priced one refuses it', async () => {
    const a3 = (await one<{ id: string }>("select id from public.print_sizes where print_type_id=$1 and name='A3'", [R.dtf])).id
    const a3loc = (await one<{ id: string }>('select id from public.print_locations where print_size_id=$1 limit 1', [a3])).id
    const two = [{ design_id: R.design, print_size_id: R.a4, print_location_id: R.loc }, { design_id: R.design, print_size_id: a3, print_location_id: a3loc }]
    await fails(create([itemJson({ prints: two })]), /No print price is set for 1 of the prints/)
    const id = await create([itemJson({ prints: two, print_manual_minor: 120000, manual_reason: 'bulk quote' })])
    expect(n((await items(id))[0]!.print_price_minor)).toBe(120000)
  })
  it('the location does not change the price', async () => {
    const back = (await one<{ id: string }>("select id from public.print_locations where print_size_id=$1 and name='back'", [R.a4])).id
    const id = await create([itemJson(), itemJson({ prints: [{ design_id: R.design, print_size_id: R.a4, print_location_id: back }] })])
    expect((await items(id)).map((i) => n(i.price_minor))).toEqual([200000, 200000])
  })
})

describe('item selections must be valid and active', () => {
  it('size must belong to the product type; deactivated choices are refused', async () => {
    const raglan = await idOf('product_variants', 'name', 'raglan')
    await fails(create([itemJson({ variant_id: raglan })]), /size does not belong/)
    await db.query('update public.colors set archived_at=now() where id=$1', [R.white])
    await fails(create([itemJson()]), /colour is deactivated/)
  })
  it('incomplete or legacy-shaped items are refused', async () => {
    await fails(create([itemJson({ gsm_id: null })]), /GSM does not exist/)
    await fails(create([itemJson({ color_id: null })]), /colour does not exist/)
  })
})

describe('courier charge: rate table or manual override with a reason', () => {
  const o = async (over: Row) => row(await create([noPrint()], orderJson(over)))
  it('first kg + additional kg x extra kg rounded up to a whole kg (owner example 400 / 100)', async () => {
    expect(n((await o({ weight_kg: 1 })).courier_charge_minor)).toBe(40000)
    expect(n((await o({ weight_kg: 0.2 })).courier_charge_minor)).toBe(40000)
    expect(n((await o({ weight_kg: 2.5 })).courier_charge_minor)).toBe(60000)
    expect(n((await o({ weight_kg: 3 })).courier_charge_minor)).toBe(60000)
    const r = await o({ weight_kg: 1.001 })
    expect([n(r.courier_charge_minor), n(r.courier_extra_kg), n(r.courier_first_kg_minor), n(r.courier_additional_kg_minor)]).toEqual([50000, 1, 40000, 10000])
  })
  it('a missing rate (air has none) is refused with a message', async () => {
    await fails(create([noPrint()], orderJson({ courier_lane_id: R.air })), /No courier rate is set.*manual charge with a reason/)
    await db.query('update public.courier_rates set first_kg_minor=null')
    await fails(create([noPrint()], orderJson()), /No courier rate/)
  })
  it('details are required unless overriding', async () => {
    await fails(create([noPrint()], orderJson({ weight_kg: null })), /parcel weight/)
    await fails(create([noPrint()], orderJson({ courier_partner_id: null })), /courier partner/)
    await fails(create([noPrint()], orderJson({ weight_kg: 0 })), /check/)
  })
  it('override needs a reason, works without a rate, and is recorded', async () => {
    await fails(create([noPrint()], orderJson({ courier_lane_id: R.air, courier_override_minor: 55000 })), /reason for overriding/)
    const r = await o({ courier_lane_id: R.air, courier_override_minor: 55000, courier_reason: 'agreed with courier' })
    expect([n(r.courier_charge_minor), r.courier_source, r.courier_reason]).toEqual([55000, 'override', 'agreed with courier'])
    expect(n((await o({ courier_override_minor: 0, courier_reason: 'customer collects' })).courier_charge_minor)).toBe(0)
    await fails(create([noPrint()], orderJson({ courier_override_minor: -5, courier_reason: 'x' })), /check/)
  })
  it('changing the weight on edit recalculates; an unrelated edit keeps the snapshot even if the rate changed', async () => {
    const id = await create([noPrint()], orderJson({ weight_kg: 1 }))
    await db.query('update public.courier_rates set first_kg_minor=77777')
    await as(staff, "update public.orders set note='x' where id=$1", [id])
    expect(n((await row(id)).courier_charge_minor)).toBe(40000)
    await as(staff, 'update public.orders set weight_kg=3 where id=$1', [id])
    expect(n((await row(id)).courier_charge_minor)).toBe(77777 + 2 * 10000)
  })
  it('the total follows the charge', async () => {
    const r = await o({ weight_kg: 2 })
    expect(n(r.order_total_minor)).toBe(150000 + 45000 + 50000)
  })
})

describe('creation, IDs, locking', () => {
  it('swapping an item (new one added, old one cancelled, in one save) works even though the old one is listed first', async () => {
    const id = await create([noPrint()])
    const [first] = await items(id)
    await save(staff, orderJson(), [{ id: first!.id, cancel: true }, noPrint({ size_id: R.M })], id)
    expect((await items(id)).map((i) => i.status)).toEqual(['cancelled', 'todo'])
    await fails(save(staff, orderJson(), [{ id: (await items(id))[1]!.id, cancel: true }], id), /last open item/)
  })
  it('IDs and line numbers are sequential; cancelled items drop out of the subtotal', async () => {
    const a = await create([noPrint(), noPrint({ size_id: R.M })])
    const b = await create()
    expect((await row(b)).display_id).toBe('ORD-000002')
    expect((await items(a)).map((i) => i.line_no)).toEqual([1, 2])
    const [first] = await items(a)
    await as(staff, "update public.order_items set status='cancelled' where id=$1", [first!.id])
    expect(n((await row(a)).items_total_minor)).toBe(160000)
    await save(staff, orderJson(), [noPrint()], a)
    expect((await items(a)).map((i) => i.line_no)).toEqual([1, 2, 3])
  })
  it('rejects bad phones, blank names, no items', async () => {
    await fails(create([noPrint()], orderJson({ contact_number: 'abc' })), /check/)
    await fails(create([noPrint()], orderJson({ contact_number: '12345' })), /check/)
    await fails(create([noPrint()], orderJson({ customer_name: '   ' })), /check/)
    await fails(create([]), /at least one item/)
  })
  it('a failed save leaves nothing behind', async () => {
    await fails(create([noPrint(), itemJson({ size_id: R.L })]))
    expect((await db.query('select 1 from public.orders')).rows).toHaveLength(0)
  })
  it('ordered date: today or past, never future, immutable', async () => {
    const past = await save(staff, orderJson({ ordered_date: '2026-01-05' }), [noPrint()])
    expect(String((await row(past)).ordered_date)).toContain('2026')
    await fails(save(staff, orderJson({ ordered_date: '2999-01-01' }), [noPrint()]), /future/)
    await fails(db.query("update public.orders set ordered_date='2026-02-01' where id=$1", [past]), /set once/)
  })
  it('clients cannot write prices, snapshots, margin, mode or the courier charge', async () => {
    const id = await create()
    for (const col of ["display_id='X'", 'items_total_minor=1', 'order_total_minor=1', 'margin_minor=1', 'margin_percent=1', "pricing_mode='legacy'",
      'courier_charge_minor=1', "courier_source='rate'", 'courier_first_kg_minor=1', 'completed_at=now()', 'cancelled_at=now()'])
      await fails(as(staff, `update public.orders set ${col} where id=$1`, [id]), /permission denied/)
    for (const col of ['price_minor=1', 'tshirt_price_minor=1', 'print_price_minor=1', 'packaging_price_minor=1', "style_id=null", "size_label='M'"])
      await fails(as(staff, `update public.order_items set ${col} where order_id=$1`, [id]), /permission denied/)
    await fails(as(staff, "insert into public.orders (customer_name,address,contact_number,payment_type,status) values ('a','b','1234567','paid','completed')"), /permission denied/)
  })
})

describe('status transitions', () => {
  it('allows the happy path and stamps completed_at itself', async () => {
    const id = await create()
    await as(staff, "update public.order_items set status='done' where order_id=$1", [id])
    await setStatus(staff, id, 'in_progress'); await setStatus(staff, id, 'ready')
    await as(staff, "select public.verify_payment($1, 'SLIP-1')", [id])        // a bank transfer must be verified before dispatch
    await setStatus(staff, id, 'dispatched', ", tracking_number='CN-PLACEHOLDER-1'")
    await setStatus(staff, id, 'completed')
    const r = await row(id)
    expect(r.status).toBe('completed')
    expect(r.completed_at).not.toBeNull()
  })
  it('rejects skipped or backward moves', async () => {
    const id = await create()
    await fails(setStatus(staff, id, 'completed'), /cannot move from new to completed/)
    await setStatus(staff, id, 'in_progress')
    await fails(setStatus(staff, id, 'new'), /cannot move/)
  })
  it('an order goes straight from New to Ready (no In progress step) and back to New to be changed', async () => {
    const id = await create()
    await fails(setStatus(staff, id, 'ready'), /still To Do/)
    await as(staff, "update public.order_items set status='done' where order_id=$1", [id])
    await setStatus(staff, id, 'ready')
    await setStatus(staff, id, 'new')
    expect((await row(id)).status).toBe('new')
  })
  it('Ready needs every item Done; Dispatched needs tracking; COD completion needs cash collected', async () => {
    const id = await create([noPrint(), noPrint()], orderJson({ payment_type: 'cod' }))
    await fails(setStatus(staff, id, 'ready'), /2 still To Do/)
    await as(staff, "update public.order_items set status='done' where order_id=$1", [id])
    await setStatus(staff, id, 'ready')
    await fails(setStatus(staff, id, 'dispatched'), /tracking/)
    await setStatus(staff, id, 'dispatched', ", tracking_number='CN-1'")
    await fails(setStatus(staff, id, 'completed'), /COD cash/)
    await as(staff, 'update public.orders set cod_collected_at=now() where id=$1', [id])
    await setStatus(staff, id, 'completed')
  })
  it('only COD orders can record cash collection', async () => {
    const id = await create()
    await fails(as(staff, 'update public.orders set cod_collected_at=now() where id=$1', [id]), /Only COD|check/)
  })
  it('a completed order and its items are read-only', async () => {
    const id = await create()
    await as(staff, "update public.order_items set status='done' where order_id=$1", [id])
    for (const s of ['in_progress', 'ready']) await setStatus(staff, id, s)
    await as(staff, "select public.verify_payment($1, 'SLIP-2')", [id])
    await setStatus(staff, id, 'dispatched', ", tracking_number='CN-2'")
    await setStatus(staff, id, 'completed')
    await fails(as(staff, "update public.orders set note='x' where id=$1", [id]), /completed order cannot be changed/)
    await fails(as(staff, "update public.order_items set design_id='x' where order_id=$1", [id]), /completed/)
    await fails(save(staff, orderJson(), [noPrint()], id), /cannot be changed|cannot be added/)
  })
  it('items cannot be edited on a Ready order until it is moved back', async () => {
    const id = await create()
    await as(staff, "update public.order_items set status='done' where order_id=$1", [id])
    await setStatus(staff, id, 'in_progress'); await setStatus(staff, id, 'ready')
    await fails(as(staff, "update public.order_items set status='todo' where order_id=$1", [id]), /Move it back/)
    await fails(as(staff, "update public.order_items set design_id='x' where order_id=$1", [id]), /Move it back/)
    await fails(as(staff, 'update public.order_items set tshirt_manual_minor=5 where order_id=$1', [id]), /Move it back/)
    await setStatus(staff, id, 'in_progress')
    await as(staff, "update public.order_items set status='todo' where order_id=$1", [id])
  })
})

describe('cancel without deleting', () => {
  it('requires a reason, cascades to items, keeps history and freezes the totals', async () => {
    const id = await create([noPrint(), noPrint({ size_id: R.M })])
    const before = await row(id)
    await fails(setStatus(staff, id, 'cancelled'), /reason/)
    await setStatus(staff, id, 'cancelled', ", cancel_reason='Customer changed their mind'")
    const r = await row(id)
    expect(r.status).toBe('cancelled')
    expect(r.cancelled_at).not.toBeNull()
    expect([n(r.items_total_minor), n(r.margin_minor), n(r.courier_charge_minor), n(r.order_total_minor)])
      .toEqual([n(before.items_total_minor), n(before.margin_minor), n(before.courier_charge_minor), n(before.order_total_minor)])
    expect((await items(id)).every((i) => i.status === 'cancelled' && i.cancelled_at)).toBe(true)
    await fails(setStatus(staff, id, 'in_progress'), /cancelled order cannot be changed/)
    await fails(as(staff, "update public.order_items set status='todo' where order_id=$1", [id]), /cancelled/)
  })
  it('cancel is its own audit action', async () => {
    const id = await create()
    await setStatus(staff, id, 'cancelled', ", cancel_reason='x'")
    const a = await db.query<{ action: string }>("select action from public.audit_log where table_name='orders' and row_id=$1 order by id", [id])
    expect(a.rows.map((r) => r.action)).toEqual(['insert', 'update', 'cancel'])
  })
  it('the last open item cannot be cancelled on its own; nothing can be deleted', async () => {
    const id = await create()
    await fails(as(staff, "update public.order_items set status='cancelled' where order_id=$1", [id]), /last open item/)
    for (const u of [staff, admin]) {
      await fails(as(u, 'delete from public.orders where id=$1', [id]), /permission denied/)
      await fails(as(u, 'delete from public.order_items where order_id=$1', [id]), /permission denied/)
    }
  })
})

describe('edit via save_order', () => {
  it('updates order fields, edits and adds items, cancels items, recomputes everything', async () => {
    const id = await create([itemJson(), noPrint({ size_id: R.M })])
    const [i1, i2] = await items(id)
    await save(staff, orderJson({ customer_name: 'Renamed', weight_kg: 2 }), [
      { ...noPrint({ size_id: R.M }), id: i1!.id },
      { id: i2!.id, cancel: true },
      noPrint(),
    ], id)
    const r = await row(id)
    expect(r.customer_name).toBe('Renamed')
    expect(n(r.items_total_minor)).toBe(160000 + 150000)
    expect(n(r.margin_minor)).toBe(93000)
    expect(n(r.courier_charge_minor)).toBe(50000)
    expect(n(r.order_total_minor)).toBe(310000 + 93000 + 50000)
    expect((await items(id)).map((i) => [i.line_no, i.status])).toEqual([[1, 'todo'], [2, 'cancelled'], [3, 'todo']])
  })
  it('rejects a stale form and an item from another order', async () => {
    const id = await create(), other = await create()
    await as(staff, "update public.orders set note='changed elsewhere' where id=$1", [id])
    await fails(save(staff, orderJson(), [itemJson()], id, '2000-01-01T00:00:00Z'), /changed by someone else/)
    const [itB] = await items(other)
    await fails(save(staff, orderJson(), [{ ...itemJson(), id: itB!.id }], id), /not found/)
  })
})

describe('audit trail', () => {
  it('records who did what with old and new values', async () => {
    const id = await create()
    await as(staff, "update public.orders set note='hello' where id=$1", [id])
    await setStatus(staff, id, 'in_progress')
    const a = (await db.query<AuditRow>("select actor_id, action, old_data, new_data from public.audit_log where table_name='orders' and row_id=$1 order by id", [id])).rows
    expect(a.map((r) => r.action)).toEqual(['insert', 'update', 'update', 'transition'])
    expect(a.every((r) => r.actor_id === staff)).toBe(true)
    expect(a[2]!.new_data).toEqual({ note: 'hello' })
    expect(a[3]!.new_data).toEqual({ status: 'in_progress' })
    const snap = await db.query<AuditRow>("select new_data from public.audit_log where table_name='order_items' and action='insert'")
    expect(snap.rows[0]!.new_data).toMatchObject({ tshirt_price_minor: 150000, print_price_minor: 50000, price_minor: 200000 })
  })
  it('only admins can read the audit log', async () => {
    await create()
    expect((await as(staff, 'select * from public.audit_log')).rows).toHaveLength(0)
    expect((await as(admin, "select * from public.audit_log where table_name='orders'")).rows.length).toBeGreaterThan(0)
  })
})

describe('RLS', () => {
  it('anon and inactive users can neither read nor write', async () => {
    const id = await create()
    await asAnon(db, async () => {
      await fails(db.query('select * from public.orders'), /permission denied/)
      await fails(db.query('select * from public.order_items'), /permission denied/)
    })
    expect((await as(inactive, 'select * from public.orders')).rows).toHaveLength(0)
    expect((await as(inactive, "update public.orders set note='x' where id=$1 returning id", [id])).rows).toHaveLength(0)
    await fails(save(inactive, orderJson(), [noPrint()]))
  })
  it('active staff and admin can read and create', async () => {
    const id = await create()
    expect((await as(admin, 'select id from public.orders where id=$1', [id])).rows).toHaveLength(1)
    await save(admin, orderJson(), [noPrint()])
  })
})

describe('orders created before pricing existed are kept intact', () => {
  it('migrates a legacy order unchanged, lets its details be edited, and never reprices it', async () => {
    const legacy = new PGlite({ extensions: { citext } })
    const root = new URL('..', import.meta.url).pathname
    await legacy.exec(readFileSync(join(root, 'db-tests/auth-stub.sql'), 'utf8'))
    const files = readdirSync(join(root, 'supabase/migrations')).filter((f) => f.endsWith('.sql')).sort()
    const apply = async (f: string) => legacy.exec(readFileSync(join(root, 'supabase/migrations', f), 'utf8'))
    for (const f of files.filter((x) => x < '20261212000600')) await apply(f)          // schema as it was when orders were first built
    const u = await addUser(legacy, { username: 'sam', email: 'sam@example.test' })
    const q = async (sql: string, p: unknown[] = []) => legacy.query<Row>(sql, p)
    const raglan = (await q("select id, type_id from public.product_styles where name='Raglan'")).rows[0]!
    const adult = (await q("select id from public.size_charts where name='Adult'")).rows[0]!
    await q("insert into public.style_size_charts (style_id,type_id,audience,chart_id) values ($1,$2,'adult',$3)", [raglan.id, raglan.type_id, adult.id])
    const white = (await q("select id from public.colors where name='White'")).rows[0]!
    const oldId = await asUser(legacy, u, async () => (await legacy.query<{ save_order: string }>(
      'select public.save_order(null,$1::jsonb,$2::jsonb) as save_order',
      [JSON.stringify({ customer_name: 'Old Customer', address: 'x', contact_number: '0712345678', courier_charge_minor: 35000, payment_type: 'paid' }),
        JSON.stringify([{ style_id: raglan.id, audience: 'adult', color_id: white.id, size_label: 'M', price_minor: 250000, design_source: 'custom' }])])).rows[0]!.save_order)
    const snapshot = (await q('select display_id, customer_name, items_total_minor, courier_charge_minor, order_total_minor, status from public.orders where id=$1', [oldId])).rows[0]!
    expect(Number(snapshot.order_total_minor)).toBe(285000)

    for (const f of files.filter((x) => x >= '20261212000600')) await apply(f)          // apply the new migrations on top
    const o = (await q('select * from public.orders where id=$1', [oldId])).rows[0]!
    expect(o.pricing_mode).toBe('legacy')
    expect([o.display_id, o.customer_name, o.items_total_minor, o.courier_charge_minor, o.order_total_minor, o.status])
      .toEqual([snapshot.display_id, snapshot.customer_name, snapshot.items_total_minor, snapshot.courier_charge_minor, snapshot.order_total_minor, snapshot.status])
    expect([Number(o.margin_percent), Number(o.margin_minor)]).toEqual([0, 0])
    const it = (await q('select * from public.order_items where order_id=$1', [oldId])).rows[0]!
    expect([it.size_label, Number(it.price_minor), it.product_id]).toEqual(['M', 250000, null])

    // edit its details (items untouched) and move it along: totals stay exactly as they were
    await asUser(legacy, u, async () => legacy.query(
      'select public.save_order($1,$2::jsonb,$3::jsonb)', [oldId, JSON.stringify({ customer_name: 'Renamed Old', address: 'x', contact_number: '0712345678', payment_type: 'paid' }), '[]']))
    await asUser(legacy, u, async () => legacy.query("update public.order_items set status='done' where order_id=$1", [oldId]))
    await asUser(legacy, u, async () => legacy.query("update public.orders set status='in_progress' where id=$1", [oldId]))
    const after = (await q('select customer_name, order_total_minor, courier_charge_minor, margin_minor, status from public.orders where id=$1', [oldId])).rows[0]!
    expect([after.customer_name, Number(after.order_total_minor), Number(after.courier_charge_minor), Number(after.margin_minor), after.status])
      .toEqual(['Renamed Old', 285000, 35000, 0, 'in_progress'])
    await legacy.close()
  }, 120_000)
})

describe('Settings: the global margin and the dashboard counts', () => {
  it('an admin changing the margin through the settings screen never alters saved orders, only new ones', async () => {
    const id = await create()
    const before = await row(id)
    expect(n(before.margin_percent)).toBe(30)
    const r = await as(admin, "update public.app_settings set margin_percent=45 where id returning margin_percent")
    expect(r.rows).toHaveLength(1)
    // editing the saved order afterwards still keeps its own snapshot
    await as(staff, "update public.orders set note='edited later' where id=$1", [id])
    const after = await row(id)
    expect([n(after.margin_percent), n(after.margin_minor), n(after.order_total_minor)]).toEqual([30, n(before.margin_minor), n(before.order_total_minor)])
    const fresh = await row(await create())
    expect(n(fresh.margin_percent)).toBe(45)
  })

  it('dashboard_counts matches the orders table (by status) and respects the caller', async () => {
    const a = await create()                                                     // new
    const b = await create()                                                     // -> in progress
    await setStatus(staff, b, 'in_progress')
    const c = await create([itemJson()], orderJson({ payment_type: 'cod' }))      // -> cancelled
    await as(staff, "update public.orders set status='cancelled', cancel_reason='test' where id=$1", [c])
    const d = await create([itemJson()], orderJson({ payment_type: 'cod' }))      // -> dispatched COD, not collected
    await setStatus(staff, d, 'in_progress')
    await as(staff, "update public.order_items set status='done' where order_id=$1", [d])
    await setStatus(staff, d, 'ready')
    await setStatus(staff, d, 'dispatched', ", tracking_number='TRK1'")
    const counts = (await as<{ dashboard_counts: Record<string, number> }>(staff, 'select public.dashboard_counts() as dashboard_counts')).rows[0]!.dashboard_counts
    const truth = Object.fromEntries((await db.query<{ status: string; n: number }>('select status, count(*)::int n from public.orders group by status')).rows.map((r) => [r.status, r.n]))
    expect(counts).toEqual(truth)
    expect(counts).toEqual({ new: 1, in_progress: 1, cancelled: 1, dispatched: 1 })
    expect(a).toBeTruthy()
    await fails(asAnon(db, () => db.query('select public.dashboard_counts()')))
  })
})
