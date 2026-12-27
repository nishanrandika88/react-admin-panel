import { useState } from 'react'
import { useRefMutation, type RefData, type Row } from './api'
import { variantLabel } from './config'
import { categoryOf, sizeFits } from './specs'
import { formatInches, parseInches } from './fractions'
import { InfoTip } from '../components/InfoTip'

/** Measurements in inches for one product type: sizes down, measurement types across. Typed as 19 3/4, 9 3/8 or 20.5; shown as mixed fractions. */
export function MeasurementsGrid({ data, isAdmin }: { data: RefData; isAdmin: boolean }) {
  const t = data.tables
  const variants = (t.product_variants ?? []).filter((v) => !v.archived_at)
  const [variantId, setVariantId] = useState('')
  const [cells, setCells] = useState<Record<string, string>>({})
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const m = useRefMutation()

  const sizes = (variantId ? t.sizes ?? [] : []).filter((s) => !s.archived_at && sizeFits(t, categoryOf(t, variantId), s.id)).sort((a, b) => Number(a.sort_order) - Number(b.sort_order))
  const types = (t.measurement_types ?? []).filter((x) => !x.archived_at).sort((a, b) => Number(a.sort_order) - Number(b.sort_order))
  const existing = (s: Row, ty: Row) => (t.measurements ?? []).find((x) => x.variant_id === variantId && x.size_id === s.id && x.type_id === ty.id && !x.archived_at)
  const key = (s: Row, ty: Row) => `${s.id}:${ty.id}`
  const shown = (s: Row, ty: Row) => cells[key(s, ty)] ?? (existing(s, ty) ? formatInches(Number(existing(s, ty)!.value_in)) : '')

  const choose = (v: string) => { setVariantId(v); setCells({}); setErrors({}); setError(null); setSaved(false) }
  const save = async () => {
    setSaved(false); setError(null)
    const errs: Record<string, string> = {}
    const upserts: Record<string, unknown>[] = []
    const clears: { id: string }[] = []
    for (const s of sizes) for (const ty of types) {
      const k = key(s, ty)
      if (!(k in cells)) continue
      const raw = cells[k]!.trim()
      const ex = existing(s, ty)
      if (raw === '') { if (ex) clears.push({ id: ex.id }); continue }
      const n = parseInches(raw)
      if (n === null) errs[k] = 'Use inches like 19 3/4, 9 3/8 or 20.5.'
      else if (!ex || Number(ex.value_in) !== n) upserts.push({ variant_id: variantId, size_id: s.id, type_id: ty.id, value_in: n, archived_at: null })
    }
    setErrors(errs)
    if (Object.keys(errs).length) return
    try {
      if (upserts.length) await m.mutateAsync({ op: 'upsert', table: 'measurements', values: upserts, onConflict: 'variant_id,size_id,type_id' })
      for (const c of clears) await m.mutateAsync({ op: 'update', table: 'measurements', id: c.id, values: { archived_at: new Date().toISOString() } })
      setCells({}); setSaved(true)
    } catch (e) { setError((e as Error).message) }
  }

  return (
    <section aria-labelledby="meas-title" className="stack">
      <h2 id="meas-title">Measurements (inches) <InfoTip label="About measurements">Per type and size. Type fractions as 19 3/4 or decimals as 19.75. Blank means not measured.</InfoTip></h2>
      <div className="field">
        <label htmlFor="meas-variant">Type</label>
        <select id="meas-variant" value={variantId} onChange={(e) => choose(e.target.value)}>
          <option value="">Choose a type…</option>
          {variants.map((v) => <option key={v.id} value={v.id}>{variantLabel(v, t)}</option>)}
        </select>
      </div>
      {error && <p role="alert" className="form-error">{error}</p>}
      {saved && <p role="status" className="notice">Measurements saved.</p>}
      {variantId && sizes.length === 0 && <div className="card state"><p className="muted">There are no sizes yet. Add them on the Sizes tab first.</p></div>}
      {variantId && sizes.length > 0 && (
        <>
          <div className="table-wrap">
            <table>
              <caption className="sr-only">Measurements in inches</caption>
              <thead><tr><th scope="col">Size</th>{types.map((ty) => <th key={ty.id} scope="col">{String(ty.name)}</th>)}</tr></thead>
              <tbody>
                {sizes.map((s) => (
                  <tr key={s.id}>
                    <th scope="row">{String(s.label)}</th>
                    {types.map((ty) => {
                      const k = key(s, ty)
                      return (
                        <td key={ty.id}>
                          {isAdmin ? (
                            <>
                              <input className="measure-input" aria-label={`${String(s.label)} ${String(ty.name)} (inches)`} aria-invalid={errors[k] ? true : undefined} value={shown(s, ty)} autoComplete="off"
                                onChange={(e) => setCells((c) => ({ ...c, [k]: e.target.value }))} />
                              {errors[k] && <div className="field__error">{errors[k]}</div>}
                            </>
                          ) : (shown(s, ty) || <span className="muted">—</span>)}
                        </td>
                      )
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {isAdmin && <div><button type="button" className="btn btn--primary" onClick={() => void save()} disabled={m.isPending || Object.keys(cells).length === 0}>{m.isPending ? 'Saving…' : 'Save measurements'}</button></div>}
        </>
      )}
    </section>
  )
}
