// Settings, branding Storage bucket, dashboard counts and function rights against the REAL local Supabase stack.
// Run: supabase start && supabase db reset && node integration/settings-e2e.mjs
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
  return { c, id: data.user.id }
}
const { c: admin, id: adminId } = await user('admin'), { c: staff } = await user('staff')
const anon = createClient(env.API_URL, env.ANON_KEY, opts)

// a real 1x1 PNG
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')
const put = (c, path, body, type) => c.storage.from('branding').upload(path, body, { contentType: type, upsert: false })

// ---- storage policies
const up = await put(admin, `logo/${tag}.png`, PNG, 'image/png')
check('admin can upload a PNG logo', !up.error, JSON.stringify(up.error))
check('staff cannot upload', !!(await put(staff, `logo/staff-${tag}.png`, PNG, 'image/png')).error)
check('anonymous cannot upload', !!(await put(anon, `logo/anon-${tag}.png`, PNG, 'image/png')).error)
check('admin cannot upload an SVG (bucket allows images only)', !!(await put(admin, `logo/${tag}.svg`, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'image/svg+xml')).error)
check('admin cannot upload a file over 512 KB', !!(await put(admin, `logo/big-${tag}.png`, Buffer.alloc(524289, 1), 'image/png')).error)
const pub = await fetch(`${env.API_URL}/storage/v1/object/public/branding/logo/${tag}.png`)
check('the logo is readable without signing in (sign-in page)', pub.status === 200 && Buffer.from(await pub.arrayBuffer()).equals(PNG))
check('anonymous cannot list the bucket', ((await anon.storage.from('branding').list('logo')).data ?? []).length === 0)
check('staff can list but not delete', ((await staff.storage.from('branding').list('logo')).data ?? []).length >= 1 && ((await staff.storage.from('branding').remove([`logo/${tag}.png`])).data ?? []).length === 0)
check('the file is still there after the staff delete attempt', (await fetch(`${env.API_URL}/storage/v1/object/public/branding/logo/${tag}.png`)).status === 200)

// ---- settings table
const before = (await svc.from('app_settings').select('margin_percent,business_name,logo_path').single()).data
check('anonymous cannot read app_settings', !!(await anon.from('app_settings').select('*')).error || ((await anon.from('app_settings').select('*')).data ?? []).length === 0)
const sUpd = await staff.from('app_settings').update({ business_name: 'Hacked', margin_percent: 99, logo_path: 'logo/x.png' }).eq('id', true).select('id')
check('staff cannot change settings (0 rows)', !sUpd.error ? (sUpd.data ?? []).length === 0 : true, JSON.stringify(sUpd))
const after = (await svc.from('app_settings').select('margin_percent,business_name,logo_path').single()).data
check('...and nothing changed', JSON.stringify(before) === JSON.stringify(after))
const aUpd = await admin.from('app_settings').update({ business_name: `Test Shop ${tag}`, logo_path: `logo/${tag}.png`, date_format: 'ymd', margin_percent: 33 }).eq('id', true).select('id')
check('admin can change name, logo, date style and margin', !aUpd.error && aUpd.data?.length === 1, JSON.stringify(aUpd.error))
check('a bad logo path is refused by the database', !!(await admin.from('app_settings').update({ logo_path: '../etc/passwd' }).eq('id', true)).error)
check('a bad date style is refused', !!(await admin.from('app_settings').update({ date_format: 'xx' }).eq('id', true)).error)
const aud = (await svc.from('audit_log').select('actor_id,new_data').eq('table_name', 'app_settings').order('id', { ascending: false }).limit(1).single()).data
check('the change is audited with the admin as actor', aud?.actor_id === adminId && aud.new_data.logo_path === `logo/${tag}.png`)
check('staff cannot read the audit log', ((await staff.from('audit_log').select('id')).data ?? []).length === 0)

// ---- anonymous branding function
const br = await anon.rpc('public_branding')
const row = Array.isArray(br.data) ? br.data[0] : br.data
check('anonymous gets only the name and logo path', !br.error && JSON.stringify(Object.keys(row).sort()) === '["business_name","logo_path"]' && row.logo_path === `logo/${tag}.png`, JSON.stringify(br))

// ---- function rights
// 42501 = exists but the role may not execute it; PGRST202 = hidden from the API because the role may not execute it
const blocked = async (c, fn, args) => { const r = await c.rpc(fn, args); return ['42501', 'PGRST202'].includes(r.error?.code) }
const nullKey = { p_kind: 'packing', p_variant: null, p_color: null, p_gsm: null, p_fabric: null, p_size: null, p_print_type: null, p_print_size: null, p_packing: null }
check('anonymous cannot call dashboard_counts (permission denied)', (await anon.rpc('dashboard_counts')).error?.code === '42501')
check('anonymous cannot call save_order', await blocked(anon, 'save_order', { p_order_id: null, p_order: {}, p_items: [], p_expected_updated_at: null }))
check('anonymous cannot call stock_key', await blocked(anon, 'stock_key', nullKey))
check('anonymous cannot call trigger functions', (await blocked(anon, 'audit_row')) && (await blocked(anon, 'check_composition_sum')) && (await blocked(anon, 'orders_before_insert')))
check('staff cannot call trigger functions', (await blocked(staff, 'check_composition_sum')) && (await blocked(staff, 'guard_profile_update')))
check('staff cannot call the service-only user RPCs', await blocked(staff, 'admin_update_profile', { p_actor: adminId, p_id: adminId, p_role: 'staff' }))
const dc = await staff.rpc('dashboard_counts')
check('staff can read dashboard counts (an object keyed by status)', !dc.error && typeof dc.data === 'object', JSON.stringify(dc.error))

// ---- cleanup of what this script added (orders etc. untouched)
await admin.storage.from('branding').remove([`logo/${tag}.png`])
await svc.from('app_settings').update({ business_name: before.business_name, logo_path: null, date_format: 'dmy', margin_percent: before.margin_percent }).eq('id', true)
console.log(failed ? `\n${failed} CHECK(S) FAILED` : '\nALL PASSED')
process.exit(failed ? 1 : 0)
