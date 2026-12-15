// End-to-end check of Phase 1 against a REAL local Supabase stack (not part of `npm test`).
// Run:  supabase start && supabase db reset && node integration/local-e2e.mjs
// Default: the real handler code (supabase/functions/_shared/handlers.ts) is served from Node, wired to the real local
// Auth / Postgres / Mailpit. Set E2E_RUNTIME=deno to hit `supabase functions serve` instead (needs the Edge runtime
// container to be able to download npm packages; behind TLS inspection it needs your CA, see docs/SETUP.md).
// Keys are read from `supabase status` at runtime and never printed. Emails/passwords below are throwaway local values.
import { execSync } from 'node:child_process'
import http from 'node:http'
import { createClient } from '@supabase/supabase-js'

const env = Object.fromEntries(
  execSync('supabase status -o env', { encoding: 'utf8' })
    .split('\n').map((l) => /^([A-Z_0-9]+)="?(.*?)"?$/.exec(l)).filter(Boolean).map((m) => [m[1], m[2]]),
)
const API = env.API_URL, ANON = env.ANON_KEY, SERVICE = env.SERVICE_ROLE_KEY
const MAIL = env.MAILPIT_URL ?? 'http://127.0.0.1:54324'
const SITE = 'http://localhost:5173'
const PW = 'local-test-pass-1', PW2 = 'local-test-pass-2'

let failed = 0
const check = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '  -> ' + detail}`); if (!ok) failed++ }

const admin = createClient(API, SERVICE, { auth: { persistSession: false } })

let FN_BASE = `${API}/functions/v1`
let closeServer = async () => {}
if (process.env.E2E_RUNTIME !== 'deno') {
  const h = await import('../supabase/functions/_shared/handlers.ts')
  const table = { 'username-login': h.handleLogin, 'request-password-reset': h.handleResetRequest, 'admin-create-user': h.handleCreateUser, 'admin-update-user': h.handleUpdateUser }
  const deps = {
    admin,
    anon: () => createClient(API, ANON, { auth: { persistSession: false, autoRefreshToken: false } }),
    userIdFromJwt: async (jwt) => (await admin.auth.getUser(jwt)).data.user?.id ?? null,
    siteUrl: SITE,
  }
  const server = http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c)
    const handler = table[req.url.split('/').pop()]
    if (!handler) { res.writeHead(404).end(); return }
    const out = await handler(new Request(`http://local${req.url}`, { method: req.method, headers: req.headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks) }), deps)
    res.writeHead(out.status, Object.fromEntries(out.headers)); res.end(Buffer.from(await out.arrayBuffer()))
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  FN_BASE = `http://127.0.0.1:${server.address().port}/functions/v1`
  closeServer = () => new Promise((r) => server.close(r))
}
const asUser = (token) => createClient(API, ANON, { auth: { persistSession: false }, global: { headers: { Authorization: `Bearer ${token}` } } })
const fn = async (name, body, token = ANON) => {
  const r = await fetch(`${FN_BASE}/${name}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', apikey: ANON, Authorization: `Bearer ${token}` }, body: JSON.stringify(body),
  })
  const text = await r.text()
  let json; try { json = JSON.parse(text) } catch { /* keep text */ }
  return { status: r.status, text, json }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function mailTo(address, since = 0) {
  for (let i = 0; i < 20; i++) {
    const { messages = [] } = await (await fetch(`${MAIL}/api/v1/messages`)).json()
    const m = messages.find((x) => x.To.some((t) => t.Address === address) && new Date(x.Created).getTime() >= since)
    if (m) return (await (await fetch(`${MAIL}/api/v1/message/${m.ID}`)).json())
    await sleep(500)
  }
  return null
}
async function followLink(html) {
  const href = /href="([^"]*\/auth\/v1\/verify[^"]*)"/.exec(html)?.[1]?.replaceAll('&amp;', '&')
  if (!href) return null
  const r = await fetch(href, { redirect: 'manual' })
  const loc = r.headers.get('location') ?? ''
  const hash = new URLSearchParams(loc.split('#')[1] ?? '')
  return { loc, access: hash.get('access_token'), refresh: hash.get('refresh_token') }
}

await fetch(`${MAIL}/api/v1/messages`, { method: 'DELETE' })

// --- bootstrap first admin exactly as docs/SETUP.md describes (auth user, then profile row)
const { data: made, error: mk } = await admin.auth.admin.createUser({ email: 'ada@example.test', password: PW, email_confirm: true })
if (mk) throw mk
const adaId = made.user.id
const { error: pe } = await admin.from('profiles').insert({ id: adaId, username: 'ada', display_name: 'Ada', role: 'admin' })
if (pe) throw pe

// --- username-login
const bad = await fn('username-login', { username: 'ada', password: 'wrong-password' })
const ghost = await fn('username-login', { username: 'ghost', password: 'wrong-password' })
check('login: wrong password -> 401', bad.status === 401, bad.text)
check('login: unknown user -> identical 401 body', ghost.status === 401 && ghost.text === bad.text, ghost.text)
const ok = await fn('username-login', { username: 'ADA', password: PW })
check('login: correct (case-insensitive username) -> 200 with tokens', ok.status === 200 && !!ok.json?.session?.access_token, ok.text)
check('login: response leaks no email', !ok.text.includes('example.test'))
const adaToken = ok.json?.session?.access_token
const adaDb = asUser(adaToken)
const { data: own } = await adaDb.from('profiles').select('username, role')
check('session from login works with RLS (admin reads profiles)', own?.length === 1 && own[0].role === 'admin', JSON.stringify(own))

// --- admin-create-user
const anonCreate = await fn('admin-create-user', { username: 'sam', displayName: 'Sam', email: 'sam@example.test', role: 'staff' })
check('create user without a user JWT -> 401', anonCreate.status === 401, anonCreate.text)
const t0 = Date.now() - 1000
const created = await fn('admin-create-user', { username: 'sam', displayName: 'Sam', email: 'sam@example.test', role: 'staff' }, adaToken)
check('admin creates user -> 201', created.status === 201 && !!created.json?.id, created.text)
const dup = await fn('admin-create-user', { username: 'SAM', displayName: 'Other', email: 'other@example.test', role: 'staff' }, adaToken)
check('duplicate username -> 409 username_taken', dup.status === 409 && dup.json?.error === 'username_taken', dup.text)
const dupMail = await fn('admin-create-user', { username: 'sam2', displayName: 'Other', email: 'sam@example.test', role: 'staff' }, adaToken)
check('duplicate email -> 409', dupMail.status === 409, dupMail.text)
const { data: orphan } = await admin.from('profiles').select('id').eq('username', 'sam2')
check('failed create leaves no orphan profile', orphan?.length === 0)

// --- invite email -> set own password -> sign in
const invite = await mailTo('sam@example.test', t0)
check('invite email delivered to Mailpit', !!invite, 'no mail')
const link = invite ? await followLink(invite.HTML) : null
check('invite link yields a session and redirects to SITE_URL/reset-password', !!link?.access && link.loc.startsWith(`${SITE}/reset-password`), link?.loc)
const setPw = await fetch(`${API}/auth/v1/user`, { method: 'PUT', headers: { 'Content-Type': 'application/json', apikey: ANON, Authorization: `Bearer ${link?.access}` }, body: JSON.stringify({ password: PW }) })
check('invitee sets their own password (>=10 chars)', setPw.status === 200, String(setPw.status))
const short = await fetch(`${API}/auth/v1/user`, { method: 'PUT', headers: { 'Content-Type': 'application/json', apikey: ANON, Authorization: `Bearer ${link?.access}` }, body: JSON.stringify({ password: 'short' }) })
check('password shorter than 10 is rejected by Auth', short.status >= 400, String(short.status))
const sam = await fn('username-login', { username: 'sam', password: PW })
check('staff user can sign in with username', sam.status === 200, sam.text)
const samToken = sam.json?.session?.access_token
const samDb = asUser(samToken)

// --- staff RLS and function guards
check('staff cannot call admin-create-user -> 403', (await fn('admin-create-user', { username: 'x1x', displayName: 'X', email: 'x@example.test', role: 'staff' }, samToken)).status === 403)
check('staff cannot call admin-update-user -> 403', (await fn('admin-update-user', { id: adaId, role: 'staff' }, samToken)).status === 403)
const promote = await samDb.from('profiles').update({ role: 'admin' }).eq('username', 'sam').select()
check('staff cannot self-promote via PostgREST', !!promote.error || (promote.data?.length ?? 0) === 0 || promote.data[0].role === 'staff', JSON.stringify(promote))
const { data: still } = await admin.from('profiles').select('role').eq('username', 'sam').single()
check('...and the role is unchanged in the database', still?.role === 'staff')
const rename = await samDb.from('profiles').update({ display_name: 'Sam S' }).eq('username', 'sam').select()
check('staff can rename self', rename.data?.[0]?.display_name === 'Sam S', JSON.stringify(rename))
const otherRename = await samDb.from('profiles').update({ display_name: 'Hax' }).eq('username', 'ada').select()
check('staff cannot rename others', (otherRename.data?.length ?? 0) === 0)
const samAudit = await samDb.from('audit_log').select('id')
check('staff reads nothing from audit_log', (samAudit.data?.length ?? 0) === 0)
const settingsStaff = await samDb.from('app_settings').update({ business_name: 'Hax' }).eq('id', true).select()
check('staff cannot change app_settings', (settingsStaff.data?.length ?? 0) === 0)
const anonRead = await createClient(API, ANON, { auth: { persistSession: false } }).from('profiles').select('id')
check('anonymous cannot read profiles', !!anonRead.error || (anonRead.data?.length ?? 0) === 0, JSON.stringify(anonRead))
const anonRpc = await createClient(API, ANON, { auth: { persistSession: false } }).rpc('resolve_account_email', { p_identifier: 'sam' })
check('anonymous cannot call resolve_account_email', !!anonRpc.error, JSON.stringify(anonRpc))
const samRpc = await samDb.rpc('admin_update_profile', { p_actor: adaId, p_id: adaId, p_role: 'staff' })
check('authenticated cannot call admin_update_profile', !!samRpc.error, JSON.stringify(samRpc))

// --- deactivate / reactivate
const deact = await fn('admin-update-user', { id: created.json.id, isActive: false }, adaToken)
check('admin deactivates user -> 200', deact.status === 200, deact.text)
check('deactivated user cannot log in', (await fn('username-login', { username: 'sam', password: PW })).status === 401)
const { data: inactiveRead } = await samDb.from('profiles').select('id')
check('deactivated user\'s still-valid JWT reads nothing (RLS)', (inactiveRead?.length ?? 0) === 0, JSON.stringify(inactiveRead))
const react = await fn('admin-update-user', { id: created.json.id, isActive: true }, adaToken)
check('reactivation works and login resumes', react.status === 200 && (await fn('username-login', { username: 'sam', password: PW })).status === 200, react.text)

// --- last admin
const demote = await fn('admin-update-user', { id: adaId, role: 'staff' }, adaToken)
check('cannot demote the last active admin -> 409 last_admin', demote.status === 409 && demote.json?.error === 'last_admin', demote.text)
const promoted = await fn('admin-update-user', { id: created.json.id, role: 'admin' }, adaToken)
check('admin can promote another user', promoted.status === 200, promoted.text)

// --- password reset
const t1 = Date.now() - 1000
const resetKnown = await fn('request-password-reset', { identifier: 'sam' })
const resetEmail = await fn('request-password-reset', { identifier: 'SAM@example.test' })
const resetGhost = await fn('request-password-reset', { identifier: 'ghost' })
check('reset: identical 200 body for known / email / unknown', resetKnown.status === 200 && resetKnown.text === resetGhost.text && resetEmail.text === resetGhost.text, `${resetKnown.text} | ${resetGhost.text}`)
const resetMail = await mailTo('sam@example.test', t1)
check('reset email delivered', !!resetMail)
const rl = resetMail ? await followLink(resetMail.HTML) : null
check('reset link yields a session', !!rl?.access, rl?.loc)
const upd = await fetch(`${API}/auth/v1/user`, { method: 'PUT', headers: { 'Content-Type': 'application/json', apikey: ANON, Authorization: `Bearer ${rl?.access}` }, body: JSON.stringify({ password: PW2 }) })
check('new password accepted; old one rejected; new one works', upd.status === 200 && (await fn('username-login', { username: 'sam', password: PW })).status === 401 && (await fn('username-login', { username: 'sam', password: PW2 })).status === 200)
const pend = await fn('admin-create-user', { username: 'pending', displayName: 'Pending', email: 'pending@example.test', role: 'staff' }, adaToken)
check('create a second invitee who never accepts', pend.status === 201, pend.text)
const t2 = Date.now() + 1000
await fn('request-password-reset', { identifier: 'pending' })
await fn('request-password-reset', { identifier: 'pending@example.test' })
await sleep(2500)
check('reset sends nothing to an unverified (never-accepted) invitee', (await mailTo('pending@example.test', t2)) === null)
const ghostMail = await mailTo('ghost@example.test', t1)
check('reset for unknown user sends no email', ghostMail === null)

// --- audit trail
const { data: audit } = await adaDb.from('audit_log').select('actor_id, table_name, action, old_data, new_data').order('id')
const creates = audit?.filter((a) => a.table_name === 'profiles' && a.action === 'insert' && a.new_data?.username === 'sam') ?? []
check('audit: user creation attributed to the acting admin', creates.length === 1 && creates[0].actor_id === adaId, JSON.stringify(creates))
check('audit: deactivation recorded with old and new value', !!audit?.find((a) => a.new_data?.is_active === false && a.old_data?.is_active === true))
check('audit: no email or password anywhere', !/example\.test|password/i.test(JSON.stringify(audit)))
const mut = await adaDb.from('audit_log').delete().neq('id', 0)
const { count } = await admin.from('audit_log').select('*', { count: 'exact', head: true })
check('audit: cannot be deleted by an admin client', !!mut.error || count > 0, JSON.stringify(mut))

await closeServer()
console.log(failed === 0 ? '\nALL PASSED' : `\n${failed} FAILED`)
process.exit(failed === 0 ? 0 : 1)
