// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest'
import { addUser, asUser, freshDb, type Db } from './harness'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>
let db: Db
let admin: string, staff: string

beforeEach(async () => {
  db = await freshDb()
  admin = await addUser(db, { username: 'ada', email: 'ada@example.test', role: 'admin' })
  staff = await addUser(db, { username: 'sam', email: 'sam@example.test' })
})

const q = async (sql: string, p: unknown[] = []) => (await db.query<Row>(sql, p)).rows
const count = async (table: string) => Number((await q(`select count(*) n from public.${table}`))[0]!.n)
const run = (orders: unknown[], dry = false, user = admin) => asUser(db, user, async () =>
  (await db.query<{ r: Row }>('select public.import_orders($1::jsonb, $2) r', [JSON.stringify(orders), dry])).rows[0]!.r)

const item = (o: Row = {}) => ({
  row: 2, quantity: 1, product: 'T-shirt', variant: 'oversize', color: 'Black', size: '2XL', gsm: '220', fabric: 'cotton',
  prints: [{ artwork: 'Tokyo', source: 'in_house', print_type: 'DTF', size: 'A3', location: 'Front', cost_minor: 30000 }],
  packing: [{ name: 'New Tag', cost_minor: 2000 }], price_minor: 220000, cost_minor: 148000, blank_minor: 116000, ...o,
})
const order = (ref: string, o: Row = {}) => ({
  ref, date: '2026-10-01', customer_name: 'Test Customer', contact_number: '0771234567', address: '1 Sample Road', status: 'completed', payment_type: 'paid',
  cod: 'none', tracking: 'T-1', partner: 'Fadar', lane: 'By Courier', category: 'Colombo', courier_minor: 40000, order_packing: [{ name: 'New Card', cost_minor: 4000 }],
  items: [item()], ...o,
})

describe('import_orders', () => {
  it('a dry run reports results and leaves nothing behind', async () => {
    const tables = ['orders', 'catalog_products', 'designs', 'stock_movements', 'imported_orders', 'sizes', 'packing_items', 'print_locations']
    const snapshot = () => Promise.all(tables.map(count))
    const before = await snapshot()
    const r = await run([order('O1')], true)
    expect(r.orders[0]).toMatchObject({ result: 'saved', order_no: 'ORD-000001', total_minor: 260000 })
    expect(await snapshot()).toEqual(before)
    expect((await run([order('O1')])).orders[0].order_no).toBe('ORD-000001')
  })

  it('saves a completed order on its own date, with stock used up and the typed cost and price', async () => {
    const stock = async () => Number((await q('select coalesce(sum(on_hand), 0)::int n from public.stock_availability'))[0]!.n)
    const before = await stock()
    const r = await run([order('O1', { items: [item({ quantity: 2 })], extra_contacts: [{ phone: '0711234567', label: 'WhatsApp' }] })])
    expect(r.orders[0]).toMatchObject({ result: 'saved', total_minor: 480000 })
    const o = (await q('select status, payment_status, ordered_date::text d, completed_at::date::text c from public.orders'))[0]!
    expect(o).toEqual({ status: 'completed', payment_status: 'paid', d: '2026-10-01', c: '2026-10-01' })
    const items = await q('select unit_price_minor::int u, price_minor::int p from public.order_items')
    expect(items).toEqual([{ u: 148000, p: 220000 }, { u: 148000, p: 220000 }])
    expect(await stock()).toBe(before)
    expect((await q('select extra_contact_numbers x from public.orders'))[0]!.x).toEqual([{ phone: '0711234567', label: 'WhatsApp' }])
    expect((await q('select coalesce(sum(reserved), 0)::int n from public.stock_availability'))[0]!.n).toBe(0)
  })

  it('names products by their design, adds to an existing one, and creates orders on their own date', async () => {
    const back = { artwork: 'Tokyo', source: 'in_house', print_type: 'DTF', size: 'A4', location: 'Back', cost_minor: 20000 }
    const r = await run([
      order('O1', { items: [item(), item({ row: 3, prints: [], cost_minor: 118000 }), item({ row: 4, prints: [back] })] }),
      order('O2', { date: '2026-10-05', status: 'new', items: [item({ row: 5, color: 'White' })] }),
    ])
    expect(r.orders.map((x: Row) => x.error)).toEqual([undefined, undefined])
    expect((await q('select name from public.catalog_products order by name')).map((x) => x.name)).toEqual(['Plain Oversize t-shirt', 'Tokyo - Oversize t-shirt', 'Tokyo - Oversize t-shirt - A4 back'])
    expect(r.orders[1].products['5']).toMatchObject({ name: 'Tokyo - Oversize t-shirt', new: true })
    expect((await run([order('O3', { items: [item({ row: 2, size: 'M' })] })])).orders[0].products['2']).toMatchObject({ name: 'Tokyo - Oversize t-shirt', new: false })
    expect(await q("select created_at::date::text c, ordered_date::text d from public.orders where display_id <> 'ORD-000003' order by 2")).toEqual([{ c: '2026-10-01', d: '2026-10-01' }, { c: '2026-10-05', d: '2026-10-05' }])
  })

  it('adds variations to one product and keeps a newer price for a repeated choice', async () => {
    await run([order('O1'), order('O2', { date: '2026-10-05', items: [item({ color: 'White', price_minor: 230000 }), item({ size: 'M' })] })])
    const p = await q('select cardinality(color_ids) c, cardinality(size_ids) s, price_rows from public.catalog_products')
    expect(p).toHaveLength(1)
    expect(p[0]).toMatchObject({ c: 2, s: 2 })
    expect(p[0]!.price_rows.map((x: Row) => x.price_minor).sort()).toEqual([220000, 230000])
    expect(await count('designs')).toBe(1)
  })

  it('a failed order leaves nothing, the others are saved, and running again skips them', async () => {
    const bad = order('O2', { items: [item({ color: 'Pink', price_minor: 1000 })] })
    const r = await run([order('O1'), bad])
    expect(r.orders.map((x: Row) => x.result)).toEqual(['saved', 'failed'])
    expect(r.orders[1].error).toMatch(/below the item cost/)
    expect(await count('catalog_products')).toBe(1)
    expect((await run([order('O1')])).orders[0]).toMatchObject({ result: 'skipped', order_no: 'ORD-000001' })
    expect(await count('orders')).toBe(1)
  })

  it('COD received, ready and new orders, a return with refund and a failed delivery', async () => {
    const back = (disposition: string, o: Row = {}) => item({ disposition, return_reason: 'Wrong size', ...o })
    const r = await run([
      order('O1', { payment_type: 'cod', cod: 'received' }),
      order('O2', { status: 'ready' }),
      order('O3', { status: 'new', payment_type: 'cod' }),
      order('O4', { items: [back('resell'), back('restock', { row: 3, prints: [], blank_minor: 146000 })], return: { kind: 'customer_return', reason: 'Wrong size', refund_minor: 220000 } }),
      order('O5', { status: 'dispatched', payment_type: 'cod', items: [back('hold')], return: { kind: 'failed_delivery', reason: 'Not home' } }),
    ])
    expect(r.orders.map((x: Row) => [x.ref, x.error])).toEqual([['O1', undefined], ['O2', undefined], ['O3', undefined], ['O4', undefined], ['O5', undefined]])
    expect((await q('select payment_status from public.orders order by display_id limit 1'))[0]!.payment_status).toBe('cod_remitted')
    expect(await count('order_returns')).toBe(2)
    expect(await count('order_refunds')).toBe(1)
  })

  it('uses a packing item spelt without the "·", hyphens or capitals instead of adding it again', async () => {
    await db.query("insert into public.packing_items (name, group_name, variant, per_order) values ('x', 'Pouch Bag', '10 14', false), ('Thank-you note', 'Thank-you note', null, true)")
    const before = await count('packing_items')
    const r = await run([order('O1', { order_packing: [{ name: 'Thank You Note', cost_minor: 0 }], items: [item({ packing: [{ name: 'Pouch bag 10 14', cost_minor: 0 }] })] })])
    expect(r.orders[0].error).toBeUndefined()
    expect(await count('packing_items')).toBe(before)
  })

  it('takes an item without GSM or fabric, and adds a new size to a category that lists its sizes', async () => {
    await db.exec("update public.products set needs_gsm = false, needs_fabric = false, size_ids = array(select id from public.sizes where label = 'M') where name = 'shorts'")
    const shorts = item({ product: 'Shorts', variant: 'cargo', size: '32', gsm: 'N/A', fabric: 'N/A', prints: [] })
    expect((await run([order('O1', { items: [shorts] })])).orders[0].error).toBeUndefined()
    expect(await q("select z.label from public.products p join public.sizes z on z.id = any (p.size_ids) where p.name = 'shorts' order by 1")).toEqual([{ label: '32' }, { label: 'M' }])
    expect(await q('select g.is_none g, f.is_none f from public.order_items i join public.gsm_options g on g.id = i.gsm_id join public.fabrics f on f.id = i.fabric_id')).toEqual([{ g: true, f: true }])
    await db.exec('update public.catalog_products set archived_at = now()')
    const id = (await q('select id from public.order_items'))[0]!.id
    const made = await asUser(db, admin, async () => (await db.query<Row>('select public.save_item_as_product($1) id', [id])).rows[0]!.id)
    expect((await q('select name from public.catalog_products where id = $1', [made]))[0]!.name).toBe('cargo · Black · 32 · plain')
  })

  it('is for administrators only', async () => {
    await expect(run([order('O1')], false, staff)).rejects.toThrow(/administrator/)
  })
})
