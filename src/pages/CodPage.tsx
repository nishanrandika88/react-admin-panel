import { useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { useIsAdmin } from '../catalog/api'
import { useRecordRemittance, useCod, type CodOrder } from '../cod/api'
import { EmptyState, ErrorState, LoadingState } from '../components/StateViews'
import { InfoTip } from '../components/InfoTip'
import { TableCard } from '../components/TableCard'
import { Paged } from '../components/usePaged'
import { formatMinor } from '../lib/money'
import { todayIn, useShopSettings } from '../orders/api'
import { parseMoney } from '../orders/totals'
import { DELIVERY_STATUS_LABEL, type DeliveryStatus } from '../orders/types'

type Tab = 'waiting' | 'expected' | 'history'

/** COD reconciliation: cash the courier collected but has not yet paid to you, and what has been paid. */
export function CodPage() {
  const isAdmin = useIsAdmin()
  const cod = useCod(); const settings = useShopSettings(); const rec = useRecordRemittance()
  const [tab, setTab] = useState<Tab>('waiting')
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [ref, setRef] = useState(''); const [date, setDate] = useState(''); const [amount, setAmount] = useState<string | null>(null); const [note, setNote] = useState('')
  const [key, setKey] = useState(() => crypto.randomUUID())
  const [err, setErr] = useState<string | null>(null); const [done, setDone] = useState<string | null>(null)

  if (cod.isPending || settings.isPending) return <LoadingState label="Loading COD cash…" />
  if (cod.isError || settings.isError) return <ErrorState message="Could not load COD cash. Check your connection and try again." onRetry={() => { void cod.refetch(); void settings.refetch() }} />

  const today = todayIn(settings.data.timezone)
  const digits = settings.data.currency_minor_digits
  const money = (n: number, c = settings.data.currency_code) => formatMinor(n, c, digits)
  const waiting = cod.data.open.filter((o) => o.payment_status === 'cod_collected')
  const expected = cod.data.open.filter((o) => o.payment_status === 'cod_expected')
  const chosen = waiting.filter((o) => picked.has(o.id))
  const expectedSum = chosen.reduce((s, o) => s + o.order_total_minor, 0)
  const received = amount ?? (expectedSum / 10 ** digits).toFixed(digits)
  const toggle = (id: string) => setPicked((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n })

  const submit = async (e: FormEvent) => {
    e.preventDefault(); setErr(null); setDone(null)
    const minor = parseMoney(received, digits)
    if (chosen.length === 0) return setErr('Tick the orders this payment covers.')
    if (!ref.trim()) return setErr('Enter the courier statement or bank reference.')
    if (minor === null) return setErr('Enter the amount you actually received, e.g. 4500.00.')
    const on = date || today
    if (on > today) return setErr('Enter a valid date that is not in the future.')
    if (minor !== expectedSum && !note.trim()) return setErr('The amount differs from the order totals. Add a note explaining why (e.g. courier fee).')
    try {
      await rec.mutateAsync({ orderIds: chosen.map((o) => o.id), reference: ref, receivedOn: on, receivedMinor: minor, note, clientKey: key })
      setDone(`Recorded ${chosen.length} order${chosen.length === 1 ? '' : 's'}.`); setPicked(new Set()); setRef(''); setAmount(null); setNote(''); setDate(''); setKey(crypto.randomUUID())
    } catch (x) { setErr((x as Error).message) }
  }

  const orderRow = (o: CodOrder, withBox: boolean) => (
    <tr key={o.id}>
      {withBox && <td><input type="checkbox" aria-label={`Select ${o.display_id}`} checked={picked.has(o.id)} onChange={() => toggle(o.id)} disabled={!isAdmin} /></td>}
      <td data-label="Order"><Link to={`/orders/${o.id}`}>{o.display_id}</Link></td>
      <td data-label="Customer">{o.customer_name}</td>
      <td data-label="Delivery">{DELIVERY_STATUS_LABEL[o.delivery_status as DeliveryStatus] ?? o.delivery_status}</td>
      <td data-label="Total" className="num">{money(o.order_total_minor, o.currency_code)}</td>
    </tr>
  )
  const tabs: [Tab, string][] = [['waiting', `Courier owes you (${waiting.length})`], ['expected', `Not collected yet (${expected.length})`], ['history', 'Payments received']]

  return (
    <>
      <div className="page-head"><h1>COD cash <InfoTip label="About COD cash">The courier collects cash on delivery and pays you later, often in batches and minus a fee. Mark an order's cash as collected on the order page; record here when the courier actually pays you.</InfoTip></h1></div>
      <nav aria-label="COD sections"><ul className="tabs">{tabs.map(([k, l]) => <li key={k}><button type="button" className="btn" aria-pressed={tab === k} onClick={() => setTab(k)}>{l}</button></li>)}</ul></nav>

      {tab === 'waiting' && (
        <section className="stack" aria-label="Courier owes you">
          <p><strong>Courier owes you: {money(waiting.reduce((s, o) => s + o.order_total_minor, 0))}</strong> across {waiting.length} order{waiting.length === 1 ? '' : 's'}.</p>
          {waiting.length === 0 ? <EmptyState title="Nothing waiting">Orders appear here once their COD cash is marked collected.</EmptyState> : (
            <Paged rows={waiting}>{(page, footer) => (
              <TableCard footer={footer}><table>
                <thead><tr><th><span className="sr-only">Select</span></th><th>Order</th><th>Customer</th><th>Delivery</th><th className="num">Total</th></tr></thead>
                <tbody>{page.map((o) => orderRow(o, true))}</tbody>
              </table></TableCard>)}</Paged>
          )}
          {isAdmin && waiting.length > 0 && (
            <form className="card stack" onSubmit={submit} noValidate aria-label="Record courier payment">
              <h2>Record a payment from the courier</h2>
              <p>{chosen.length} selected · expected {money(expectedSum)}</p>
              <div className="form-grid form-grid--3">
                <div className="field"><label htmlFor="rm-ref">Statement or bank reference</label><input id="rm-ref" value={ref} maxLength={120} onChange={(e) => setRef(e.target.value)} /></div>
                <div className="field"><label htmlFor="rm-date">Received on</label><input id="rm-date" type="date" max={today} value={date || today} onChange={(e) => setDate(e.target.value)} /></div>
                <div className="field"><label htmlFor="rm-amt">{`Amount received (${settings.data.currency_code})`}</label><input id="rm-amt" inputMode="decimal" value={received} onChange={(e) => setAmount(e.target.value)} /></div>
              </div>
              <div className="field"><label htmlFor="rm-note">Note (needed if the amount differs)</label><input id="rm-note" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} /></div>
              {err && <p role="alert" className="field-error">{err}</p>}
              {done && <p role="status">{done}</p>}
              <div><button type="submit" className="btn btn--primary" disabled={rec.isPending}>{rec.isPending ? 'Saving…' : 'Record payment'}</button></div>
            </form>
          )}
          {!isAdmin && waiting.length > 0 && <p className="muted">Only an administrator records payments from the courier.</p>}
        </section>
      )}

      {tab === 'expected' && (
        expected.length === 0 ? <EmptyState title="Nothing outstanding">Every COD order has been collected.</EmptyState> : (
          <Paged rows={expected}>{(page, footer) => (
            <TableCard footer={footer}><table>
              <thead><tr><th>Order</th><th>Customer</th><th>Delivery</th><th className="num">Total</th></tr></thead>
              <tbody>{page.map((o) => orderRow(o, false))}</tbody>
            </table></TableCard>)}</Paged>
        )
      )}

      {tab === 'history' && (
        cod.data.remittances.length === 0 ? <EmptyState title="No payments recorded yet" /> : (
          <Paged rows={cod.data.remittances}>{(page, footer) => (
          <TableCard footer={footer}><table>
            <thead><tr><th>No.</th><th>Received</th><th>Reference</th><th className="num">Expected</th><th className="num">Received</th><th className="num">Difference</th><th>Note</th></tr></thead>
            <tbody>{page.map((r) => (
              <tr key={r.id}>
                <td data-label="No.">{r.display_id}</td><td data-label="Received">{r.received_on}</td><td data-label="Reference">{r.reference}</td>
                <td data-label="Expected" className="num">{money(r.expected_minor, r.currency_code)}</td><td data-label="Received" className="num">{money(r.received_minor, r.currency_code)}</td>
                <td data-label="Difference" className="num">{money(r.variance_minor, r.currency_code)}</td><td data-label="Note">{r.note ?? '—'}</td>
              </tr>))}</tbody>
          </table></TableCard>)}</Paged>
        )
      )}
    </>
  )
}
