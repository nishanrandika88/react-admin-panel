import { Paged } from '../components/usePaged'
import { useMemo } from 'react'
import { ErrorState, LoadingState } from '../components/StateViews'
import { formatDateTime } from '../lib/format'
import type { RefData } from '../reference/api'
import { useAppSettings } from '../settings/api'
import { describePriceChange, usePriceHistory } from './history'

/** Admin only: who changed which price, when, from what to what. Saved orders keep the price they were made at. */
export function PriceHistory({ data }: { data: RefData }) {
  const q = usePriceHistory(true)
  const app = useAppSettings()
  const rows = useMemo(() => (q.data ?? []).map((e) => describePriceChange(e, data.tables, data.settings.currency_minor_digits)).filter((x) => x !== null), [q.data, data])
  if (q.isPending || app.isPending) return <LoadingState label="Loading price history…" />
  if (q.isError) return <ErrorState message={(q.error as Error).message} onRetry={() => void q.refetch()} />
  const cur = data.settings.currency_code
  const when = (ts: string) => (app.data ? formatDateTime(ts, app.data.timezone, app.data.date_format) : ts.slice(0, 16).replace('T', ' '))
  return (
    <section className="stack" aria-labelledby="ph-title">
      <h2 id="ph-title">Price history</h2>
      <p className="muted">The most recent price changes, newest first. Prices are in {cur}.</p>
      {rows.length === 0 ? <p role="status">No price changes recorded yet.</p> : (
        <Paged rows={rows}>{(page, footer) => (<>
        <div className="table-wrap"><table>
          <caption className="sr-only">Price changes</caption>
          <thead><tr><th scope="col">When</th><th scope="col">Who</th><th scope="col">Price</th><th scope="col">From</th><th scope="col">To</th></tr></thead>
          <tbody>{page.map((r) => (
            <tr key={r.id}><td>{when(r.at)}</td><td>{r.who}</td><td>{r.what}</td><td>{r.from}</td><td>{r.to}</td></tr>
          ))}</tbody>
        </table></div>
        {footer}</>)}</Paged>
      )}
    </section>
  )
}
