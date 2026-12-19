import { ImagePlus, Trash2 } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { InfoTip } from '../components/InfoTip'
import { OrphanCard } from '../products/OrphanCard'
import { ErrorState, LoadingState } from '../components/StateViews'
import { DATE_FORMAT_LABEL, isDateFormat, type DateFormat } from '../lib/format'
import { logoUrl, useAppSettings, useRemoveLogo, useReplaceLogo, useSaveSettings, type AppSettings } from '../settings/api'
import { LOGO_HELP, validateLogo } from '../settings/logo'

/** What a setting changes. Shown next to every setting so nobody wonders whether old orders move. */
function Scope({ kind }: { kind: 'new' | 'display' | 'both' }) {
  const text = kind === 'new' ? 'New orders only' : kind === 'display' ? 'Display only' : 'New orders and display'
  return <span className={`badge ${kind === 'display' ? '' : 'badge--warn'}`}>{text}</span>
}

function zones(current: string): string[] {
  const list = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : []
  return list.includes(current) ? list : [current, ...list]
}

const MARGIN_RE = /^\d{1,4}(\.\d{1,2})?$/

interface Draft { business_name: string; currency_code: string; timezone: string; margin: string; date_format: DateFormat }
const toDraft = (s: AppSettings): Draft => ({ business_name: s.business_name, currency_code: s.currency_code, timezone: s.timezone, margin: String(s.margin_percent), date_format: s.date_format })

function validate(d: Draft): Partial<Record<keyof Draft, string>> {
  const e: Partial<Record<keyof Draft, string>> = {}
  if (!d.business_name.trim()) e.business_name = 'Enter a name.'
  else if (d.business_name.trim().length > 120) e.business_name = 'Use 120 characters or fewer.'
  if (!/^[A-Z]{3}$/.test(d.currency_code.trim())) e.currency_code = 'Use a 3-letter currency code in capitals, e.g. LKR.'
  if (!d.timezone) e.timezone = 'Choose a time zone.'
  if (!MARGIN_RE.test(d.margin.trim()) || Number(d.margin) > 1000) e.margin = 'Enter a percentage from 0 to 1000 with at most 2 decimals, e.g. 30 or 12.5.'
  return e
}

function SettingsForm({ settings }: { settings: AppSettings }) {
  const save = useSaveSettings()
  const [draft, setDraft] = useState<Draft>(() => toDraft(settings))
  const [errors, setErrors] = useState<Partial<Record<keyof Draft, string>>>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const tzList = useMemo(() => zones(settings.timezone), [settings.timezone])
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => { setDraft((d) => ({ ...d, [k]: v })); setSaved(false) }

  const submit = async (ev: FormEvent) => {
    ev.preventDefault(); setSaved(false); setFormError(null)
    const e = validate(draft); setErrors(e)
    if (Object.keys(e).length) return
    try {
      await save.mutateAsync({ business_name: draft.business_name.trim(), currency_code: draft.currency_code.trim(), timezone: draft.timezone, margin_percent: Number(draft.margin), date_format: draft.date_format })
      setSaved(true)
    } catch (x) { setFormError((x as Error).message) }   // the draft stays as typed
  }

  const err = (k: keyof Draft) => errors[k] ? <div role="alert" className="field__error" id={`err-${k}`}>{errors[k]}</div> : null
  const bad = (k: keyof Draft) => errors[k] ? true : undefined

  return (
    <form className="card" noValidate onSubmit={(e) => void submit(e)} aria-labelledby="gen-title">
      <h2 id="gen-title">General</h2>
      {formError && <p role="alert" className="form-error">{formError}</p>}
      <div className="form-grid">
        <div className="field">
          <div className="field__label"><label htmlFor="s-name">Business name</label><Scope kind="display" /></div>
          <input id="s-name" value={draft.business_name} maxLength={140} aria-invalid={bad('business_name')} aria-describedby={errors.business_name ? 'err-business_name' : undefined} onChange={(e) => set('business_name', e.target.value)} />
          {err('business_name')}
        </div>
        <div className="field">
          <div className="field__label"><label htmlFor="s-cur">Currency code</label><Scope kind="new" /> <InfoTip label="About the currency">Saved on each order when it is created, so orders already saved keep theirs. Changing it does not convert any price. Amounts are stored in hundredths ({settings.currency_minor_digits} decimal places) and that cannot be changed here.</InfoTip></div>
          <input id="s-cur" value={draft.currency_code} maxLength={3} autoCapitalize="characters" aria-invalid={bad('currency_code')} aria-describedby={errors.currency_code ? 'err-currency_code' : undefined} onChange={(e) => set('currency_code', e.target.value.toUpperCase())} />
          {err('currency_code')}
        </div>
        <div className="field">
          <div className="field__label"><label htmlFor="s-tz">Time zone</label><Scope kind="both" /> <InfoTip label="About the time zone">Decides what "today" is when an order is created (the ordered date cannot be in the future) and how dates and times are shown. Saved orders keep their ordered date.</InfoTip></div>
          <select id="s-tz" value={draft.timezone} aria-invalid={bad('timezone')} onChange={(e) => set('timezone', e.target.value)}>
            {tzList.map((z) => <option key={z} value={z}>{z}</option>)}
          </select>
          {err('timezone')}
        </div>
        <div className="field">
          <div className="field__label"><label htmlFor="s-margin">Global margin (%)</label><Scope kind="new" /> <InfoTip label="About the margin">Added on the item prices of every new order. An order keeps the margin it was saved with, so changing this never changes an order you already have.</InfoTip></div>
          <input id="s-margin" inputMode="decimal" value={draft.margin} aria-invalid={bad('margin')} aria-describedby={errors.margin ? 'err-margin' : undefined} onChange={(e) => set('margin', e.target.value)} />
          {err('margin')}
        </div>
        <div className="field">
          <div className="field__label"><label htmlFor="s-date">Date style</label><Scope kind="display" /></div>
          <select id="s-date" value={draft.date_format} onChange={(e) => isDateFormat(e.target.value) && set('date_format', e.target.value)}>
            {(Object.keys(DATE_FORMAT_LABEL) as DateFormat[]).map((k) => <option key={k} value={k}>{DATE_FORMAT_LABEL[k]}</option>)}
          </select>
        </div>
      </div>
      <div className="inline-form">
        <button type="submit" className="btn btn--primary" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save settings'}</button>
        {saved && <span role="status">Saved.</span>}
      </div>
    </form>
  )
}

function LogoCard({ settings }: { settings: AppSettings }) {
  const replace = useReplaceLogo()
  const remove = useRemoveLogo()
  const input = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<File | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)
  const current = logoUrl(settings.logo_path)
  const busy = replace.isPending || remove.isPending

  const preview = useMemo(() => (file ? URL.createObjectURL(file) : null), [file])
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview) }, [preview])

  const clearPick = () => { setFile(null); if (input.current) input.current.value = '' }

  const pick = async (f: File | undefined) => {
    setError(null); setDone(null)
    if (!f) return clearPick()
    const check = await validateLogo(f)
    if (!check.ok) { clearPick(); setError(check.message); return }
    setFile(f)
  }
  const upload = async () => {
    if (!file) return
    setError(null); setDone(null)
    try { await replace.mutateAsync({ file, previous: settings.logo_path }); clearPick(); setDone('Logo saved. It now shows in the menu and on the sign-in page.') }
    catch (e) { setError((e as Error).message) }
  }
  const reset = async () => {
    setError(null); setDone(null)
    try { await remove.mutateAsync(settings.logo_path); setDone('Logo removed. The default mark is shown again.') } catch (e) { setError((e as Error).message) }
  }

  return (
    <section className="card" aria-labelledby="logo-title">
      <h2 id="logo-title">Logo <Scope kind="display" /> <InfoTip label="About the logo">Shown in the menu and on the sign-in page. Anyone who can open the sign-in page can see it, so use only your public logo. {LOGO_HELP}</InfoTip></h2>
      {error && <p role="alert" className="form-error">{error}</p>}
      <div className="logo-row">
        <div className="logo-preview" aria-live="polite">
          {preview ? <img src={preview} alt="Preview of the new logo" />
            : current ? <img src={current} alt={`Current logo of ${settings.business_name}`} />
            : <span className="nav__logo" aria-hidden="true">{(settings.business_name.trim()[0] ?? 'S').toUpperCase()}</span>}
          <span className="muted">{preview ? 'Not saved yet' : current ? 'Current logo' : 'No logo uploaded'}</span>
        </div>
        <div className="stack">
          <div className="field">
            <label htmlFor="logo-file">Choose an image</label>
            <input ref={input} id="logo-file" type="file" accept="image/png,image/jpeg,image/webp" disabled={busy} onChange={(e) => void pick(e.target.files?.[0])} />
          </div>
          <div className="row-actions">
            <button type="button" className="btn btn--primary" disabled={!file || busy} onClick={() => void upload()}><ImagePlus size={16} aria-hidden="true" />{replace.isPending ? 'Uploading…' : settings.logo_path ? 'Replace logo' : 'Upload logo'}</button>
            {file && <button type="button" className="btn" disabled={busy} onClick={clearPick}>Cancel</button>}
            {settings.logo_path && !file && <button type="button" className="btn btn--soft-danger" disabled={busy} onClick={() => void reset()}><Trash2 size={16} aria-hidden="true" />{remove.isPending ? 'Removing…' : 'Remove logo'}</button>}
          </div>
        </div>
      </div>
      {done && <p role="status">{done}</p>}
    </section>
  )
}

export function SettingsPage() {
  const q = useAppSettings()
  return (
    <>
      <div className="page-head"><h1>Settings <InfoTip label="About settings">Only administrators can see and change these. Each setting says whether it changes new orders only or is just how things are shown. Orders already saved are never changed by a setting.</InfoTip></h1></div>
      {q.isPending ? <LoadingState label="Loading settings…" />
        : q.isError ? <ErrorState message={(q.error as Error).message} onRetry={() => void q.refetch()} />
        : (
          <div className="stack">
            <SettingsForm settings={q.data} />
            <LogoCard settings={q.data} />
            <OrphanCard />
          </div>
        )}
    </>
  )
}
