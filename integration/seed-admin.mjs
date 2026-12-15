// LOCAL DEVELOPMENT ONLY: recreate a throwaway admin after `supabase db reset` wipes local users.
// Username: owner   Password: local-admin-pass-1   (override with SEED_USERNAME / SEED_PASSWORD)
import { execSync } from 'node:child_process'
import { createClient } from '@supabase/supabase-js'

const env = Object.fromEntries(execSync('supabase status -o env', { encoding: 'utf8' }).split('\n').map((l) => /^([A-Z_0-9]+)="?(.*?)"?$/.exec(l)).filter(Boolean).map((m) => [m[1], m[2]]))
if (!/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(env.API_URL)) throw new Error(`Refusing to run against non-local API ${env.API_URL}`)
const username = process.env.SEED_USERNAME ?? 'owner'
const password = process.env.SEED_PASSWORD ?? 'local-admin-pass-1'
const a = createClient(env.API_URL, env.SERVICE_ROLE_KEY, { auth: { persistSession: false } })
const existing = await a.from('profiles').select('id').eq('username', username).maybeSingle()
if (existing.data) { console.log(`${username} already exists`); process.exit(0) }
const { data, error } = await a.auth.admin.createUser({ email: `${username}@example.test`, password, email_confirm: true })
if (error) throw error
const r = await a.from('profiles').insert({ id: data.user.id, username, display_name: 'Local Owner', role: 'admin' })
if (r.error) throw r.error
console.log(`created admin "${username}" (local only)`)
