import { FunctionsHttpError, type SupabaseClient } from '@supabase/supabase-js'

export interface FnError {
  code: string
  message: string
  status: number
}
export type FnResult<T> = { data: T; error: null } | { data: null; error: FnError }

/** Invokes an Edge Function and normalises failures into { code, message, status }. */
export async function callFunction<T>(client: SupabaseClient, name: string, body: Record<string, unknown>): Promise<FnResult<T>> {
  const { data, error } = await client.functions.invoke(name, { body })
  if (!error) return { data: data as T, error: null }
  if (error instanceof FunctionsHttpError) {
    const res = error.context as Response
    let payload: { error?: string; message?: string } = {}
    try {
      payload = (await res.json()) as typeof payload
    } catch {
      /* non-JSON error body */
    }
    return { data: null, error: { code: payload.error ?? 'http_error', message: payload.message ?? 'The request failed.', status: res.status } }
  }
  return { data: null, error: { code: 'network_error', message: 'Could not reach the server. Check your connection and try again.', status: 0 } }
}
