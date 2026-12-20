import { Fragment, useState } from 'react'
import { Link } from 'react-router-dom'
import { useIsAdmin } from '../catalog/api'
import { EmptyState, ErrorState, LoadingState } from '../components/StateViews'
import { InfoTip } from '../components/InfoTip'
import { todayIn, useShopSettings } from '../orders/api'
import { useReference } from '../reference/api'
import { TableCard } from '../components/TableCard'
import { formatDateOnly } from '../lib/format'
import { useDisplayPrefs } from '../settings/api'
import { KIND_LABEL, RETURN_STATUS_LABEL, useReturns } from '../returns/api'
import { ReturnCard } from '../returns/ReturnCard'

/** Returns waiting for a parcel or with pieces still on hold are "open". Start a return from the order itself. */
export function ReturnsPage() {
  const isAdmin = useIsAdmin()
  const ret = useReturns(); const ref = useReference(); const settings = useShopSettings()
  const [tab, setTab] = useState<'open' | 'all'>('open')
  const prefs = useDisplayPrefs()
  const [open, setOpen] = useState<string | null>(null)
  if (ret.isPending || ref.isPending || settings.isPending) return <LoadingState label="Loading returns…" />
  if (ret.isError || ref.isError || settings.isError) return <ErrorState message="Could not load returns. Check your connection and try again." onRetry={() => { void ret.refetch(); void ref.refetch(); void settings.refetch() }} />
  const { returns, lines, refunds } = ret.data
  const today = todayIn(settings.data.timezone)
  const isOpen = (id: string, status: string) => status === 'expected' || lines.some((l) => l.return_id === id && l.disposition === 'hold' && !l.hold_resolved_at)
  const shown = returns.filter((r) => tab === 'all' || isOpen(r.id, r.status))
  return (
    <>
      <div className="page-head"><h1>Returns <InfoTip label="About returns">Start a return from the order. When the parcel arrives, inspect each piece: put it back on the shelf (unprinted only), scrap it, or hold it until you decide. Held pieces are not counted as available.</InfoTip></h1></div>
      <nav aria-label="Return filter"><ul className="tabs">
        <li><button type="button" className="btn" aria-pressed={tab === 'open'} onClick={() => setTab('open')}>Needs attention</button></li>
        <li><button type="button" className="btn" aria-pressed={tab === 'all'} onClick={() => setTab('all')}>All returns</button></li>
      </ul></nav>
      {shown.length === 0 ? <EmptyState title={tab === 'open' ? 'Nothing needs attention' : 'No returns yet'}>Open a return from an order that has been sent.</EmptyState> : (
        <TableCard>
          <table className="cards-on-phone">
            <caption className="sr-only">Returns</caption>
            <thead><tr><th scope="col">Return</th><th scope="col">Order</th><th scope="col">Customer</th><th scope="col">Reason</th><th scope="col">Items</th><th scope="col">Status</th></tr></thead>
            <tbody>
              {shown.map((r) => {
                const mine = lines.filter((l) => l.return_id === r.id)
                const held = mine.filter((l) => l.disposition === 'hold' && !l.hold_resolved_at).length
                const isOpenRow = open === r.id
                return (
                  <Fragment key={r.id}>
                    <tr>
                      <td data-label="Return"><button type="button" className="link-button" aria-expanded={isOpenRow} onClick={() => setOpen(isOpenRow ? null : r.id)}>{r.display_id}</button>
                        <div className="muted">{formatDateOnly(r.created_at.slice(0, 10), prefs.format)}</div></td>
                      <td data-label="Order">{r.orders ? <Link to={`/orders/${r.order_id}`}>{r.orders.display_id}</Link> : '—'}</td>
                      <td data-label="Customer">{r.orders?.customer_name ?? '—'}</td>
                      <td data-label="Reason">{r.reason}<div className="muted">{KIND_LABEL[r.kind]}</div></td>
                      <td data-label="Items" className="num">{mine.length}</td>
                      <td data-label="Status"><span className={`badge ${r.status === 'received' ? 'badge--completed' : r.status === 'cancelled' ? 'badge--cancelled' : ''}`}>{RETURN_STATUS_LABEL[r.status]}</span>
                        {held > 0 && <div className="muted">{held} on hold</div>}</td>
                    </tr>
                    {isOpenRow && (
                      <tr><td colSpan={6}>
                        <ReturnCard ret={r} lines={mine} refunds={refunds.filter((f) => f.return_id === r.id)}
                          tables={ref.data.tables} isAdmin={isAdmin} today={today} digits={ref.data.settings.currency_minor_digits} />
                      </td></tr>
                    )}
                  </Fragment>
                )
              })}
            </tbody>
          </table>
        </TableCard>
      )}
    </>
  )
}
