import { useState, type FormEvent } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { EmptyState, ErrorState, LoadingState } from '../components/StateViews'
import { formatDateOnly } from '../lib/format'
import { formatMinor } from '../lib/money'
import { useDisplayPrefs } from '../settings/api'
import { useOrderList } from '../orders/api'
import { DEFAULT_PARAMS, PAGE_SIZE, parseListParams, rangeError, SORT_COLUMNS, toSearchParams, type ListParams, type SortColumn } from '../orders/search'
import { DELIVERY_STATUS_LABEL, ORDER_STATUS_LABEL, ORDER_STATUSES, PAYMENT_LABEL, PAYMENT_STATUS_LABEL } from '../orders/types'
import { Plus, Search } from 'lucide-react'
import { Pager, TableCard } from '../components/TableCard'

const SORT_LABEL: Record<SortColumn, string> = {
  ordered_date: 'Ordered date', display_id: 'Order ID', customer_name: 'Customer', status: 'Status', order_total_minor: 'Order total',
}

export function StatusBadge({ status }: { status: keyof typeof ORDER_STATUS_LABEL }) {
  return <span className={`badge badge--${status}`}>{ORDER_STATUS_LABEL[status]}</span>
}

export function OrdersPage() {
  const [sp, setSp] = useSearchParams()
  const params = parseListParams(sp)
  const [q, setQ] = useState(params.q)
  const [customer, setCustomer] = useState(params.customer)
  const set = (patch: Partial<ListParams>) => setSp(toSearchParams({ ...params, page: 1, ...patch }), { replace: true })
  const rangeProblem = rangeError(params)
  const prefs = useDisplayPrefs()
  const go = useNavigate()
  const list = useOrderList(rangeProblem ? { ...params, from: '', to: '' } : params)
  const submit = (e: FormEvent) => { e.preventDefault(); set({ q: q.trim(), customer: customer.trim() }) }
  const clear = () => { setQ(''); setCustomer(''); setSp(toSearchParams(DEFAULT_PARAMS), { replace: true }) }
  const filtered = !!(params.q || params.customer || params.status || params.payment || params.from || params.to)
  const pages = list.data ? Math.max(1, Math.ceil(list.data.total / PAGE_SIZE)) : 1

  return (
    <>
      <div className="page-head">
        <h1>Orders</h1>
        <Link className="btn btn--primary" to="/orders/new"><Plus size={16} aria-hidden="true" />New order</Link>
      </div>

      <form className="card filters" role="search" aria-label="Find orders" onSubmit={submit}>
        <div className="form-grid form-grid--4">
          <div className="field">
            <label htmlFor="f-q">Search</label>
            <input id="f-q" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Order ID, name, phone or tracking no." autoComplete="off" />
          </div>
          <div className="field">
            <label htmlFor="f-customer">Customer name</label>
            <input id="f-customer" value={customer} onChange={(e) => setCustomer(e.target.value)} autoComplete="off" />
          </div>
          <div className="field">
            <label htmlFor="f-status">Status</label>
            <select id="f-status" value={params.status} onChange={(e) => set({ status: e.target.value as ListParams['status'] })}>
              <option value="">All statuses</option>
              {ORDER_STATUSES.map((s) => <option key={s} value={s}>{ORDER_STATUS_LABEL[s]}</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor="f-pay">Payment</label>
            <select id="f-pay" value={params.payment} onChange={(e) => set({ payment: e.target.value as ListParams['payment'] })}>
              <option value="">Paid and COD</option>
              {(['paid', 'cod'] as const).map((k) => <option key={k} value={k}>{PAYMENT_LABEL[k]}</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor="f-from">Ordered from</label>
            <input id="f-from" type="date" value={params.from} onChange={(e) => set({ from: e.target.value })} aria-invalid={rangeProblem ? true : undefined} />
          </div>
          <div className="field">
            <label htmlFor="f-to">Ordered to</label>
            <input id="f-to" type="date" value={params.to} onChange={(e) => set({ to: e.target.value })} aria-invalid={rangeProblem ? true : undefined} />
          </div>
          <div className="field">
            <label htmlFor="f-sort">Sort by</label>
            <select id="f-sort" value={params.sort} onChange={(e) => set({ sort: e.target.value as SortColumn })}>
              {SORT_COLUMNS.map((c) => <option key={c} value={c}>{SORT_LABEL[c]}</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor="f-dir">Order</label>
            <select id="f-dir" value={params.dir} onChange={(e) => set({ dir: e.target.value as 'asc' | 'desc' })}>
              <option value="desc">Newest / highest first</option>
              <option value="asc">Oldest / lowest first</option>
            </select>
          </div>
        </div>
        {rangeProblem && <p role="alert" className="field__error">{rangeProblem} The date filter is ignored until it is fixed.</p>}
        <div className="row-actions">
          <button type="submit" className="btn btn--primary"><Search size={16} aria-hidden="true" />Search</button>
          <button type="button" className="btn" onClick={clear} disabled={!filtered && !q && !customer}>Clear filters</button>
        </div>
      </form>

      <div aria-live="polite" className="muted list-count">
        {list.data && `${list.data.total} order${list.data.total === 1 ? '' : 's'}${filtered ? ' match' : ''}`}
      </div>

      {list.isPending ? <LoadingState label="Loading orders…" />
        : list.isError ? <ErrorState message={(list.error as Error).message} onRetry={() => void list.refetch()} />
        : list.data.rows.length === 0 ? (
          filtered
            ? <EmptyState title="No orders match">Try removing a filter or searching for something else.</EmptyState>
            : <EmptyState title="No orders yet">Create the first order with “New order”.</EmptyState>
        ) : (
          <>
            <TableCard footer={<Pager shown={list.data.rows.length} total={list.data.total} page={Math.min(params.page, pages)} pages={pages} onPage={(p) => set({ page: p })} />}>
              <table className="cards-on-phone">
                <caption className="sr-only">Orders</caption>
                <thead><tr><th scope="col">Order</th><th scope="col">Customer</th><th scope="col">Payment</th><th scope="col">Status</th><th scope="col" className="num">Total</th></tr></thead>
                <tbody>
                  {list.data.rows.map((o) => (
                    <tr key={o.id} className="row--link" onClick={(e) => { if (!(e.target as HTMLElement).closest('a,button')) go(`/orders/${o.id}`) }}>
                      <td data-label="Order"><Link to={`/orders/${o.id}`}><strong>{o.display_id}</strong></Link><div className="muted">{formatDateOnly(o.ordered_date, prefs.format)}</div></td>
                      <td data-label="Customer">{o.customer_name}<div className="muted">{o.contact_number}</div></td>
                      <td data-label="Payment"><span className={`badge ${o.payment_status === 'paid' || o.payment_status === 'cod_remitted' ? 'badge--ok' : o.payment_status === 'awaiting_verification' ? 'badge--warn' : ''}`}>{o.payment_status ? PAYMENT_STATUS_LABEL[o.payment_status] : PAYMENT_LABEL[o.payment_type]}</span></td>
                      <td data-label="Status"><StatusBadge status={o.status} />{o.delivery_status && o.delivery_status !== 'not_shipped' && o.status !== 'cancelled' && <div className="muted">{DELIVERY_STATUS_LABEL[o.delivery_status]}</div>}</td>
                      <td data-label="Total" className="num"><strong>{formatMinor(Number(o.order_total_minor), o.currency_code, o.currency_minor_digits)}</strong></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableCard>
          </>
        )}
    </>
  )
}
