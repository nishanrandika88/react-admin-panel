import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { ErrorState, LoadingState } from '../components/StateViews'
import { WarningNotice } from '../components/Notice'
import { attachPictures, importOneByOne, importOrders, useExisting, type OrderResult } from '../import/api'
import { nameKey, newValues, replaceName } from '../import/names'
import { checkRows, COLUMNS, packingLines, printSlots, readRows, resultCsv, type Column, type Costs, type ImportRow } from '../import/rows'
import { formatMinor } from '../lib/money'
import { todayIn, useShopSettings } from '../orders/api'
import { useReference } from '../reference/api'

const unique = (values: string[]) => [...new Map(values.filter(Boolean).map((v) => [v.toLowerCase(), v])).values()]
const WIDE = new Set<Column>(['Address', 'Product name', 'Type', 'Order packing', 'Item packing', 'Note', 'Customer name', 'Return reason'])

/** Past orders from the one-sheet Excel file: see every row, correct it, check it against the system, then upload. */
export function ImportPage() {
  const settings = useShopSettings(), existing = useExisting(), reference = useReference(), qc = useQueryClient()
  const [rows, setRows] = useState<ImportRow[]>([])
  const [costs, setCosts] = useState<Costs>({})
  const [pictures, setPictures] = useState<File[]>([])
  const [results, setResults] = useState<Map<string, OrderResult>>(new Map())
  const [step, setStep] = useState<'edit' | 'checked' | 'done'>('edit')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [confirming, setConfirming] = useState(false)
  /** look-alike names the user said really are new */
  const [kept, setKept] = useState<Set<string>>(new Set())
  const [pictureProblems, setPictureProblems] = useState<string[]>([])

  if (settings.isPending || existing.isPending || reference.isPending) return <LoadingState label="Loading…" />
  if (settings.isError || existing.isError || reference.isError) return <ErrorState message="Could not load the reference data. Check your connection and try again." onRetry={() => { void settings.refetch(); void existing.refetch(); void reference.refetch() }} />

  const digits = settings.data.currency_minor_digits
  const money = (n: number) => formatMinor(n, settings.data.currency_code, digits)
  const without = (flag: 'needs_gsm' | 'needs_fabric') => new Set((reference.data.tables.products ?? []).filter((c) => c[flag] === false).map((c) => String(c.name).trim().toLowerCase()))
  const checked = checkRows(rows, costs, { digits, today: todayIn(settings.data.timezone), noGsm: without('needs_gsm'), noFabric: without('needs_fabric') })
  const fresh = newValues(rows, existing.data)
  const keepKey = (n: { title: string; value: string }) => `${n.title}:${nameKey(n.value)}`
  const doubtful = step === 'done' ? [] : fresh.filter((n) => n.similar && !kept.has(keepKey(n)))
  const headings = unique(fresh.map((n) => n.title))
  /** packing items written somewhere without a cost */
  const uncosted = unique(rows.flatMap((r) => [r.cells['Item packing'], r.cells['Order packing']].flatMap(packingLines).filter((l) => !l.cost).map((l) => l.name)))
  const missing = unique(rows.flatMap((r) => [...printSlots(r.cells).map((p) => p.image), r.cells['Product picture']]))
    .filter((n) => !pictures.some((f) => f.name.toLowerCase() === n.toLowerCase()))
  const passed = checked.orders.filter((o) => results.get(o.ref)?.result === 'saved')
  const pieces = passed.reduce((n, o) => n + o.items.reduce((s, i) => s + i.quantity, 0), 0)

  const reset = () => { setResults(new Map()); setStep('edit'); setConfirming(false); setError(null); setPictureProblems([]) }
  const open = async (file: File) => {
    reset(); setRows([]); setKept(new Set()); setBusy('Reading the file…')
    try {
      // not the '/browser' reader: it unzips large sheets in a blob: worker, which the live site's security policy blocks
      const { readSheet } = await import('read-excel-file/universal-single-thread')
      const read = readRows(await readSheet(file, 'Orders').catch(() => readSheet(file)))
      if (!read.length) throw new Error('The sheet has no rows under the headings.')
      setRows(read)
    } catch (e) { setError((e as Error).message || 'Could not read that file. Save it as .xlsx and try again.') }
    setBusy(null)
  }
  const edit = (no: number, column: Column, value: string) => { reset(); setRows((all) => all.map((r) => (r.no === no ? { ...r, cells: { ...r.cells, [column]: value } } : r))) }
  const remove = (no: number) => { reset(); setRows((all) => all.filter((r) => r.no !== no)) }

  const check = async () => {
    reset(); setBusy('Checking with the system…')
    try {
      const r = await importOrders(checked.orders, true)
      setResults(new Map(r.orders.map((o) => [o.ref, o]))); setStep('checked')
    } catch (e) { setError((e as Error).message) }
    setBusy(null)
  }

  const upload = async () => {
    setConfirming(false); setError(null)
    const todo = [...passed].sort((a, b) => a.date.localeCompare(b.date))
    setBusy(`Uploading order 1 of ${todo.length}…`)
    const saved = await importOneByOne(todo, (n, result) => {
      setBusy(`Uploading order ${Math.min(n + 2, todo.length)} of ${todo.length}…`)
      setResults((m) => new Map(m).set(result.ref, result))
    })
    setBusy('Adding the pictures…')
    setPictureProblems(await attachPictures(rows, saved, pictures))
    setBusy(null); setStep('done')
    void qc.invalidateQueries()
  }

  /** [short state, what is wrong] for one sheet row */
  const outcome = (r: ImportRow): [string, string] => {
    const own = checked.errors.get(r.no)
    if (own) return ['Needs fixing', own.join(' ')]
    const group = checked.refs.find((g) => g.rows.includes(r.no))
    if (group?.rows.some((n) => checked.errors.has(n))) return ['Held back', `Another row of order ${group.ref} needs fixing.`]
    const res = group && results.get(group.ref)
    if (!res) return ['Not checked', '']
    if (res.result === 'failed') return ['Refused', res.error ?? '']
    if (res.result === 'skipped') return ['Already imported', res.order_no ?? '']
    return step === 'done' ? [`Saved ${res.order_no}`, ''] : ['Ready', '']
  }

  const productOf = (r: ImportRow) => results.get(r.cells['Order ref'])?.products?.[r.no]

  const download = () => {
    const url = URL.createObjectURL(new Blob(['﻿', resultCsv(rows, outcome)], { type: 'text/csv;charset=utf-8' }))
    const a = document.createElement('a')
    a.href = url; a.download = 'import-results.csv'; a.click()
    URL.revokeObjectURL(url)
  }

  const badRows = rows.filter((r) => checked.errors.has(r.no)).length
  return (
    <>
      <div className="page-head"><h1>Import orders</h1></div>
      <p className="muted">Load the one-sheet Excel file, correct anything marked, check it with the system, then upload. Nothing is saved until you confirm.</p>

      <div className="stack">
        <section className="card">
          <div className="form-grid">
            <label className="field"><span>Excel file (.xlsx)</span>
              <input type="file" accept=".xlsx" disabled={!!busy} onChange={(e) => { const f = e.target.files?.[0]; if (f) void open(f) }} /></label>
            <label className="field"><span>Pictures named in the sheet (optional)</span>
              <input type="file" accept="image/png,image/jpeg,image/webp" multiple disabled={!!busy} onChange={(e) => setPictures([...(e.target.files ?? [])])} /></label>
          </div>
        </section>

        {busy && <p role="status" className="notice">{busy}</p>}
        {error && <p role="alert" className="notice notice--error">{error}</p>}

        {uncosted.length > 0 && (
          <section className="card">
            <h2>What one of each packing item cost you</h2>
            <p className="muted">For items the sheet gives no cost. To use a different cost on one order, write it in the cell, e.g. Cloth Tag=8.50.</p>
            <div className="form-grid">
              {uncosted.map((name) => (
                <label key={name.toLowerCase()} className="field">
                  <span>{name}</span>
                  <input inputMode="decimal" value={costs[name.toLowerCase()] ?? ''} onChange={(e) => { reset(); setCosts((c) => ({ ...c, [name.toLowerCase()]: e.target.value })) }} />
                </label>
              ))}
            </div>
          </section>
        )}

        {fresh.length > 0 && (
          <WarningNotice title="These are new and will be added">
            <ul>{headings.map((title) => <li key={title}><strong>{title}:</strong> {fresh.filter((n) => n.title === title).map((n) => n.value).join(', ')}</li>)}</ul>
          </WarningNotice>
        )}
        {doubtful.length > 0 && (
          <section className="card" aria-labelledby="doubtful">
            <h2 id="doubtful">Possible duplicates: choose before checking</h2>
            {doubtful.map((n) => (
              <div key={keepKey(n)} className="row-actions import-doubt">
                <span><strong>{n.value}</strong> looks like <strong>{n.similar}</strong> <span className="muted">({n.title})</span></span>
                <button type="button" className="btn btn--small btn--soft-success" disabled={!!busy} onClick={() => { reset(); setRows((all) => replaceName(all, n.title, n.value, n.similar!)) }}>Use {n.similar}</button>
                <button type="button" className="btn btn--small" disabled={!!busy} onClick={() => setKept((k) => new Set(k).add(keepKey(n)))}>Keep both</button>
              </div>
            ))}
          </section>
        )}
        {rows.length > 0 && missing.length > 0 && (
          <WarningNotice title={`${missing.length} picture${missing.length > 1 ? 's are' : ' is'} not chosen`}>{missing.join(', ')}. Orders upload without them.</WarningNotice>
        )}
        {pictureProblems.length > 0 && <WarningNotice title="Some pictures could not be added"><ul>{pictureProblems.map((p) => <li key={p}>{p}</li>)}</ul></WarningNotice>}

        {rows.length > 0 && (
          <>
            <p role="status">
              {rows.length} rows, {checked.refs.length} orders. {badRows > 0 ? `${badRows} row${badRows > 1 ? 's need' : ' needs'} fixing.` : 'No problems found in the sheet.'}
              {step !== 'edit' && ` ${passed.length} order${passed.length === 1 ? '' : 's'} (${pieces} item${pieces === 1 ? '' : 's'}, ${money(passed.reduce((n, o) => n + (results.get(o.ref)?.total_minor ?? 0), 0))}) ${step === 'done' ? 'saved.' : 'ready to upload.'}`}
            </p>
            <div className="row-actions">
              <button type="button" className="btn" disabled={!!busy || checked.orders.length === 0 || doubtful.length > 0 || step === 'done'} onClick={() => void check()}>Check with the system</button>
              <button type="button" className="btn btn--primary" disabled={!!busy || step !== 'checked' || passed.length === 0} onClick={() => setConfirming(true)}>Upload {step === 'checked' ? passed.length : ''} orders</button>
              <button type="button" className="btn" onClick={download}>Download results</button>
            </div>
            {confirming && (
              <div role="alertdialog" aria-label="Confirm upload" className="notice">
                <p>Upload {passed.length} orders? Orders cannot be deleted afterwards.{checked.refs.length > passed.length && ` ${checked.refs.length - passed.length} with problems or already imported are left out.`}</p>
                <div className="row-actions">
                  <button type="button" className="btn btn--primary" onClick={() => void upload()}>Yes, upload</button>
                  <button type="button" className="btn" onClick={() => setConfirming(false)}>Cancel</button>
                </div>
              </div>
            )}
            <div className="table-wrap import-grid">
              <table>
                <thead><tr><th>Row</th><th>Result</th>{COLUMNS.map((c) => <th key={c}>{c}</th>)}<th /></tr></thead>
                <tbody>
                  {rows.map((r) => {
                    const [state, problem] = outcome(r)
                    const tone = state.startsWith('Saved') || state === 'Ready' ? 'badge--completed' : state === 'Needs fixing' || state === 'Refused' ? 'badge--danger' : ''
                    return (
                      <tr key={r.no}>
                        <td>{r.no}</td>
                        <td className="import-grid__result"><span className={`badge ${tone}`}>{state}</span>{problem && <span className={tone === 'badge--danger' ? 'field__error' : 'muted'}>{problem}</span>}{productOf(r) && <span className="muted">{productOf(r)!.new ? 'New product' : 'Adds to'}: {productOf(r)!.name}</span>}{checked.itemCost.has(r.no) && <span className="muted">Item cost {money(checked.itemCost.get(r.no)!)}</span>}</td>
                        {COLUMNS.map((c) => (
                          <td key={c}><input aria-label={`${c}, row ${r.no}`} className={WIDE.has(c) ? 'import-grid__wide' : undefined} value={r.cells[c]} disabled={!!busy || step === 'done'} onChange={(e) => edit(r.no, c, e.target.value)} /></td>
                        ))}
                        <td><button type="button" className="btn btn--small btn--soft-danger" disabled={!!busy || step === 'done'} onClick={() => remove(r.no)}>Remove</button></td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </>
  )
}
