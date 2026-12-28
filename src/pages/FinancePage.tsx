import { useState, type CSSProperties, type ReactNode } from 'react'
import { Banknote, CircleDollarSign, Clock, Wallet, type LucideIcon } from 'lucide-react'
import { Link } from 'react-router-dom'
import { InfoTip } from '../components/InfoTip'
import { EmptyState, ErrorState, LoadingState } from '../components/StateViews'
import { TableCard } from '../components/TableCard'
import { Paged } from '../components/usePaged'
import { PRESETS, rangeFor, type Preset } from '../dashboard/period'
import { profitOf, salesOf, totalsOf, useFinance } from '../finance/api'
import { formatMinor } from '../lib/money'
import { todayIn, useShopSettings } from '../orders/api'
import { PAYMENT_STATUS_LABEL } from '../orders/types'

type Period = Preset | 'all'

function Kpi({ icon: Icon, label, value, note, tone }: { icon: LucideIcon; label: string; value: string; note: ReactNode; tone: 'info' | 'success' | 'warning' | 'danger' }) {
  return (
    <div className="kpi finance__kpi" style={{ '--k': `var(--color-${tone})` } as CSSProperties}>
      <span className="kpi__top"><span className="stat__icon" aria-hidden="true"><Icon size={16} strokeWidth={2} /></span><span className="stat__label">{label}</span></span>
      <span className="kpi__value tabular">{value}</span>
      <span className="kpi__note muted">{note}</span>
    </div>
  )
}

/** The profit steps as a waterfall: each cost takes its slice off what is left. The figures beside the bars carry the values. */
function Waterfall({ steps, money }: { steps: { label: string; amount: number; kind: 'total' | 'cost' | 'result' }[]; money: (n: number) => string }) {
  const max = Math.max(1, ...steps.map((x) => Math.abs(x.amount)))
  // what is left after each step: a total or result sets it, a cost takes its amount off
  const rows = steps.reduce<((typeof steps)[number] & { left: number })[]>((done, x) =>
    [...done, { ...x, left: x.kind === 'cost' ? (done.at(-1)?.left ?? 0) - Math.abs(x.amount) : x.amount }], [])
  return (
    <table className="flow">
      <caption className="sr-only">Profit</caption>
      <tbody>{rows.map((x) => {
        const size = Math.abs(x.amount)
        const start = x.kind === 'cost' ? Math.max(0, x.left) : 0
        const tone = x.kind === 'cost' ? 'cost' : x.kind === 'total' ? 'total' : x.amount < 0 ? 'loss' : 'profit'
        return (
          <tr key={x.label} className={x.kind === 'cost' ? undefined : 'flow__strong'}>
            <th scope="row">{x.label}</th>
            <td className="flow__track" aria-hidden="true">{size > 0 && <span className={`flow__bar flow__bar--${tone}`} style={{ marginLeft: `${(start / max) * 100}%`, width: `${(size / max) * 100}%` }} />}</td>
            <td className="num">{x.kind === 'cost' && size > 0 ? `−${money(size)}` : money(x.amount)}</td>
          </tr>
        )
      })}</tbody>
    </table>
  )
}

/** Where the billed money is now: one bar split into its parts, with the same parts listed under it. */
function MoneyBar({ parts, total, money }: { parts: { label: string; amount: number; tone: string }[]; total: number; money: (n: number) => string }) {
  const share = (n: number) => (total > 0 ? Math.round((n / total) * 100) : 0)
  return (
    <>
      <div className="split" aria-hidden="true">{parts.filter((p) => p.amount > 0).map((p) => <span key={p.label} className={`split__part split__part--${p.tone}`} style={{ flexGrow: p.amount }} title={`${p.label}: ${money(p.amount)}`} />)}</div>
      <table className="split__list">
        <caption className="sr-only">Money from customers</caption>
        <tbody>
          {parts.map((p) => (
            <tr key={p.label}>
              <th scope="row"><span className={`split__dot split__part--${p.tone}`} aria-hidden="true" />{p.label}</th>
              <td className="num muted">{share(p.amount)}%</td><td className="num">{money(p.amount)}</td>
            </tr>))}
          <tr className="flow__strong"><th scope="row">Total billed</th><td /><td className="num">{money(total)}</td></tr>
        </tbody>
      </table>
    </>
  )
}

export function FinancePage() {
  const settings = useShopSettings()
  const [period, setPeriod] = useState<Period>('this_month')
  const today = todayIn(settings.data?.timezone ?? 'Asia/Colombo')
  const { from, to } = period === 'all' ? { from: '2000-01-01', to: today } : rangeFor(period, today)
  const q = useFinance(from, to)
  const periods: { id: Period; label: string }[] = [...PRESETS, { id: 'all', label: 'All time' }]

  const head = (
    <>
      <div className="page-head"><h1>Finance <InfoTip label="About these figures">Orders are counted by their order date. Cancelled orders add no sales, but courier charges you paid on them still count. Cost of stock uses the average price you paid for that item.</InfoTip></h1></div>
      <nav aria-label="Period"><ul className="tabs">{periods.map((p) => <li key={p.id}><button type="button" className="btn" aria-pressed={period === p.id} onClick={() => setPeriod(p.id)}>{p.label}</button></li>)}</ul></nav>
    </>
  )
  if (q.isPending) return <>{head}<LoadingState label="Loading finance…" /></>
  if (q.isError) return <>{head}<ErrorState message={q.error.message} onRetry={() => void q.refetch()} /></>

  const { orders, stock_bought_minor, currency_code, currency_minor_digits } = q.data
  const money = (n: number) => formatMinor(n, currency_code, currency_minor_digits)
  const t = totalsOf(orders)
  const free = orders.filter((o) => o.status !== 'cancelled' && o.courier_charged_minor === 0 && o.free_courier_minor === 0)
  const sales = t.sales - t.refunded
  const toCome = t.withCourier + t.expected + t.unverified
  const count = (n: number) => `${n} ${n === 1 ? 'order' : 'orders'}`
  const margin = sales > 0 ? `${Math.round((t.profit / sales) * 100)}% of sales` : 'No sales in this period'
  return (
    <div className="stack finance">
      {head}
      <div className="kpis">
        <Kpi icon={Banknote} tone="info" label="Sales after refunds" value={money(sales)} note={count(orders.filter((o) => o.status !== 'cancelled').length)} />
        <Kpi icon={CircleDollarSign} tone={t.profit < 0 ? 'danger' : 'success'} label="Profit" value={money(t.profit)} note={margin} />
        <Kpi icon={Wallet} tone="success" label="Received after refunds" value={money(t.received - t.refunded)} note="Bank transfers and COD paid to you" />
        <Kpi icon={Clock} tone="warning" label="Still to come" value={money(toCome)} note={t.withCourier > 0 ? `${money(t.withCourier)} is with the courier` : 'Nothing held by the courier'} />
      </div>
      {free.length > 0 && <p className="notice">No courier charge on {free.length === 1 ? 'this order' : 'these orders'}: {free.map((o, i) => <span key={o.id}>{i > 0 && ', '}<Link to={`/orders/${o.id}`}>{o.display_id}</Link></span>)}. If you delivered free, open the order and enter what you paid the courier.</p>}
      {t.uncosted > 0 && <p className="notice">{t.uncosted} units used have no cost recorded, so profit is higher than it really is.</p>}
      <div className="finance__panels">
        <section className="card stack" aria-labelledby="fi-profit">
          <h2 id="fi-profit" className="form-title">Where the money goes</h2>
          <Waterfall money={money} steps={[
            { label: 'Billed to customers', amount: t.billed, kind: 'total' },
            { label: 'Courier charges paid by customers (passed to the courier)', amount: t.courierCharged, kind: 'cost' },
            { label: 'Sales', amount: t.sales, kind: 'total' },
            { label: 'Refunds', amount: t.refunded, kind: 'cost' },
            { label: 'Cost of stock used', amount: t.stockCost, kind: 'cost' },
            { label: 'Courier charges we paid: free deliveries', amount: t.freeCourier, kind: 'cost' },
            { label: 'Courier charges we paid: returns', amount: t.returnCourier, kind: 'cost' },
            { label: 'Profit', amount: t.profit, kind: 'result' },
          ]} />
          <p className="muted">Stock bought in this period: <strong>{money(stock_bought_minor)}</strong>. These orders used {money(t.stockCost)}.</p>
        </section>
        <section className="card stack" aria-labelledby="fi-money">
          <h2 id="fi-money" className="form-title">Money from customers</h2>
          <MoneyBar total={t.billed} money={money} parts={[
            { label: 'Received (bank transfers and COD paid to you)', amount: t.received, tone: 'received' },
            { label: 'Collected by the courier, not yet paid to you', amount: t.withCourier, tone: 'courier' },
            { label: 'Cash on delivery still to be collected', amount: t.expected, tone: 'expected' },
            { label: 'Bank transfers to verify', amount: t.unverified, tone: 'unverified' },
          ]} />
        </section>
      </div>
      {orders.length === 0 ? <EmptyState title="No orders in this period" /> : (
        <Paged rows={orders}>{(page, footer) => (
          <TableCard title="Order by order" subtitle={`${orders.length} ${orders.length === 1 ? 'order' : 'orders'}`} footer={footer}>
            <table className="cards-on-phone">
              <caption className="sr-only">Figures for each order</caption>
              <thead><tr><th scope="col">Order</th><th scope="col">Date</th><th scope="col">Payment</th><th scope="col" className="num">Billed</th><th scope="col" className="num">Sales</th><th scope="col" className="num">Stock cost</th><th scope="col" className="num">Courier we paid</th><th scope="col" className="num">Profit</th></tr></thead>
              <tbody>{page.map((o) => (
                <tr key={o.id}>
                  <th scope="row" data-label="Order"><Link to={`/orders/${o.id}`}>{o.display_id}</Link> <span className="muted">{o.customer_name}</span>{o.status === 'cancelled' && <span className="badge"> Cancelled</span>}</th>
                  <td data-label="Date">{o.ordered_date}</td>
                  <td data-label="Payment">{o.status === 'cancelled' ? '—' : <span className={`badge finance__pay--${o.payment_status}`}>{PAYMENT_STATUS_LABEL[o.payment_status]}</span>}</td>
                  <td data-label="Billed" className="num">{money(o.billed_minor)}</td>
                  <td data-label="Sales" className="num">{money(salesOf(o) - o.refunded_minor)}</td>
                  <td data-label="Stock cost" className="num">{money(o.stock_cost_minor)}</td>
                  <td data-label="Courier we paid" className="num">{money(o.free_courier_minor + o.return_courier_minor)}</td>
                  <td data-label="Profit" className={`num ${profitOf(o) < 0 ? 'finance__loss' : 'finance__gain'}`}><strong>{money(profitOf(o))}</strong></td>
                </tr>))}</tbody>
            </table>
          </TableCard>)}</Paged>
      )}
    </div>
  )
}
