// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest'
import { addUser, asAnon, asUser, freshDb, rejected, type Db } from './harness'

let db: Db
let admin: string, staff: string, inactive: string

beforeEach(async () => {
  db = await freshDb()
  admin = await addUser(db, { username: 'ada', email: 'ada@example.test', role: 'admin' })
  staff = await addUser(db, { username: 'sam', email: 'sam@example.test' })
  inactive = await addUser(db, { username: 'ian', email: 'ian@example.test', active: false })
})

const one = async <T>(sql: string, p: unknown[] = []) => (await db.query<T>(sql, p)).rows[0]!
const id = async (table: string, name: string) => (await one<{ id: string }>(`select id from public.${table} where name=$1`, [name])).id
const offered = async (style: string, aud: string) =>
  (await db.query<{ size_label: string }>('select size_label from public.offered_sizes($1,$2)', [style, aud])).rows.map((r) => r.size_label)

describe('catalog seed', () => {
  it('has the five order-form styles, XS–3XL adult sizes, and no real measurements', async () => {
    const styles = (await db.query<{ name: string }>('select name from public.product_styles order by sort_order')).rows.map((r) => r.name)
    expect(styles).toEqual(['Raglan', 'Oversize Plain', 'Oversize Printed', 'Regular Fit', 'Crop Top'])
    const adult = await id('size_charts', 'Adult')
    const sizes = (await db.query<{ size_label: string }>('select size_label from public.size_chart_sizes where chart_id=$1 order by size_rank', [adult])).rows
    expect(sizes.map((r) => r.size_label)).toEqual(['XS', 'S', 'M', 'L', 'XL', '2XL', '3XL'])
    const m = await one<{ total: number; real: number }>('select count(*)::int total, count(value)::int real from public.size_chart_measurements')
    expect(m.total).toBe(21)
    expect(m.real).toBe(0)
    expect((await one<{ n: number }>('select count(*)::int n from public.size_chart_measurements where not is_placeholder')).n).toBe(0)
  })
  it('does not link any style to a chart by default (no hard-coding)', async () => {
    expect((await one<{ n: number }>('select count(*)::int n from public.style_size_charts')).n).toBe(0)
  })
})

describe('catalog RLS', () => {
  const tables = ['product_types', 'product_styles', 'colors', 'style_colors', 'size_charts', 'size_chart_sizes', 'size_chart_points', 'size_chart_measurements', 'style_size_charts']

  it('anon can read and write nothing', async () => {
    await asAnon(db, async () => {
      for (const t of tables) expect(await rejected(db.query(`select * from public.${t}`))).toBe(true)
    })
  })
  it('active staff can read every catalog table', async () => {
    await asUser(db, staff, async () => {
      for (const t of tables) await db.query(`select * from public.${t}`)
      expect((await db.query('select * from public.product_styles')).rows).toHaveLength(5)
    })
  })
  it('inactive users read nothing', async () => {
    await asUser(db, inactive, async () => {
      expect((await db.query('select * from public.product_styles')).rows).toHaveLength(0)
    })
  })
  it('staff cannot insert or update catalog rows', async () => {
    const adult = await id('size_charts', 'Adult')
    await asUser(db, staff, async () => {
      expect(await rejected(db.query("insert into public.colors (name) values ('Blue-placeholder')"))).toBe(true)
      expect(await rejected(db.query("insert into public.size_chart_sizes (chart_id,size_label,size_rank) values ($1,'4XL',8)", [adult]))).toBe(true)
      // update is silently filtered by RLS: zero rows touched
      const r = await db.query("update public.product_styles set name='Hacked' returning id")
      expect(r.rows).toHaveLength(0)
      const m = await db.query('update public.size_chart_measurements set value=50, is_placeholder=false returning id')
      expect(m.rows).toHaveLength(0)
    })
    expect((await one<{ n: number }>("select count(*)::int n from public.product_styles where name='Hacked'")).n).toBe(0)
  })
  it('admin can insert and update', async () => {
    await asUser(db, admin, async () => {
      await db.query("insert into public.colors (name, hex) values ('Sample colour', '#112233')")
      const r = await db.query("update public.product_styles set description='Placeholder text' where name='Raglan' returning id")
      expect(r.rows).toHaveLength(1)
    })
  })
  it('nobody, including admin, can delete', async () => {
    await asUser(db, admin, async () => {
      for (const t of tables) expect(await rejected(db.query(`delete from public.${t}`))).toBe(true)
    })
  })
  it('admin changes are audited with the actor', async () => {
    await asUser(db, admin, () => db.query("update public.product_styles set archived_at=now() where name='Crop Top'"))
    const a = await one<{ actor_id: string; action: string }>("select actor_id, action from public.audit_log where table_name='product_styles' and action='archive'")
    expect(a.actor_id).toBe(admin)
  })
})

describe('integrity constraints', () => {
  it('a real measurement needs a value; values must be positive', async () => {
    const m = await one<{ id: string }>('select id from public.size_chart_measurements limit 1')
    await asUser(db, admin, async () => {
      expect(await rejected(db.query('update public.size_chart_measurements set is_placeholder=false where id=$1', [m.id]))).toBe(true)
      expect(await rejected(db.query('update public.size_chart_measurements set value=0 where id=$1', [m.id]))).toBe(true)
      await db.query('update public.size_chart_measurements set value=52.5, is_placeholder=false where id=$1', [m.id])
    })
  })
  it('a measurement cannot mix a size and a point from different charts', async () => {
    const adult = await id('size_charts', 'Adult')
    const kids = await id('size_charts', 'Kids')
    const size = await one<{ id: string }>('select id from public.size_chart_sizes where chart_id=$1 limit 1', [adult])
    const point = await one<{ id: string }>('select id from public.size_chart_points where chart_id=$1 limit 1', [kids])
    expect(await rejected(db.query('insert into public.size_chart_measurements (chart_id,size_id,point_id) values ($1,$2,$3)', [adult, size.id, point.id]))).toBe(true)
  })
  it('size labels are unique per chart, case-insensitively', async () => {
    const adult = await id('size_charts', 'Adult')
    expect(await rejected(db.query("insert into public.size_chart_sizes (chart_id,size_label,size_rank) values ($1,'xs',9)", [adult]))).toBe(true)
  })
  it('a style links to a chart only of the matching audience, one per audience', async () => {
    const raglan = await id('product_styles', 'Raglan')
    const adult = await id('size_charts', 'Adult')
    const kids = await id('size_charts', 'Kids')
    const type = (await one<{ type_id: string }>('select type_id from public.product_styles where id=$1', [raglan])).type_id
    const link = (aud: string, chart: string) => db.query('insert into public.style_size_charts (style_id,type_id,audience,chart_id) values ($1,$2,$3,$4)', [raglan, type, aud, chart])
    expect(await rejected(link('adult', kids))).toBe(true) // kids chart cannot serve the adult slot
    await link('adult', adult)
    expect(await rejected(link('adult', adult))).toBe(true) // one chart per audience
    await link('kids', kids)
  })
  it('a style cannot link a chart of another product type', async () => {
    const raglan = await id('product_styles', 'Raglan')
    const hoodie = (await one<{ id: string }>("insert into public.product_types (name) values ('Hoodie') returning id")).id
    const other = (await one<{ id: string }>("insert into public.size_charts (type_id,name,audience) values ($1,'Hoodie adult','adult') returning id", [hoodie])).id
    const type = (await one<{ type_id: string }>('select type_id from public.product_styles where id=$1', [raglan])).type_id
    expect(await rejected(db.query('insert into public.style_size_charts (style_id,type_id,audience,chart_id) values ($1,$2,$3,$4)', [raglan, type, 'adult', other]))).toBe(true)
  })
})

describe('offered_sizes() constraint', () => {
  let raglan: string, crop: string, adult: string, kids: string, type: string
  beforeEach(async () => {
    raglan = await id('product_styles', 'Raglan')
    crop = await id('product_styles', 'Crop Top')
    adult = await id('size_charts', 'Adult')
    kids = await id('size_charts', 'Kids')
    type = (await one<{ type_id: string }>('select type_id from public.product_styles where id=$1', [raglan])).type_id
  })
  const link = (style: string, aud: string, chart: string) =>
    db.query('insert into public.style_size_charts (style_id,type_id,audience,chart_id) values ($1,$2,$3,$4)', [style, type, aud, chart])

  it('offers nothing until a chart is linked', async () => {
    expect(await offered(raglan, 'adult')).toEqual([])
  })
  it('offers the linked chart’s available sizes in rank order, per audience', async () => {
    await link(raglan, 'adult', adult)
    await link(crop, 'adult', adult)
    expect(await offered(raglan, 'adult')).toEqual(['XS', 'S', 'M', 'L', 'XL', '2XL', '3XL'])
    expect(await offered(raglan, 'kids')).toEqual([]) // no kids link → nothing, not adult sizes
  })
  it('drops sizes marked unavailable, and everything when the chart or style is archived', async () => {
    await link(raglan, 'adult', adult)
    await db.query("update public.size_chart_sizes set is_available=false where chart_id=$1 and size_label in ('XS','3XL')", [adult])
    expect(await offered(raglan, 'adult')).toEqual(['S', 'M', 'L', 'XL', '2XL'])
    await db.query('update public.size_charts set archived_at=now() where id=$1', [adult])
    expect(await offered(raglan, 'adult')).toEqual([])
    await db.query('update public.size_charts set archived_at=null where id=$1', [adult])
    await db.query('update public.product_styles set archived_at=now() where id=$1', [raglan])
    expect(await offered(raglan, 'adult')).toEqual([])
  })
  it('kids chart offers only the sizes the admin configured for it', async () => {
    await link(raglan, 'kids', kids)
    expect(await offered(raglan, 'kids')).toEqual([]) // seeded with no sizes
    await db.query("insert into public.size_chart_sizes (chart_id,size_label,size_rank) values ($1,'Kids-A',1),($1,'Kids-B',2)", [kids])
    expect(await offered(raglan, 'kids')).toEqual(['Kids-A', 'Kids-B'])
  })
  it('is readable by staff (RLS applies, function is security invoker)', async () => {
    await link(raglan, 'adult', adult)
    const rows = await asUser(db, staff, async () => (await db.query('select * from public.offered_sizes($1,$2)', [raglan, 'adult'])).rows)
    expect(rows).toHaveLength(7)
    await asAnon(db, async () => expect(await rejected(db.query('select * from public.offered_sizes($1,$2)', [raglan, 'adult']))).toBe(true))
  })
})
