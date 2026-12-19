// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest'
import { addUser, asAnon, asUser, freshDb, rejected, type Db } from './harness'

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
const keys = (p: { design: string }) => ({ transfer: `transfer:${p.design}:${R.a4}`, zip: `packing::::::::${R.zip}`, bag: `packing::::::::${R.bag}` })
const receive = (table: string, cols: string, vals: unknown[]) => as(staff, `insert into public.${table} (${cols}, movement_type) values (${vals.map((_, i) => `$${i + 1}`).join(',')}, 'receipt')`, vals)

describe('recipes', () => {
  it('admin drafts, validates and publishes a versioned recipe; staff can read but not change', async () => {
    const p = await product()
    const r1 = await publish(p.product)
    expect((await one('select status, version from public.recipes where id=$1', [r1]))).toMatchObject({ status: 'active', version: 1 })
    expect((await as(staff, 'select * from public.recipe_lines where recipe_id=$1', [r1])).rows).toHaveLength(4)
    const r2 = await publish(p.product, lines({ transfer: false }))
    expect((await one('select status, version from public.recipes where id=$1', [r1])).status).toBe('retired')
    expect((await one('select status, version from public.recipes where id=$1', [r2]))).toMatchObject({ status: 'active', version: 2 })
    expect((await one("select count(*)::int n from public.recipes where status='active'")).n).toBe(1)
    expect(await rejected(as(staff, 'insert into public.recipes (sellable_product_id) values ($1)', [p.product]))).toBe(true)
    await fails(as(staff, 'select public.activate_recipe($1)', [r2]), /administrator/)
    await fails(as(staff, 'select public.save_recipe_lines($1,$2::jsonb)', [r2, '[]']), /administrator/)
    expect(await rejected(as(admin, 'insert into public.recipe_lines (recipe_id,input_kind,gsm_id,fabric_id,quantity) values ($1,\'blank\',$2,$3,1)', [r2, R.gsm190, R.cotton]))).toBe(true)
    expect(await rejected(asAnon(db, () => db.query('select * from public.recipes')))).toBe(true)
  })
  it('a published recipe cannot be edited; one blank line is required; packing basis must match its set-up', async () => {
    const p = await product()
    const r1 = await publish(p.product)
    await fails(as(admin, 'select public.save_recipe_lines($1,$2::jsonb)', [r1, JSON.stringify(lines())]), /Only a draft/)
    await fails(as(admin, "update public.recipes set note='x' where id=$1", [r1]), /Only a draft/)
    const draft = (await as<{ id: string }>(admin, 'insert into public.recipes (sellable_product_id) values ($1) returning id', [p.product])).rows[0]!.id
    await fails(as(admin, 'select public.activate_recipe($1)', [draft]), /blank garment/)
    await fails(as(admin, 'select public.save_recipe_lines($1,$2::jsonb)', [draft, JSON.stringify([...lines(), { input_kind: 'blank', gsm_id: R.gsm220, fabric_id: R.cotton, quantity: 1 }])]), /one blank garment line/)
    await fails(as(admin, 'select public.save_recipe_lines($1,$2::jsonb)', [draft, JSON.stringify(lines({ packing: [{ input_kind: 'packing', packing_item_id: R.bag, quantity: 1, basis: 'per_item' }] }))]), /once per order/)
    await fails(as(admin, 'select public.save_recipe_lines($1,$2::jsonb)', [draft, JSON.stringify(lines({ packing: [{ input_kind: 'packing', packing_item_id: R.zip, quantity: 1, basis: 'per_order' }] }))]), /per item/)
    await fails(as(admin, 'select public.save_recipe_lines($1,$2::jsonb)', [draft, JSON.stringify(lines({ packing: [{ input_kind: 'packing', packing_item_id: R.zip, quantity: 0, basis: 'per_item' }] }))]), /quantity/)
  })
  it('a transfer line needs the design to have a print technique, and a size of that technique', async () => {
    const d = (await as<{ id: string }>(admin, "insert into public.designs (name) values ('No technique') returning id")).rows[0]!.id
    const p = (await as<{ id: string }>(admin, "insert into public.sellable_products (design_id, variant_id, audience, name) values ($1,$2,'men','x') returning id", [d, R.variant])).rows[0]!.id
    const draft = (await as<{ id: string }>(admin, 'insert into public.recipes (sellable_product_id) values ($1) returning id', [p])).rows[0]!.id
    await fails(as(admin, 'select public.save_recipe_lines($1,$2::jsonb)', [draft, JSON.stringify(lines())]), /print technique/)
    const puff = await id('print_types', 'name', 'puff print')
    await as(admin, 'update public.designs set print_type_id=$1 where id=$2', [puff, d])
    await fails(as(admin, 'select public.save_recipe_lines($1,$2::jsonb)', [draft, JSON.stringify(lines())]), /different print technique/)
  })
})

describe('transfer stock (ready-to-press, by design)', () => {
  it('staff receive; only admin adjusts with a reason; a size of another technique is refused; no edits', async () => {
    const p = await product()
    await receive('transfer_movements', 'design_id, print_size_id, quantity', [p.design, R.a4, 10])
    expect((await avail(keys(p).transfer))).toMatchObject({ on_hand: 10, reserved: 0, available: 10 })
    expect(await rejected(as(staff, "insert into public.transfer_movements (design_id,print_size_id,quantity,movement_type,reason) values ($1,$2,-1,'adjustment','x')", [p.design, R.a4]))).toBe(true)
    await fails(as(admin, "insert into public.transfer_movements (design_id,print_size_id,quantity,movement_type) values ($1,$2,-1,'adjustment')", [p.design, R.a4]), /transfer_adjust_rule/)
    await as(admin, "insert into public.transfer_movements (design_id,print_size_id,quantity,movement_type,reason) values ($1,$2,-2,'adjustment','damaged')", [p.design, R.a4])
    expect((await avail(keys(p).transfer))!.on_hand).toBe(8)
    const puffSize = (await one<{ id: string }>("select s.id from public.print_sizes s join public.print_types t on t.id=s.print_type_id where t.name='puff print' limit 1")).id
    await fails(receive('transfer_movements', 'design_id, print_size_id, quantity', [p.design, puffSize, 1]), /different print technique/)
    expect(await rejected(as(admin, "update public.transfer_movements set quantity=99 where true"))).toBe(true)
    expect(await rejected(as(admin, 'delete from public.transfer_movements'))).toBe(true)
  })
})

describe('product-based order lines', () => {
  it('fill the garment, print and packing from the recipe, price them with the existing tables and keep a snapshot', async () => {
    const p = await product(); const r = await publish(p.product)
    const oid = await save(staff, [{ sellable_variant_id: p.vS, print_location_id: R.loc }])
    const it = await one('select * from public.order_items where order_id=$1', [oid])
    expect(it).toMatchObject({ sellable_variant_id: p.vS, recipe_id: r, sku_snapshot: 'SKU-000001', product_name_snapshot: 'Sunset oversize', design_id: 'DES-0001', color_id: R.white, size_id: R.S, gsm_id: R.gsm190, print_type_id: R.dtf, print_size_id: R.a4 })
    expect(it.packing).toEqual([expect.objectContaining({ packing_item_id: R.zip, quantity: 1 })])
    expect([it.tshirt_price_minor, it.print_price_minor, it.packaging_price_minor, it.price_minor].map(Number)).toEqual([150000, 50000, 2000, 202000])
    // later recipe/product edits never change what the line was saved with
    await publish(p.product, lines({ packing: [] }))
    await as(admin, "update public.sellable_products set name='Renamed' where id=$1", [p.product])
    expect((await one('select recipe_id, product_name_snapshot from public.order_items where id=$1', [it.id]))).toMatchObject({ recipe_id: r, product_name_snapshot: 'Sunset oversize' })
  })
  it('need a published recipe and an active product; their content cannot be edited, only cancelled', async () => {
    const p = await product()
    await fails(save(staff, [{ sellable_variant_id: p.vS, print_location_id: R.loc }]), /No recipe is published/)
    await publish(p.product)
    const oid = await save(staff, [{ sellable_variant_id: p.vS, print_location_id: R.loc }])
    const itemId = (await one('select id from public.order_items where order_id=$1', [oid])).id
    await fails(db.query("update public.order_items set color_id=$1 where id=$2", [R.black, itemId]), /come from its recipe/)
    await fails(db.query("update public.order_items set sellable_variant_id=$1 where id=$2", [p.vM, itemId]), /cannot change/)
    await as(admin, 'update public.sellable_variants set archived_at=now() where id=$1', [p.vM])
    await fails(save(staff, [{ sellable_variant_id: p.vM, print_location_id: R.loc }]), /deactivated/)
  })
  it('legacy attribute-based lines still work and are still counted by the old stock view', async () => {
    const oid = await save(staff, [{ product_id: R.product, variant_id: R.variant, color_id: R.white, gsm_id: R.gsm190, fabric_id: R.cotton, size_id: R.S, print_type_id: R.dtf, print_size_id: R.a4, print_location_id: R.loc, design_source: 'custom' }])
    expect(Number((await one('select price_minor from public.order_items where order_id=$1', [oid])).price_minor)).toBe(200000)
    expect(Number((await one('select used from public.stock_levels where stock_key=$1', [blankKey(R.white!, R.S!)])).used)).toBe(1)
  })
})

describe('reservations and availability', () => {
  it('reserve the recipe inputs when an order is saved; a shortage never blocks the order', async () => {
    const p = await product(); await publish(p.product); const k = keys(p)
    await receive('stock_movements', "kind, product_id, variant_id, color_id, gsm_id, fabric_id, size_id, quantity", ['blank', R.product, R.variant, R.white, R.gsm190, R.cotton, R.S, 5])
    await receive('transfer_movements', 'design_id, print_size_id, quantity', [p.design, R.a4, 1])
    await save(staff, [{ sellable_variant_id: p.vS, print_location_id: R.loc }, { sellable_variant_id: p.vS, print_location_id: R.loc }])        // two shirts, one transfer in stock
    expect(await avail(blankKey(R.white!, R.S!))).toMatchObject({ on_hand: 5, reserved: 2, available: 3 })
    expect(await avail(k.transfer)).toMatchObject({ on_hand: 1, reserved: 2, available: -1 })      // short by one: warned about, not blocked
    expect(await avail(k.zip)).toMatchObject({ reserved: 2 })
    expect(await avail(k.bag)).toMatchObject({ reserved: 1 })                                          // per order: once, not once per shirt
    expect((await one("select count(*)::int n from public.orders")).n).toBe(1)
  })
  it('editing the order re-syncs: cancelling a line gives its stock back, adding one reserves more, once each', async () => {
    const p = await product(); await publish(p.product); const k = keys(p)
    const oid = await save(staff, [{ sellable_variant_id: p.vS, print_location_id: R.loc }, { sellable_variant_id: p.vM, print_location_id: R.loc }])
    const [a, b] = (await db.query<{ id: string }>('select id from public.order_items where order_id=$1 order by line_no', [oid])).rows
    expect((await avail(k.zip))!.reserved).toBe(2)
    await save(staff, [{ id: a!.id, cancel: true }, { id: b!.id }], oid)
    expect((await avail(k.zip))!.reserved).toBe(1)
    expect(await avail(blankKey(R.white!, R.S!))).toMatchObject({ reserved: 0 })
    await save(staff, [{ sellable_variant_id: p.vS, print_location_id: R.loc }], oid)
    expect((await avail(k.zip))!.reserved).toBe(2)
    const rows = (await db.query<Row>("select status, count(*)::int n from public.stock_reservations where stock_key=$1 group by status order by status", [k.zip])).rows
    expect(rows).toEqual([{ status: 'released', n: 1 }, { status: 'reserved', n: 2 }])
    await save(staff, [{ id: b!.id }], oid)                                                           // saving again changes nothing
    expect((await one("select count(*)::int n from public.stock_reservations where status='reserved'")).n).toBe(7)     // two lines x (blank, transfer, packing) + the bag once for the order
  })
  it('cancelling the order releases everything; dispatching consumes everything once and lowers on hand', async () => {
    const p = await product(); await publish(p.product); const k = keys(p)
    await receive('stock_movements', "kind, product_id, variant_id, color_id, gsm_id, fabric_id, size_id, quantity", ['blank', R.product, R.variant, R.white, R.gsm190, R.cotton, R.S, 5])
    const cancelled = await save(staff, [{ sellable_variant_id: p.vS, print_location_id: R.loc }])
    await as(staff, "update public.orders set status='cancelled', cancel_reason='test' where id=$1", [cancelled])
    expect(await avail(blankKey(R.white!, R.S!))).toMatchObject({ on_hand: 5, reserved: 0, available: 5 })
    const sent = await save(staff, [{ sellable_variant_id: p.vS, print_location_id: R.loc }, { sellable_variant_id: p.vS, print_location_id: R.loc }])
    expect(await avail(blankKey(R.white!, R.S!))).toMatchObject({ on_hand: 5, reserved: 2, available: 3 })
    await as(staff, "update public.order_items set status='done' where order_id=$1", [sent])
    for (const s of ['in_progress', 'ready']) await as(staff, `update public.orders set status='${s}' where id=$1`, [sent])
    await as(staff, "select public.verify_payment($1, 'SLIP-1')", [sent])
    await as(staff, "update public.orders set status='dispatched', tracking_number='CN-1' where id=$1", [sent])
    expect(await avail(blankKey(R.white!, R.S!))).toMatchObject({ on_hand: 3, reserved: 0, available: 3 })
    expect(await avail(k.bag)).toMatchObject({ reserved: 0 })
    await as(staff, "update public.orders set status='completed' where id=$1", [sent])           // nothing is consumed twice
    expect(await avail(blankKey(R.white!, R.S!))).toMatchObject({ on_hand: 3 })
    expect((await one("select count(*)::int n from public.stock_reservations where status='consumed' and kind='blank'")).n).toBe(2)
  })
  it('a finished reservation can never change again, and clients cannot write reservations at all', async () => {
    const p = await product(); await publish(p.product)
    const oid = await save(staff, [{ sellable_variant_id: p.vS, print_location_id: R.loc }])
    await as(staff, "update public.orders set status='cancelled', cancel_reason='x' where id=$1", [oid])
    const res = await one('select id from public.stock_reservations limit 1')
    await fails(db.query("update public.stock_reservations set status='reserved', resolved_at=null where id=$1", [res.id]), /already released/)
    expect(await rejected(as(admin, "update public.stock_reservations set quantity=9 where true"))).toBe(true)
    expect(await rejected(as(admin, "insert into public.stock_reservations (order_id,kind,stock_key,scope,quantity) values ($1,'blank','k','s',1)", [oid]))).toBe(true)
    expect(await rejected(as(staff, 'delete from public.stock_reservations'))).toBe(true)
    expect(await rejected(asAnon(db, () => db.query('select * from public.stock_availability')))).toBe(true)
  })
})
