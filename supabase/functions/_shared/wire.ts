// Deno-only wiring (not unit-tested; type-checked by the Supabase CLI at deploy). Reads secrets from env.
import { createClient } from 'npm:@supabase/supabase-js@2'
import type { Deps } from './handlers.ts'

export function realDeps(): Deps {
  const url = Deno.env.get('SUPABASE_URL')!
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY')!
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
  const siteUrl = (Deno.env.get('SITE_URL') ?? '').replace(/\/$/, '')
  if (!siteUrl) throw new Error('SITE_URL secret is required')
  const opts = { auth: { persistSession: false, autoRefreshToken: false } }
  const admin = createClient(url, serviceKey, opts)
  return {
    admin,
    anon: () => createClient(url, anonKey, opts),
    userIdFromJwt: async (jwt) => (await admin.auth.getUser(jwt)).data.user?.id ?? null,
    siteUrl,
  }
}
