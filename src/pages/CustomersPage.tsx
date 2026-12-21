import { Plus, Pencil, ShoppingBag, Merge, UserX, UserCheck, X } from 'lucide-react'
import { useState, type FormEvent, type KeyboardEvent } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../auth/AuthContext'
import { CUSTOMER_PAGE, useAddCustomerPhone, useCreateCustomerWithNumbers, useCustomerNumbers, useCustomerOrders, useCustomers, useDuplicateGroups, useMergeCustomers, useRemoveCustomerPhone, useSaveCustomer, useSetCustomerActive, type Customer, type CustomerInput, type NewNumber } from '../customers/api'
import { phoneKey } from '../customers/phone'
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

const MAX_OTHER = 5
/** Other numbers for a customer that is not saved yet: kept on screen and saved together with the customer. */
function PendingNumbers({ mainPhone, numbers, onChange }: { mainPhone: string; numbers: NewNumber[]; onChange: (n: NewNumber[]) => void }) {
  const [phone, setPhone] = useState('')
  const [label, setLabel] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const add = () => {
    const p = phone.trim()
    const digits = p.replace(/\D/g, '').length
    if (!/^\+?[0-9 ()-]{7,20}$/.test(p) || digits < 7 || digits > 15) return setErr('Enter 7 to 15 digits. A leading + is fine.')
    if (phoneKey(p) === phoneKey(mainPhone)) return setErr('That is already the main number.')
    if (numbers.some((n) => phoneKey(n.phone) === phoneKey(p))) return setErr('That number is already in the list.')
    if (numbers.length >= MAX_OTHER) return setErr(`A customer can have up to ${MAX_OTHER} other numbers.`)
    setErr(null); onChange([...numbers, { phone: p, label: label.trim() }]); setPhone(''); setLabel('')
  }
  const onEnter = (e: KeyboardEvent<HTMLInputElement>) => { if (e.key === 'Enter') { e.preventDefault(); if (phone.trim()) add() } }
  return (
    <fieldset className="span-all numbers">
      <legend>Other numbers</legend>
      <p className="muted">Optional. Another way to reach this customer; an order typed with any of these numbers finds them. They are saved with the customer.</p>
      {numbers.length > 0 && <ul className="numbers__list">{numbers.map((n) => (
        <li key={n.phone}>
          <span><strong>{n.phone}</strong>{n.label && <span className="badge">{n.label}</span>}</span>
          <button type="button" className="btn btn--small btn--soft-danger" onClick={() => onChange(numbers.filter((x) => x.phone !== n.phone))}><X size={14} aria-hidden="true" />Remove <span className="sr-only">{n.phone}</span></button>
        </li>))}</ul>}
      {err && <p role="alert" className="form-error">{err}</p>}
      <div className="numbers__add">
        <Field label="New number" type="tel" inputMode="tel" autoComplete="off" value={phone} onKeyDown={onEnter} onChange={(e) => setPhone(e.target.value)} />
        <Field label="Label (optional)" autoComplete="off" value={label} maxLength={30} onKeyDown={onEnter} onChange={(e) => setLabel(e.target.value)} hint="For example WhatsApp or Home" />
        <button type="button" className="btn" disabled={!phone.trim()} onClick={add}><Plus size={16} aria-hidden="true" />Add number</button>
      </div>
    </fieldset>
  )
}

/** The customer's other numbers: add one (with an optional label such as WhatsApp) or remove one that was added by hand. */
function OtherNumbers({ customer }: { customer: Customer }) {
  const q = useCustomerNumbers(customer.id)
  const add = useAddCustomerPhone()
  const remove = useRemoveCustomerPhone()
  const [phone, setPhone] = useState('')
  const [label, setLabel] = useState('')
  const [err, setErr] = useState<string | null>(null)
  // Enter in these two boxes adds the number; it must not save the whole customer form around them
  const onEnter = (e: KeyboardEvent<HTMLInputElement>) => { if (e.key === 'Enter') { e.preventDefault(); if (phone.trim() && !add.isPending) void submit() } }
  const submit = async () => {
    setErr(null)
    try { await add.mutateAsync({ customerId: customer.id, phone, label }); setPhone(''); setLabel('') } catch (e) { setErr((e as Error).message) }
  }
  return (
    <fieldset className="span-all numbers">
      <legend>Other numbers</legend>
      <p className="muted">Another way to reach this customer. An order typed with any of these numbers finds this customer. The main number above stays the main one.</p>
      {q.isPending ? <p className="muted" role="status">Loading numbers…</p>
        : q.isError ? <p role="alert" className="form-error">{(q.error as Error).message}</p>
        : q.data.length === 0 ? <p className="muted">No other numbers yet.</p>
        : <ul className="numbers__list">{q.data.map((n) => (
          <li key={n.phone_key}>
            <span><strong>{n.phone}</strong>{n.label && <span className="badge">{n.label}</span>}{n.kind === 'merged' && <span className="muted"> from a merged customer</span>}</span>
            {n.kind === 'added' && <button type="button" className="btn btn--small btn--soft-danger" disabled={remove.isPending}
              onClick={() => { setErr(null); remove.mutate(n.phone_key, { onError: (e) => setErr((e as Error).message) }) }}><X size={14} aria-hidden="true" />Remove <span className="sr-only">{n.phone}</span></button>}
          </li>))}</ul>}
      {err && <p role="alert" className="form-error">{err}</p>}
      <div className="numbers__add">
        <Field label="New number" type="tel" inputMode="tel" autoComplete="off" value={phone} onKeyDown={onEnter} onChange={(e) => setPhone(e.target.value)} />
        <Field label="Label (optional)" autoComplete="off" value={label} maxLength={30} onKeyDown={onEnter} onChange={(e) => setLabel(e.target.value)} hint="For example WhatsApp or Home" />
        <button type="button" className="btn" disabled={add.isPending || !phone.trim()} onClick={() => void submit()}><Plus size={16} aria-hidden="true" />{add.isPending ? 'Adding…' : 'Add number'}</button>
      </div>
    </fieldset>
  )
}

function CustomerForm({ customer, onDone }: { customer: Customer | null; onDone: () => void }) {
  const [v, setV] = useState<CustomerInput>(customer ? toInput(customer) : empty)
  const [errors, setErrors] = useState<ReturnType<typeof check>>({})
  const [serverError, setServerError] = useState<string | null>(null)
  const save = useSaveCustomer()
  const create = useCreateCustomerWithNumbers()
  const [pending, setPending] = useState<NewNumber[]>([])
  const orders = useCustomerOrders(customer?.id ?? null)
  const set = (k: keyof CustomerInput) => (e: { target: { value: string } }) => setV((o) => ({ ...o, [k]: e.target.value }))

  const submit = async (ev: FormEvent) => {
    ev.preventDefault()
    setServerError(null)
    const found = check(v)
    setErrors(found)
    if (Object.keys(found).length) return
    try {
      // a new customer with other numbers is created in one step (all or nothing); anything else is a plain save
      if (!customer && pending.length) await create.mutateAsync({ values: v, numbers: pending })
      else await save.mutateAsync({ id: customer?.id, values: v })
      onDone()
    } catch (e) { setServerError((e as Error).message) }
  }
  return (
    <form className="card stack" onSubmit={(e) => void submit(e)} noValidate aria-label={customer ? `Edit ${customer.name}` : 'New customer'}>
      <h2>{customer ? `Edit ${customer.display_id}` : 'New customer'}</h2>
      {serverError && <p role="alert" className="form-error">{serverError}</p>}
      <div className="form-grid">
        <Field label="Name" autoComplete="off" value={v.name} onChange={set('name')} error={errors.name} />
        <Field label="Mobile number" type="tel" inputMode="tel" autoComplete="off" value={v.phone} onChange={set('phone')} error={errors.phone}
          hint="Used to recognise this customer on future orders. 0771234567 and +94 77 123 4567 count as the same number." />
        {customer ? <OtherNumbers customer={customer} /> : <PendingNumbers mainPhone={v.phone} numbers={pending} onChange={setPending} />}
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
        <button type="submit" className="btn btn--primary" disabled={save.isPending || create.isPending}>{save.isPending || create.isPending ? 'Saving…' : 'Save customer'}</button>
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

/** Merge one customer into another. The reason is kept; the merged number leads to the kept customer from now on. */
function MergeDialog({ source, target, onDone }: { source: Customer; target: Customer | null; onDone: () => void }) {
  const merge = useMergeCustomers()
  const [q, setQ] = useState('')
  const [pick, setPick] = useState<Customer | null>(target)
  const [reason, setReason] = useState('')
  const [key] = useState(() => crypto.randomUUID())
  const [err, setErr] = useState<string | null>(null)
  const found = useCustomers(q, 0, false)
  const candidates = (found.data?.rows ?? []).filter((c) => c.id !== source.id && !c.merged_into_id)
  const submit = async () => {
    setErr(null)
    if (!pick) return setErr('Choose the customer to keep.')
    if (!reason.trim()) return setErr('Enter a reason for the merge.')
    try { await merge.mutateAsync({ sourceId: source.id, targetId: pick.id, reason, clientKey: key }); onDone() } catch (e) { setErr((e as Error).message) }
  }
  const line = (c: Customer) => `${c.display_id} · ${c.name} · ${c.phone}`
  return (
    <div className="card stack" role="group" aria-label={`Merge ${source.display_id}`}>
      <h2>Merge {source.display_id}</h2>
      <p><strong>{line(source)}</strong> will be deactivated and merged into the customer you keep.</p>
      {!target && (
        <div className="stack">
          <SearchBox value={q} onChange={setQ} label="Find the customer to keep" />
          {candidates.length > 0 && (
            <ul className="stack">{candidates.slice(0, 8).map((c) => (
              <li key={c.id}><label className="check"><input type="radio" name="keep" checked={pick?.id === c.id} onChange={() => setPick(c)} /> {line(c)}</label></li>
            ))}</ul>
          )}
        </div>
      )}
      {pick && <p>Keep: <strong>{line(pick)}</strong></p>}
      <ul>
        <li>Their orders stay exactly as they are and appear under the customer you keep.</li>
        <li>{source.phone} will lead to the kept customer, so a new order with that number does not create another record.</li>
        <li>Blank email or address on the kept customer are filled in; nothing is overwritten. A record of the merge keeps everything.</li>
        <li>This cannot be undone from the app.</li>
      </ul>
      <div className="field"><label htmlFor="merge-reason">Reason</label><input id="merge-reason" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></div>
      {err && <p role="alert" className="form-error">{err}</p>}
      <div className="row-actions">
        <button type="button" className="btn btn--danger" disabled={merge.isPending} onClick={() => void submit()}>{merge.isPending ? 'Merging…' : 'Merge customers'}</button>
        <button type="button" className="btn" onClick={onDone}>Cancel</button>
      </div>
    </div>
  )
}

/** Customers that share a name: likely the same person. Each can be merged into the oldest one. */
function Duplicates({ isAdmin, onMerge }: { isAdmin: boolean; onMerge: (source: Customer, target: Customer) => void }) {
  const groups = useDuplicateGroups()
  if (groups.isPending) return <LoadingState label="Looking for duplicates…" />
  if (groups.isError) return <ErrorState message={(groups.error as Error).message} onRetry={() => void groups.refetch()} />
  if (groups.data.length === 0) return <EmptyState title="No likely duplicates">No two active customers share a name.</EmptyState>
  return (
    <div className="stack">
      {groups.data.map((g) => (
        <section key={g.name_key} className="card stack" aria-label={`Customers named ${g.name_key}`}>
          <h2>{g.members[0]?.name ?? g.name_key} ({g.n})</h2>
          <ul className="stack">{g.members.map((c) => <li key={c.id}>{c.display_id} · {c.phone} · {c.address || 'no address'}</li>)}</ul>
          {isAdmin && g.members.length >= 2 && (
            <div className="row-actions">
              {g.members.slice(1).map((c) => <button key={c.id} type="button" className="btn btn--small" onClick={() => onMerge(c, g.members[0]!)}>{`Merge ${c.display_id} into ${g.members[0]!.display_id}`}</button>)}
            </div>
          )}
        </section>
      ))}
    </div>
  )
}

export function CustomersPage() {
  const { state } = useAuth()
  const isAdmin = state.status === 'signedIn' && state.profile.role === 'admin'
  const [q, setQ] = useState('')
  const [page, setPage] = useState(0)
  const [inactive, setInactive] = useState(false)
  const [editing, setEditing] = useState<Customer | 'new' | null>(null)
  const [merging, setMerging] = useState<{ source: Customer; target: Customer | null } | null>(null)
  const [tab, setTab] = useState<'all' | 'duplicates'>('all')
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
      <nav aria-label="Customer views"><ul className="tabs">
        <li><button type="button" className="btn" aria-pressed={tab === 'all'} onClick={() => setTab('all')}>All customers</button></li>
        <li><button type="button" className="btn" aria-pressed={tab === 'duplicates'} onClick={() => setTab('duplicates')}>Possible duplicates</button></li>
      </ul></nav>
      {merging && <MergeDialog key={merging.source.id} source={merging.source} target={merging.target} onDone={() => setMerging(null)} />}
      {tab === 'duplicates' && <Duplicates isAdmin={isAdmin} onMerge={(source, target) => setMerging({ source, target })} />}
      {tab === 'all' && <>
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
                      <td data-label="Customer">{c.display_id}{c.archived_at && <> <span className="badge">{c.merged_into_id ? 'Merged' : 'Deactivated'}</span></>}</td>
                      <td data-label="Name">{c.name}</td>
                      <td data-label="Mobile">{c.phone}{(c.others ?? []).map((n) => <div key={n.phone_key} className="muted numbers__other">{n.phone}{n.label ? ` (${n.label})` : ''}</div>)}</td>
                      <td data-label="Address">{c.address || '—'}</td>
                      <td>
                        <span className="row-actions">
                          <button type="button" className="btn btn--small" onClick={() => setEditing(c)}><Pencil size={14} aria-hidden="true" />Edit <span className="sr-only">{c.name}</span></button>
                          <Link className="btn btn--small btn--soft-info" to={`/orders?q=${encodeURIComponent(c.phone)}`}><ShoppingBag size={14} aria-hidden="true" />Orders <span className="sr-only">of {c.name}</span></Link>
                          {isAdmin && !c.archived_at && <button type="button" className="btn btn--small btn--soft-warn" onClick={() => setMerging({ source: c, target: null })}><Merge size={14} aria-hidden="true" />Merge <span className="sr-only">{c.name} into another customer</span></button>}
                          {isAdmin && !c.merged_into_id && (
                            <button type="button" className={`btn btn--small ${c.archived_at ? 'btn--soft-success' : 'btn--soft-danger'}`} disabled={toggle.isPending}
                              onClick={() => { setActionError(null); toggle.mutate({ id: c.id, active: !!c.archived_at }, { onError: (e) => setActionError((e as Error).message) }) }}>
                              {c.archived_at ? <UserCheck size={14} aria-hidden="true" /> : <UserX size={14} aria-hidden="true" />}{c.archived_at ? 'Reactivate' : 'Deactivate'} <span className="sr-only">{c.name}</span>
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
      </>}
    </>
  )
}
