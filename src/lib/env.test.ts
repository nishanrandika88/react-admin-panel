import { describe, expect, it } from 'vitest'
import { readPublicEnv } from './env'

describe('readPublicEnv', () => {
  it('returns values when present', () => {
    expect(readPublicEnv({ VITE_SUPABASE_URL: 'https://x.example', VITE_SUPABASE_ANON_KEY: 'k' })).toEqual({
      supabaseUrl: 'https://x.example',
      supabaseAnonKey: 'k',
    })
  })
  it('names every missing variable', () => {
    expect(() => readPublicEnv({})).toThrow(/VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY/)
  })
})
