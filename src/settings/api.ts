import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { isDateFormat, type DateFormat } from '../lib/format'
import { getSupabase } from '../lib/supabase'
import { REF_KEY } from '../reference/api'
import { FAVICON_SPEC, LOGO_SPEC, optimizeBrandImage, validateLogo } from './logo'

export const SETTINGS_KEY = ['app_settings'] as const
const BUCKET = 'branding'

export interface AppSettings {
  business_name: string
  currency_code: string
  currency_minor_digits: number
  timezone: string
  margin_percent: number
  margin_type: 'percent' | 'amount'
  margin_amount_minor: number
  date_format: DateFormat
  logo_path: string | null
  favicon_path: string | null
  tab_title: string | null
}
export interface Branding { business_name: string; logo_path: string | null; favicon_path: string | null; tab_title: string | null }
export const DEFAULT_BRANDING: Branding = { business_name: 'Shop Admin', logo_path: null, favicon_path: null, tab_title: null }

export class SettingsError extends Error {}

/** Public URL of the logo (the bucket is public so the sign-in page can show it; it holds nothing but the logo). */
export const logoUrl = (path: string | null): string | null => (path ? getSupabase().storage.from(BUCKET).getPublicUrl(path).data.publicUrl : null)

export const useAppSettings = () => useQuery({
  queryKey: [...SETTINGS_KEY, 'full'],
  queryFn: async (): Promise<AppSettings> => {
    const { data, error } = await getSupabase().from('app_settings').select('business_name,currency_code,currency_minor_digits,timezone,margin_percent,margin_type,margin_amount_minor,date_format,logo_path,favicon_path,tab_title').single()
    if (error || !data) throw new Error('Could not load settings. Check your connection and try again.')
    const r = data as Record<string, unknown>
    return {
      business_name: String(r.business_name), currency_code: String(r.currency_code), currency_minor_digits: Number(r.currency_minor_digits), timezone: String(r.timezone),
      margin_percent: Number(r.margin_percent), margin_type: r.margin_type === 'amount' ? 'amount' : 'percent', margin_amount_minor: Number(r.margin_amount_minor ?? 0), date_format: isDateFormat(r.date_format) ? r.date_format : 'dmy', logo_path: (r.logo_path as string | null) ?? null,
      favicon_path: (r.favicon_path as string | null) ?? null, tab_title: (r.tab_title as string | null) ?? null,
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
      return { business_name: row.business_name || DEFAULT_BRANDING.business_name, logo_path: row.logo_path ?? null, favicon_path: row.favicon_path ?? null, tab_title: row.tab_title ?? null }
    } catch { return DEFAULT_BRANDING }   // branding must never block sign-in
  },
})

function explain(e: { code?: string; message?: string; hint?: string | null }): string {
  if (e.code === '42501') return 'Only an administrator can change settings.'
  if (e.code === '23514') return 'One of the values is not allowed. Check the form and try again.'
  if (/Unknown time ?zone|time zone/i.test(e.message ?? '')) return 'That time zone is not recognised.'
  return 'Could not save. Check your connection and try again. What you typed is still on screen.'
}

export type SettingsPatch = Partial<Pick<AppSettings, 'business_name' | 'currency_code' | 'timezone' | 'margin_percent' | 'margin_type' | 'margin_amount_minor' | 'date_format' | 'tab_title'>>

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

type ImageKind = 'logo' | 'favicon'
const KINDS = {
  logo: { column: 'logo_path', folder: 'logo', label: 'logo', spec: LOGO_SPEC },
  favicon: { column: 'favicon_path', folder: 'favicon', label: 'icon', spec: FAVICON_SPEC },
} as const

/** Shrink in the browser, check the result, upload it, point the setting at it, then remove the old file. A failed step leaves the old image in place. */
function useReplaceImage(kind: ImageKind) {
  const done = useInvalidate()
  const k = KINDS[kind]
  return useMutation({
    mutationFn: async ({ file, previous }: { file: File; previous: string | null }) => {
      const small = (await optimizeBrandImage(file, k.spec)).file
      const check = await validateLogo(small)
      if (!check.ok) throw new SettingsError(check.message)
      const store = getSupabase().storage.from(BUCKET)
      const path = `${k.folder}/${crypto.randomUUID()}.${check.ext}`
      const up = await store.upload(path, small, { contentType: check.mime, upsert: false, cacheControl: '31536000' })
      if (up.error) throw new SettingsError(`Could not upload the ${k.label}. Check your connection, and that the file is under 512 KB.`)
      try { await patch({ [k.column]: path }) } catch (e) { await store.remove([path]); throw e }
      if (previous) await store.remove([previous]).catch(() => undefined)   // best effort: an orphan file is harmless
    },
    onSuccess: done,
  })
}
function useRemoveImage(kind: ImageKind) {
  const done = useInvalidate()
  return useMutation({
    mutationFn: async (previous: string | null) => {
      await patch({ [KINDS[kind].column]: null })
      if (previous) await getSupabase().storage.from(BUCKET).remove([previous]).catch(() => undefined)
    },
    onSuccess: done,
  })
}
export const useReplaceLogo = () => useReplaceImage('logo')
export const useRemoveLogo = () => useRemoveImage('logo')
export const useReplaceFavicon = () => useReplaceImage('favicon')
export const useRemoveFavicon = () => useRemoveImage('favicon')

/** Date style and time zone for display; sensible defaults until settings load (or if they cannot be read). */
export function useDisplayPrefs(): { format: DateFormat; timezone: string } {
  const q = useAppSettings()
  return { format: q.data?.date_format ?? 'dmy', timezone: q.data?.timezone ?? 'Asia/Colombo' }
}
