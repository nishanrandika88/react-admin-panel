import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { isDateFormat, type DateFormat } from '../lib/format'
import { getSupabase } from '../lib/supabase'
import { REF_KEY } from '../reference/api'
import { validateLogo } from './logo'

export const SETTINGS_KEY = ['app_settings'] as const
const BUCKET = 'branding'

export interface AppSettings {
  business_name: string
  currency_code: string
  currency_minor_digits: number
  timezone: string
  margin_percent: number
  date_format: DateFormat
  logo_path: string | null
}
export interface Branding { business_name: string; logo_path: string | null }
export const DEFAULT_BRANDING: Branding = { business_name: 'Shop Admin', logo_path: null }

export class SettingsError extends Error {}

/** Public URL of the logo (the bucket is public so the sign-in page can show it; it holds nothing but the logo). */
export const logoUrl = (path: string | null): string | null => (path ? getSupabase().storage.from(BUCKET).getPublicUrl(path).data.publicUrl : null)

export const useAppSettings = () => useQuery({
  queryKey: [...SETTINGS_KEY, 'full'],
  queryFn: async (): Promise<AppSettings> => {
    const { data, error } = await getSupabase().from('app_settings').select('business_name,currency_code,currency_minor_digits,timezone,margin_percent,date_format,logo_path').single()
    if (error || !data) throw new Error('Could not load settings. Check your connection and try again.')
    const r = data as Record<string, unknown>
    return {
      business_name: String(r.business_name), currency_code: String(r.currency_code), currency_minor_digits: Number(r.currency_minor_digits), timezone: String(r.timezone),
      margin_percent: Number(r.margin_percent), date_format: isDateFormat(r.date_format) ? r.date_format : 'dmy', logo_path: (r.logo_path as string | null) ?? null,
    }
  },
})

/** Name + logo for the nav (signed in) and the sign-in page (anonymous, through the public_branding() function). */
export const useBranding = () => useQuery({
  queryKey: [...SETTINGS_KEY, 'branding'],
  staleTime: 5 * 60_000,
  queryFn: async (): Promise<Branding> => {
    try {
      const { data, error } = await getSupabase().rpc('public_branding')
      const row = (Array.isArray(data) ? data[0] : data) as Branding | undefined
      if (error || !row) return DEFAULT_BRANDING
      return { business_name: row.business_name || DEFAULT_BRANDING.business_name, logo_path: row.logo_path ?? null }
    } catch { return DEFAULT_BRANDING }   // branding must never block sign-in
  },
})

function explain(e: { code?: string; message?: string; hint?: string | null }): string {
  if (e.code === '42501') return 'Only an administrator can change settings.'
  if (e.code === '23514') return 'One of the values is not allowed. Check the form and try again.'
  if (/Unknown time ?zone|time zone/i.test(e.message ?? '')) return 'That time zone is not recognised.'
  return 'Could not save. Check your connection and try again. What you typed is still on screen.'
}

export type SettingsPatch = Partial<Pick<AppSettings, 'business_name' | 'currency_code' | 'timezone' | 'margin_percent' | 'date_format'>>

async function patch(values: Record<string, unknown>) {
  const { data, error } = await getSupabase().from('app_settings').update(values).eq('id', true).select('id')
  if (error) throw new SettingsError(explain(error))
  if (!data?.length) throw new SettingsError(explain({ code: '42501' }))   // RLS-filtered updates affect 0 rows without an error
}

function useInvalidate() {
  const qc = useQueryClient()
  return () => Promise.all([qc.invalidateQueries({ queryKey: SETTINGS_KEY }), qc.invalidateQueries({ queryKey: REF_KEY })])
}

export function useSaveSettings() {
  const done = useInvalidate()
  return useMutation({ mutationFn: (p: SettingsPatch) => patch(p), onSuccess: done })
}

/** Upload the new file, point the setting at it, then remove the old file. A failed step leaves the old logo in place. */
export function useReplaceLogo() {
  const done = useInvalidate()
  return useMutation({
    mutationFn: async ({ file, previous }: { file: File; previous: string | null }) => {
      const check = await validateLogo(file)
      if (!check.ok) throw new SettingsError(check.message)
      const store = getSupabase().storage.from(BUCKET)
      const path = `logo/${crypto.randomUUID()}.${check.ext}`
      const up = await store.upload(path, file, { contentType: check.mime, upsert: false, cacheControl: '31536000' })
      if (up.error) throw new SettingsError('Could not upload the logo. Check your connection, and that the file is under 512 KB.')
      try { await patch({ logo_path: path }) } catch (e) { await store.remove([path]); throw e }
      if (previous) await store.remove([previous]).catch(() => undefined)   // best effort: an orphan file is harmless
    },
    onSuccess: done,
  })
}

export function useRemoveLogo() {
  const done = useInvalidate()
  return useMutation({
    mutationFn: async (previous: string | null) => {
      await patch({ logo_path: null })
      if (previous) await getSupabase().storage.from(BUCKET).remove([previous]).catch(() => undefined)
    },
    onSuccess: done,
  })
}

/** Date style and time zone for display; sensible defaults until settings load (or if they cannot be read). */
export function useDisplayPrefs(): { format: DateFormat; timezone: string } {
  const q = useAppSettings()
  return { format: q.data?.date_format ?? 'dmy', timezone: q.data?.timezone ?? 'Asia/Colombo' }
}
