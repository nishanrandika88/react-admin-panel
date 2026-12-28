import { useState } from 'react'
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
  const out = (n: number) => (n ? `−${money(n)}` : money(0))
  const t = totalsOf(orders)
  const free = orders.filter((o) => o.status !== 'cancelled' && o.courier_charged_minor === 0 && o.free_courier_minor === 0)
  const stats: [string, number][] = [['Sales after refunds', t.sales - t.refunded], ['Profit', t.profit], ['Received after refunds', t.received - t.refunded], ['Still to come', t.withCourier + t.expected + t.unverified]]
  const statement = (title: string, rows: [string, string, boolean?][]) => (
    <TableCard title={title}>
      <table>
        <caption className="sr-only">{title}</caption>
        <tbody>{rows.map(([label, value, strong]) => (
          <tr key={label}><th scope="row">{strong ? <strong>{label}</strong> : label}</th><td className="num">{strong ? <strong>{value}</strong> : value}</td></tr>))}</tbody>
      </table>
    </TableCard>
  )

  return (
    <div className="stack finance">
      {head}
      <dl className="stat-strip">{stats.map(([label, n]) => <div key={label} className={`stat${n < 0 ? ' stat--danger' : ''}`}><dt className="stat__label">{label}</dt><dd className="stat__value">{money(n)}</dd></div>)}</dl>
      {free.length > 0 && <p className="notice">No courier charge on {free.length === 1 ? 'this order' : 'these orders'}: {free.map((o, i) => <span key={o.id}>{i > 0 && ', '}<Link to={`/orders/${o.id}`}>{o.display_id}</Link></span>)}. If you delivered free, open the order and enter what you paid the courier.</p>}
      {t.uncosted > 0 && <p className="notice">{t.uncosted} units used have no cost recorded, so profit is higher than it really is.</p>}
      {statement('Profit', [
        ['Billed to customers', money(t.billed)],
        ['Courier charges paid by customers (passed to the courier)', out(t.courierCharged)],
        ['Sales', money(t.sales), true],
        ['Refunds', out(t.refunded)],
        ['Cost of stock used', out(t.stockCost)],
        ['Courier charges we paid: free deliveries', out(t.freeCourier)],
        ['Courier charges we paid: returns', out(t.returnCourier)],
        ['Profit', money(t.profit), true],
      ])}
      {statement('Money from customers', [
        ['Received (bank transfers and COD paid to you)', money(t.received)],
        ['Collected by the courier, not yet paid to you', money(t.withCourier)],
        ['Cash on delivery still to be collected', money(t.expected)],
        ['Bank transfers to verify', money(t.unverified)],
        ['Total billed', money(t.billed), true],
      ])}
      {statement('Stock', [['Bought in this period', money(stock_bought_minor)], ['Used by these orders', money(t.stockCost)]])}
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
                  <td data-label="Payment">{o.status === 'cancelled' ? '—' : PAYMENT_STATUS_LABEL[o.payment_status]}</td>
                  <td data-label="Billed" className="num">{money(o.billed_minor)}</td>
                  <td data-label="Sales" className="num">{money(salesOf(o) - o.refunded_minor)}</td>
                  <td data-label="Stock cost" className="num">{money(o.stock_cost_minor)}</td>
                  <td data-label="Courier we paid" className="num">{money(o.free_courier_minor + o.return_courier_minor)}</td>
                  <td data-label="Profit" className="num"><strong>{money(profitOf(o))}</strong></td>
                </tr>))}</tbody>
            </table>
          </TableCard>)}</Paged>
      )}
    </div>
  )
}
