import { ArrowUpRight, CircleCheck, CircleX, Inbox, Package, PackageCheck, Plus, Printer, Shirt, Timer, Truck, Warehouse, type LucideIcon } from 'lucide-react'
import type { CSSProperties, ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { InfoTip } from '../components/InfoTip'
import { EmptyState, ErrorState, LoadingState } from '../components/StateViews'
import { RECENT_COUNT, useRecentOrders, useStatusCounts } from '../dashboard/api'
import { useStock } from '../inventory/api'
import { KIND_LABEL, lowStockRows, stockRows, type Kind } from '../inventory/stock'
import { formatDateTime } from '../lib/format'
import { formatMinor } from '../lib/money'
import { ORDER_STATUS_LABEL, ORDER_STATUSES, type OrderStatus } from '../orders/types'
import { useReference } from '../reference/api'
import { useAppSettings } from '../settings/api'
import { StatusBadge } from './OrdersPage'
import { useAuth } from '../auth/AuthContext'
import { attentionLine, firstName, greetingFor, hourIn } from '../dashboard/greeting'

type Accent = 'info' | 'success' | 'warning' | 'danger'
const ACCENT: Record<Accent, string> = { info: 'var(--color-info)', success: 'var(--color-success)', warning: 'var(--color-warning)', danger: 'var(--color-danger)' }

/** One cell of a stat strip. The whole cell is a link, so the tap target is large on phones. */
function StatCard({ to, label, value, note, tone, icon: Icon, accent = 'info' }: { to: string; label: string; value: number; note?: ReactNode; tone?: 'warn' | 'danger'; icon: LucideIcon; accent?: Accent }) {
  const k = tone === 'danger' ? 'danger' : tone === 'warn' ? 'warning' : accent
  return (
    <Link to={to} className={`stat${tone ? ` stat--${tone}` : ''}`} style={{ '--k': ACCENT[k] } as CSSProperties} aria-label={`${label}: ${value}. Open the list.`}>
      <span className="stat__top">
        <span className="stat__icon" aria-hidden="true"><Icon size={16} strokeWidth={2} /></span>
        <span className="stat__label">{label}</span>
      </span>
      <span className="stat__row">
        <span className="stat__value tabular">{value}</span>
        <span className="stat__go" aria-hidden="true"><ArrowUpRight size={14} strokeWidth={2.25} /></span>
      </span>
      {note && <span className="stat__note muted">{note}</span>}
    </Link>
  )
}

const STATUS_LOOK: Record<OrderStatus, { icon: LucideIcon; accent: Accent }> = {
  new: { icon: Inbox, accent: 'info' },
  in_progress: { icon: Timer, accent: 'warning' },
  ready: { icon: PackageCheck, accent: 'success' },
  dispatched: { icon: Truck, accent: 'info' },
  completed: { icon: CircleCheck, accent: 'success' },
  cancelled: { icon: CircleX, accent: 'danger' },
}
const KIND_ICON: Record<Kind, LucideIcon> = { blank: Shirt, print: Printer, packing: Package }

/** Orders that are waiting for someone to do something next. "In progress" is being worked on, so it is not here. */
const ACTION: { status: OrderStatus; label: string; note: string }[] = [
  { status: 'new', label: 'To start', note: 'New orders nobody has started' },
  { status: 'ready', label: 'To dispatch', note: 'Packed and ready for the courier' },
  { status: 'dispatched', label: 'To complete', note: 'With the courier; complete when delivered or paid' },
]

function OrderCounts() {
  const q = useStatusCounts()
  if (q.isPending) return <LoadingState label="Loading order counts…" />
  if (q.isError) return <ErrorState message={q.error.message} onRetry={() => void q.refetch()} />
  const c = q.data
  const total = ORDER_STATUSES.reduce((n, s) => n + c[s], 0)
  if (total === 0) return <EmptyState title="No orders yet">Counts appear here once the first order is saved.</EmptyState>
  return (
    <>
      <section aria-labelledby="action-title" className="stack">
        <h2 id="action-title">Needs action <InfoTip label="About needs action">Orders waiting for the next step. Each card opens the order list filtered to that status.</InfoTip></h2>
        <div className="stat-strip">
          {ACTION.map((a) => <StatCard key={a.status} icon={STATUS_LOOK[a.status].icon} accent={STATUS_LOOK[a.status].accent} to={`/orders?status=${a.status}`} label={a.label} value={c[a.status]} note={a.note} tone={c[a.status] > 0 ? 'warn' : undefined} />)}
        </div>
      </section>
      <section aria-labelledby="status-title" className="stack">
        <h2 id="status-title">Orders by status</h2>
        <div className="stat-strip">
          {ORDER_STATUSES.map((s) => <StatCard key={s} icon={STATUS_LOOK[s].icon} accent={STATUS_LOOK[s].accent} to={`/orders?status=${s}`} label={ORDER_STATUS_LABEL[s]} value={c[s]} />)}
        </div>
      </section>
    </>
  )
}

function Recent() {
  const q = useRecentOrders()
  const s = useAppSettings()
  if (q.isPending) return <LoadingState label="Loading recent orders…" />
  if (q.isError) return <ErrorState message={q.error.message} onRetry={() => void q.refetch()} />
  if (q.data.length === 0) return <EmptyState title="No orders to show" />
  const tz = s.data?.timezone ?? 'Asia/Colombo'
  const fmt = s.data?.date_format ?? 'dmy'
  return (
    <ul className="recent" aria-label="Recently updated orders">
      {q.data.map((o) => (
        <li key={o.id}>
          <Link to={`/orders/${o.id}`} className="recent__row">
            <span className="recent__main"><strong>{o.display_id}</strong> <span className="recent__who">{o.customer_name}</span></span>
            <StatusBadge status={o.status} />
            <span className="tabular recent__total">{formatMinor(o.order_total_minor, o.currency_code, o.currency_minor_digits)}</span>
            <span className="muted recent__when">{formatDateTime(o.updated_at, tz, fmt)}</span>
          </Link>
        </li>
      ))}
    </ul>
  )
}

const KINDS: Kind[] = ['blank', 'print', 'packing']

function LowStock() {
  const stock = useStock()
  const ref = useReference()
  if (stock.isPending || ref.isPending) return <LoadingState label="Loading stock…" />
  if (stock.isError || ref.isError) return <ErrorState message="Could not load stock. Check your connection and try again." onRetry={() => { void stock.refetch(); void ref.refetch() }} />
  const tables = ref.data.tables
  if (stock.data.levels.length === 0 && stock.data.alerts.size === 0) return <EmptyState title="No stock recorded yet">Receive stock on the Inventory page and low-stock warnings will appear here.</EmptyState>
  return (
    <div className="stat-strip">
      {KINDS.map((k) => {
        const low = lowStockRows(stockRows(stock.data.levels, stock.data.alerts, k, tables))
        const short = low.filter((x) => x.level === 'short').length
        const names = low.slice(0, 3).map((x) => x.label).join(', ')
        return <StatCard key={k} icon={KIND_ICON[k]} accent="success" to={`/inventory?kind=${k}&low=1`} label={KIND_LABEL[k]} value={low.length}
          tone={short > 0 ? 'danger' : low.length > 0 ? 'warn' : undefined}
          note={low.length === 0 ? 'Nothing low' : <>{short > 0 && `${short} short. `}{names}{low.length > 3 ? `, +${low.length - 3} more` : ''}</>} />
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
  const greet = greetingFor(hourIn(settings.data?.timezone ?? 'Asia/Colombo'))
  const name = profile ? firstName(profile.display_name) : ''
  const lowStock = stock.data && ref.data
    ? KINDS.reduce((n, k) => n + lowStockRows(stockRows(stock.data.levels, stock.data.alerts, k, ref.data.tables)).length, 0)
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
        <OrderCounts />
        <section aria-labelledby="recent-title" className="stack">
          <div className="page-head"><h2 id="recent-title">Recently updated</h2><Link to="/orders" className="btn btn--small">All orders</Link></div>
          <Recent />
          <p className="muted">The {RECENT_COUNT} orders changed most recently.</p>
        </section>
        <section aria-labelledby="stock-title" className="stack">
          <h2 id="stock-title">Low stock <InfoTip label="About low stock">A line is low when its on-hand count is at or below the alert set on the Inventory page, and short when it is below zero. Lines with no alert only appear here when short.</InfoTip></h2>
          <LowStock />
        </section>
      </div>
    </>
  )
}
