import { useState, type FormEvent } from 'react'
import { PackageCheck, Plus } from 'lucide-react'
import { useIsAdmin } from '../catalog/api'
import { EmptyState, ErrorState, LoadingState } from '../components/StateViews'
import { InfoTip } from '../components/InfoTip'
import { TableCard } from '../components/TableCard'
import { formatMinor } from '../lib/money'
import { todayIn, useShopSettings } from '../orders/api'
import { parseMoney } from '../orders/totals'
import { useCatalog } from '../products/api'
import { usePurchasing, usePurchasingWrite, type LineInput, type PurchaseLine, type PurchaseOrder } from '../purchasing/api'
import { PaymentsPanel } from '../purchasing/PaymentsPanel'
import { ItemShapePicker } from '../purchasing/ItemShapePicker'
import { describeShape, emptyShape, PO_STATUS_LABEL, shapeComplete, shapeFromRow, shapeKey, shapeToDb, type ItemShape } from '../purchasing/items'
import { useReference, type RefData, type Row } from '../reference/api'

type View = { kind: 'list' } | { kind: 'new' } | { kind: 'edit' | 'detail'; id: string } | { kind: 'items' }
const STATUSES = ['all', 'draft', 'ordered', 'partly_received', 'received', 'cancelled'] as const

interface Ctx { data: RefData; designs: { id: string; name: string; archived_at: string | null; code: string; description: string | null; print_type_id: string | null }[]; items: Row[]; money: (n: number) => string; digits: number }
const supplierName = (c: Ctx, id: string) => String(c.data.tables.suppliers?.find((s) => s.id === id)?.name ?? '—')

function Err({ msg }: { msg: string | null }) { return msg ? <p role="alert" className="field-error">{msg}</p> : null }

// ------------------------------------------------------------------ editor (draft)
interface DraftLine { shape: ItemShape; qty: string; cost: string; code: string }
const blankLine = (): DraftLine => ({ shape: emptyShape('packing'), qty: '', cost: '', code: '' })

function PoEditor({ ctx, po, lines, onDone }: { ctx: Ctx; po: PurchaseOrder | null; lines: PurchaseLine[]; onDone: (id: string | null) => void }) {
  const w = usePurchasingWrite()
  const [clientKey] = useState(() => crypto.randomUUID())
  const [supplier, setSupplier] = useState(po?.supplier_id ?? '')
  const [expected, setExpected] = useState(po?.expected_on ?? '')
  const [note, setNote] = useState(po?.note ?? '')
  const [rows, setRows] = useState<DraftLine[]>(() => lines.length
    ? lines.map((l) => ({ shape: shapeFromRow(l), qty: String(l.quantity), cost: (l.unit_cost_minor / 10 ** ctx.digits).toFixed(ctx.digits), code: l.supplier_code ?? '' }))
    : [blankLine()])
  const [err, setErr] = useState<string | null>(null)
  const t = ctx.data.tables

  const patch = (i: number, p: Partial<DraftLine>) => setRows((r) => r.map((x, j) => (j === i ? { ...x, ...p } : x)))
  /** Picking an item fills the supplier's code and last agreed cost when we have them. The user can still change both. */
  const pick = (i: number, shape: ItemShape) => {
    const hit = shapeComplete(shape) ? ctx.items.find((s) => !s.archived_at && s.supplier_id === supplier && s.stock_key === shapeKey(shape)) : undefined
    setRows((r) => r.map((x, j) => (j !== i ? x : {
      ...x, shape,
      code: hit?.supplier_code ? String(hit.supplier_code) : x.code,
      cost: hit && hit.unit_cost_minor != null && x.cost === '' ? (Number(hit.unit_cost_minor) / 10 ** ctx.digits).toFixed(ctx.digits) : x.cost,
    })))
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault(); setErr(null)
    if (!supplier) return setErr('Choose the supplier.')
    const out: LineInput[] = []
    for (const [i, r] of rows.entries()) {
      if (!shapeComplete(r.shape)) return setErr(`Line ${i + 1}: choose every field for the item.`)
      const q = /^\d{1,7}$/.test(r.qty.trim()) ? Number(r.qty) : 0
      if (q < 1) return setErr(`Line ${i + 1}: enter a whole quantity of 1 or more.`)
      const c = parseMoney(r.cost, ctx.digits)
      if (c === null) return setErr(`Line ${i + 1}: enter the cost per unit, e.g. 150.00.`)
      out.push({ shape: r.shape, quantity: q, unit_cost_minor: c, supplier_code: r.code })
    }
    try {
      const id = await w.mutateAsync({ op: 'save', id: po?.id ?? null, order: { supplier_id: supplier, expected_on: expected, note }, lines: out, clientKey })
      onDone(id)
    } catch (x) { setErr((x as Error).message) }
  }

  const total = rows.reduce((s, r) => { const c = parseMoney(r.cost, ctx.digits); const q = Number(r.qty); return s + (c !== null && q > 0 ? c * q : 0) }, 0)
  const sup = (t.suppliers ?? []).filter((s) => !s.archived_at || s.id === supplier)

  return (
    <form className="stack" onSubmit={submit} noValidate aria-label={po ? `Edit ${po.display_id}` : 'New purchase order'}>
      <div className="form-grid form-grid--3">
        <div className="field"><label htmlFor="po-sup">Supplier</label>
          <select id="po-sup" value={supplier} onChange={(e) => setSupplier(e.target.value)}><option value="">Choose…</option>{sup.map((s) => <option key={String(s.id)} value={String(s.id)}>{String(s.name)}</option>)}</select></div>
        <div className="field"><label htmlFor="po-exp">Expected on (optional)</label><input id="po-exp" type="date" value={expected} onChange={(e) => setExpected(e.target.value)} /></div>
        <div className="field"><label htmlFor="po-note">Note (optional)</label><input id="po-note" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} /></div>
      </div>
      {rows.map((r, i) => (
        <fieldset key={i} className="card stack"><legend>Item {i + 1}</legend>
          <ItemShapePicker value={r.shape} tables={t} designs={ctx.designs} onChange={(s) => pick(i, s)} />
          <div className="form-grid form-grid--3">
            <div className="field"><label htmlFor={`q${i}`}>Quantity</label><input id={`q${i}`} inputMode="numeric" value={r.qty} onChange={(e) => patch(i, { qty: e.target.value })} /></div>
            <div className="field"><label htmlFor={`c${i}`}>{`Cost per unit (${ctx.data.settings.currency_code})`}</label><input id={`c${i}`} inputMode="decimal" value={r.cost} onChange={(e) => patch(i, { cost: e.target.value })} /></div>
            <div className="field"><label htmlFor={`k${i}`}>Supplier code (optional)</label><input id={`k${i}`} value={r.code} maxLength={60} onChange={(e) => patch(i, { code: e.target.value })} /></div>
          </div>
          {rows.length > 1 && <button type="button" className="btn" onClick={() => setRows((x) => x.filter((_, j) => j !== i))}>Remove item {i + 1}</button>}
        </fieldset>
      ))}
      <div><button type="button" className="btn" onClick={() => setRows((r) => [...r, blankLine()])}><Plus size={16} aria-hidden="true" /> Add another item</button></div>
      <p><strong>Total: {ctx.money(total)}</strong></p>
      <Err msg={err} />
      <div className="row">
        <button type="submit" className="btn btn--primary" disabled={w.isPending}>{w.isPending ? 'Saving…' : 'Save draft'}</button>
        <button type="button" className="btn" onClick={() => onDone(po?.id ?? null)}>Cancel</button>
      </div>
    </form>
  )
}

// ------------------------------------------------------------------ detail, receive, actions
function PoDetail({ ctx, po, lines, receipts, isAdmin, today, go }: { ctx: Ctx; po: PurchaseOrder; lines: PurchaseLine[]; receipts: { id: string; display_id: string; received_on: string; note: string | null; purchase_id: string }[]; isAdmin: boolean; today: string; go: (v: View) => void }) {
  const w = usePurchasingWrite()
  const [err, setErr] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)
  const [reason, setReason] = useState('')
  const [panel, setPanel] = useState<'' | 'cancel' | 'close'>('')
  const [recv, setRecv] = useState<Record<string, string>>({})
  const [date, setDate] = useState(today)
  const [rnote, setRnote] = useState('')
  const [clientKey, setClientKey] = useState(() => crypto.randomUUID())
  const t = ctx.data.tables
  const open = po.status === 'ordered' || po.status === 'partly_received'
  const outstanding = (l: PurchaseLine) => l.quantity - l.received_qty
  const run = async (op: Parameters<typeof w.mutateAsync>[0], ok: string) => {
    setErr(null); setDone(null)
    try { await w.mutateAsync(op); setDone(ok); return true } catch (x) { setErr((x as Error).message); return false }
  }

  const receive = async (e: FormEvent) => {
    e.preventDefault()
    const out: { purchase_line_id: string; quantity: number }[] = []
    for (const l of lines) {
      const raw = (recv[l.id] ?? String(outstanding(l))).trim()
      if (raw === '' || raw === '0') continue
      if (!/^\d{1,7}$/.test(raw)) return setErr('Enter received quantities as whole numbers.')
      if (Number(raw) > outstanding(l)) return setErr(`You cannot receive more than is still outstanding (line ${l.line_no}: ${outstanding(l)}).`)
      out.push({ purchase_line_id: l.id, quantity: Number(raw) })
    }
    if (!out.length) return setErr('Enter how many arrived on at least one line.')
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date > today) return setErr('Enter a valid date that is not in the future.')
    if (await run({ op: 'receive', id: po.id, lines: out, receivedOn: date, note: rnote, clientKey }, `Received ${out.reduce((s, x) => s + x.quantity, 0)} items. Stock is updated.`)) { setRecv({}); setRnote(''); setClientKey(crypto.randomUUID()) }
  }

  return (
    <div className="stack">
      <div className="page-head">
        <h2>{po.display_id} · {supplierName(ctx, po.supplier_id)}</h2>
        <span className="badge">{PO_STATUS_LABEL[po.status] ?? po.status}</span>
      </div>
      <p>{po.expected_on ? `Expected ${po.expected_on}. ` : ''}Total {ctx.money(po.total_minor)}.{po.note ? ` ${po.note}` : ''}</p>
      {po.status === 'cancelled' && <p>Cancelled: {po.cancel_reason}</p>}
      {po.closed_short && <p>Closed short: {po.closed_reason}</p>}
      <TableCard title="Items">
        <table>
          <thead><tr><th>#</th><th>Item</th><th>Supplier code</th><th>Ordered</th><th>Received</th><th>Outstanding</th><th>Cost each</th></tr></thead>
          <tbody>{lines.map((l) => (
            <tr key={l.id}>
              <td data-label="#">{l.line_no}</td>
              <td data-label="Item">{describeShape(shapeFromRow(l), t, ctx.designs)}</td>
              <td data-label="Supplier code">{l.supplier_code ?? '—'}</td>
              <td data-label="Ordered">{l.quantity}</td><td data-label="Received">{l.received_qty}</td><td data-label="Outstanding">{outstanding(l)}</td>
              <td data-label="Cost each">{ctx.money(l.unit_cost_minor)}</td>
            </tr>))}</tbody>
        </table>
      </TableCard>

      {po.status === 'draft' && isAdmin && (
        <div className="row">
          <button type="button" className="btn" onClick={() => go({ kind: 'edit', id: po.id })}>Edit draft</button>
          <button type="button" className="btn btn--primary" disabled={w.isPending} onClick={() => void run({ op: 'place', id: po.id }, 'Placed. The quantities now show as inbound; stock does not change until the goods arrive.')}>Place order with supplier</button>
        </div>
      )}
      {open && (
        <form className="card stack" onSubmit={receive} aria-label="Receive goods" noValidate>
          <h3>Receive goods <InfoTip label="About receiving">Stock only goes up here, when the goods actually arrive. Receive part now and the rest later if you like.</InfoTip></h3>
          <table>
            <thead><tr><th>Item</th><th>Outstanding</th><th>Arrived now</th></tr></thead>
            <tbody>{lines.filter((l) => outstanding(l) > 0).map((l) => (
              <tr key={l.id}>
                <td data-label="Item">{describeShape(shapeFromRow(l), t, ctx.designs)}</td>
                <td data-label="Outstanding">{outstanding(l)}</td>
                <td data-label="Arrived now"><input aria-label={`Arrived now, line ${l.line_no}`} inputMode="numeric" value={recv[l.id] ?? String(outstanding(l))} onChange={(e) => setRecv((r) => ({ ...r, [l.id]: e.target.value }))} /></td>
              </tr>))}</tbody>
          </table>
          <div className="form-grid form-grid--3">
            <div className="field"><label htmlFor="rc-date">Received on</label><input id="rc-date" type="date" max={today} value={date} onChange={(e) => setDate(e.target.value)} /></div>
            <div className="field"><label htmlFor="rc-note">Note (optional)</label><input id="rc-note" value={rnote} maxLength={300} onChange={(e) => setRnote(e.target.value)} /></div>
          </div>
          <div><button type="submit" className="btn btn--primary" disabled={w.isPending}><PackageCheck size={16} aria-hidden="true" /> {w.isPending ? 'Saving…' : 'Receive these items'}</button></div>
        </form>
      )}
      {isAdmin && (po.status === 'draft' || po.status === 'ordered' || po.status === 'partly_received') && (
        <div className="stack">
          <div className="row">
            {po.status !== 'partly_received' && <button type="button" className="btn" aria-pressed={panel === 'cancel'} onClick={() => setPanel(panel === 'cancel' ? '' : 'cancel')}>Cancel this order</button>}
            {po.status === 'partly_received' && <button type="button" className="btn" aria-pressed={panel === 'close'} onClick={() => setPanel(panel === 'close' ? '' : 'close')}>Close short</button>}
          </div>
          {panel && (
            <div className="card stack">
              <div className="field"><label htmlFor="po-reason">{panel === 'cancel' ? 'Reason for cancelling' : 'Reason for closing short (the rest will not arrive)'}</label>
                <input id="po-reason" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} /></div>
              <div><button type="button" className="btn btn--primary" disabled={w.isPending} onClick={async () => { if (await run({ op: panel === 'cancel' ? 'cancel' : 'close', id: po.id, reason }, panel === 'cancel' ? 'Purchase order cancelled.' : 'Purchase order closed.')) { setPanel(''); setReason('') } }}>
                {panel === 'cancel' ? 'Confirm cancel' : 'Confirm close'}</button></div>
            </div>
          )}
        </div>
      )}
      <Err msg={err} />
      {done && <p role="status">{done}</p>}
      {isAdmin && po.status !== 'draft' && po.status !== 'cancelled' && <PaymentsPanel poId={po.id} today={today} digits={ctx.data.settings.currency_minor_digits} money={ctx.money} />}
      {receipts.length > 0 && (
        <section aria-label="Receipts"><h3>Receipts</h3>
          <ul>{receipts.map((r) => <li key={r.id}>{r.display_id} · {r.received_on}{r.note ? ` · ${r.note}` : ''}</li>)}</ul></section>
      )}
    </div>
  )
}

// ------------------------------------------------------------------ supplier items
function SupplierItems({ ctx }: { ctx: Ctx }) {
  const w = usePurchasingWrite()
  const [supplier, setSupplier] = useState('')
  const [shape, setShape] = useState<ItemShape>(emptyShape('packing'))
  const [code, setCode] = useState('')
  const [cost, setCost] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const t = ctx.data.tables
  const add = async (e: FormEvent) => {
    e.preventDefault(); setErr(null)
    if (!supplier) return setErr('Choose the supplier.')
    if (!shapeComplete(shape)) return setErr('Choose every field for the item.')
    const c = cost.trim() === '' ? null : parseMoney(cost, ctx.digits)
    if (cost.trim() !== '' && c === null) return setErr('Enter the cost as 0 or more, e.g. 150.00.')
    try {
      await w.mutateAsync({ op: 'supplier_item', id: null, values: { supplier_id: supplier, ...shapeToDb(shape), supplier_code: code.trim() || null, unit_cost_minor: c } })
      setCode(''); setCost(''); setShape(emptyShape(shape.kind))
    } catch (x) { setErr((x as Error).message) }
  }
  const live = ctx.items.filter((i) => !i.archived_at)
  return (
    <div className="stack">
      <form className="card stack" onSubmit={add} aria-label="Add supplier item" noValidate>
        <h3>Add a supplier item <InfoTip label="About supplier items">Remember the supplier's own code and your last agreed cost. They fill in automatically on new purchase orders.</InfoTip></h3>
        <div className="field"><label htmlFor="si-sup">Supplier</label>
          <select id="si-sup" value={supplier} onChange={(e) => setSupplier(e.target.value)}><option value="">Choose…</option>{(t.suppliers ?? []).filter((s) => !s.archived_at).map((s) => <option key={String(s.id)} value={String(s.id)}>{String(s.name)}</option>)}</select></div>
        <ItemShapePicker value={shape} onChange={setShape} tables={t} designs={ctx.designs} />
        <div className="form-grid form-grid--3">
          <div className="field"><label htmlFor="si-code">Supplier code</label><input id="si-code" value={code} maxLength={60} onChange={(e) => setCode(e.target.value)} /></div>
          <div className="field"><label htmlFor="si-cost">{`Agreed cost per unit (${ctx.data.settings.currency_code})`}</label><input id="si-cost" inputMode="decimal" value={cost} onChange={(e) => setCost(e.target.value)} /></div>
        </div>
        <Err msg={err} />
        <div><button type="submit" className="btn btn--primary" disabled={w.isPending}>Save supplier item</button></div>
      </form>
      {live.length === 0 ? <EmptyState title="No supplier items yet">Add the codes and costs you use often, to save typing on purchase orders.</EmptyState> : (
        <TableCard title="Supplier items">
          <table>
            <thead><tr><th>Supplier</th><th>Item</th><th>Code</th><th>Cost</th><th /></tr></thead>
            <tbody>{live.map((i) => (
              <tr key={String(i.id)}>
                <td data-label="Supplier">{supplierName(ctx, String(i.supplier_id))}</td>
                <td data-label="Item">{describeShape(shapeFromRow(i), t, ctx.designs)}</td>
                <td data-label="Code">{String(i.supplier_code ?? '—')}</td>
                <td data-label="Cost">{i.unit_cost_minor == null ? '—' : ctx.money(Number(i.unit_cost_minor))}</td>
                <td><button type="button" className="btn" onClick={() => void w.mutateAsync({ op: 'supplier_item', id: String(i.id), values: { archived_at: new Date().toISOString() } }).catch((x: Error) => setErr(x.message))}>Remove</button></td>
              </tr>))}</tbody>
          </table>
        </TableCard>
      )}
    </div>
  )
}

// ------------------------------------------------------------------ page
export function PurchasingPage() {
  const isAdmin = useIsAdmin()
  const ref = useReference(); const pur = usePurchasing(); const cat = useCatalog(); const settings = useShopSettings()
  const [view, setView] = useState<View>({ kind: 'list' })
  const [filter, setFilter] = useState<(typeof STATUSES)[number]>('all')

  if (ref.isPending || pur.isPending || cat.isPending || settings.isPending) return <LoadingState label="Loading purchasing…" />
  if (ref.isError || pur.isError || cat.isError || settings.isError) return <ErrorState message="Could not load purchasing. Check your connection and try again." onRetry={() => { void ref.refetch(); void pur.refetch(); void cat.refetch(); void settings.refetch() }} />

  const s = ref.data.settings
  const ctx: Ctx = { data: ref.data, designs: cat.data.designs, items: pur.data.supplierItems, digits: s.currency_minor_digits, money: (n) => formatMinor(n, s.currency_code, s.currency_minor_digits) }
  const today = todayIn(settings.data.timezone)
  const orders = pur.data.orders.filter((o) => filter === 'all' || o.status === filter)
  const current = view.kind === 'edit' || view.kind === 'detail' ? pur.data.orders.find((o) => o.id === view.id) : undefined
  const linesOf = (id: string) => pur.data.lines.filter((l) => l.purchase_id === id)

  return (
    <>
      <div className="page-head">
        <h1>Purchasing <InfoTip label="About purchasing">A purchase order is a plan: it does not add stock. Stock goes up only when you record goods received. Quantities still to arrive show as inbound under Inventory → Availability.</InfoTip></h1>
        {isAdmin && view.kind === 'list' && <button type="button" className="btn btn--primary" onClick={() => setView({ kind: 'new' })}><Plus size={16} aria-hidden="true" /> New purchase order</button>}
      </div>
      <nav aria-label="Purchasing sections"><ul className="tabs">
        <li><button type="button" className="btn" aria-pressed={view.kind !== 'items'} onClick={() => setView({ kind: 'list' })}>Purchase orders</button></li>
        {isAdmin && <li><button type="button" className="btn" aria-pressed={view.kind === 'items'} onClick={() => setView({ kind: 'items' })}>Supplier items</button></li>}
      </ul></nav>

      {view.kind === 'items' && <SupplierItems ctx={ctx} />}
      {view.kind === 'new' && <PoEditor ctx={ctx} po={null} lines={[]} onDone={(id) => setView(id ? { kind: 'detail', id } : { kind: 'list' })} />}
      {view.kind === 'edit' && current && <PoEditor ctx={ctx} po={current} lines={linesOf(current.id)} onDone={(id) => setView(id ? { kind: 'detail', id } : { kind: 'list' })} />}
      {view.kind === 'detail' && current && (
        <div className="stack">
          <div><button type="button" className="btn" onClick={() => setView({ kind: 'list' })}>← All purchase orders</button></div>
          <PoDetail key={current.id} ctx={ctx} po={current} lines={linesOf(current.id)} receipts={pur.data.receipts.filter((r) => r.purchase_id === current.id)} isAdmin={isAdmin} today={today} go={setView} />
        </div>
      )}
      {view.kind === 'list' && (
        <section className="stack" aria-label="Purchase orders">
          <nav aria-label="Status"><ul className="tabs">{STATUSES.map((x) => <li key={x}><button type="button" className="btn" aria-pressed={filter === x} onClick={() => setFilter(x)}>{x === 'all' ? 'All' : PO_STATUS_LABEL[x]}</button></li>)}</ul></nav>
          {orders.length === 0 ? <EmptyState title="No purchase orders">{isAdmin ? 'Create one when you order stock from a supplier.' : 'Nothing here yet.'}</EmptyState> : (
            <TableCard>
              <table>
                <thead><tr><th>PO</th><th>Supplier</th><th>Status</th><th>Expected</th><th>Total</th><th /></tr></thead>
                <tbody>{orders.map((o) => (
                  <tr key={o.id}>
                    <td data-label="PO">{o.display_id}</td><td data-label="Supplier">{supplierName(ctx, o.supplier_id)}</td>
                    <td data-label="Status">{PO_STATUS_LABEL[o.status] ?? o.status}</td><td data-label="Expected">{o.expected_on ?? '—'}</td>
                    <td data-label="Total">{ctx.money(o.total_minor)}</td>
                    <td><button type="button" className="btn" onClick={() => setView({ kind: 'detail', id: o.id })} aria-label={`Open ${o.display_id}`}>Open</button></td>
                  </tr>))}</tbody>
              </table>
            </TableCard>
          )}
        </section>
      )}
    </>
  )
}
