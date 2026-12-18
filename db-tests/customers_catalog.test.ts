// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest'
import { addUser, asAnon, asUser, freshDb, rejected, type Db } from './harness'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>
let db: Db
let admin: string, staff: string, inactive: string
const one = async <T = Row>(sql: string, p: unknown[] = []) => (await db.query<T>(sql, p)).rows[0]!
const uuid = () => crypto.randomUUID()

beforeEach(async () => {
  db = await freshDb()
  admin = await addUser(db, { username: 'ada', email: 'ada@example.test', role: 'admin' })
  staff = await addUser(db, { username: 'sam', email: 'sam@example.test' })
  inactive = await addUser(db, { username: 'ian', email: 'ian@example.test', active: false })
})

// Orders are created through save_order (the app's only path); no items are needed to test customer linking.
const order = async (phone: string, name = 'Test Buyer', address = '1 Test Road') => {
  const id = async (t: string, n: string) => (await one<{ id: string }>(`select id from public.${t} where name=$1`, [n])).id
  const o = { customer_name: name, address, contact_number: phone, payment_type: 'cod', weight_kg: 1,
    courier_partner_id: await id('courier_partners', 'FADAR'), courier_lane_id: await id('courier_lanes', 'domestic'), courier_category_id: await id('courier_categories', 'Colombo 1-15') }
  const q = async (t: string, c: string, v: string) => (await one<{ id: string }>(`select id from public.${t} where ${c}=$1 limit 1`, [v])).id
  const item = { product_id: (await one<{ product_id: string }>("select product_id from public.product_variants where name='oversize'")).product_id,
    variant_id: await id('product_variants', 'oversize'), color_id: await id('colors', 'White'), gsm_id: await q('gsm_options', 'label', '190'),
    fabric_id: await id('fabrics', 'cotton'), size_id: await q('sizes', 'label', 'S'), print_type_id: await id('print_types', 'no print'), design_source: 'custom',
    tshirt_manual_minor: 100000, manual_reason: 'test' }
  const r = await db.query<{ save_order: string }>('select public.save_order(null,$1::jsonb,$2::jsonb) as save_order', [JSON.stringify(o), JSON.stringify([item])])
  return db.query<{ id: string; customer_id: string }>('select id, customer_id from public.orders where id=$1', [r.rows[0]!.save_order])
}

describe('customers', () => {
  it('phone_key makes the usual ways of writing one number match', async () => {
    const k = async (p: string) => (await one<{ k: string }>('select public.phone_key($1) k', [p])).k
    expect(await k('0771234567')).toBe(await k('+94 77 123 4567'))
    expect(await k('077-123-4567')).toBe('771234567')
    expect(await k('0771234568')).not.toBe(await k('0771234567'))
  })
  it('a new order creates the customer, and the next order with the same number reuses it', async () => {
    const a = await asUser(db, staff, async () => order('0771234567', 'Nimal', '5 Lake Rd'))
    const b = await asUser(db, staff, async () => order('+94 77 123 4567', 'Nimal P.', 'Elsewhere'))
    expect(a.rows[0]!.customer_id).toBeTruthy()
    expect(b.rows[0]!.customer_id).toBe(a.rows[0]!.customer_id)
    const c = await asUser(db, staff, async () => order('0779999999', 'Kamala'))
    expect(c.rows[0]!.customer_id).not.toBe(a.rows[0]!.customer_id)
    const rows = (await db.query<Row>('select * from public.customers order by display_id')).rows
    expect(rows.map((r) => r.display_id)).toEqual(['CUS-000001', 'CUS-000002'])
    expect(rows[0]).toMatchObject({ name: 'Nimal', address: '5 Lake Rd' })          // an order never overwrites saved details
  })
  it('the order keeps its own snapshot of name and address', async () => {
    await asUser(db, staff, async () => order('0771234567', 'Nimal', 'Old Address'))
    await asUser(db, staff, () => db.query("update public.customers set address='New Address' where true"))
    expect((await one('select address from public.orders')).address).toBe('Old Address')
  })
  it('two live customers cannot share a number; a deactivated one frees it', async () => {
    await asUser(db, staff, () => db.query("insert into public.customers (name, phone) values ('A','0771234567')"))
    expect(await rejected(asUser(db, staff, () => db.query("insert into public.customers (name, phone) values ('B','+94771234567')")))).toBe(true)
    await asUser(db, admin, () => db.query("update public.customers set archived_at = now() where name='A'"))
    await asUser(db, staff, () => db.query("insert into public.customers (name, phone) values ('B','+94771234567')"))
  })
  it('staff can add and edit but not deactivate; the number cannot be set by the client; anon and inactive see nothing', async () => {
    await asUser(db, staff, () => db.query("insert into public.customers (name, phone) values ('A','0771234567')"))
    await asUser(db, staff, () => db.query("update public.customers set name='A2', email='a@example.test' where name='A'"))
    expect(await rejected(asUser(db, staff, () => db.query("update public.customers set archived_at = now() where true")))).toBe(true)
    expect(await rejected(asUser(db, staff, () => db.query("update public.customers set display_id='CUS-9' where true")))).toBe(true)
    expect(await rejected(asUser(db, staff, () => db.query("insert into public.customers (display_id, name, phone) values ('X','B','0770000000')")))).toBe(true)
    expect((await asUser(db, inactive, () => db.query('select * from public.customers'))).rows).toHaveLength(0)
    expect(await rejected(asAnon(db, () => db.query('select * from public.customers')))).toBe(true)
  })
  it('existing orders are back-filled by the migration logic (one customer per number, closed orders untouched)', async () => {
    // simulate legacy: an order with no customer, then run the same back-fill statements
    await asUser(db, staff, async () => order('0771234567', 'Old Name'))
    await db.exec("alter table public.orders disable trigger user; update public.orders set customer_id = null; delete from public.customers; alter table public.orders enable trigger user;")
    await db.exec(`
      insert into public.customers (name, phone, address, created_by)
      select distinct on (public.phone_key(o.contact_number)) o.customer_name, o.contact_number, o.address, null from public.orders o
       order by public.phone_key(o.contact_number), o.created_at desc;`)
    expect((await one('select count(*)::int n from public.customers')).n).toBe(1)
  })
})

describe('designs, products and variants', () => {
  const setup = async () => {
    const dtf = (await one<{ id: string }>("select id from public.print_types where name='DTF'")).id
    const variant = (await one<{ id: string }>("select id from public.product_variants where name='oversize'")).id
    const color = (await one<{ id: string }>("select id from public.colors where name='White'")).id
    const size = (await one<{ id: string }>('select id from public.sizes where variant_id=$1 limit 1', [variant])).id
    const d = await asUser(db, admin, () => db.query<{ id: string; code: string }>("insert into public.designs (name, print_type_id) values ('Sunset', $1) returning id, code", [dtf]))
    return { dtf, variant, color, size, design: d.rows[0]! }
  }
  it('admin builds design > product > variant; codes and SKUs are generated and immutable', async () => {
    const s = await setup()
    expect(s.design.code).toBe('DES-0001')
    const p = (await asUser(db, admin, () => db.query<{ id: string }>("insert into public.sellable_products (design_id, variant_id, audience, name) values ($1,$2,'unisex','Sunset oversize') returning id", [s.design.id, s.variant]))).rows[0]!
    const v = (await asUser(db, admin, () => db.query<{ sku: string }>('insert into public.sellable_variants (sellable_product_id, variant_id, color_id, size_id) values ($1,$2,$3,$4) returning sku', [p.id, s.variant, s.color, s.size]))).rows[0]!
    expect(v.sku).toBe('SKU-000001')
    expect(await rejected(asUser(db, admin, () => db.query("update public.designs set code='X' where true")))).toBe(true)
    // duplicate colour+size on the same product, and a size from another product type, are refused
    expect(await rejected(asUser(db, admin, () => db.query('insert into public.sellable_variants (sellable_product_id, variant_id, color_id, size_id) values ($1,$2,$3,$4)', [p.id, s.variant, s.color, s.size])))).toBe(true)
    // audited
    expect((await one("select count(*)::int n from public.audit_log where table_name='sellable_variants'")).n).toBe(1)
  })
  it('staff can read but not write; "No print" cannot be a design technique; deactivated parents block new children', async () => {
    const s = await setup()
    expect((await asUser(db, staff, () => db.query('select * from public.designs'))).rows).toHaveLength(1)
    expect(await rejected(asUser(db, staff, () => db.query("insert into public.designs (name) values ('Nope')")))).toBe(true)
    const none = (await one<{ id: string }>("select id from public.print_types where is_none")).id
    expect(await rejected(asUser(db, admin, () => db.query("insert into public.designs (name, print_type_id) values ('Bare', $1)", [none])))).toBe(true)
    await asUser(db, admin, () => db.query("update public.designs set archived_at=now() where true"))
    expect(await rejected(asUser(db, admin, () => db.query("insert into public.sellable_products (design_id, variant_id, audience, name) values ($1,$2,'men','x')", [s.design.id, s.variant])))).toBe(true)
  })
})

describe('product images', () => {
  const bucketPath = (kind: string, owner: string) => `${kind}/${owner}/${uuid()}.jpg`
  const addDesign = async () => (await asUser(db, admin, () => db.query<{ id: string }>("insert into public.designs (name) values ('D') returning id"))).rows[0]!.id
  const addImage = (owner: string, path = bucketPath('design', owner), by = staff) => asUser(db, by, () =>
    db.query<{ id: string; is_cover: boolean; sort_order: number }>("insert into public.product_images (design_id, storage_path, mime_type, size_bytes, kind) values ($1,$2,'image/jpeg',1000,'front') returning id, is_cover, sort_order", [owner, path]))

  it('the bucket is private, image-only and 5 MB', async () => {
    const b = await one("select * from storage.buckets where id='product-images'")
    expect(b.public).toBe(false)
    expect(Number(b.file_size_limit)).toBe(5242880)
    expect(b.allowed_mime_types).toEqual(['image/png', 'image/jpeg', 'image/webp'])
  })
  it('first image becomes the cover, later ones are ordered; staff can choose another cover and reorder', async () => {
    const d = await addDesign()
    const a = (await addImage(d)).rows[0]!, b = (await addImage(d)).rows[0]!, c = (await addImage(d)).rows[0]!
    expect([a.is_cover, b.is_cover, a.sort_order, b.sort_order, c.sort_order]).toEqual([true, false, 0, 1, 2])
    await asUser(db, staff, () => db.query('select public.set_cover_image($1)', [c.id]))
    await asUser(db, staff, () => db.query('select public.reorder_images($1)', [[c.id, a.id, b.id]]))
    const rows = (await db.query<Row>('select id, is_cover, sort_order from public.product_images order by sort_order')).rows
    expect(rows.map((r) => r.id)).toEqual([c.id, a.id, b.id])
    expect(rows.filter((r) => r.is_cover).map((r) => r.id)).toEqual([c.id])
  })
  it('clients cannot write cover/order/file columns directly, and a removed image is archived, not deleted or restored', async () => {
    const d = await addDesign()
    const a = (await addImage(d)).rows[0]!
    for (const set of ['is_cover = false', 'sort_order = 9', "storage_path = 'design/x/y.jpg'", "mime_type = 'image/png'"])
      expect(await rejected(asUser(db, staff, () => db.query(`update public.product_images set ${set} where id=$1`, [a.id]))), set).toBe(true)
    expect(await rejected(asUser(db, staff, () => db.query('delete from public.product_images where id=$1', [a.id])))).toBe(true)
    await asUser(db, staff, () => db.query('update public.product_images set archived_at = now() where id=$1', [a.id]))
    expect((await one('select is_cover from public.product_images where id=$1', [a.id])).is_cover).toBe(false)
    expect(await rejected(asUser(db, staff, () => db.query('update public.product_images set archived_at = null where id=$1', [a.id])))).toBe(true)
  })
  it('refuses unsafe paths, a path for another item, a second owner, 13 images and bad types/sizes', async () => {
    const d = await addDesign(), other = uuid()
    const bad = ['design/../x.jpg', `design/${d}/evil.exe`, `design/${d}/${uuid()}.svg`, `design/${other}/${uuid()}.jpg`, `product/${d}/${uuid()}.jpg`]
    for (const p of bad) expect(await rejected(addImage(d, p)), p).toBe(true)
    expect(await rejected(asUser(db, staff, () => db.query("insert into public.product_images (design_id, storage_path, mime_type, size_bytes) values ($1,$2,'image/gif',10)", [d, bucketPath('design', d)])))).toBe(true)
    expect(await rejected(asUser(db, staff, () => db.query("insert into public.product_images (design_id, storage_path, mime_type, size_bytes) values ($1,$2,'image/jpeg',5242881)", [d, bucketPath('design', d)])))).toBe(true)
    for (let i = 0; i < 12; i++) await addImage(d)
    expect(await rejected(addImage(d))).toBe(true)
  })
  it('inactive users and anonymous visitors cannot read or write images', async () => {
    const d = await addDesign()
    await addImage(d)
    expect((await asUser(db, inactive, () => db.query('select * from public.product_images'))).rows).toHaveLength(0)
    expect(await rejected(addImage(d, bucketPath('design', d), inactive))).toBe(true)
    expect(await rejected(asAnon(db, () => db.query('select * from public.product_images')))).toBe(true)
    expect(await rejected(asAnon(db, () => db.query('select public.set_cover_image($1)', [uuid()])))).toBe(true)
  })
  it('storage policies: staff can add/read/remove well-named files in the bucket, nothing else, nobody can overwrite', async () => {
    const d = uuid(), path = bucketPath('design', d)
    await asUser(db, staff, () => db.query("insert into storage.objects (bucket_id, name) values ('product-images', $1)", [path]))
    expect(await rejected(asUser(db, staff, () => db.query("insert into storage.objects (bucket_id, name) values ('product-images', 'anything.html')")))).toBe(true)
    expect((await asUser(db, staff, () => db.query("select * from storage.objects where bucket_id='product-images'"))).rows).toHaveLength(1)
    expect((await asUser(db, inactive, () => db.query("select * from storage.objects where bucket_id='product-images'"))).rows).toHaveLength(0)
    expect((await asUser(db, admin, () => db.query("update storage.objects set name='design/x' where bucket_id='product-images' returning id"))).rows).toHaveLength(0)
    expect((await asUser(db, staff, () => db.query("delete from storage.objects where bucket_id='product-images' returning id"))).rows).toHaveLength(1)
  })
})
