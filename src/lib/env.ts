export interface PublicEnv {
  supabaseUrl: string
  supabaseAnonKey: string
}

/** Reads browser-safe config. Throws a readable error if missing. Never reads a service-role key. */
export function readPublicEnv(
  source: Record<string, string | undefined> = import.meta.env,
): PublicEnv {
  const supabaseUrl = source.VITE_SUPABASE_URL?.trim()
  const supabaseAnonKey = source.VITE_SUPABASE_ANON_KEY?.trim()
  const missing = [
    !supabaseUrl && 'VITE_SUPABASE_URL',
    !supabaseAnonKey && 'VITE_SUPABASE_ANON_KEY',
  ].filter(Boolean)
  if (!supabaseUrl || !supabaseAnonKey) {
    throw new Error(`Missing environment variable(s): ${missing.join(', ')}. See .env.example.`)
  }
  return { supabaseUrl, supabaseAnonKey }
}
