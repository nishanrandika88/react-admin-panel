import { useState } from 'react'
import { useIsAdmin } from '../catalog/api'
import { EmptyState, ErrorState, LoadingState } from '../components/StateViews'
import { InfoTip } from '../components/InfoTip'
import { todayIn, useShopSettings } from '../orders/api'
import { useReference } from '../reference/api'
import { useReturns } from '../returns/api'
import { ReturnCard } from '../returns/ReturnCard'
import { Paged } from '../components/usePaged'

/** Returns waiting for a parcel or with pieces still on hold are "open". Start a return from the order itself. */
export function ReturnsPage() {
  const isAdmin = useIsAdmin()
  const ret = useReturns(); const ref = useReference(); const settings = useShopSettings()
  const [tab, setTab] = useState<'open' | 'all'>('open')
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
        <Paged rows={shown} size={10}>{(page, footer) => (<>
          <div className="stack">{page.map((r) => (
            <ReturnCard key={r.id} ret={r} lines={lines.filter((l) => l.return_id === r.id)} refunds={refunds.filter((f) => f.return_id === r.id)}
              tables={ref.data.tables} isAdmin={isAdmin} today={today} digits={ref.data.settings.currency_minor_digits} />
          ))}</div>{footer}</>)}</Paged>
      )}
    </>
  )
}
