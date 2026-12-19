// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest'
import { addUser, asAnon, asUser, freshDb, type Db } from './harness'

let db: Db
let admin: string, staff: string

beforeEach(async () => {
  db = await freshDb()
  admin = await addUser(db, { username: 'ada', email: 'ada@example.test', role: 'admin' })
  staff = await addUser(db, { username: 'sam', email: 'sam@example.test' })
})

const rows = async <T = Record<string, unknown>>(sql: string, p: unknown[] = []) => (await db.query<T>(sql, p)).rows
const one = async <T = Record<string, unknown>>(sql: string, p: unknown[] = []) => (await rows<T>(sql, p))[0]!
const as = <T>(u: string, sql: string, p: unknown[] = []) => asUser(db, u, () => db.query<T>(sql, p))
const names = async (table: string, col = 'name') => (await rows<Record<string, string>>(`select ${col} from public.${table} order by sort_order, ${col}`)).map((r) => r[col])
const fails = async (p: Promise<unknown>, msg?: RegExp) => {
  const e = await p.then(() => null, (x: Error) => x)
  expect(e, 'expected rejection').not.toBeNull()
  if (msg) expect(e!.message).toMatch(msg)
}
const id = async (table: string, col: string, v: string) => (await one<{ id: string }>(`select id from public.${table} where ${col}=$1`, [v])).id

describe('seed: only the owner-listed reference data', () => {
  it('lookup lists', async () => {
    expect(await names('categories')).toEqual(['unisex', 'men', 'women'])
    expect(await names('products')).toEqual(['t-shirt', 'collar t-shirt/polo', 'shorts', 'denim', 'frocks'])
    expect(await names('product_variants')).toEqual(['oversize', 'regular', 'raglan'])
    expect(await names('gsm_options', 'label')).toEqual(['190', '220', '230', 'mix'])
    expect(await names('fabrics')).toEqual(['poly cotton', 'cotton', 'single jersey'])
    expect(await names('importers')).toEqual(['local', 'imported'])
    expect(await names('measurement_types')).toEqual(['shoulder width', 'chest width', 'body length', 'sleeve length'])
    expect(await names('print_types')).toEqual(['DTF', 'high build (rubber print)', 'puff print', 'no print'])
    expect(await names('suppliers')).toEqual(['ceylonwholesaler', 'online thoga kade'])
    expect(await names('courier_partners')).toEqual(['FADAR'])
    expect(await names('courier_lanes')).toEqual(['domestic', 'air'])
    expect(await names('courier_categories')).toEqual(['Colombo 1-15', 'suburbs', 'outstation', 'remote area'])
    const colors = (await rows<{ name: string }>('select name from public.colors')).map((c) => c.name.toLowerCase()).sort()
    expect(colors).toEqual(['apple green', 'black', 'white'])
  })
  it('compositions are exactly as given and each sums to 100', async () => {
    const r = await rows<{ fabric: string; material: string; percent: string }>(
      `select f.name fabric, m.name material, c.percent from public.fabric_compositions c join public.fabrics f on f.id=c.fabric_id join public.materials m on m.id=c.material_id order by 1,2`)
    expect(r.map((x) => `${x.fabric}:${x.material}:${Number(x.percent)}`)).toEqual([
      'cotton:cotton:100', 'poly cotton:cotton:35', 'poly cotton:polyester:65', 'single jersey:cotton:80', 'single jersey:polyester:20'])
  })
  it('sizes and measurements exist only for t-shirt > oversize, with the provided values', async () => {
    expect(await rows('select 1 from public.sizes')).toHaveLength(4)
    const m = await rows<{ size: string; type: string; v: string }>(
      `select z.label size, t.name type, m.value_in v from public.measurements m join public.sizes z on z.id=m.size_id join public.measurement_types t on t.id=m.type_id order by t.sort_order, z.sort_order`)
    const by = (t: string) => m.filter((x) => x.type === t).map((x) => Number(x.v))
    expect(by('shoulder width')).toEqual([19.75, 20.75, 21.75, 22.75])
    expect(by('chest width')).toEqual([20, 21, 22, 23])
    expect(by('body length')).toEqual([27.5, 28.5, 29.5, 30.5])
    expect(by('sleeve length')).toEqual([9, 9.375, 9.625, 10.625])
    const v = await one<{ product: string; variant: string }>('select p.name product, v.name variant from public.sizes z join public.product_variants v on v.id=z.variant_id join public.products p on p.id=v.product_id limit 1')
    expect(v).toEqual({ product: 't-shirt', variant: 'oversize' })
  })
  it('print sizes A2-A6 per real print type, five locations each, none for "no print"', async () => {
    expect((await rows('select 1 from public.print_sizes')).length).toBe(15)
    expect((await rows('select 1 from public.print_locations')).length).toBe(75)
    expect(await rows("select 1 from public.print_sizes z join public.print_types t on t.id=z.print_type_id where t.is_none")).toHaveLength(0)
  })
  it('no price exists anywhere except the owner\'s domestic courier example; air is empty', async () => {
    expect(await rows('select 1 from public.tshirt_prices')).toHaveLength(0)
    expect(await rows('select 1 from public.print_prices')).toHaveLength(0)
    const packing = await rows<{ name: string; unit_price_minor: string | null; supplier_id: string | null }>('select * from public.packing_items order by sort_order')
    expect(packing.map((p) => p.name)).toEqual(['cloth tag', 'tag code', 'ziplock bag', 'courier bag'])
    // the counts the owner listed became opening-stock adjustments in the stock ledger
    const stock = await rows<{ name: string; q: string }>('select p.name, sum(m.quantity) q from public.stock_movements m join public.packing_items p on p.id=m.packing_item_id group by p.name')
    expect(Object.fromEntries(stock.map((x) => [x.name, Number(x.q)]))).toEqual({ 'cloth tag': 2, 'tag code': 10, 'ziplock bag': 50, 'courier bag': 20 })
    expect(packing.every((p) => p.unit_price_minor === null && p.supplier_id === null)).toBe(true)
    const rates = await rows<{ lane: string; first: string; add: string }>('select l.name lane, r.first_kg_minor first, r.additional_kg_minor add from public.courier_rates r join public.courier_lanes l on l.id=r.lane_id')
    expect(rates).toHaveLength(4)
    expect(rates.every((r) => r.lane === 'domestic' && Number(r.first) === 40000 && Number(r.add) === 10000)).toBe(true)
    expect((await one<{ margin_percent: string }>('select margin_percent from public.app_settings')).margin_percent).toBe('30.00')
  })
})

describe('fabric composition must sum to 100', () => {
  const save = (u: string, fabric: string, lines: unknown) => as(u, 'select public.save_fabric_composition($1,$2::jsonb)', [fabric, JSON.stringify(lines)])
  it('accepts a valid replacement, archives the old lines and keeps them', async () => {
    const f = await id('fabrics', 'name', 'poly cotton'), pol = await id('materials', 'name', 'polyester'), cot = await id('materials', 'name', 'cotton')
    await save(admin, f, [{ material_id: pol, percent: 50 }, { material_id: cot, percent: 50 }])
    const live = await rows<{ percent: string }>('select percent from public.fabric_compositions where fabric_id=$1 and archived_at is null', [f])
    expect(live.map((r) => Number(r.percent)).sort()).toEqual([50, 50])
    expect((await rows('select 1 from public.fabric_compositions where fabric_id=$1 and archived_at is not null', [f])).length).toBe(2)
  })
  it.each([
    ['under 100', [{ percent: 60 }, { percent: 30 }], /add up to 100% \(it adds up to 90/],
    ['over 100', [{ percent: 70 }, { percent: 40 }], /adds up to 110/],
    ['zero percent', [{ percent: 0 }, { percent: 100 }], /more than 0/],
    ['negative', [{ percent: -5 }, { percent: 105 }], /more than 0/],
    ['empty', [], /at least one material/],
  ])('rejects %s', async (_n, pcts, msg) => {
    const f = await id('fabrics', 'name', 'poly cotton'), pol = await id('materials', 'name', 'polyester'), cot = await id('materials', 'name', 'cotton')
    const lines = (pcts as { percent: number }[]).map((p, i) => ({ material_id: i ? cot : pol, ...p }))
    await fails(save(admin, f, lines), msg as RegExp)
    expect((await rows('select 1 from public.fabric_compositions where fabric_id=$1 and archived_at is null', [f])).length).toBe(2)   // unchanged
  })
  it('rejects a repeated material, staff, and direct writes', async () => {
    const f = await id('fabrics', 'name', 'cotton'), cot = await id('materials', 'name', 'cotton')
    await fails(save(admin, f, [{ material_id: cot, percent: 50 }, { material_id: cot, percent: 50 }]), /only once/)
    await fails(save(staff, f, [{ material_id: cot, percent: 100 }]), /Only an admin/)
    await fails(as(admin, 'insert into public.fabric_compositions (fabric_id,material_id,percent) values ($1,$2,10)', [f, cot]), /permission denied/)
    await fails(as(admin, 'update public.fabric_compositions set percent=10'), /permission denied/)
  })
  it('the database itself refuses a bad sum even for a privileged insert', async () => {
    const f = await id('fabrics', 'name', 'cotton'), pol = await id('materials', 'name', 'polyester')
    await fails(db.query("insert into public.fabric_compositions (fabric_id,material_id,percent) values ($1,$2,10)", [f, pol]), /100%/)
  })
  it('a new fabric with no composition yet is allowed', async () => {
    await as(admin, "insert into public.fabrics (name) values ('linen')")
  })
})

describe('RLS, audit, deactivation', () => {
  const tables = ['categories', 'products', 'product_variants', 'gsm_options', 'fabrics', 'materials', 'fabric_compositions', 'importers', 'sizes', 'measurement_types',
    'measurements', 'print_types', 'print_sizes', 'print_locations', 'suppliers', 'courier_partners', 'courier_lanes', 'courier_categories', 'courier_rates', 'packing_items', 'tshirt_prices', 'print_prices']
  it('anon reads nothing; staff reads all; nobody deletes', async () => {
    await asAnon(db, async () => { for (const t of tables) await fails(db.query(`select * from public.${t}`), /permission denied/) })
    await asUser(db, staff, async () => { for (const t of tables) await db.query(`select * from public.${t}`) })
    for (const u of [staff, admin]) for (const t of tables) await fails(as(u, `delete from public.${t}`), /permission denied/)
  })
  it('staff cannot write; admin can', async () => {
    await fails(as(staff, "insert into public.categories (name) values ('kids')"), /row-level security/)
    expect((await as(staff, "update public.suppliers set notes='x' returning id")).rows).toHaveLength(0)
    expect((await as(staff, 'update public.app_settings set margin_percent=50 returning id')).rows).toHaveLength(0)
    await as(admin, "insert into public.categories (name) values ('kids')")
    await as(admin, 'update public.app_settings set margin_percent=35.5')
    expect((await one<{ margin_percent: string }>('select margin_percent from public.app_settings')).margin_percent).toBe('35.50')
    await fails(as(admin, 'update public.app_settings set margin_percent=-1'))
  })
  it('names are unique case-insensitively within their scope', async () => {
    await fails(as(admin, "insert into public.categories (name) values ('MEN')"), /duplicate/)
    await fails(as(admin, "insert into public.gsm_options (label) values ('MIX')"), /duplicate/)
    await as(admin, "insert into public.product_variants (product_id,name) select id,'oversize' from public.products where name='shorts'")   // same name, different product: fine
  })
  it('changes are audited with the actor, old and new values', async () => {
    const p = await id('packing_items', 'name', 'cloth tag')
    await as(admin, 'update public.packing_items set unit_price_minor=500 where id=$1', [p])
    const a = await one<{ actor_id: string; old_data: Record<string, unknown>; new_data: Record<string, unknown> }>(
      "select actor_id, old_data, new_data from public.audit_log where table_name='packing_items' and row_id=$1 and action='update'", [p])
    expect(a.actor_id).toBe(admin)
    expect(a.old_data).toEqual({ unit_price_minor: null })
    expect(a.new_data).toEqual({ unit_price_minor: 500 })
    expect((await as(staff, 'select 1 from public.audit_log')).rows).toHaveLength(0)
  })
  it('deactivated values stay readable and keep their references', async () => {
    const g = await id('gsm_options', 'label', '220')
    const size = await id('sizes', 'label', 'M')
    const v = await one<{ id: string; product_id: string }>("select id, product_id from public.product_variants where name='oversize'")
    await as(admin, `insert into public.tshirt_prices (product_id,variant_id,color_id,gsm_id,fabric_id,size_id,price_minor)
      select $1,$2,(select id from public.colors where name='White'),$3,(select id from public.fabrics where name='cotton'),$4,150000`, [v.product_id, v.id, g, size])
    await as(admin, 'update public.gsm_options set archived_at=now() where id=$1', [g])
    const r = await as<{ label: string; archived_at: string | null }>(staff, 'select p.price_minor, g.label, g.archived_at from public.tshirt_prices p join public.gsm_options g on g.id=p.gsm_id')
    expect(r.rows).toHaveLength(1)
    expect(r.rows[0]!.archived_at).not.toBeNull()
    const act = await one<{ action: string }>("select action from public.audit_log where table_name='gsm_options' order by id desc limit 1")
    expect(act.action).toBe('archive')
  })
})

describe('price tables', () => {
  const key = async () => {
    const v = await one<{ id: string; product_id: string }>("select id, product_id from public.product_variants where name='oversize'")
    return { v, color: await id('colors', 'name', 'White'), gsm: await id('gsm_options', 'label', '190'), fabric: await id('fabrics', 'name', 'cotton'), size: await id('sizes', 'label', 'S') }
  }
  const insert = (k: Awaited<ReturnType<typeof key>>, price = 100000) => as(admin, 'insert into public.tshirt_prices (product_id,variant_id,color_id,gsm_id,fabric_id,size_id,price_minor) values ($1,$2,$3,$4,$5,$6,$7)',
    [k.v.product_id, k.v.id, k.color, k.gsm, k.fabric, k.size, price])
  it('one live price per combination; a deactivated one frees the key', async () => {
    const k = await key()
    await insert(k)
    await fails(insert(k, 200000), /duplicate/)
    await as(admin, 'update public.tshirt_prices set archived_at=now()')
    await insert(k, 200000)
  })
  it('rejects negative prices and a size from a different product type', async () => {
    const k = await key()
    await fails(insert(k, -1), /check/)
    const other = await one<{ id: string }>("select id from public.product_variants where name='raglan'")
    await fails(as(admin, 'insert into public.tshirt_prices (product_id,variant_id,color_id,gsm_id,fabric_id,size_id,price_minor) values ($1,$2,$3,$4,$5,$6,1)',
      [k.v.product_id, other.id, k.color, k.gsm, k.fabric, k.size]), /foreign key/)
  })
  it('print price per print type + size; location is not part of the key; "no print" has no sizes', async () => {
    const dtf = await id('print_types', 'name', 'DTF')
    const a4 = (await one<{ id: string }>('select id from public.print_sizes where print_type_id=$1 and name=$2', [dtf, 'A4'])).id
    await as(admin, 'insert into public.print_prices (print_type_id,print_size_id,price_minor) values ($1,$2,50000)', [dtf, a4])
    await fails(as(admin, 'insert into public.print_prices (print_type_id,print_size_id,price_minor) values ($1,$2,60000)', [dtf, a4]), /duplicate/)
    const puff = await id('print_types', 'name', 'puff print')
    await fails(as(admin, 'insert into public.print_prices (print_type_id,print_size_id,price_minor) values ($1,$2,1)', [puff, a4]), /foreign key/)
    const none = await id('print_types', 'name', 'no print')
    await fails(as(admin, "insert into public.print_sizes (print_type_id,name) values ($1,'A4')", [none]), /no print/)
  })
  it('courier rate: one row per partner + lane + category, non-negative', async () => {
    const [p, l, c] = [await id('courier_partners', 'name', 'FADAR'), await id('courier_lanes', 'name', 'air'), await id('courier_categories', 'name', 'suburbs')]
    await as(admin, 'insert into public.courier_rates (partner_id,lane_id,category_id,first_kg_minor,additional_kg_minor) values ($1,$2,$3,1,2)', [p, l, c])
    await fails(as(admin, 'insert into public.courier_rates (partner_id,lane_id,category_id) values ($1,$2,$3)', [p, l, c]), /duplicate/)
    await fails(as(admin, 'update public.courier_rates set first_kg_minor=-1 where lane_id=$1', [l]), /check/)
  })
})

describe('existing modules are untouched', () => {
  it('legacy catalog and orders tables still have their data model', async () => {
    expect((await rows('select 1 from public.product_styles')).length).toBe(5)
    expect((await rows("select 1 from information_schema.columns where table_name='order_items' and column_name='style_id'")).length).toBe(1)
  })
})

describe('the reference data editor matches the database', () => {
  it('every list the editor writes to has the columns it sends, including sort_order for draggable lists', async () => {
    const { TABLES } = await import('../src/reference/config')
    for (const t of TABLES) {
      const have = new Set((await rows<{ column_name: string }>(`select column_name from information_schema.columns where table_schema='public' and table_name=$1`, [t.table])).map((r) => r.column_name))
      const sent = [...t.columns.map((c) => c.key), ...(t.sortable ? ['sort_order'] : [])]
      const missing = sent.filter((k) => !have.has(k))
      expect(missing, `${t.table} is missing ${missing.join(', ')}`).toEqual([])
    }
  })
})
