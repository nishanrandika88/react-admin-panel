// LOCAL DEVELOPMENT ONLY. Stand-in for `supabase functions serve` when the Edge runtime cannot start
// (e.g. TLS inspection blocks its npm download). Serves the real handlers from supabase/functions/_shared
// under /functions/v1/* and forwards every other request to the local Supabase API unchanged.
// Point VITE_SUPABASE_URL at this gateway. Refuses to run against anything but a local stack.
import { execSync } from 'node:child_process'
import http from 'node:http'
import { createClient } from '@supabase/supabase-js'

const env = Object.fromEntries(
  execSync('supabase status -o env', { encoding: 'utf8' })
    .split('\n').map((l) => /^([A-Z_0-9]+)="?(.*?)"?$/.exec(l)).filter(Boolean).map((m) => [m[1], m[2]]),
)
const API = env.API_URL
if (!/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(API)) throw new Error(`Refusing to run against non-local API ${API}`)
const PORT = Number(process.env.GATEWAY_PORT ?? 54399)
const SITE = process.env.SITE_URL ?? 'http://localhost:5173'

const admin = createClient(API, env.SERVICE_ROLE_KEY, { auth: { persistSession: false } })
const h = await import('../supabase/functions/_shared/handlers.ts')
const table = { 'username-login': h.handleLogin, 'request-password-reset': h.handleResetRequest, 'admin-create-user': h.handleCreateUser, 'admin-update-user': h.handleUpdateUser }
const deps = {
  admin,
  anon: () => createClient(API, env.ANON_KEY, { auth: { persistSession: false, autoRefreshToken: false } }),
  userIdFromJwt: async (jwt) => (await admin.auth.getUser(jwt)).data.user?.id ?? null,
  siteUrl: SITE,
}

http.createServer(async (req, res) => {
  const chunks = []; for await (const c of req) chunks.push(c)
  const body = Buffer.concat(chunks)
  const fnName = /^\/functions\/v1\/([\w-]+)/.exec(req.url)?.[1]
  try {
    if (fnName && table[fnName]) {
      const out = await table[fnName](new Request(`http://local${req.url}`, { method: req.method, headers: req.headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : body }), deps)
      res.writeHead(out.status, Object.fromEntries(out.headers)); res.end(Buffer.from(await out.arrayBuffer()))
      return
    }
    const headers = { ...req.headers }; delete headers.host
    const up = await fetch(API + req.url, { method: req.method, headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : body, redirect: 'manual' })
    const outHeaders = Object.fromEntries(up.headers); delete outHeaders['content-encoding']; delete outHeaders['content-length']
    res.writeHead(up.status, outHeaders); res.end(Buffer.from(await up.arrayBuffer()))
  } catch {
    res.writeHead(502).end('gateway error')
  }
}).listen(PORT, '127.0.0.1', () => console.log(`dev gateway on http://127.0.0.1:${PORT} -> ${API}, functions served from Node, SITE_URL=${SITE}`))
