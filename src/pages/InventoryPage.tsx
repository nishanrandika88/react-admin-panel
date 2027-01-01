import { useMemo, useState, type FormEvent } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useIsAdmin } from '../catalog/api'
import { EmptyState, ErrorState, LoadingState } from '../components/StateViews'
import { useReceiveStock, useStock, useStockMutation } from '../inventory/api'
import { AvailabilityPanel, describeAvailability } from '../inventory/AvailabilityPanel'
import { useCatalog, useTransferMovement, type Availability } from '../products/api'
import { StockItemPicker } from '../inventory/StockItemPicker'
import { StockOverview } from '../inventory/StockOverview'
import { blankKey, describeKey, keyColumns, keyComplete, keyFromRow, KIND_LABEL, lowStockRows, stockRows, type Kind, type StockKey } from '../inventory/stock'
import { formatMinor } from '../lib/money'
import { todayIn, useShopSettings } from '../orders/api'
import { parseMoney } from '../orders/totals'
import { useReference, type RefData, type Row } from '../reference/api'
import { InfoTip } from '../components/InfoTip'
import { PackagePlus, SlidersHorizontal } from 'lucide-react'
import { TableCard } from '../components/TableCard'
import { Paged } from '../components/usePaged'

type Tab = 'overview' | 'levels' | 'availability' | 'receive' | 'adjust' | 'history'
const TAB_LABEL: Record<Tab, string> = { overview: 'Stock overview', levels: 'Stock levels', availability: 'Availability', receive: 'Receive stock', adjust: 'Adjust stock', history: 'History' }

/** One item of a delivery that has been queued but not saved yet. */
interface Line { id: string; prints: boolean; kind: Kind; label: string; qty: number; unit: number | null; columns: Record<string, unknown> }
const supplierFlag = (prints: boolean, kind: Kind) => prints ? 'supplies_prints' : kind === 'blank' ? 'supplies_products' : 'supplies_packing'

function MoveForm({ type, data, today, initial, startWithPrints = false, initialPrint }: { type: 'receipt' | 'adjustment'; data: RefData; today: string; initial: StockKey; startWithPrints?: boolean; initialPrint?: { design: string; size: string } }) {
  const m = useStockMutation()
  const receive = useReceiveStock()
  const [lines, setLines] = useState<Line[]>([])
  const [key, setKey] = useState<StockKey>(initial)
  const [qty, setQty] = useState('')
  const [cost, setCost] = useState('')
  const [supplier, setSupplier] = useState('')
  const [date, setDate] = useState(today)
  const [note, setNote] = useState('')
  const [reason, setReason] = useState('')
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [serverError, setServerError] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)
  // Prints are counted by artwork + print size (their own table), so they get their own two fields in the same form
  const [prints, setPrints] = useState(startWithPrints)
  const [design, setDesign] = useState(initialPrint?.design ?? ''), [printSize, setPrintSize] = useState(initialPrint?.size ?? '')
  const cat = useCatalog()
  const printMove = useTransferMovement()
  const t = data.tables
  const artwork = cat.data?.designs.find((x) => x.id === design)
  const printSizes = (t.print_sizes ?? []).filter((x) => !x.archived_at)
  const digits = data.settings.currency_minor_digits
  const suppliers = useMemo(() => {
    const flags = [supplierFlag(prints, key.kind), ...lines.map((l) => supplierFlag(l.prints, l.kind))]
    const all = (t.suppliers ?? []).filter((s) => !s.archived_at || s.id === supplier)
    const fit = all.filter((s) => flags.some((f) => s[f] === true) || s.id === supplier)
    return fit.length ? fit : all           // no supplier is flagged for this kind yet: offer them all
  }, [t.suppliers, key.kind, prints, supplier, lines])

  const printName = () => `${String(artwork?.name ?? 'prints')} prints (${String(printSizes.find((x) => x.id === printSize)?.name ?? '')})`
  /** Checks the item, quantity and cost fields. Returns the queued-line form of them, or null with the errors to show. */
  const readItem = (err: Record<string, string>): Line | null => {
    if (prints) { if (!design || !printSize) err.item = 'Choose the artwork and the print size.' }
    else if (!keyComplete(key)) err.item = 'Choose every field for the item.'
    const q = /^-?\d{1,7}$/.test(qty.trim()) ? Number(qty) : NaN
    if (Number.isNaN(q) || q === 0) err.qty = type === 'receipt' ? 'Enter how many arrived (a whole number, 1 or more).' : 'Enter the change as a whole number, e.g. -3 or 5.'
    else if (type === 'receipt' && q < 0) err.qty = 'Enter how many arrived (a whole number, 1 or more).'
    let unit: number | null = null
    if (type === 'receipt' && cost.trim() !== '') { unit = parseMoney(cost, digits); if (unit === null) err.cost = 'Enter the cost per unit as 0 or more, e.g. 150.00.' }
    if (err.item || err.qty || err.cost) return null
    return { id: crypto.randomUUID(), prints, kind: key.kind, qty: q, unit,
      label: prints ? printName() : describeKey(key, t),
      columns: prints ? { design_id: design, print_size_id: printSize } : keyColumns(key, t) }
  }
  const rowOf = (l: Line) => ({ ...l.columns, movement_type: type, quantity: l.qty, moved_on: date,
    supplier_id: type === 'receipt' && supplier ? supplier : null, unit_cost_minor: l.unit,
    reason: type === 'adjustment' ? reason.trim() : null, note: note.trim() || null })

  const addToList = () => {
    setDone(null); setServerError(null)
    const err: Record<string, string> = {}
    const line = readItem(err)
    setErrors(err)
    if (!line) return
    setLines((x) => [...x, line])
    setQty(''); setCost('')
    // keep what the next item is likely to share (type, colour, artwork); clear what usually differs
    if (prints) setPrintSize('')
    else setKey(key.kind === 'blank' ? { ...key, size_id: '' } : blankKey(key.kind))
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault(); setDone(null); setServerError(null)
    const err: Record<string, string> = {}
    // with a list, the fields above count as one more item only when something was filled in for it
    const useFields = lines.length === 0 || qty.trim() !== '' || cost.trim() !== '' || (prints ? !!(design && printSize) : keyComplete(key))
    const current = useFields ? readItem(err) : null
    if (type === 'adjustment' && reason.trim() === '') err.reason = 'Enter a reason for the adjustment.'
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date > today) err.date = 'Enter a valid date that is not in the future.'
    setErrors(err)
    if (Object.keys(err).length) return
    const all = current ? [...lines, current] : lines
    const saved: Line[] = []
    try {
      if (type === 'receipt') {
        for (const isPrint of [false, true]) {
          const part = all.filter((l) => l.prints === isPrint)
          if (!part.length) continue
          await receive.mutateAsync({ table: isPrint ? 'transfer_movements' : 'stock_movements', rows: part.map(rowOf) })
          saved.push(...part)
        }
      } else if (current) {
        if (current.prints) await printMove.mutateAsync({ design_id: design, print_size_id: printSize, ...rowOf(current) })
        else await m.mutateAsync({ op: 'move', values: rowOf(current) })
        saved.push(current)
      }
      const named = saved.map((l) => `${type === 'adjustment' && l.qty > 0 ? '+' : ''}${l.qty} × ${l.label}`).join(', ')
      setDone(`${type === 'receipt' ? 'Received' : 'Adjusted'} ${saved.length > 1 ? `${saved.length} items: ` : ''}${named}.`)
      setLines([]); setQty(''); setCost(''); setNote(''); setReason('')
    } catch (x) {
      // garments/packing and prints are two tables: if only the second failed, keep just the unsaved lines
      if (saved.length) {
        setLines(all.filter((l) => !saved.includes(l))); setQty(''); setCost('')
        setServerError(`${saved.length} ${saved.length === 1 ? 'item was' : 'items were'} saved. The rest were not: ${(x as Error).message}`)
      } else setServerError((x as Error).message)
    }
  }
  const saving = m.isPending || printMove.isPending || receive.isPending
  const f = (id: string, label: string, value: string, set: (v: string) => void, extra: Record<string, string> = {}, hint?: string) => (
    <div className="field">
      <div className="field__label"><label htmlFor={id}>{label}</label>{hint && <InfoTip label="More information">{hint}</InfoTip>}</div>
      <input id={id} value={value} autoComplete="off" aria-invalid={errors[id] ? true : undefined} onChange={(e) => { set(e.target.value); setDone(null) }} {...extra} />
      {errors[id] && <div className="field__error">{errors[id]}</div>}
    </div>
  )
  return (
    <form noValidate onSubmit={(e) => void submit(e)} className="card stack" aria-label={TAB_LABEL[type === 'receipt' ? 'receive' : 'adjust']}>
      <h2 className="form-title">{type === 'receipt' ? 'Record a delivery' : 'Correct a stock count'} <InfoTip label="About this form">{type === 'receipt'
        ? 'Record what arrived. Buying more of something you already stock adds to the same stock line; you never add the item again.'
        : 'Correct the count for a loss, damage or a miscount. The change and your reason are kept in the history.'}</InfoTip></h2>
      <div className="form-grid form-grid--3">
        <div className="field"><label htmlFor="stock-type">Stock type</label>
          <select id="stock-type" value={prints ? 'prints' : key.kind} onChange={(e) => { setDone(null); if (e.target.value === 'prints') setPrints(true); else { setPrints(false); setKey(blankKey(e.target.value as Kind)) } }}>
            {(Object.keys(KIND_LABEL) as Kind[]).map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}<option value="prints">Prints (by artwork)</option>
          </select></div>
        {prints && <>
          <div className="field"><label htmlFor="mv-design">Artwork</label>
            <select id="mv-design" value={design} onChange={(e) => { setDesign(e.target.value); setPrintSize(''); setDone(null) }}><option value="">Choose…</option>{(cat.data?.designs ?? []).filter((x) => !x.archived_at).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></div>
          <div className="field"><label htmlFor="mv-psize">Print size</label>
            <select id="mv-psize" value={printSize} disabled={!design} onChange={(e) => { setPrintSize(e.target.value); setDone(null) }}><option value="">Choose…</option>{printSizes.map((x) => <option key={x.id} value={x.id}>{String(x.name)}</option>)}</select></div>
        </>}
      </div>
      {!prints && <StockItemPicker hideKind value={key} onChange={(k) => { setKey(k); setDone(null) }} tables={t} />}
      {errors.item && <div className="field__error" role="alert">{errors.item}</div>}
      <div className="form-grid form-grid--3">
        {f('qty', type === 'receipt' ? 'Quantity received' : 'Change by (+ or −)', qty, setQty, { inputMode: 'numeric' })}
        {type === 'receipt' && <>
          {f('cost', `Cost per unit (${data.settings.currency_code}, optional)`, cost, setCost, { inputMode: 'decimal' }, 'What you paid, not the customer price.')}
          <div className="field">
            <div className="field__label"><label htmlFor="supplier">Supplier (optional)</label></div>
            <select id="supplier" value={supplier} onChange={(e) => setSupplier(e.target.value)}>
              <option value="">Not recorded</option>{suppliers.map((s) => <option key={s.id} value={s.id}>{String(s.name)}</option>)}
            </select>
          </div>
        </>}
        {type === 'adjustment' && f('reason', 'Reason', reason, setReason)}
        {f('date', 'Date', date, setDate, { type: 'date', max: today })}
        {f('note', 'Note (optional)', note, setNote)}
      </div>
      {type === 'receipt' && <div><button type="button" className="btn" disabled={saving} onClick={addToList}>Add to list</button></div>}
      {lines.length > 0 && (
        <TableCard subtitle={`${lines.length} ${lines.length === 1 ? 'item' : 'items'} to record. Supplier, date and note apply to all of them.`}>
          <table className="cards-on-phone">
            <caption className="sr-only">Items to record</caption>
            <thead><tr><th scope="col">Item</th><th scope="col" className="num">Qty</th><th scope="col" className="num">Cost per unit</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>{lines.map((l) => (
              <tr key={l.id}>
                <th scope="row" data-label="Item">{l.label}</th>
                <td data-label="Qty" className="num">{l.qty}</td>
                <td data-label="Cost per unit" className="num">{l.unit === null ? '—' : formatMinor(l.unit, data.settings.currency_code, digits)}</td>
                <td data-label="Actions"><button type="button" className="btn btn--small" disabled={saving} onClick={() => setLines((x) => x.filter((y) => y.id !== l.id))} aria-label={`Remove ${l.label}`}>Remove</button></td>
              </tr>))}</tbody>
          </table>
        </TableCard>
      )}
      {serverError && <p role="alert" className="form-error">{serverError}</p>}
      {done && <p role="status">{done}</p>}
      <div><button type="submit" className="btn btn--primary" disabled={saving}>{saving ? 'Saving…' : type === 'receipt' ? 'Record receipt' : 'Save adjustment'}</button></div>
    </form>
  )
}

function AlertCell({ stockKeyText, current, isAdmin }: { stockKeyText: string; current: number | null; isAdmin: boolean }) {
  const m = useStockMutation()
  const [edit, setEdit] = useState(false)
  const [v, setV] = useState(String(current ?? 0))
  const [err, setErr] = useState<string | null>(null)
  if (!edit) return <>{current ? current : <span className="muted">Off</span>}{isAdmin && <> <button type="button" className="btn btn--small" onClick={() => setEdit(true)}>Set alert</button></>}</>
  const save = async () => {
    if (!/^\d{1,6}$/.test(v.trim())) return setErr('Whole number, 0 or more.')
    try { await m.mutateAsync({ op: 'alert', stockKey: stockKeyText, minQty: Number(v) }); setEdit(false); setErr(null) } catch (e) { setErr((e as Error).message) }
  }
  return (
    <span className="inline-form">
      <input aria-label="Alert when on hand is at or below" inputMode="numeric" value={v} onChange={(e) => setV(e.target.value)} style={{ width: '5rem' }} />
      <button type="button" className="btn btn--small" onClick={() => void save()}>Save</button>
      <button type="button" className="btn btn--small" onClick={() => setEdit(false)}>Cancel</button>
      {err && <span role="alert" className="field__error">{err}</span>}
    </span>
  )
}

/** A print line's stock key is `transfer:<artwork id>:<print size id>`. */
const printOf = (stockKey: string): { design: string; size: string } => { const [, design = '', size = ''] = stockKey.split(':'); return { design, size } }

export function InventoryPage() {
  const ref = useReference()
  const stock = useStock()
  const cat = useCatalog()
  const settings = useShopSettings()
  const isAdmin = useIsAdmin()
  // The dashboard links here with ?kind=blank|print|packing&low=1; those open the line list, otherwise the overview comes first
  const [sp, setSp] = useSearchParams()
  const [tab, setTab] = useState<Tab>(sp.has('kind') || sp.has('low') ? 'levels' : 'overview')
  const kindParam = sp.get('kind')
  const [kind, setKind] = useState<Kind>(kindParam === 'blank' || kindParam === 'packing' ? kindParam : 'blank')
  const lowOnly = sp.get('low') === '1'
  const showAll = () => setSp((p) => { const n = new URLSearchParams(p); n.delete('low'); return n }, { replace: true })
  const [showTransfers, setShowTransfers] = useState(kindParam === 'print')
  const [prefill, setPrefill] = useState<StockKey>(blankKey('blank'))
  const [printsPrefill, setPrintsPrefill] = useState(false)
  const [printPrefill, setPrintPrefill] = useState<{ design: string; size: string } | undefined>()
  const [formKey, setFormKey] = useState(0)

  if (ref.isPending || stock.isPending || settings.isPending) return <><h1>Inventory</h1><LoadingState label="Loading stock…" /></>
  if (ref.isError || stock.isError || settings.isError) return <><h1>Inventory</h1><ErrorState message="Could not load stock. Check your connection and try again." onRetry={() => { void ref.refetch(); void stock.refetch(); void settings.refetch() }} /></>

  const data = ref.data
  const t = data.tables
  const today = todayIn(settings.data.timezone)
  const money = (n: number) => formatMinor(n, data.settings.currency_code, data.settings.currency_minor_digits)
  const tabs: Tab[] = isAdmin ? ['overview', 'levels', 'availability', 'receive', 'adjust', 'history'] : ['overview', 'levels', 'availability', 'receive', 'history']
  const go = (to: Tab, k: StockKey, prints = false, print?: { design: string; size: string }) => { setPrefill(k); setPrintsPrefill(prints); setPrintPrefill(print); setFormKey((n) => n + 1); setTab(to) }

  const designName = (id: string) => cat.data?.designs.find((d) => d.id === id)?.name ?? '?'
  const tz = settings.data.timezone
  // deliveries and adjustments, plus every time a dispatched order used stock, newest first
  const history = [
    ...stock.data.movements.map((m) => ({ id: `m${String(m.id)}`, at: String(m.created_at ?? m.moved_on), m, u: null as Row | null })),
    ...stock.data.usage.map((u) => ({ id: `u${String(u.id)}`, at: String(u.resolved_at), m: null as Row | null, u })),
  ].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 200)
  const transferRows = stock.data.transfers.map((r) => ({ key: String(r.stock_key), label: describeAvailability({ stock_key: String(r.stock_key), kind: 'transfer' } as Availability, t, designName), onHand: Number(r.on_hand), reserved: Number(r.reserved) }))
    .sort((a, b) => a.label.localeCompare(b.label))
  const allRows = stockRows(stock.data.levels, stock.data.alerts, kind, t)
  const rows = lowOnly ? lowStockRows(allRows) : allRows

  return (
    <>
      <div className="page-head"><h1>Inventory <InfoTip label="About inventory">Stock on hand = what you received + adjustments − what orders use. An order sets stock aside (Reserved) when it is created and uses it up when it is dispatched; cancelling puts it back. Extra packing on an order comes off straight away. History lists each use.</InfoTip></h1></div>
      <nav aria-label="Inventory sections"><ul className="tabs">
        {tabs.map((x) => <li key={x}><button type="button" className="btn" aria-pressed={tab === x} onClick={() => go(x, blankKey(kind), showTransfers)}>{TAB_LABEL[x]}</button></li>)}
      </ul></nav>

      {tab === 'levels' && (
        <section className="stack" aria-labelledby="lv-title">
          <h2 id="lv-title">Stock levels</h2>
          <nav aria-label="Stock type"><ul className="tabs">
            {(Object.keys(KIND_LABEL) as Kind[]).map((k) => <li key={k}><button type="button" className="btn" aria-pressed={!showTransfers && kind === k} onClick={() => { setShowTransfers(false); setKind(k) }}>{KIND_LABEL[k]}</button></li>)}
            <li><button type="button" className="btn" aria-pressed={showTransfers} onClick={() => setShowTransfers(true)}>Prints (by artwork)</button></li>
          </ul></nav>
          {showTransfers && (
            transferRows.length === 0 ? <EmptyState title="No prints in stock yet">Prints are counted per artwork and print size. Add them with Receive stock (Stock type: Prints) or receive them on a purchase order.</EmptyState> : (
              <Paged rows={transferRows}>{(page, footer) => (
              <TableCard subtitle={`${transferRows.length} ${transferRows.length === 1 ? 'line' : 'lines'}`} footer={footer}>
                <table className="cards-on-phone">
                  <caption className="sr-only">Prints by artwork and size</caption>
                  <thead><tr><th scope="col">Item</th><th scope="col" className="num">On hand</th><th scope="col" className="num">Reserved</th><th scope="col" className="num">Available</th><th scope="col">Actions</th></tr></thead>
                  <tbody>{page.map((x) => (
                    <tr key={x.key}>
                      <th scope="row" data-label="Item">{x.label}</th>
                      <td data-label="On hand" className="num"><strong>{x.onHand}</strong></td>
                      <td data-label="Reserved" className="num">{x.reserved}</td>
                      <td data-label="Available" className="num">{x.onHand - x.reserved} {x.onHand - x.reserved < 0 && <span className="badge badge--danger">Short</span>}</td>
                      <td data-label="Actions"><span className="row-actions">
                        <button type="button" className="btn btn--small btn--soft-success" onClick={() => go('receive', blankKey(kind), true, printOf(x.key))} aria-label={`Receive stock for ${x.label}`}><PackagePlus size={14} aria-hidden="true" />Receive</button>
                        {isAdmin && <button type="button" className="btn btn--small btn--soft-info" onClick={() => go('adjust', blankKey(kind), true, printOf(x.key))} aria-label={`Adjust stock for ${x.label}`}><SlidersHorizontal size={14} aria-hidden="true" />Adjust</button>}
                      </span></td>
                    </tr>))}</tbody>
                </table>
              </TableCard>)}</Paged>
            )
          )}
          {!showTransfers && lowOnly && <p className="notice" role="status">Showing only lines that are short or at/below their alert. <button type="button" className="btn btn--small" onClick={showAll}>Show all lines</button></p>}
          {showTransfers ? null : lowOnly && rows.length === 0 ? <EmptyState title={`No low ${KIND_LABEL[kind].toLowerCase()}`}>Nothing is short or at its alert level.</EmptyState> : rows.length === 0 ? <EmptyState title={`No ${KIND_LABEL[kind].toLowerCase()} in stock yet`}>Use Receive stock when {kind === 'blank' ? 'garments' : 'packing items'} arrive.</EmptyState> : (
            <Paged rows={rows}>{(page, footer) => (
            <TableCard subtitle={`${rows.length} ${rows.length === 1 ? 'line' : 'lines'}`} footer={footer}>
              <table className="cards-on-phone">
                <caption className="sr-only">{KIND_LABEL[kind]} stock</caption>
                <thead><tr><th scope="col">Item</th><th scope="col" className="num">Received</th><th scope="col" className="num">Adjusted</th><th scope="col" className="num">Used by orders</th><th scope="col" className="num">Reserved</th><th scope="col" className="num">On hand</th><th scope="col">Alert at or below</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
                <tbody>
                  {page.map(({ r, key, label, onHand, alertAt, level: lv }) => {
                    return (
                      <tr key={String(r.stock_key)}>
                        <th scope="row" data-label="Item">{label}</th>
                        <td data-label="Received" className="num">{Number(r.received)}</td>
                        <td data-label="Adjusted" className="num">{Number(r.adjusted)}</td>
                        <td data-label="Used by orders" className="num">{Number(r.used)}</td>
                        <td data-label="Reserved" className="num">{Number(r.reserved ?? 0)}</td>
                        <td data-label="On hand" className="num"><strong>{onHand}</strong> {lv === 'short' && <span className="badge badge--danger">Short</span>}{lv === 'low' && <span className="badge badge--warn">Low</span>}</td>
                        <td data-label="Alert"><AlertCell stockKeyText={String(r.stock_key)} current={alertAt} isAdmin={isAdmin} /></td>
                        <td data-label="Actions"><span className="row-actions">
                          <button type="button" className="btn btn--small btn--soft-success" onClick={() => go('receive', key)} aria-label={`Receive stock for ${label}`}><PackagePlus size={14} aria-hidden="true" />Receive</button>
                          {isAdmin && <button type="button" className="btn btn--small btn--soft-info" onClick={() => go('adjust', key)} aria-label={`Adjust stock for ${label}`}><SlidersHorizontal size={14} aria-hidden="true" />Adjust</button>}
                        </span></td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </TableCard>)}</Paged>
          )}
        </section>
      )}

      {tab === 'overview' && <StockOverview tables={t} alerts={stock.data.alerts} />}

      {tab === 'availability' && <AvailabilityPanel tables={t} />}

      {tab === 'receive' && <MoveForm key={`r${formKey}`} type="receipt" data={data} today={today} initial={prefill} startWithPrints={printsPrefill} initialPrint={printPrefill} />}
      {tab === 'adjust' && isAdmin && <MoveForm key={`a${formKey}`} type="adjustment" data={data} today={today} initial={prefill} startWithPrints={printsPrefill} initialPrint={printPrefill} />}

      {tab === 'history' && (
        <section className="stack" aria-labelledby="hi-title">
          <h2 id="hi-title">History</h2>
          {history.length === 0 ? <EmptyState title="Nothing recorded yet" /> : (
            <Paged rows={history}>{(page, footer) => (
            <TableCard subtitle={`${history.length} entries`} footer={footer}>
              <table className="cards-on-phone">
                <caption className="sr-only">Stock deliveries, adjustments and use by orders, newest first</caption>
                <thead><tr><th scope="col">Date</th><th scope="col">Type</th><th scope="col">Item</th><th scope="col" className="num">Qty</th><th scope="col">Supplier</th><th scope="col" className="num">Cost per unit</th><th scope="col">Reason / note</th></tr></thead>
                <tbody>
                  {page.map(({ id, m, u }) => m ? (
                    <tr key={id}>
                      <td data-label="Date">{String(m.moved_on)}</td>
                      <td data-label="Type">{m.movement_type === 'receipt' ? 'Received' : 'Adjustment'}</td>
                      <td data-label="Item">{m.kind === 'transfer' || m.kind === 'finished' ? describeAvailability({ stock_key: String(m.stock_key), kind: String(m.kind) } as Availability, t, designName) : describeKey(keyFromRow(m), t)}</td>
                      <td data-label="Qty" className="num">{Number(m.quantity) > 0 ? '+' : ''}{String(m.quantity)}</td>
                      <td data-label="Supplier">{m.supplier_id ? String(t.suppliers?.find((s) => s.id === m.supplier_id)?.name ?? '—') : '—'}</td>
                      <td data-label="Cost per unit" className="num">{m.unit_cost_minor === null ? '—' : money(Number(m.unit_cost_minor))}</td>
                      <td data-label="Reason / note">{[m.reason, m.note].filter(Boolean).join(' · ') || '—'}</td>
                    </tr>
                  ) : u && (
                    <tr key={id}>
                      <td data-label="Date">{todayIn(tz, new Date(String(u.resolved_at)))}</td>
                      <td data-label="Type">Used by order</td>
                      <td data-label="Item">{describeAvailability({ stock_key: String(u.stock_key), kind: String(u.kind) } as Availability, t, designName)}</td>
                      <td data-label="Qty" className="num">−{String(u.quantity)}</td>
                      <td data-label="Supplier">—</td>
                      <td data-label="Cost per unit" className="num">—</td>
                      <td data-label="Reason / note">{(u.orders as { display_id?: string } | null)?.display_id ?? 'An order'} was dispatched</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableCard>)}</Paged>
          )}
          {history.length >= 200 && <p className="muted">Showing the latest 200 entries.</p>}
        </section>
      )}
    </>
  )
}
