import { Plus } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../auth/AuthContext'
import { CUSTOMER_PAGE, useCustomerOrders, useCustomers, useSaveCustomer, useSetCustomerActive, type Customer, type CustomerInput } from '../customers/api'
import { Field } from '../components/Field'
import { InfoTip } from '../components/InfoTip'
import { EmptyState, ErrorState, LoadingState } from '../components/StateViews'
import { SearchBox, TableCard } from '../components/TableCard'
import { formatMinor } from '../lib/money'
import { ORDER_STATUS_LABEL, type OrderStatus } from '../orders/types'

const empty: CustomerInput = { name: '', phone: '', email: '', address: '', notes: '' }
const toInput = (c: Customer): CustomerInput => ({ name: c.name, phone: c.phone, email: c.email ?? '', address: c.address, notes: c.notes ?? '' })

function check(v: CustomerInput): Partial<Record<keyof CustomerInput, string>> {
  const e: Partial<Record<keyof CustomerInput, string>> = {}
  if (!v.name.trim()) e.name = 'Enter the customer\'s name.'
  const digits = v.phone.replace(/\D/g, '').length
  if (!/^\+?[0-9 ()-]{7,20}$/.test(v.phone.trim()) || digits < 7 || digits > 15) e.phone = 'Enter 7 to 15 digits. A leading + is fine.'
  if (v.email.trim() && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v.email.trim())) e.email = 'That email address does not look right.'
  return e
}

function CustomerForm({ customer, onDone }: { customer: Customer | null; onDone: () => void }) {
  const [v, setV] = useState<CustomerInput>(customer ? toInput(customer) : empty)
  const [errors, setErrors] = useState<ReturnType<typeof check>>({})
  const [serverError, setServerError] = useState<string | null>(null)
  const save = useSaveCustomer()
  const orders = useCustomerOrders(customer?.id ?? null)
  const set = (k: keyof CustomerInput) => (e: { target: { value: string } }) => setV((o) => ({ ...o, [k]: e.target.value }))

  const submit = async (ev: FormEvent) => {
    ev.preventDefault()
    setServerError(null)
    const found = check(v)
    setErrors(found)
    if (Object.keys(found).length) return
    try { await save.mutateAsync({ id: customer?.id, values: v }); onDone() } catch (e) { setServerError((e as Error).message) }
  }
  return (
    <form className="card stack" onSubmit={(e) => void submit(e)} noValidate aria-label={customer ? `Edit ${customer.name}` : 'New customer'}>
      <h2>{customer ? `Edit ${customer.display_id}` : 'New customer'}</h2>
      {serverError && <p role="alert" className="form-error">{serverError}</p>}
      <div className="form-grid">
        <Field label="Name" autoComplete="off" value={v.name} onChange={set('name')} error={errors.name} />
        <Field label="Mobile number" type="tel" inputMode="tel" autoComplete="off" value={v.phone} onChange={set('phone')} error={errors.phone}
          hint="Used to recognise this customer on future orders. 0771234567 and +94 77 123 4567 count as the same number." />
        <Field label="Email (optional)" type="email" autoComplete="off" value={v.email} onChange={set('email')} error={errors.email} />
        <div className="field span-all">
          <div className="field__label"><label htmlFor="c-address">Delivery address</label></div>
          <textarea id="c-address" rows={2} value={v.address} onChange={set('address')} />
        </div>
        <div className="field span-all">
          <div className="field__label"><label htmlFor="c-notes">Notes (optional)</label></div>
          <textarea id="c-notes" rows={2} value={v.notes} onChange={set('notes')} />
        </div>
      </div>
      <div className="row-actions">
        <button type="submit" className="btn btn--primary" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save customer'}</button>
        <button type="button" className="btn" onClick={onDone}>Cancel</button>
      </div>
      {customer && (
        <div>
          <h3>Recent orders</h3>
          {orders.isPending ? <p className="muted" role="status">Loading orders…</p>
            : orders.isError ? <p role="alert" className="form-error">{(orders.error as Error).message}</p>
            : orders.data.length === 0 ? <p className="muted">No orders yet.</p>
            : <ul>{orders.data.map((o) => (
              <li key={o.id}><Link to={`/orders/${o.id}`}>{o.display_id}</Link> · {o.ordered_date} · {ORDER_STATUS_LABEL[o.status as OrderStatus] ?? o.status} · {formatMinor(o.order_total_minor, o.currency_code, o.currency_minor_digits)}</li>
            ))}</ul>}
        </div>
      )}
    </form>
  )
}

export function CustomersPage() {
  const { state } = useAuth()
  const isAdmin = state.status === 'signedIn' && state.profile.role === 'admin'
  const [q, setQ] = useState('')
  const [page, setPage] = useState(0)
  const [inactive, setInactive] = useState(false)
  const [editing, setEditing] = useState<Customer | 'new' | null>(null)
  const list = useCustomers(q, page, inactive)
  const toggle = useSetCustomerActive()
  const [actionError, setActionError] = useState<string | null>(null)
  const pages = Math.max(1, Math.ceil((list.data?.total ?? 0) / CUSTOMER_PAGE))

  return (
    <>
      <div className="page-head">
        <h1>Customers <InfoTip label="About customers">A customer is saved automatically the first time you take an order with a new mobile number. When you enter the same number on a later order, the saved name and address are offered. Orders keep their own copy of the details, so editing a customer here never changes an old order.</InfoTip></h1>
        <button type="button" className="btn btn--primary" onClick={() => setEditing('new')}><Plus size={16} aria-hidden="true" />New customer</button>
      </div>
      {editing && <CustomerForm key={editing === 'new' ? 'new' : editing.id} customer={editing === 'new' ? null : editing} onDone={() => setEditing(null)} />}
      {actionError && <p role="alert" className="form-error">{actionError}</p>}
      {list.isPending ? <LoadingState label="Loading customers…" />
        : list.isError ? <ErrorState message={(list.error as Error).message} onRetry={() => void list.refetch()} />
        : (
          <TableCard title={`${list.data.total} customer${list.data.total === 1 ? '' : 's'}`}
            tools={<>
              <SearchBox value={q} onChange={(v) => { setQ(v); setPage(0) }} label="Search customers by name, number or customer ID" />
              {isAdmin && <label className="check"><input type="checkbox" checked={inactive} onChange={(e) => { setInactive(e.target.checked); setPage(0) }} /> Show deactivated</label>}
            </>}
            footer={pages > 1 ? (
              <div className="tcard__foot row-actions">
                <button type="button" className="btn btn--small" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</button>
                <span role="status">Page {page + 1} of {pages}</span>
                <button type="button" className="btn btn--small" disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}>Next</button>
              </div>) : undefined}>
            {list.data.rows.length === 0 ? (
              <EmptyState title={q ? 'No customers match that search' : 'No customers yet'}>{q ? 'Try a different name or number.' : 'Customers are added automatically when you save an order, or you can add one with New customer.'}</EmptyState>
            ) : (
              <table className="cards-on-phone">
                <thead><tr><th scope="col">Customer</th><th scope="col">Name</th><th scope="col">Mobile</th><th scope="col">Address</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
                <tbody>
                  {list.data.rows.map((c) => (
                    <tr key={c.id}>
                      <td data-label="Customer">{c.display_id}{c.archived_at && <> <span className="badge">Deactivated</span></>}</td>
                      <td data-label="Name">{c.name}</td>
                      <td data-label="Mobile">{c.phone}</td>
                      <td data-label="Address">{c.address || '—'}</td>
                      <td>
                        <span className="row-actions">
                          <button type="button" className="btn btn--small" onClick={() => setEditing(c)}>Edit <span className="sr-only">{c.name}</span></button>
                          <Link className="btn btn--small" to={`/orders?q=${encodeURIComponent(c.phone)}`}>Orders <span className="sr-only">of {c.name}</span></Link>
                          {isAdmin && (
                            <button type="button" className="btn btn--small" disabled={toggle.isPending}
                              onClick={() => { setActionError(null); toggle.mutate({ id: c.id, active: !!c.archived_at }, { onError: (e) => setActionError((e as Error).message) }) }}>
                              {c.archived_at ? 'Reactivate' : 'Deactivate'} <span className="sr-only">{c.name}</span>
                            </button>)}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </TableCard>
        )}
    </>
  )
}
