import { useMemo, useState, type FormEvent } from 'react'
import { EmptyState, ErrorState, LoadingState } from '../components/StateViews'
import { InfoTip } from '../components/InfoTip'
import { TableCard } from '../components/TableCard'
import { useAvailability, useCatalog, useTransferMovement, type Availability } from '../products/api'
import type { Row } from '../reference/api'
import { describeKey, type StockKey } from './stock'

/** Readable name for a stock key from the availability view (the key text is the same one the database builds). */
export function describeAvailability(a: Availability, t: Record<string, Row[]>, designName: (id: string) => string): string {
  const p = a.stock_key.split(':')
  if (p[0] === 'transfer') return `Prints · ${designName(p[1] ?? '')} · ${String(t.print_sizes?.find((x) => x.id === p[2])?.name ?? '?')}`
  if (p[0] === 'finished') {
    const garment = describeKey({ kind: 'blank', variant_id: p[1] ?? '', color_id: p[2] ?? '', gsm_id: p[3] ?? '', fabric_id: p[4] ?? '', size_id: p[5] ?? '', print_type_id: '', print_size_id: '', packing_item_id: '' }, t)
    const prints = (p[6] ?? '').split(',').filter(Boolean).map((x) => { const [d, sz, loc] = x.split('.'); return `${designName(d ?? '')} ${String(t.print_sizes?.find((y) => y.id === sz)?.name ?? '?')} ${String(t.print_locations?.find((y) => y.id === loc)?.name ?? '?')}` })
    return `Ready-made · ${garment} · ${prints.join(' + ')}`
  }
  const key: StockKey = a.kind === 'packing'
    ? { kind: 'packing', variant_id: '', color_id: '', gsm_id: '', fabric_id: '', size_id: '', print_type_id: '', print_size_id: '', packing_item_id: p[8] ?? '' }
    : { kind: 'blank', variant_id: p[1] ?? '', color_id: p[2] ?? '', gsm_id: p[3] ?? '', fabric_id: p[4] ?? '', size_id: p[5] ?? '', print_type_id: '', print_size_id: '', packing_item_id: '' }
  return describeKey(key, t)
}

function ReceiveTransfers({ today, tables }: { today: string; tables: Record<string, Row[]> }) {
  const cat = useCatalog()
  const write = useTransferMovement()
  const [design, setDesign] = useState(''), [size, setSize] = useState(''), [qty, setQty] = useState(''), [date, setDate] = useState(today)
  const [error, setError] = useState<string | null>(null), [done, setDone] = useState<string | null>(null)
  const d = cat.data?.designs.find((x) => x.id === design)
  const sizes = (tables.print_sizes ?? []).filter((s) => !s.archived_at && d?.print_type_id && s.print_type_id === d.print_type_id)
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setError(null); setDone(null)
    const n = Number(qty)
    if (!design) return setError('Choose an artwork.')
    if (!d?.print_type_id) return setError('Choose this artwork\'s print technique first (Artworks page).')
    if (!size) return setError('Choose a print size.')
    if (!Number.isInteger(n) || n < 1) return setError('Enter a whole number of transfers, 1 or more.')
    try { await write.mutateAsync({ design_id: design, print_size_id: size, quantity: n, movement_type: 'receipt', moved_on: date }); setDone(`Added ${n} transfer${n === 1 ? '' : 's'}.`); setQty('') } catch (err) { setError((err as Error).message) }
  }
  return (
    <form className="card stack" onSubmit={(e) => void submit(e)} noValidate aria-label="Receive prints">
      <h3>Receive prints <InfoTip label="About prints">The prints your print supplier made for one artwork at one print size (for example Artwork 1, A3). One is used up for every print on an order when that order is dispatched.</InfoTip></h3>
      {error && <p role="alert" className="form-error">{error}</p>}
      {done && <p role="status">{done}</p>}
      <div className="inline-form">
        <div className="field"><label htmlFor="tr-design">Artwork</label>
          <select id="tr-design" value={design} onChange={(e) => { setDesign(e.target.value); setSize('') }}><option value="">Choose…</option>{(cat.data?.designs ?? []).filter((x) => !x.archived_at).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></div>
        <div className="field"><label htmlFor="tr-size">Print size</label>
          <select id="tr-size" value={size} disabled={!design} onChange={(e) => setSize(e.target.value)}><option value="">Choose…</option>{sizes.map((s) => <option key={s.id} value={s.id}>{String(s.name)}</option>)}</select></div>
        <div className="field"><label htmlFor="tr-qty">Quantity</label><input id="tr-qty" inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value)} /></div>
        <div className="field"><label htmlFor="tr-date">Date</label><input id="tr-date" type="date" max={today} value={date} onChange={(e) => setDate(e.target.value)} /></div>
        <button type="submit" className="btn btn--primary" disabled={write.isPending}>{write.isPending ? 'Saving…' : 'Add transfers'}</button>
      </div>
    </form>
  )
}

/** On hand, reserved, available, inbound and on hold in one place. Short = more reserved than you have. */
export function AvailabilityPanel({ tables, today }: { tables: Record<string, Row[]>; today: string }) {
  const q = useAvailability()
  const cat = useCatalog()
  const [filter, setFilter] = useState<'all' | 'blank' | 'transfer' | 'finished' | 'packing'>('all')
  const [shortOnly, setShortOnly] = useState(false)
  const name = (id: string) => cat.data?.designs.find((d) => d.id === id)?.name ?? '?'
  const rows = useMemo(() => (q.data ?? []).map((a) => ({ a, label: describeAvailability(a, tables, name) }))
    .filter((r) => (filter === 'all' || r.a.kind === filter) && (!shortOnly || r.a.available < 0)).sort((x, y) => x.label.localeCompare(y.label)),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [q.data, tables, filter, shortOnly, cat.data])
  return (
    <section className="stack" aria-labelledby="av-title">
      <h2 id="av-title">Availability <InfoTip label="About availability">On hand is what you physically have. Reserved is set aside for open orders. Available is on hand minus reserved: a negative number means orders are waiting for stock. Inbound (purchases on the way) and On hold (returns waiting for inspection) show 0 until those steps are used.</InfoTip></h2>
      <div className="inline-form">
        <div className="field"><label htmlFor="av-kind">Show</label>
          <select id="av-kind" value={filter} onChange={(e) => setFilter(e.target.value as typeof filter)}>
            <option value="all">Everything</option><option value="blank">Blank garments</option><option value="transfer">Prints (by artwork)</option><option value="finished">Ready-made pieces</option><option value="packing">Packing</option></select></div>
        <label className="check"><input type="checkbox" checked={shortOnly} onChange={(e) => setShortOnly(e.target.checked)} /> Only lines that are short</label>
      </div>
      {q.isPending ? <LoadingState label="Loading availability…" /> : q.isError ? <ErrorState message={(q.error as Error).message} onRetry={() => void q.refetch()} />
        : rows.length === 0 ? <EmptyState title={shortOnly ? 'Nothing is short' : 'No stock lines yet'}>{shortOnly ? 'Every reserved item is covered by stock.' : 'Lines appear when you receive stock or take an order for a product.'}</EmptyState>
        : (
          <TableCard subtitle={`${rows.length} ${rows.length === 1 ? 'line' : 'lines'}`}>
            <table className="cards-on-phone">
              <caption className="sr-only">Availability by stock line</caption>
              <thead><tr><th scope="col">Item</th><th scope="col" className="num">On hand</th><th scope="col" className="num">Reserved</th><th scope="col" className="num">Available</th><th scope="col" className="num">Inbound</th><th scope="col" className="num">On hold</th></tr></thead>
              <tbody>{rows.map(({ a, label }) => (
                <tr key={a.stock_key}>
                  <th scope="row" data-label="Item">{label}</th>
                  <td data-label="On hand" className="num">{a.on_hand}</td><td data-label="Reserved" className="num">{a.reserved}</td>
                  <td data-label="Available" className="num"><strong>{a.available}</strong> {a.available < 0 && <span className="badge badge--danger">Short</span>}</td>
                  <td data-label="Inbound" className="num">{a.inbound}</td><td data-label="On hold" className="num">{a.on_hold}</td>
                </tr>))}</tbody>
            </table>
          </TableCard>
        )}
      <ReceiveTransfers today={today} tables={tables} />
    </section>
  )
}
