// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest'
import { addUser, asAnon, asUser, freshDb, type Db } from './harness'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>
let db: Db
let admin: string, staff: string
let R: Record<string, string>
const one = async <T = Row>(sql: string, p: unknown[] = []) => (await db.query<T>(sql, p)).rows[0]!
const id = async (t: string, col: string, v: string) => (await one<{ id: string }>(`select id from public.${t} where ${col}=$1 limit 1`, [v])).id
const as = <T>(u: string, sql: string, p: unknown[] = []) => asUser(db, u, () => db.query<T>(sql, p))
const fails = async (p: Promise<unknown>, re: RegExp) => { await expect(p).rejects.toThrow(re) }

beforeEach(async () => {
  db = await freshDb()
  admin = await addUser(db, { username: 'ada', email: 'ada@example.test', role: 'admin' })
  staff = await addUser(db, { username: 'sam', email: 'sam@example.test' })
  const variant = await one<{ id: string; product_id: string }>("select id, product_id from public.product_variants where name='oversize'")
  const dtf = await id('print_types', 'name', 'DTF')
  R = {
    product: variant.product_id, variant: variant.id, white: await id('colors', 'name', 'White'), black: await id('colors', 'name', 'Black'),
    gsm190: await id('gsm_options', 'label', '190'), gsm220: await id('gsm_options', 'label', '220'), cotton: await id('fabrics', 'name', 'cotton'),
    S: await id('sizes', 'label', 'S'), M: await id('sizes', 'label', 'M'), dtf,
    a4: (await one<{ id: string }>('select id from public.print_sizes where print_type_id=$1 and name=$2', [dtf, 'A4'])).id,
    loc: (await one<{ id: string }>("select id from public.print_locations where print_size_id=(select id from public.print_sizes where print_type_id=$1 and name='A4') and name='left chest'", [dtf])).id,
    fadar: await id('courier_partners', 'name', 'FADAR'), domestic: await id('courier_lanes', 'name', 'domestic'), colombo: await id('courier_categories', 'name', 'Colombo 1-15'),
    zip: await id('packing_items', 'name', 'ziplock bag'), tag: await id('packing_items', 'name', 'cloth tag'), bag: await id('packing_items', 'name', 'courier bag'),
  }
  for (const [size, minor] of [[R.S, 150000], [R.M, 160000]] as const)
    await db.query('insert into public.tshirt_prices (product_id,variant_id,color_id,gsm_id,fabric_id,size_id,price_minor) values ($1,$2,$3,$4,$5,$6,$7)', [R.product, R.variant, R.white, R.gsm190, R.cotton, size, minor])
  await db.query('insert into public.print_prices (print_type_id,print_size_id,price_minor) values ($1,$2,50000)', [R.dtf, R.a4])
  await db.query('update public.packing_items set unit_price_minor=2000 where id=$1', [R.zip])
})

/** design + product + (white,S) and (white,M) variants, with a recipe (not yet published) */
async function product() {
  const d = (await as<{ id: string }>(admin, "insert into public.designs (name, print_type_id) values ('Sunset', $1) returning id", [R.dtf])).rows[0]!.id
  const p = (await as<{ id: string }>(admin, "insert into public.sellable_products (design_id, variant_id, audience, name) values ($1,$2,'unisex','Sunset oversize') returning id", [d, R.variant])).rows[0]!.id
  const v = async (color: string, size: string) => (await as<{ id: string }>(admin, 'insert into public.sellable_variants (sellable_product_id, variant_id, color_id, size_id) values ($1,$2,$3,$4) returning id', [p, R.variant, color, size])).rows[0]!.id
  return { design: d, product: p, vS: await v(R.white!, R.S!), vM: await v(R.white!, R.M!) }
}
const lines = (o: { blank?: boolean; transfer?: boolean; packing?: Row[] } = {}) => [
  ...(o.blank === false ? [] : [{ input_kind: 'blank', gsm_id: R.gsm190, fabric_id: R.cotton, quantity: 1 }]),
  ...(o.transfer === false ? [] : [{ input_kind: 'transfer', print_size_id: R.a4, quantity: 1 }]),
  ...(o.packing ?? [{ input_kind: 'packing', packing_item_id: R.zip, quantity: 1, basis: 'per_item' }, { input_kind: 'packing', packing_item_id: R.bag, quantity: 1, basis: 'per_order' }]),
]
async function publish(productId: string, l: unknown[] = lines()) {
  const rid = (await as<{ id: string }>(admin, 'insert into public.recipes (sellable_product_id) values ($1) returning id', [productId])).rows[0]!.id
  await as(admin, 'select public.save_recipe_lines($1,$2::jsonb)', [rid, JSON.stringify(l)])
  await as(admin, 'select public.activate_recipe($1)', [rid])
  return rid
}
const orderJson = () => ({ customer_name: 'Test Customer', address: '1 Placeholder Rd', contact_number: '+94 71 234 5678', payment_type: 'paid', courier_partner_id: R.fadar, courier_lane_id: R.domestic, courier_category_id: R.colombo, weight_kg: 1 })
const save = (user: string, items: unknown[], orderId: string | null = null, order: Row = orderJson()) =>
  asUser(db, user, async () => (await db.query<{ save_order: string }>('select public.save_order($1,$2::jsonb,$3::jsonb)', [orderId, JSON.stringify(order), JSON.stringify(items)])).rows[0]!.save_order)
const avail = async (key: string) => (await db.query<Row>('select on_hand, reserved, available from public.stock_availability where stock_key=$1', [key])).rows[0]
const blankKey = (color: string, size: string, gsm = R.gsm190) => `blank:${R.variant}:${color}:${gsm}:${R.cotton}:${size}:::`
const receive = (table: string, cols: string, vals: unknown[]) => as(staff, `insert into public.${table} (${cols}, movement_type) values (${vals.map((_, i) => `$${i + 1}`).join(',')}, 'receipt')`, vals)


const keysFor = (p: { design: string }) => ({ blank: blankKey(R.white!, R.S!), transfer: `transfer:${p.design}:${R.a4}`, zip: `packing::::::::${R.zip}`, bag: `packing::::::::${R.bag}` })
const stock = async (p: { design: string }, blanks = 10, transfers = 10) => {
  await receive('stock_movements', 'kind, product_id, variant_id, color_id, gsm_id, fabric_id, size_id, quantity', ['blank', R.product, R.variant, R.white, R.gsm190, R.cotton, R.S, blanks])
  await receive('transfer_movements', 'design_id, print_size_id, quantity', [p.design, R.a4, transfers])
}
const jobs = async (oid: string) => (await db.query<Row>('select j.* from public.production_jobs j join public.order_items i on i.id=j.order_item_id where j.order_id=$1 order by i.line_no, j.attempt_no', [oid])).rows
const toProgress = (oid: string) => as(staff, "update public.orders set status='in_progress' where id=$1", [oid])
const call = (u: string, sql: string, p: unknown[] = []) => as(u, sql, p)
const start = (job: string, op: string | null = null, by = staff) => call(by, 'select public.start_production($1,$2)', [job, op])
const press = (job: string) => call(staff, 'select public.finish_press($1)', [job])
const qc = (job: string, r: string, note: string | null = null) => call(staff, 'select public.qc_result($1,$2,$3)', [job, r, note])
const on = () => as(admin, 'select public.set_production_tracking(true)')
async function twoShirts(prodOn = true) {
  const p = await product(); await publish(p.product); await stock(p)
  if (prodOn) await on()
  const oid = await save(staff, [{ sellable_variant_id: p.vS, print_location_id: R.loc }, { sellable_variant_id: p.vS, print_location_id: R.loc }])
  return { p, oid, k: keysFor(p) }
}

describe('switching production tracking on', () => {
  it('is off by default, only an admin can change it, and while off nothing is queued and orders behave as before', async () => {
    expect((await one('select production_tracking t from public.app_settings')).t).toBe(false)
    await fails(call(staff, 'select public.set_production_tracking(true)'), /Only an administrator/)
    const { oid } = await twoShirts(false)
    await toProgress(oid)
    expect(await jobs(oid)).toHaveLength(0)
    await as(staff, "update public.order_items set status='done' where order_id=$1", [oid])          // by hand, as before
  })
  it('when on, moving an order to In progress queues one job per open item, once, and an added item gets one too', async () => {
    const { p, oid } = await twoShirts()
    expect(await jobs(oid)).toHaveLength(0)                       // nothing until the order is In progress
    await toProgress(oid)
    expect((await jobs(oid)).map((j) => [j.status, j.attempt_no])).toEqual([['queued', 1], ['queued', 1]])
    await as(staff, "update public.orders set status='ready' where id=$1", [oid]).catch(() => null)
    await save(staff, [{ sellable_variant_id: p.vS, print_location_id: R.loc }], oid)
    expect(await jobs(oid)).toHaveLength(3)
    expect((await db.query("select 1 from public.production_events where event='queued'")).rows).toHaveLength(3)
  })
})

describe('pressing consumes materials; QC decides', () => {
  it('starting a piece consumes ITS materials from stock and records the operator; the other piece is untouched', async () => {
    const { oid, k } = await twoShirts(); await toProgress(oid)
    expect(await avail(k.blank)).toMatchObject({ on_hand: 10, reserved: 2, available: 8 })
    const [a] = await jobs(oid)
    await start(a!.id, admin)
    expect(await avail(k.blank)).toMatchObject({ on_hand: 9, reserved: 1, available: 8 })
    expect(await avail(k.transfer)).toMatchObject({ on_hand: 9, reserved: 1 })
    expect(await avail(k.bag)).toMatchObject({ reserved: 1 })                          // per-order input still waits for dispatch
    expect(await one('select status, operator_id from public.production_jobs where id=$1', [a!.id])).toMatchObject({ status: 'pressing', operator_id: admin })
    await fails(start(a!.id), /cannot be started/)                                     // not twice
    expect(await avail(k.blank)).toMatchObject({ on_hand: 9 })
  })
  it('an operator must be a real, active user; production only runs while the order is In progress', async () => {
    const { oid } = await twoShirts(); await toProgress(oid)
    const [a] = await jobs(oid)
    await fails(start(a!.id, crypto.randomUUID()), /Choose who is pressing/)
    await as(staff, "update public.orders set status='cancelled', cancel_reason='x' where id=$1", [oid])
    await fails(start(a!.id), /Production only runs while an order is In progress/)
  })
  it('QC pass marks the item Done by itself; both items passed lets the order go Ready', async () => {
    const { oid } = await twoShirts(); await toProgress(oid)
    await fails(call(staff, "update public.orders set status='ready' where id=$1", [oid]), /still To Do/)
    for (const j of await jobs(oid)) { await start(j.id); await press(j.id); await qc(j.id, 'pass') }
    expect((await db.query<Row>('select status from public.order_items where order_id=$1', [oid])).rows.map((r) => r.status)).toEqual(['done', 'done'])
    await call(staff, "update public.orders set status='ready' where id=$1", [oid])
    const ev = (await db.query<Row>("select event from public.production_events where job_id=$1 order by id", [(await jobs(oid))[0]!.id])).rows.map((r) => r.event)
    expect(ev).toEqual(['queued', 'started', 'pressed', 'qc_passed'])
  })
  it('steps cannot be skipped', async () => {
    const { oid } = await twoShirts(); await toProgress(oid)
    const [a] = await jobs(oid)
    await fails(press(a!.id), /not being pressed/)
    await fails(qc(a!.id, 'pass'), /not waiting for QC/)
    await start(a!.id); await fails(qc(a!.id, 'pass'), /not waiting for QC/)
    await press(a!.id)
    await fails(qc(a!.id, 'maybe'), /Choose pass, rework or scrap/)
  })
  it('rework needs a note and presses again WITHOUT using more materials', async () => {
    const { oid, k } = await twoShirts(); await toProgress(oid)
    const [a] = await jobs(oid)
    await start(a!.id); await press(a!.id)
    await fails(qc(a!.id, 'rework'), /Say what is wrong/)
    await qc(a!.id, 'rework', 'edge peeling')
    expect(await one('select status, rework_count from public.production_jobs where id=$1', [a!.id])).toMatchObject({ status: 'rework', rework_count: 1 })
    const before = await avail(k.blank)
    await start(a!.id, admin)
    expect(await avail(k.blank)).toEqual(before)                       // no second garment used
    expect((await one('select operator_id from public.production_jobs where id=$1', [a!.id])).operator_id).toBe(admin)
    await press(a!.id); await qc(a!.id, 'pass')
    expect((await one('select status from public.order_items where id=$1', [a!.order_item_id])).status).toBe('done')
  })
  it('scrap wastes the materials, queues a fresh attempt and reserves materials again; the replacement then consumes them', async () => {
    const { oid, k } = await twoShirts(); await toProgress(oid)
    const [a] = await jobs(oid)
    await start(a!.id); await press(a!.id)
    await fails(qc(a!.id, 'scrap'), /Say what is wrong/)
    await qc(a!.id, 'scrap', 'burn mark')
    expect(await avail(k.blank)).toMatchObject({ on_hand: 9, reserved: 2, available: 7 })   // 1 wasted, replacement reserved
    expect((await one('select status from public.order_items where id=$1', [a!.order_item_id])).status).toBe('todo')
    const all = (await jobs(oid)).filter((j) => j.order_item_id === a!.order_item_id)
    expect(all.map((j) => [j.attempt_no, j.status])).toEqual([[1, 'scrapped'], [2, 'queued']])
    await start(all[1]!.id); await press(all[1]!.id); await qc(all[1]!.id, 'pass')
    expect(await avail(k.blank)).toMatchObject({ on_hand: 8, reserved: 1 })
    expect((await one('select status from public.order_items where id=$1', [a!.order_item_id])).status).toBe('done')
  })
  it('editing the order after a piece was pressed does not reserve its materials a second time', async () => {
    const { p, oid, k } = await twoShirts(); await toProgress(oid)
    const [a] = await jobs(oid); await start(a!.id)
    await save(staff, [], oid).catch(() => null)
    await save(staff, [{ sellable_variant_id: p.vS, print_location_id: R.loc }], oid)
    expect(await avail(k.blank)).toMatchObject({ on_hand: 9, reserved: 2 })         // 1 still reserved for item 2 + 1 for the new item; item 1 not re-reserved
  })
  it('dispatch consumes what is left (per-order inputs) and nothing twice', async () => {
    const { oid, k } = await twoShirts(); await toProgress(oid)
    for (const j of await jobs(oid)) { await start(j.id); await press(j.id); await qc(j.id, 'pass') }
    await call(staff, "update public.orders set status='ready' where id=$1", [oid])
    await call(staff, "select public.verify_payment($1,'SLIP')", [oid])
    await call(staff, "update public.orders set status='dispatched', tracking_number='CN-1' where id=$1", [oid])
    expect(await avail(k.blank)).toMatchObject({ on_hand: 8, reserved: 0 })
    expect(await avail(k.bag)).toMatchObject({ reserved: 0 })
    expect((await one("select count(*)::int n from public.stock_reservations where status='consumed' and kind='blank'")).n).toBe(2)
  })
})

describe('production is the single source of truth', () => {
  it('an item with a live job cannot be ticked Done or reopened by hand; cancelling still works and cancels its job', async () => {
    const { oid } = await twoShirts(); await toProgress(oid)
    await fails(call(staff, "update public.order_items set status='done' where order_id=$1", [oid]), /tracked in Production/)
    const [a, b] = await jobs(oid)
    await call(staff, "update public.order_items set status='cancelled' where id=$1", [a!.order_item_id])
    expect((await one('select status from public.production_jobs where id=$1', [a!.id])).status).toBe('cancelled')
    expect((await one('select status from public.production_jobs where id=$1', [b!.id])).status).toBe('queued')
  })
  it('a piece that passed can be sent back for rework (with a note) before the order is Ready', async () => {
    const { oid } = await twoShirts(); await toProgress(oid)
    const [a] = await jobs(oid)
    await start(a!.id); await press(a!.id); await qc(a!.id, 'pass')
    await fails(call(staff, "select public.send_back_for_rework($1,' ')", [a!.id]), /Say what is wrong/)
    await call(staff, "select public.send_back_for_rework($1,'loose thread')", [a!.id])
    expect((await one('select status from public.order_items where id=$1', [a!.order_item_id])).status).toBe('todo')
    expect((await one('select status from public.production_jobs where id=$1', [a!.id])).status).toBe('rework')
  })
  it('history is append-only; clients cannot write jobs; anonymous and inactive users are refused', async () => {
    const { oid } = await twoShirts(); await toProgress(oid)
    const [a] = await jobs(oid)
    await fails(db.query("update public.production_events set note='x'"), /cannot be changed or removed/)
    await fails(db.query('delete from public.production_events'), /cannot be changed or removed/)
    await fails(call(staff, "update public.production_jobs set status='passed' where id=$1", [a!.id]), /permission denied/)
    await fails(asAnon(db, () => db.query('select * from public.production_jobs')), /permission denied/)
    const idle = await addUser(db, { username: 'ian', email: 'ian@example.test', active: false })
    await fails(start(a!.id, null, idle), /do not have access/)
    expect((await call(staff, 'select * from public.production_events')).rows.length).toBeGreaterThan(0)
  })
})
