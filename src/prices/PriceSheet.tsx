import { useMemo, useState } from 'react'
import { minorToInput, parseMoney } from '../orders/totals'

export interface Axis { id: string; label: string }
export interface Change { row: string; col: string; value: string | null; was: string | null }

interface Props {
  caption: string
  rows: Axis[]
  cols: Axis[]
  /** current prices, key `${row}|${col}` -> minor units */
  prices: Record<string, number>
  digits: number
  currency: string
  readOnly: boolean
  onSave: (changes: Change[]) => Promise<void>
  /** shows a button per column that copies its first price into the column's empty cells */
  fill?: boolean
}

/** A grid of price inputs. Blank = no price set. Only cells you changed are saved. */
export function PriceSheet({ caption, rows, cols, prices, digits, currency, readOnly, onSave, fill }: Props) {
  const sig = JSON.stringify(prices)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const initial = useMemo(() => Object.fromEntries(Object.entries(prices).map(([k, v]) => [k, minorToInput(v, digits)])), [sig, digits])
  const [vals, setVals] = useState<Record<string, string>>(initial)
  // the saved prices changed (after a save or a reload): show them as the new baseline
  const [base, setBase] = useState(initial)
  if (base !== initial) { setBase(initial); setVals(initial) }
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const [busy, setBusy] = useState(false)

  const get = (k: string) => vals[k] ?? ''
  const bad = (k: string) => get(k).trim() !== '' && parseMoney(get(k), digits) === null
  const changes: Change[] = []
  for (const r of rows) for (const c of cols) {
    const k = `${r.id}|${c.id}`
    const now = get(k).trim(), was = initial[k] ?? ''
    const same = now === '' ? was === '' : was !== '' && parseMoney(now, digits) === parseMoney(was, digits)
    if (!same && !bad(k)) changes.push({ row: r.id, col: c.id, value: now === '' ? null : now, was: was === '' ? null : was })
  }
  const invalid = rows.some((r) => cols.some((c) => bad(`${r.id}|${c.id}`)))

  const set = (k: string, v: string) => { setVals((p) => ({ ...p, [k]: v })); setSaved(false) }
  const fillColumn = (c: Axis) => {
    const first = rows.map((r) => get(`${r.id}|${c.id}`)).find((v) => v.trim() !== '' && parseMoney(v, digits) !== null)
    if (first === undefined) return
    setVals((p) => { const n = { ...p }; for (const r of rows) if ((n[`${r.id}|${c.id}`] ?? '').trim() === '') n[`${r.id}|${c.id}`] = first; return n })
    setSaved(false)
  }
  const save = async () => {
    setBusy(true); setError(null)
    try { await onSave(changes); setSaved(true) } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }

  if (rows.length === 0 || cols.length === 0) return <p className="muted">Nothing to price here yet. Add the missing options under Reference data first.</p>
  return (
    <div className="stack">
      <div className="table-wrap">
        <table className="price-grid">
          <caption className="sr-only">{caption}</caption>
          <thead>
            <tr>
              <th scope="col"><span className="sr-only">Option</span></th>
              {cols.map((c) => (
                <th scope="col" key={c.id}>
                  {c.label}
                  {fill && !readOnly && <div><button type="button" className="btn btn--small" onClick={() => fillColumn(c)} aria-label={`Fill empty cells in the ${c.label} column`}>Fill</button></div>}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <th scope="row">{r.label}</th>
                {cols.map((c) => {
                  const k = `${r.id}|${c.id}`
                  const was = initial[k] === undefined
                  return (
                    <td key={c.id} className={bad(k) ? 'cell--bad' : undefined}>
                      {readOnly
                        ? (get(k) === '' ? <span className="muted">No price</span> : `${currency} ${get(k)}`)
                        : <input inputMode="decimal" autoComplete="off" aria-label={`${r.label} ${c.label} price`} placeholder={was ? 'No price' : ''} value={get(k)}
                            aria-invalid={bad(k) ? true : undefined} onChange={(e) => set(k, e.target.value)} />}
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!readOnly && (
        <div className="row-actions">
          <button type="button" className="btn btn--primary" disabled={busy || changes.length === 0 || invalid} onClick={() => void save()}>
            {busy ? 'Saving…' : changes.length ? `Save ${changes.length} ${changes.length === 1 ? 'price' : 'prices'}` : 'Save prices'}
          </button>
          {invalid && <span role="alert" className="field__error">Fix the highlighted prices: enter an amount of 0 or more, e.g. 2500.00.</span>}
          {error && <span role="alert" className="field__error">{error}</span>}
          {saved && !error && <span role="status">Saved.</span>}
        </div>
      )}
    </div>
  )
}
