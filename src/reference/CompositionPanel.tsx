import { useState } from 'react'
import { useRefMutation, type RefData, type Row } from './api'
import { validateComposition } from './composition'
import { InfoTip } from '../components/InfoTip'
import { Plus, X } from 'lucide-react'

/** Composition (what each fabric is made of): shown for everyone, editable by admins. Saved atomically; the percentages must total 100. */
export function CompositionPanel({ data, isAdmin }: { data: RefData; isAdmin: boolean }) {
  const fabrics = (data.tables.fabrics ?? []).filter((f) => !f.archived_at && !f.is_none)
  const mats = data.tables.materials ?? []
  const matName = (id: unknown) => String(mats.find((m) => m.id === id)?.name ?? '—')
  const live = (f: Row) => (data.tables.fabric_compositions ?? []).filter((c) => c.fabric_id === f.id && !c.archived_at)
  const [editing, setEditing] = useState<string | null>(null)
  const [lines, setLines] = useState<{ material_id: string; percent: string }[]>([])
  const [error, setError] = useState<string | null>(null)
  const m = useRefMutation()

  const start = (f: Row) => {
    const l = live(f).map((c) => ({ material_id: String(c.material_id), percent: String(c.percent) }))
    setLines(l.length ? l : [{ material_id: '', percent: '' }]); setEditing(f.id); setError(null)
  }
  const check = validateComposition(lines)
  const save = async () => {
    if (!check.ok) return setError(check.error)
    setError(null)
    try {
      await m.mutateAsync({ op: 'composition', fabricId: editing!, lines: lines.map((l) => ({ material_id: l.material_id, percent: Number(l.percent) })) })
      setEditing(null)
    } catch (e) { setError((e as Error).message) }
  }
  const used = new Set(lines.map((l) => l.material_id))

  return (
    <section aria-labelledby="comp-title" className="stack">
      <h2 id="comp-title">Composition <InfoTip label="About composition">What each fabric is made of, from the fibres you added. The percentages for a fabric must add up to exactly 100.</InfoTip></h2>
      {fabrics.length === 0 && <div className="card state"><p className="muted">No fabrics yet.</p></div>}
      {fabrics.map((f) => (
        <div key={f.id} className="card">
          <h3>{String(f.name)}</h3>
          {editing === f.id ? (
            <form noValidate onSubmit={(e) => { e.preventDefault(); void save() }} aria-label={`Edit composition of ${String(f.name)}`}>
              {error && <p role="alert" className="form-error">{error}</p>}
              {lines.map((l, i) => (
                <div key={i} className="inline-form">
                  <div className="field">
                    <label htmlFor={`cm-${i}`}>Fibre {i + 1}</label>
                    <select id={`cm-${i}`} value={l.material_id} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, material_id: e.target.value } : x)))}>
                      <option value="">Choose…</option>
                      {mats.filter((x) => !x.archived_at && (x.id === l.material_id || !used.has(x.id))).map((x) => <option key={x.id} value={x.id}>{String(x.name)}</option>)}
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor={`cp-${i}`}>Percent {i + 1}</label>
                    <input id={`cp-${i}`} inputMode="decimal" value={l.percent} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, percent: e.target.value } : x)))} />
                  </div>
                  <button type="button" className="btn btn--icon btn--soft-danger" aria-label={`Remove line ${i + 1}`} title="Remove" disabled={lines.length === 1} onClick={() => setLines(lines.filter((_, j) => j !== i))}><X size={16} aria-hidden="true" /></button>
                </div>
              ))}
              <p role="status" className={check.ok ? undefined : 'field__error'}>{check.ok ? 'Adds up to 100%.' : check.error}</p>
              <div className="row-actions">
                <button type="button" className="btn btn--add" onClick={() => setLines([...lines, { material_id: '', percent: '' }])}><Plus size={16} aria-hidden="true" />Add fibre</button>
                <button type="submit" className="btn btn--primary" disabled={m.isPending}>{m.isPending ? 'Saving…' : 'Save composition'}</button>
                <button type="button" className="btn" onClick={() => setEditing(null)}>Cancel</button>
              </div>
            </form>
          ) : (
            <>
              <p>{live(f).length ? live(f).map((c) => `${matName(c.material_id)} ${Number(c.percent)}%`).join(' · ') : <span className="muted">No composition set yet</span>}</p>
              {isAdmin && <button type="button" className="btn" onClick={() => start(f)}>Edit composition <span className="sr-only">of {String(f.name)}</span></button>}
            </>
          )}
        </div>
      ))}
    </section>
  )
}
