// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest'
import { addUser, asUser, freshDb, type Db } from './harness'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>
let db: Db
let admin: string, staff: string
// ids of reference data (seeded by migrations) used to build orders
let R: Record<string, string>

const one = async <T = Row>(sql: string, p: unknown[] = []) => (await db.query<T>(sql, p)).rows[0]!
const idOf = async (table: string, col: string, v: string) => (await one<{ id: string }>(`select id from public.${table} where ${col}=$1`, [v])).id

beforeEach(async () => {
  db = await freshDb()
  admin = await addUser(db, { username: 'ada', email: 'ada@example.test', role: 'admin' })
  staff = await addUser(db, { username: 'sam', email: 'sam@example.test' })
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
const itemJson = (o: Row = {}) => ({
  product_id: R.product, variant_id: R.variant, color_id: R.white, gsm_id: R.gsm190, fabric_id: R.cotton, size_id: R.S,
  prints: [{ design_id: R.design, print_size_id: R.a4, print_location_id: R.loc }], design_source: 'custom',
  unit_price_minor: 200000, margin_type: 'amount', margin_value: 0, ...o,
})
const save = (user: string, order: unknown, items: unknown[]) => asUser(db, user, async () =>
  (await db.query<{ save_order: string }>('select public.save_order($1,$2::jsonb,$3::jsonb,$4) as save_order', [null, JSON.stringify(order), JSON.stringify(items), null])).rows[0]!.save_order)
const as = <T>(user: string, sql: string, p: unknown[] = []) => asUser(db, user, () => db.query<T>(sql, p))
const report = async (user: string, from: string, to: string) => (await as<{ r: Row }>(user, 'select public.dashboard_report($1::date,$2::date,3) as r', [from, to])).rows[0]!.r
const monthStart = () => new Date().toISOString().slice(0, 7) + '-01'
const today = () => new Date().toISOString().slice(0, 10)

describe('dashboard_report', () => {
  beforeEach(async () => {
    // what was paid for stock: blanks 10 @ 800.00, print transfers 10 @ 200.00
    await db.query("insert into public.stock_movements (movement_type, quantity, unit_cost_minor, kind, product_id, variant_id, color_id, gsm_id, fabric_id, size_id) values ('receipt', 10, 80000, 'blank', $1,$2,$3,$4,$5,$6)",
      [R.product, R.variant, R.white, R.gsm190, R.cotton, R.S])
    await db.query("insert into public.transfer_movements (design_id, print_size_id, movement_type, quantity, unit_cost_minor, moved_on) values ($1,$2,'receipt',10,20000,current_date)", [R.design, R.a4])
  })
  it('finance: a free delivery is our cost, a paid one only passes through, and the figures agree with the dashboard', async () => {
    const paid = await save(staff, orderJson(), [itemJson()])
    const free = await save(staff, orderJson({ courier_override_minor: 0, courier_reason: 'Free delivery' }), [itemJson({ size_id: R.M })])
    await expect(as(staff, 'select public.set_order_courier_paid($1,40000)', [free])).rejects.toThrow(/administrator/)
    await expect(as(admin, 'select public.set_order_courier_paid($1,40000)', [paid])).rejects.toThrow(/customer pays/)
    await expect(as(staff, 'select public.finance_report($1::date,$2::date)', [monthStart(), today()])).rejects.toThrow(/administrator/)
    await as(admin, 'select public.set_order_courier_paid($1,40000)', [free])
    const f = (await as<{ r: Row }>(admin, 'select public.finance_report($1::date,$2::date) as r', [monthStart(), today()])).rows[0]!.r
    const by = Object.fromEntries((f.orders as Row[]).map((o) => [o.id, o]))
    expect(by[free]).toMatchObject({ courier_charged_minor: 0, free_courier_minor: 40000, stock_cost_minor: 20000, uncosted_units: 1 })
    expect(by[paid]!.courier_charged_minor).toBeGreaterThan(0)
    expect(by[paid]).toMatchObject({ free_courier_minor: 0, stock_cost_minor: 100000 })
    expect(f.stock_bought_minor).toBe(10 * 80000 + 10 * 20000)
    const profit = (f.orders as Row[]).reduce((n, o) => n + o.billed_minor - o.courier_charged_minor - o.stock_cost_minor - o.free_courier_minor - o.return_courier_minor - o.refunded_minor, 0)
    expect((await report(admin, monthStart(), today())).period.profit_minor).toBe(profit)
    await as(admin, 'select public.set_order_courier_paid($1,0)', [free])
    expect((await report(admin, monthStart(), today())).period.return_courier_minor).toBe(0)
  })

  it('takes the courier charge paid on a return off the profit, even after the order is cancelled; only an admin records it', async () => {
    const id = await save(staff, orderJson({ payment_type: 'cod' }), [itemJson()])
    await db.query("update public.order_items set status='done' where order_id=$1", [id])
    await db.query("update public.orders set status='ready' where id=$1", [id])
    await db.query("update public.orders set status='dispatched', tracking_number='T1' where id=$1", [id])
    const item = (await one<{ id: string }>('select id from public.order_items where order_id=$1', [id])).id
    const ret = (await as<{ r: string }>(staff, "select public.open_return($1,'customer_return','No answer',$2,gen_random_uuid()) as r", [id, [item]])).rows[0]!.r
    await expect(as(staff, 'select public.set_return_courier_cost($1,45000)', [ret])).rejects.toThrow(/administrator/)
    await as(admin, 'select public.set_return_courier_cost($1,45000)', [ret])
    await db.query("update public.orders set status='cancelled', cancel_reason='Rejected' where id=$1", [id])
    const r = await report(admin, monthStart(), today())
    expect(r.period).toMatchObject({ orders: 0, sales_minor: 0, profit_minor: -45000, return_courier_minor: 45000 })
    expect(r.months.at(-1).profit_minor).toBe(-45000)
    expect((await report(staff, monthStart(), today())).period.return_courier_minor).toBeNull()
  })

  it('counts sales (without the courier), items, profit from average receipt cost, and what sells most', async () => {
    const id = await save(staff, orderJson(), [itemJson(), itemJson({ color_id: R.white, size_id: R.M })])
    const o = (await db.query<Row>('select * from public.orders where id=$1', [id])).rows[0]!
    const sales = Number(o.order_total_minor) - Number(o.courier_charge_minor)
    const r = await report(admin, monthStart(), today())
    expect(r.period.orders).toBe(1)
    expect(r.period.items).toBe(2)
    expect(r.period.sales_minor).toBe(sales)
    // size S line holds a blank (80000) and a print (20000); the M line has no cost recorded for its blank, only the print
    expect(r.period.profit_minor).toBe(sales - 80000 - 20000 - 20000)
    expect(r.period.uncosted_units).toBe(1)
    expect(r.designs).toEqual([{ name: 'Test Artwork', units: 2 }])
    expect(r.colors).toEqual([{ name: 'White', units: 2 }])
    expect(r.sizes.map((s: Row) => s.name).sort()).toEqual(['M', 'S'])
    expect(r.places).toEqual([{ name: 'left chest', units: 2 }])
    expect(r.months).toHaveLength(3)
    expect(r.months.at(-1).items).toBe(2)
    expect(r.months[0].orders).toBe(0)
    expect(r.days).toHaveLength(Number(today().slice(8)))
    expect((await report(admin, '2026-01-01', '2026-12-01')).days).toEqual([])
    expect(r.days.at(-1)).toMatchObject({ day: today(), orders: 1, items: 2, sales_minor: sales, profit_minor: r.period.profit_minor })
  })

  it('leaves out cancelled orders and takes recorded refunds off the sales', async () => {
    const a = await save(staff, orderJson(), [itemJson()])
    const b = await save(staff, orderJson(), [itemJson()])
    await as(staff, "update public.orders set status='cancelled', cancel_reason='test' where id=$1", [b])
    await db.query("insert into public.order_refunds (display_id, client_key, order_id, amount_minor, reference, refunded_on, currency_code) values ('RFD-T1', gen_random_uuid(), $1, 50000, 'ref', current_date, 'LKR')", [a])
    const o = (await db.query<Row>('select * from public.orders where id=$1', [a])).rows[0]!
    const r = await report(admin, monthStart(), today())
    expect(r.period.orders).toBe(1)
    expect(r.period.sales_minor).toBe(Number(o.order_total_minor) - Number(o.courier_charge_minor) - 50000)
  })

  it('staff get the sales figures but no profit or cost information', async () => {
    await save(staff, orderJson(), [itemJson()])
    const r = await report(staff, monthStart(), today())
    expect(r.period.items).toBe(1)
    expect(r.period.profit_minor).toBeNull()
    expect(r.period.uncosted_units).toBeNull()
    expect(r.months.at(-1).profit_minor).toBeNull()
    expect(r.days.at(-1).profit_minor).toBeNull()
  })

  it('compares with the same number of days before, and rejects a bad range', async () => {
    await save(staff, orderJson(), [itemJson()])
    const r = await report(admin, today(), today())
    expect(r.previous.orders).toBe(0)
    await expect(report(admin, today(), '2000-01-01')).rejects.toThrow(/valid date range/)
  })
})
