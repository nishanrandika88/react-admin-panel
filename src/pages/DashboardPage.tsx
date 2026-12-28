import { AlertTriangle, ArrowDownRight, ArrowUpRight, Banknote, CircleDollarSign, Package, Plus, Printer, Shirt, ShoppingBag, Warehouse, type LucideIcon } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../auth/AuthContext'
import { useIsAdmin } from '../catalog/api'
import { InfoTip } from '../components/InfoTip'
import { EmptyState, ErrorState, LoadingState } from '../components/StateViews'
import { attentionLine, firstName, greetingFor, useHour } from '../dashboard/greeting'
import { OPEN_COUNT, useOpenOrders, useReport, useStatusCounts, type Report, type Top } from '../dashboard/api'
import { lowPrints, type PrintLine } from '../dashboard/lowPrints'
import { daysBetween, monthLabel, pctChange, PRESETS, rangeFor, type Preset } from '../dashboard/period'
import { useStock } from '../inventory/api'
import { lowStockRows, stockRows, type Kind } from '../inventory/stock'
import { formatDateOnly } from '../lib/format'
import { formatMinor } from '../lib/money'
import { todayIn } from '../orders/api'
import { describeAvailability } from '../inventory/AvailabilityPanel'
import { useCatalog, type Availability } from '../products/api'
import { useReference } from '../reference/api'
import { useAppSettings } from '../settings/api'
import { StatusBadge } from './OrdersPage'

const KINDS: Kind[] = ['blank', 'packing']

/** Up or down against the same number of days before. The arrow and the sign carry the meaning, not colour alone. */
function Change({ cur, prev }: { cur: number; prev: number }) {
  const p = pctChange(cur, prev)
  if (p === null) return <span className="kpi__note muted">No earlier period to compare</span>
  const Icon = p >= 0 ? ArrowUpRight : ArrowDownRight
  return <span className={`kpi__note kpi__delta kpi__delta--${p >= 0 ? 'up' : 'down'}`}><Icon size={14} aria-hidden="true" />{p >= 0 ? '+' : ''}{p}% <span className="muted">vs the period before</span></span>
}

function Kpi({ icon: Icon, label, value, children, tone = 'info' }: { icon: LucideIcon; label: string; value: ReactNode; children?: ReactNode; tone?: 'info' | 'success' | 'warning' }) {
  return (
    <div className="kpi" style={{ '--k': `var(--color-${tone})` } as React.CSSProperties}>
      <span className="kpi__top"><span className="stat__icon" aria-hidden="true"><Icon size={16} strokeWidth={2} /></span><span className="stat__label">{label}</span></span>
      <span className="kpi__value tabular">{value}</span>
      {children}
    </div>
  )
}

function Headline({ report, money, admin }: { report: Report; money: (n: number) => string; admin: boolean }) {
  const { period: p, previous: q } = report
  const avg = p.orders > 0 ? Math.round(p.sales_minor / p.orders) : 0
  return (
    <div className="kpis">
      <Kpi icon={Banknote} label="Sales" value={money(p.sales_minor)} tone="success"><Change cur={p.sales_minor} prev={q.sales_minor} /></Kpi>
      {admin && p.profit_minor !== null && q.profit_minor !== null && (
        <Kpi icon={CircleDollarSign} label="Estimated profit" value={money(p.profit_minor)} tone="success">
          <Change cur={p.profit_minor} prev={q.profit_minor} />
          {(p.return_courier_minor ?? 0) > 0 && <span className="kpi__note muted">After {money(p.return_courier_minor!)} courier charges we paid</span>}
          {(p.uncosted_units ?? 0) > 0 && <span className="kpi__note muted">{p.uncosted_units} units had no cost recorded</span>}
        </Kpi>
      )}
      <Kpi icon={Shirt} label="Items sold" value={p.items}><Change cur={p.items} prev={q.items} /></Kpi>
      <Kpi icon={ShoppingBag} label="Orders" value={p.orders}><span className="kpi__note muted">{p.orders > 0 ? `${money(avg)} average` : 'No orders in this period'}</span></Kpi>
    </div>
  )
}

interface Bar { key: string; name: string; tick: string; orders: number; items: number; sales_minor: number; profit_minor: number | null }

/** Sales as bars (profit as a darker bar over it for admins). Each bar is also readable as text. */
function BarChart({ label, bars, money, admin }: { label: string; bars: Bar[]; money: (n: number) => string; admin: boolean }) {
  const max = Math.max(1, ...bars.map((b) => b.sales_minor))
  return (
    <ol className={`bars${bars.length > 12 ? ' bars--days' : ''}`} aria-label={label}>
      {bars.map((b) => {
        const sales = Math.max(0, b.sales_minor)
        const profit = admin && b.profit_minor !== null ? Math.max(0, Math.min(b.profit_minor, sales)) : 0
        return (
          <li key={b.key} className="bars__col" title={`${b.name}: ${money(b.sales_minor)} sales, ${b.items} items`}>
            <span className="sr-only">{b.name}: sales {money(b.sales_minor)}{admin && b.profit_minor !== null ? `, profit ${money(b.profit_minor)}` : ''}, {b.items} items, {b.orders} orders.</span>
            <span className="bars__track" aria-hidden="true">
              <span className="bars__bar" style={{ height: `${(sales / max) * 100}%` }}>{profit > 0 && <span className="bars__profit" style={{ height: `${(profit / sales) * 100}%` }} />}</span>
            </span>
            <span className="bars__label" aria-hidden="true">{b.tick}</span>
          </li>
        )
      })}
    </ol>
  )
}

/** The chosen period as bars: each day when it is up to a month long, otherwise each month. */
function SalesChart({ report, from, money, admin }: { report: Report; from: string; money: (n: number) => string; admin: boolean }) {
  const daily = report.days.length > 0
  const bars: Bar[] = daily
    ? report.days.map((d) => ({ ...d, key: d.day, name: `${Number(d.day.slice(8))} ${monthLabel(`${d.day.slice(0, 7)}-01`)}`, tick: String(Number(d.day.slice(8))) }))
    : report.months.filter((m) => m.month.slice(0, 7) >= from.slice(0, 7)).map((m) => ({ ...m, key: m.month, name: monthLabel(m.month), tick: monthLabel(m.month) }))
  const title = daily ? 'Sales by day' : 'Sales by month'
  return (
    <div className="card">
      <h3>{title} <span className="muted bars__legend"><span className="bars__swatch" />Sales{admin && <><span className="bars__swatch bars__swatch--profit" />Profit</>}</span></h3>
      <BarChart label={title} bars={bars} money={money} admin={admin} />
    </div>
  )
}

function TopList({ title, rows, unit = 'sold' }: { title: string; rows: Top[]; unit?: string }) {
  const max = Math.max(1, ...rows.map((r) => r.units))
  return (
    <section className="card top" aria-labelledby={`top-${title}`}>
      <h3 id={`top-${title}`}>{title}</h3>
      {rows.length === 0 ? <p className="muted">Nothing yet</p> : (
        <ol className="top__list">
          {rows.map((r, i) => (
            <li key={r.name} className="top__row">
              <span className="top__name"><span className="top__rank tabular">{i + 1}</span>{r.name}</span>
              <span className="top__units tabular">{r.units}<span className="sr-only"> {unit}</span></span>
              <span className="top__bar" aria-hidden="true"><span style={{ width: `${(r.units / max) * 100}%` }} /></span>
            </li>
          ))}
        </ol>
      )}
    </section>
  )
}

function Sales() {
  const s = useAppSettings()
  const admin = useIsAdmin()
  const [preset, setPreset] = useState<Preset>('this_month')
  const today = todayIn(s.data?.timezone ?? 'Asia/Colombo')
  const { from, to } = rangeFor(preset, today)
  const q = useReport(from, to)
  const money = (n: number) => formatMinor(n, s.data?.currency_code ?? 'LKR', s.data?.currency_minor_digits ?? 2)
  const fmt = s.data?.date_format ?? 'dmy'
  const label = PRESETS.find((p) => p.id === preset)!.label.toLowerCase()
  return (
    <section aria-labelledby="sales-title" className="stack">
      <div className="page-head">
        <h2 id="sales-title">Sales <InfoTip label="About these figures">Orders count in the month of their order date; cancelled orders are left out. Sales = order total without the courier charge, minus refunds. {admin ? 'Estimated profit = sales minus what the stock used cost (the average price you paid on receipts) and the courier charges you paid (free deliveries and returns). Stock received without a cost counts as free, so it is listed.' : ''}</InfoTip></h2>
        <nav aria-label="Period"><ul className="tabs tabs--flush">
          {PRESETS.map((p) => <li key={p.id}><button type="button" className="btn" aria-pressed={preset === p.id} onClick={() => setPreset(p.id)}>{p.label}</button></li>)}
        </ul></nav>
      </div>
      <p className="muted sales__range">Showing <strong>{label}</strong>: {formatDateOnly(from, fmt)} to {formatDateOnly(to, fmt)}. Compared with the same number of days before.</p>
      {q.isPending ? <LoadingState label="Loading sales…" /> : q.isError ? <ErrorState message={q.error.message} onRetry={() => void q.refetch()} /> : (
        <>
          <Headline report={q.data} money={money} admin={admin} />
          <SalesChart report={q.data} from={from} money={money} admin={admin} />
          <h2 id="fast-title">Fast moving <span className="muted fast__when">({label})</span></h2>
          <div className="tops" aria-labelledby="fast-title">
            <TopList title="Artworks" rows={q.data.designs} />
            <TopList title="Colours" rows={q.data.colors} />
            <TopList title="Sizes" rows={q.data.sizes} />
            <TopList title="Garments" rows={q.data.products} />
            <TopList title="Print places" rows={q.data.places} unit="prints" />
          </div>
        </>
      )}
    </section>
  )
}

function OpenOrders() {
  const q = useOpenOrders()
  const counts = useStatusCounts()
  const s = useAppSettings()
  if (q.isPending) return <LoadingState label="Loading open orders…" />
  if (q.isError) return <ErrorState message={q.error.message} onRetry={() => void q.refetch()} />
  if (q.data.length === 0) return null   // every order is finished: nothing to show
  const c = counts.data
  const open = c ? c.new + c.in_progress + c.ready + c.dispatched : q.data.length
  const today = todayIn(s.data?.timezone ?? 'Asia/Colombo')
  const fmt = s.data?.date_format ?? 'dmy'
  return (
    <section aria-labelledby="open-title" className="stack">
      <div className="page-head">
        <h2 id="open-title">Not completed <span className="badge badge--warn">{open}</span> <InfoTip label="About not completed orders">Orders that are not completed or cancelled yet, oldest first. Tap one to open it.</InfoTip></h2>
        <Link to="/orders" className="btn btn--small">All orders</Link>
      </div>
      <ul className="recent" aria-label="Orders not completed">
        {q.data.map((o) => {
          const age = daysBetween(o.ordered_date, today)
          return (
            <li key={o.id}>
              <Link to={`/orders/${o.id}`} className="recent__row">
                <span className="recent__main"><strong>{o.display_id}</strong> <span className="recent__who">{o.customer_name}</span></span>
                <StatusBadge status={o.status} />
                <span className={`recent__total${age >= 7 ? ' open__old' : ' muted'}`}>{age === 0 ? 'Today' : `${age} day${age === 1 ? '' : 's'} ago`}</span>
                <span className="muted recent__when">Ordered {formatDateOnly(o.ordered_date, fmt)}</span>
              </Link>
            </li>
          )
        })}
      </ul>
      {open > OPEN_COUNT && <p className="muted">Showing the oldest {OPEN_COUNT} of {open}. <Link to="/orders">See all orders</Link></p>}
    </section>
  )
}

interface LowGroup { id: string; label: string; icon: LucideIcon; to: string; items: { key: string; label: string; short: boolean; detail: string }[] }

function LowStock() {
  const stock = useStock()
  const ref = useReference()
  const cat = useCatalog()
  if (stock.isPending || ref.isPending) return <LoadingState label="Loading stock…" />
  if (stock.isError || ref.isError) return <ErrorState message="Could not load stock. Check your connection and try again." onRetry={() => { void stock.refetch(); void ref.refetch() }} />
  const t = ref.data.tables
  const designName = (id: string) => cat.data?.designs.find((d) => d.id === id)?.name ?? '?'
  const printLines: PrintLine[] = stock.data.transfers.map((r) => ({
    key: String(r.stock_key), onHand: Number(r.on_hand), reserved: Number(r.reserved), alertAt: stock.data.alerts.get(String(r.stock_key)) ?? null,
    label: describeAvailability({ stock_key: String(r.stock_key), kind: 'transfer' } as Availability, t, designName).replace(/^Prints · /, ''),
  }))
  const groups: LowGroup[] = [
    ...KINDS.map((k): LowGroup => ({
      id: k, label: k === 'blank' ? 'Blank garments' : 'Packing items', icon: k === 'blank' ? Shirt : Package, to: `/inventory?kind=${k}&low=1`,
      items: lowStockRows(stockRows(stock.data.levels, stock.data.alerts, k, t)).map((x) => ({ key: x.stockKey, label: x.label, short: x.level === 'short', detail: `${x.onHand} left${x.alertAt ? ` (alert at ${x.alertAt})` : ''}` })),
    })),
    { id: 'print', label: 'Prints', icon: Printer, to: '/inventory?kind=print', items: lowPrints(printLines).map((x) => ({ key: x.key, label: x.label, short: x.level === 'short', detail: x.available < 0 ? `${-x.available} more needed than in stock` : `${x.available} spare${x.reserved ? `, ${x.reserved} held by orders` : ''}` })) },
  ]
  const none = stock.data.levels.length === 0 && stock.data.alerts.size === 0 && stock.data.transfers.length === 0
  if (none) return <EmptyState title="No stock recorded yet">Receive stock on the Inventory page and low-stock warnings will appear here.</EmptyState>
  return (
    <div className="lows">
      {groups.map((g) => {
        const short = g.items.filter((i) => i.short).length
        return (
          <section key={g.id} className={`card low${short ? ' low--short' : g.items.length ? ' low--warn' : ''}`} aria-labelledby={`low-${g.id}`}>
            <h3 id={`low-${g.id}`}><g.icon size={16} aria-hidden="true" /> {g.label} <span className="badge" aria-label={`${g.items.length} low`}>{g.items.length}</span></h3>
            {g.items.length === 0 ? <p className="muted">Nothing low</p> : (
              <ul className="low__list">
                {g.items.slice(0, 5).map((i) => <li key={i.key}>{i.short && <AlertTriangle size={14} aria-label="Short" />}<span className="low__name">{i.label}</span><span className="muted low__detail">{i.detail}</span></li>)}
              </ul>
            )}
            {g.items.length > 5 && <p className="muted">+{g.items.length - 5} more</p>}
            <Link className="btn btn--small" to={g.to} aria-label={`Open ${g.label.toLowerCase()} in inventory`}>Open</Link>
          </section>
        )
      })}
    </div>
  )
}

/** "Good morning, Ada" in the shop's time zone, with a line built only from stored counts. */
function Greeting() {
  const { state } = useAuth()
  const profile = state.status === 'signedIn' ? state.profile : null
  const settings = useAppSettings()
  const counts = useStatusCounts()
  const stock = useStock()
  const ref = useReference()
  const greet = greetingFor(useHour(settings.data?.timezone ?? 'Asia/Colombo'))
  const name = profile ? firstName(profile.display_name) : ''
  const lowStock = stock.data && ref.data
    ? KINDS.reduce((n, k) => n + lowStockRows(stockRows(stock.data.levels, stock.data.alerts, k, ref.data.tables)).length, 0)
      + lowPrints(stock.data.transfers.map((r) => ({ key: String(r.stock_key), label: '', onHand: Number(r.on_hand), reserved: Number(r.reserved), alertAt: stock.data.alerts.get(String(r.stock_key)) ?? null }))).length
    : null
  const c = counts.data
  return (
    <div className="page-head greet">
      <div className="greet__text">
        <h1>{greet}{name && <>, <span className="greet__name">{name}</span></>}</h1>
        {c && <p className="greet__sub">{attentionLine({ toStart: c.new, toDispatch: c.ready, toComplete: c.dispatched, lowStock })}</p>}
      </div>
      <div className="row-actions">
        <Link className="btn" to="/inventory"><Warehouse size={16} aria-hidden="true" />Inventory</Link>
        <Link className="btn btn--primary" to="/orders/new"><Plus size={16} aria-hidden="true" />New order</Link>
      </div>
    </div>
  )
}

export function DashboardPage() {
  return (
    <>
      <Greeting />
      <div className="stack">
        <OpenOrders />
        <Sales />
        <section aria-labelledby="stock-title" className="stack">
          <h2 id="stock-title">Low stock <InfoTip label="About low stock">A line is low when its on-hand count is at or below the alert set on the Inventory page, and short when it is below zero. Lines with no alert only appear here when short. Prints (by artwork and size) are low when nothing is spare after the orders that hold them, and short when orders hold more than you have.</InfoTip></h2>
          <LowStock />
        </section>
      </div>
    </>
  )
}
