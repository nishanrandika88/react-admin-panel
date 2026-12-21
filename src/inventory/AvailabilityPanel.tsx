import { useMemo, useState } from 'react'
import { EmptyState, ErrorState, LoadingState } from '../components/StateViews'
import { InfoTip } from '../components/InfoTip'
import { TableCard } from '../components/TableCard'
import { Paged } from '../components/usePaged'
import { useAvailability, useCatalog, type Availability } from '../products/api'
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

/** On hand, reserved, available, inbound and on hold in one place. Short = more reserved than you have. */
export function AvailabilityPanel({ tables }: { tables: Record<string, Row[]> }) {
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
          <Paged rows={rows}>{(page, footer) => (
          <TableCard subtitle={`${rows.length} ${rows.length === 1 ? 'line' : 'lines'}`} footer={footer}>
            <table className="cards-on-phone">
              <caption className="sr-only">Availability by stock line</caption>
              <thead><tr><th scope="col">Item</th><th scope="col" className="num">On hand</th><th scope="col" className="num">Reserved</th><th scope="col" className="num">Available</th><th scope="col" className="num">Inbound</th><th scope="col" className="num">On hold</th></tr></thead>
              <tbody>{page.map(({ a, label }) => (
                <tr key={a.stock_key}>
                  <th scope="row" data-label="Item">{label}</th>
                  <td data-label="On hand" className="num">{a.on_hand}</td><td data-label="Reserved" className="num">{a.reserved}</td>
                  <td data-label="Available" className="num"><strong>{a.available}</strong> {a.available < 0 && <span className="badge badge--danger">Short</span>}</td>
                  <td data-label="Inbound" className="num">{a.inbound}</td><td data-label="On hold" className="num">{a.on_hold}</td>
                </tr>))}</tbody>
            </table>
          </TableCard>)}</Paged>
        )}
    </section>
  )
}
