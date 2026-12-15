import { FunctionsHttpError, type SupabaseClient } from '@supabase/supabase-js'
import { describe, expect, it } from 'vitest'
import { callFunction } from './functions'

const client = (result: { data: unknown; error: unknown }) =>
  ({ functions: { invoke: async () => result } }) as unknown as SupabaseClient

describe('callFunction', () => {
  it('passes data through on success', async () => {
    expect(await callFunction(client({ data: { ok: 1 }, error: null }), 'f', {})).toEqual({ data: { ok: 1 }, error: null })
  })
  it('extracts code and message from an HTTP error body', async () => {
    const err = new FunctionsHttpError(new Response(JSON.stringify({ error: 'username_taken' }), { status: 409 }))
    expect(await callFunction(client({ data: null, error: err }), 'f', {})).toEqual({
      data: null, error: { code: 'username_taken', message: 'The request failed.', status: 409 },
    })
  })
  it('maps anything else to a network error', async () => {
    const r = await callFunction(client({ data: null, error: new Error('x') }), 'f', {})
    expect(r.error?.code).toBe('network_error')
  })
})
