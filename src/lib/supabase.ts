import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { authStorage } from './authStorage'
import { readPublicEnv } from './env'

let client: SupabaseClient | undefined

/** Lazy so the app shell renders (and tests run) without credentials. */
export function getSupabase(): SupabaseClient {
  if (!client) {
    const env = readPublicEnv()
    client = createClient(env.supabaseUrl, env.supabaseAnonKey, {
      auth: { storage: authStorage, persistSession: true, autoRefreshToken: true },
    })
  }
  return client
}
