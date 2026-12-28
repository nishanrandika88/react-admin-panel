import { useState } from 'react'
import { InfoTip } from '../components/InfoTip'
import { EmptyState, ErrorState, LoadingState } from '../components/StateViews'
import { TableCard } from '../components/TableCard'
import { useAvailability, useCatalog } from '../products/api'
import type { Row } from '../reference/api'
import { needsSpec, noneId, type Spec } from '../reference/specs'
import { blankLines, buildOverview, categoryOfLine, readyPieces, type Cell, type Grid, type ReadyPiece } from './overview'

const tone = (c: Cell) => (c.available < 0 ? 'short' : c.available === 0 ? 'none' : c.low ? 'low' : 'ok')

function GridCard({ grid, sizes }: { grid: Grid; sizes: { id: string; label: string }[] }) {
  return (
    <TableCard title={grid.name} subtitle={`${grid.total} available`}>
      <table className="stock-grid">
        <caption className="sr-only">{grid.name}: pieces available by colour and size</caption>
        <thead><tr><th scope="col">Colour</th>{sizes.map((s) => <th key={s.id} scope="col">{s.label}</th>)}<th scope="col">Total</th></tr></thead>
        <tbody>{grid.rows.map((r) => (
          <tr key={r.id}>
            <th scope="row">{dot(r.hex, r.name)}{r.name}</th>
            {r.cells.map((c, i) => (
              <td key={sizes[i]!.id} className={`stock-grid__cell stock-grid__cell--${tone(c)}`}
                title={`${r.name} ${sizes[i]!.label}: ${c.available} available, ${c.reserved} reserved for orders, ${c.inbound} on the way`}>
                <strong>{c.available}</strong>
                {c.inbound > 0 && <span className="stock-grid__more">+{c.inbound} coming</span>}
              </td>
            ))}
            <td className="stock-grid__total">{r.total}</td>
          </tr>
        ))}</tbody>
        <tfoot><tr><th scope="row">Total</th>{grid.sizeTotals.map((n, i) => <td key={sizes[i]!.id}>{n}</td>)}<td className="stock-grid__total">{grid.total}</td></tr></tfoot>
      </table>
    </TableCard>
  )
}

const dot = (hex: string | null, name: string) => <span className="stock-grid__dot" style={{ background: hex ?? name.replace(/\s+/g, '').toLowerCase() }} aria-hidden="true" />

function ReadyCard({ pieces }: { pieces: ReadyPiece[] }) {
  return (
    <TableCard title="Ready-made pieces" subtitle="Printed shirts kept from returns. Sell these first: tick “Use a ready-made piece” on a matching order.">
      <table className="cards-on-phone">
        <caption className="sr-only">Ready-made printed pieces in stock</caption>
        <thead><tr><th scope="col">Print</th><th scope="col">Type</th><th scope="col">Colour</th><th scope="col">Size</th><th scope="col" className="num">Available</th></tr></thead>
        <tbody>{pieces.map((p) => (
          <tr key={p.key}>
            <th scope="row" data-label="Print">{p.print}</th>
            <td data-label="Type">{p.type}</td>
            <td data-label="Colour">{dot(p.hex, p.color)}{p.color}</td>
            <td data-label="Size">{p.size}</td>
            <td data-label="Available" className="num"><strong>{p.available}</strong>{p.reserved > 0 && <span className="muted"> · {p.reserved} reserved</span>}</td>
          </tr>))}</tbody>
      </table>
    </TableCard>
  )
}

/** "What do we have?" before buying: blank garments of one category as colour × size counts. */
export function StockOverview({ tables, alerts }: { tables: Record<string, Row[]>; alerts: Map<string, number> }) {
  const q = useAvailability()
  const catalog = useCatalog()
  const [picked, setPicked] = useState('')
  const [gsm, setGsm] = useState('')
  const [fabric, setFabric] = useState('')
  const [everything, setEverything] = useState(false)

  if (q.isPending) return <LoadingState label="Loading stock…" />
  if (q.isError) return <ErrorState message={(q.error as Error).message} onRetry={() => void q.refetch()} />

  const lines = blankLines(q.data, alerts)
  const used = lines.map((l) => categoryOfLine(tables, l.variant))
  const categories = (tables.products ?? []).filter((p) => !p.archived_at || used.includes(p.id))
  const count = (id: string) => used.filter((x) => x === id).length
  const category = picked || [...categories].sort((a, b) => count(b.id) - count(a.id))[0]?.id || ''
  const view = buildOverview(q.data, alerts, tables, { category, gsm, fabric, everything })

  const ready = readyPieces(q.data, tables, { category, gsm, fabric }, (id) => catalog.data?.designs.find((d) => d.id === id)?.name ?? '?')
  // A GSM or fabric filter appears only when this category really has more than one to choose between.
  const options = (table: Spec, key: 'gsm' | 'fabric') => {
    if (!needsSpec(tables, table, category)) return []
    const ids = new Set(lines.filter((l) => categoryOfLine(tables, l.variant) === category).map((l) => l[key]))
    ids.delete(noneId(tables, table))
    return ids.size > 1 ? (tables[table] ?? []).filter((r) => ids.has(r.id)) : []
  }
  const gsms = options('gsm_options', 'gsm'), fabrics = options('fabrics', 'fabric')
  const stats: [string, number, string][] = [
    ['Available now', view.totals.available, ''],
    ['Reserved for orders', view.totals.reserved, ''],
    ['On the way', view.totals.inbound, ''],
    ['Ready-made to sell', ready.reduce((n, p) => n + Math.max(0, p.available), 0), ''],
    ['Short for orders', view.totals.short, view.totals.short ? ' stat--danger' : ''],
  ]

  return (
    <section className="stack stock-overview" aria-labelledby="ov-title">
      <h2 id="ov-title">Stock overview <InfoTip label="About stock overview">Blank garments you can still sell: on hand minus what open orders have reserved. "Coming" is already on a purchase order, so you do not need to buy it again.</InfoTip></h2>
      {categories.length === 0 ? <EmptyState title="No categories yet" /> : (
        <>
          <nav aria-label="Category"><ul className="tabs">
            {categories.map((p) => <li key={p.id}><button type="button" className="btn" aria-pressed={category === p.id} onClick={() => { setPicked(p.id); setGsm(''); setFabric('') }}>{String(p.name)}</button></li>)}
          </ul></nav>
          <div className="inline-form">
            {gsms.length > 0 && <div className="field"><label htmlFor="ov-gsm">GSM</label>
              <select id="ov-gsm" value={gsm} onChange={(e) => setGsm(e.target.value)}><option value="">All</option>{gsms.map((r) => <option key={r.id} value={r.id}>{String(r.label)}</option>)}</select></div>}
            {fabrics.length > 0 && <div className="field"><label htmlFor="ov-fabric">Fabric</label>
              <select id="ov-fabric" value={fabric} onChange={(e) => setFabric(e.target.value)}><option value="">All</option>{fabrics.map((r) => <option key={r.id} value={r.id}>{String(r.name)}</option>)}</select></div>}
            <label className="check"><input type="checkbox" checked={everything} onChange={(e) => setEverything(e.target.checked)} /> Show colours, sizes and types never stocked</label>
          </div>
          <dl className="stat-strip">{stats.map(([label, n, cls]) => <div key={label} className={`stat${cls}`}><dt className="stat__label">{label}</dt><dd className="stat__value">{n}</dd></div>)}</dl>
          {view.grids.length === 0 || view.sizes.length === 0 ? <EmptyState title="Nothing stocked here yet">Receive stock for this category, or tick the box above to see every colour and size.</EmptyState> : (
            <>
              <p className="stock-legend muted" aria-label="Cell colours">
                <span className="stock-grid__cell--ok">In stock</span><span className="stock-grid__cell--low">At or below alert</span><span className="stock-grid__cell--none">None left</span><span className="stock-grid__cell--short">Orders waiting</span>
              </p>
              {view.all && <GridCard grid={view.all} sizes={view.sizes} />}
              {view.grids.map((g) => <GridCard key={g.id} grid={g} sizes={view.sizes} />)}
            </>
          )}
          {ready.length > 0 && <ReadyCard pieces={ready} />}
        </>
      )}
    </section>
  )
}
