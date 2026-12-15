// Reference-data check against the REAL local Supabase stack (PostgREST + Auth + Postgres 17).
// Run: supabase start && supabase db reset && node integration/reference-e2e.mjs
import { execSync } from 'node:child_process'
import { createClient } from '@supabase/supabase-js'

const env = Object.fromEntries(execSync('supabase status -o env', { encoding: 'utf8' }).split('\n').map((l) => /^([A-Z_0-9]+)="?(.*?)"?$/.exec(l)).filter(Boolean).map((m) => [m[1], m[2]]))
const opts = { auth: { persistSession: false } }
const svc = createClient(env.API_URL, env.SERVICE_ROLE_KEY, opts)
let failed = 0
const check = (n, ok, d = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${ok ? '' : '  -> ' + d}`); if (!ok) failed++ }
const PW = 'local-test-pass-1', tag = Date.now().toString(36)
async function user(role) {
  const { data, error } = await svc.auth.admin.createUser({ email: `${role}-${tag}@example.test`, password: PW, email_confirm: true })
  if (error) throw error
  const { error: e2 } = await svc.from('profiles').insert({ id: data.user.id, username: `${role}${tag}`, display_name: role, role })
  if (e2) throw e2
  const c = createClient(env.API_URL, env.ANON_KEY, opts)
  const { error: e3 } = await c.auth.signInWithPassword({ email: `${role}-${tag}@example.test`, password: PW })
  if (e3) throw e3
  return c
}
const admin = await user('admin'), staff = await user('staff')
const anon = createClient(env.API_URL, env.ANON_KEY, opts)

check('anon reads nothing', (await anon.from('products').select('id')).error !== null || (await anon.from('products').select('id')).data.length === 0)
const prods = await staff.from('products').select('name').order('sort_order')
check('staff reads the 5 seeded products', prods.data?.map((p) => p.name).join('|') === 't-shirt|collar t-shirt/polo|shorts|denim|frocks', JSON.stringify(prods))
check('staff cannot insert', !!(await staff.from('categories').insert({ name: `x${tag}` })).error)
check('staff update touches 0 rows', (await staff.from('suppliers').update({ notes: 'x' }).eq('name', 'ceylonwholesaler').select('id')).data?.length === 0)
check('nobody can delete', !!(await admin.from('categories').delete().eq('name', 'men')).error)
check('admin adds a category', !(await admin.from('categories').insert({ name: `kids-${tag}` })).error)
check('duplicate name rejected case-insensitively', (await admin.from('categories').insert({ name: 'MEN' })).error?.code === '23505')

const m = await staff.from('measurements').select('value_in, sizes(label), measurement_types(name)').eq('measurement_types.name', 'sleeve length')
const sleeve = (m.data ?? []).filter((r) => r.measurement_types).map((r) => Number(r.value_in)).sort((a, b) => a - b)
check('fractional measurements round-trip exactly (9, 9 3/8, 9 5/8, 10 5/8)', sleeve.join(',') === '9,9.375,9.625,10.625', JSON.stringify(sleeve))

const fab = (await admin.from('fabrics').select('id').eq('name', 'poly cotton').single()).data
const mats = Object.fromEntries((await admin.from('materials').select('id,name')).data.map((x) => [x.name, x.id]))
const bad = await admin.rpc('save_fabric_composition', { p_fabric: fab.id, p_lines: [{ material_id: mats.polyester, percent: 60 }, { material_id: mats.cotton, percent: 30 }] })
check('composition not summing to 100 rejected with a readable message', bad.error?.hint === 'user' && /100%/.test(bad.error.message), JSON.stringify(bad.error))
check('staff cannot change a composition', !!(await staff.rpc('save_fabric_composition', { p_fabric: fab.id, p_lines: [{ material_id: mats.cotton, percent: 100 }] })).error)
check('direct composition insert is refused', !!(await admin.from('fabric_compositions').insert({ fabric_id: fab.id, material_id: mats.cotton, percent: 5 })).error)
check('valid composition saved', !(await admin.rpc('save_fabric_composition', { p_fabric: fab.id, p_lines: [{ material_id: mats.polyester, percent: 50 }, { material_id: mats.cotton, percent: 50 }] })).error)
const live = (await staff.from('fabric_compositions').select('percent').eq('fabric_id', fab.id).is('archived_at', null)).data
check('old lines archived, new live', live.length === 2 && live.every((l) => Number(l.percent) === 50))

const rates = (await staff.from('courier_rates').select('first_kg_minor,additional_kg_minor,courier_lanes(name)')).data
check('4 domestic rates 400/100 and no air rates', rates.length === 4 && rates.every((r) => r.courier_lanes.name === 'domestic' && r.first_kg_minor === 40000 && r.additional_kg_minor === 10000))
check('no t-shirt or print prices; packing unit prices empty', (await staff.from('tshirt_prices').select('id')).data.length === 0 && (await staff.from('print_prices').select('id')).data.length === 0
  && (await staff.from('packing_items').select('unit_price_minor')).data.every((p) => p.unit_price_minor === null))
const pk = (await staff.from('stock_levels').select('on_hand').eq('kind', 'packing')).data
check('packing stock 2/10/50/20 (opening stock in the ledger)', pk.map((p) => Number(p.on_hand)).sort((a, b) => a - b).join(',') === '2,10,20,50', JSON.stringify(pk))

const before = (await staff.from('app_settings').select('margin_percent').single()).data.margin_percent
check('default margin is 30', Number(before) === 30)
check('staff cannot change margin', (await staff.from('app_settings').update({ margin_percent: 99 }).eq('id', true).select('id')).data?.length === 0)
check('admin changes margin', (await admin.from('app_settings').update({ margin_percent: 32.5 }).eq('id', true).select('id')).data?.length === 1)
await admin.from('app_settings').update({ margin_percent: 30 }).eq('id', true)

const size = (await staff.from('sizes').select('id,variant_id,product_id').eq('label', 'M').single()).data
const ids = async (t, c, v) => (await staff.from(t).select('id').eq(c, v).single()).data.id
const row = { product_id: size.product_id, variant_id: size.variant_id, size_id: size.id, color_id: await ids('colors', 'name', 'White'), gsm_id: await ids('gsm_options', 'label', '190'), fabric_id: await ids('fabrics', 'name', 'cotton'), price_minor: 150000 }
check('admin adds a t-shirt price', !(await admin.from('tshirt_prices').insert(row)).error)
check('duplicate combination rejected', (await admin.from('tshirt_prices').insert({ ...row, price_minor: 1 })).error?.code === '23505')
check('negative price rejected', !!(await admin.from('tshirt_prices').insert({ ...row, gsm_id: await ids('gsm_options', 'label', '220'), price_minor: -1 })).error)
const a = await admin.from('audit_log').select('action,actor_id,new_data').eq('table_name', 'tshirt_prices')
check('price change audited with an actor', a.data.some((x) => x.action === 'insert' && x.actor_id))
console.log(failed ? `${failed} FAILED` : 'ALL PASSED')
process.exit(failed ? 1 : 0)
