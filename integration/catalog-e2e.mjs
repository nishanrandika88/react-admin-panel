// Catalog RLS check against the REAL local Supabase stack (PostgREST + Auth). Run: supabase start && supabase db reset && node integration/catalog-e2e.mjs
// Keys come from `supabase status` and are never printed. Users/passwords are throwaway local values.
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

const styles = await staff.from('product_styles').select('id,name').order('sort_order')
check('staff reads the 5 seeded styles', styles.data?.length === 5, JSON.stringify(styles.error))
check('anon reads nothing from catalog', (await anon.from('product_styles').select('id')).error !== null || (await anon.from('product_styles').select('id')).data?.length === 0)
const ins = await staff.from('colors').insert({ name: 'Staff colour' })
check('staff cannot insert a colour', !!ins.error)
const upd = await staff.from('product_styles').update({ name: 'Hacked' }).eq('id', styles.data[0].id).select('id')
check('staff update touches 0 rows', !upd.error && upd.data.length === 0)
const adel = await admin.from('colors').delete().eq('name', 'zzz').select('id')
check('admin cannot delete (no grant)', !!adel.error)
const raglan = styles.data.find((s) => s.name === 'Raglan')
const ok = await admin.from('colors').insert({ name: `Sample ${tag}`, hex: '#112233' })
check('admin inserts a colour', !ok.error, JSON.stringify(ok.error))
const adult = (await admin.from('size_charts').select('id,type_id').eq('name', 'Adult').single()).data
const link = await admin.from('style_size_charts').upsert({ style_id: raglan.id, type_id: adult.type_id, audience: 'adult', chart_id: adult.id }, { onConflict: 'style_id,audience' })
check('admin links Raglan to the Adult chart', !link.error, JSON.stringify(link.error))
const kidsChart = (await admin.from('size_charts').select('id').eq('name', 'Kids').single()).data
const bad = await admin.from('style_size_charts').upsert({ style_id: raglan.id, type_id: adult.type_id, audience: 'adult', chart_id: kidsChart.id }, { onConflict: 'style_id,audience' })
check('kids chart cannot fill the adult slot', !!bad.error)
const rpc = await staff.rpc('offered_sizes', { p_style: raglan.id, p_audience: 'adult' })
check('staff offered_sizes(Raglan, adult) = XS..3XL via RPC', rpc.data?.map((r) => r.size_label).join(',') === 'XS,S,M,L,XL,2XL,3XL', JSON.stringify(rpc))
const kidsRpc = await staff.rpc('offered_sizes', { p_style: raglan.id, p_audience: 'kids' })
check('offered_sizes(Raglan, kids) is empty (no kids link)', kidsRpc.data?.length === 0)
const m = await staff.from('size_chart_measurements').select('value,is_placeholder')
check('all 21 seeded measurements are placeholders with no value', m.data?.length === 21 && m.data.every((r) => r.value === null && r.is_placeholder))
const au = await admin.from('audit_log').select('table_name,actor_id').eq('table_name', 'style_size_charts')
check('admin link change is audited with an actor', au.data?.some((r) => r.actor_id))
console.log(failed ? `${failed} FAILED` : 'ALL PASSED')
process.exit(failed ? 1 : 0)
