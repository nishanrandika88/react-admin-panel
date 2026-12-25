import { ImagePlus, Trash2 } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { InfoTip } from '../components/InfoTip'
import { minorToInput, parseMoney } from '../orders/totals'
import { OrphanCard } from '../products/OrphanCard'
import { ErrorState, LoadingState } from '../components/StateViews'
import { DATE_FORMAT_LABEL, isDateFormat, type DateFormat } from '../lib/format'
import { logoUrl, useAppSettings, useRemoveFavicon, useRemoveLogo, useReplaceFavicon, useReplaceLogo, useSaveSettings, type AppSettings } from '../settings/api'
import { FAVICON_HELP, FAVICON_SPEC, LOGO_HELP, LOGO_SPEC, prepareBrandImage } from '../settings/logo'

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

interface Draft { business_name: string; currency_code: string; timezone: string; margin_type: 'percent' | 'amount'; margin: string; margin_amount: string; date_format: DateFormat; tab_title: string }
const toDraft = (s: AppSettings): Draft => ({ business_name: s.business_name, currency_code: s.currency_code, timezone: s.timezone, margin_type: s.margin_type, margin: String(s.margin_percent), margin_amount: minorToInput(s.margin_amount_minor, s.currency_minor_digits), date_format: s.date_format, tab_title: s.tab_title ?? '' })

function validate(d: Draft, digits: number): Partial<Record<keyof Draft, string>> {
  const e: Partial<Record<keyof Draft, string>> = {}
  if (!d.business_name.trim()) e.business_name = 'Enter a name.'
  else if (d.business_name.trim().length > 120) e.business_name = 'Use 120 characters or fewer.'
  if (d.tab_title.trim().length > 60) e.tab_title = 'Use 60 characters or fewer.'
  if (!/^[A-Z]{3}$/.test(d.currency_code.trim())) e.currency_code = 'Use a 3-letter currency code in capitals, e.g. LKR.'
  if (!d.timezone) e.timezone = 'Choose a time zone.'
  if (d.margin_type === 'amount') { if (parseMoney(d.margin_amount, digits) === null) e.margin_amount = 'Enter an amount of 0 or more, e.g. 500.00.' }
  else if (!MARGIN_RE.test(d.margin.trim()) || Number(d.margin) > 1000) e.margin = 'Enter a percentage from 0 to 1000 with at most 2 decimals, e.g. 30 or 12.5.'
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
    const e = validate(draft, settings.currency_minor_digits); setErrors(e)
    if (Object.keys(e).length) return
    try {
      await save.mutateAsync({ business_name: draft.business_name.trim(), currency_code: draft.currency_code.trim(), timezone: draft.timezone, margin_type: draft.margin_type, ...(draft.margin_type === 'amount' ? { margin_amount_minor: parseMoney(draft.margin_amount, settings.currency_minor_digits)! } : { margin_percent: Number(draft.margin) }), date_format: draft.date_format, tab_title: draft.tab_title.trim() || null })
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
          <div className="field__label"><label htmlFor="s-tab">Browser tab title</label><Scope kind="display" /> <InfoTip label="About the tab title">The text on the browser tab and in bookmarks, including on the sign-in page. Leave it empty to use the business name.</InfoTip></div>
          <input id="s-tab" value={draft.tab_title} maxLength={80} placeholder={draft.business_name} aria-invalid={bad('tab_title')} aria-describedby={errors.tab_title ? 'err-tab_title' : undefined} onChange={(e) => set('tab_title', e.target.value)} />
          {err('tab_title')}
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
          <div className="field__label"><label htmlFor="s-mtype">Margin type</label><Scope kind="new" /></div>
          <select id="s-mtype" value={draft.margin_type} onChange={(e) => set('margin_type', e.target.value as 'percent' | 'amount')}>
            <option value="percent">Percentage (%)</option>
            <option value="amount">Fixed amount ({settings.currency_code})</option>
          </select>
        </div>
        <div className="field">
          <div className="field__label"><label htmlFor="s-margin">{draft.margin_type === 'amount' ? `Global margin (${settings.currency_code})` : 'Global margin (%)'}</label><Scope kind="new" /> <InfoTip label="About the margin">The default margin for products and order items, added on top of the price. A product or an order item can override it. Saved order items keep the margin they were saved with.</InfoTip></div>
          {draft.margin_type === 'amount'
            ? <input id="s-margin" inputMode="decimal" value={draft.margin_amount} aria-invalid={bad('margin_amount')} onChange={(e) => set('margin_amount', e.target.value)} />
            : <input id="s-margin" inputMode="decimal" value={draft.margin} aria-invalid={bad('margin')} aria-describedby={errors.margin ? 'err-margin' : undefined} onChange={(e) => set('margin', e.target.value)} />}
          {err(draft.margin_type === 'amount' ? 'margin_amount' : 'margin')}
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

type CardKind = 'logo' | 'favicon'
const CARD = {
  logo: { id: 'logo', title: 'Logo', noun: 'logo', help: LOGO_HELP, spec: LOGO_SPEC, where: 'Shown in the menu and on the sign-in page. Anyone who can open the sign-in page can see it, so use only your public logo.', after: 'It now shows in the menu and on the sign-in page.', reset: 'The default mark is shown again.' },
  favicon: { id: 'favicon', title: 'Favicon', noun: 'icon', help: FAVICON_HELP, spec: FAVICON_SPEC, where: 'The small icon on the browser tab and in bookmarks, including on the sign-in page. Anyone who can open the sign-in page can see it.', after: 'Reload the page if the tab still shows the old icon.', reset: 'The default icon is shown again.' },
} as const

function ImageCard({ settings, kind }: { settings: AppSettings; kind: CardKind }) {
  const c = CARD[kind]
  const path = kind === 'logo' ? settings.logo_path : settings.favicon_path
  const replaceLogo = useReplaceLogo(); const replaceIcon = useReplaceFavicon()
  const removeLogo = useRemoveLogo(); const removeIcon = useRemoveFavicon()
  const replace = kind === 'logo' ? replaceLogo : replaceIcon
  const remove = kind === 'logo' ? removeLogo : removeIcon
  const input = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<File | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)
  const [preparing, setPreparing] = useState(false)
  const current = logoUrl(path)
  const busy = replace.isPending || remove.isPending || preparing

  const preview = useMemo(() => (file ? URL.createObjectURL(file) : null), [file])
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview) }, [preview])

  const clearPick = () => { setFile(null); if (input.current) input.current.value = '' }

  const pick = async (f: File | undefined) => {
    setError(null); setDone(null)
    if (!f) return clearPick()
    setPreparing(true)
    const check = await prepareBrandImage(f, c.spec)   // checks the file, then shrinks it; what you see is what is uploaded
    setPreparing(false)
    if (!check.ok) { clearPick(); setError(check.message); return }
    setFile(check.file)
  }
  const upload = async () => {
    if (!file) return
    setError(null); setDone(null)
    try { await replace.mutateAsync({ file, previous: path }); clearPick(); setDone(`${c.title} saved. ${c.after}`) }
    catch (e) { setError((e as Error).message) }
  }
  const reset = async () => {
    setError(null); setDone(null)
    try { await remove.mutateAsync(path); setDone(`${c.title} removed. ${c.reset}`) } catch (e) { setError((e as Error).message) }
  }

  return (
    <section className="card" aria-labelledby={`${c.id}-title`}>
      <h2 id={`${c.id}-title`}>{c.title} <Scope kind="display" /> <InfoTip label={`About the ${c.noun}`}>{c.where} {c.help}</InfoTip></h2>
      {error && <p role="alert" className="form-error">{error}</p>}
      <div className="logo-row">
        <div className="logo-preview" aria-live="polite">
          {preview ? <img src={preview} alt={`Preview of the new ${c.noun}`} />
            : current ? <img src={current} alt={`Current ${c.noun} of ${settings.business_name}`} />
            : <span className="nav__logo" aria-hidden="true">{(settings.business_name.trim()[0] ?? 'S').toUpperCase()}</span>}
          <span className="muted">{preview ? 'Not saved yet' : current ? `Current ${c.noun}` : `No ${c.noun} uploaded`}</span>
        </div>
        <div className="stack">
          <div className="field">
            <label htmlFor={`${c.id}-file`}>Choose {kind === 'logo' ? 'a logo' : 'an icon'} image</label>
            <input ref={input} id={`${c.id}-file`} type="file" accept="image/png,image/jpeg,image/webp" disabled={busy} onChange={(e) => void pick(e.target.files?.[0])} />
          </div>
          <div className="row-actions">
            <button type="button" className="btn btn--primary" disabled={!file || busy} onClick={() => void upload()}><ImagePlus size={16} aria-hidden="true" />{replace.isPending ? 'Uploading…' : preparing ? 'Shrinking…' : path ? `Replace ${c.noun}` : `Upload ${c.noun}`}</button>
            {file && <button type="button" className="btn" disabled={busy} onClick={clearPick}>Cancel</button>}
            {path && !file && <button type="button" className="btn btn--soft-danger" disabled={busy} onClick={() => void reset()}><Trash2 size={16} aria-hidden="true" />{remove.isPending ? 'Removing…' : `Remove ${c.noun}`}</button>}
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
            <ImageCard settings={q.data} kind="logo" />
            <ImageCard settings={q.data} kind="favicon" />
            <OrphanCard />
          </div>
        )}
    </>
  )
}
