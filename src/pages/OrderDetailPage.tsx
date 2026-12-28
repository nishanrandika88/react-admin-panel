import { useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useCatalog, useIsAdmin } from '../catalog/api'
import { useReference } from '../reference/api'
import { AUDIENCE_LABEL } from '../catalog/types'
import { EmptyState, ErrorState, LoadingState } from '../components/StateViews'
import { formatDateOnly, formatDateTime } from '../lib/format'
import { formatMinor } from '../lib/money'
import { useDisplayPrefs } from '../settings/api'
import { specText } from '../reference/specs'
import { todayIn, useOrder, useOrderAction, useOrderHistory, useShopSettings, type OrderPatch } from '../orders/api'
import { FreeDeliveryCost } from '../finance/FreeDeliveryCost'
import { TracksPanel } from '../orders/TracksPanel'
import { useReturns } from '../returns/api'
import { ReturnCard } from '../returns/ReturnCard'
import { StartReturn, takenItems } from '../returns/StartReturn'
import { itemChangeBlocker, itemsEditable, offeredMoves, isFinished, transitionBlockers } from '../orders/transitions'
import { DESIGN_SOURCE_LABEL, ITEM_STATUS_LABEL, ORDER_STATUS_LABEL, PAYMENT_LABEL, TRACKING_LABEL } from '../orders/types'
import { StatusBadge } from './OrdersPage'
import { Panel } from '../components/Panel'
import { ArrowLeft, Pencil } from 'lucide-react'
import { TableCard } from '../components/TableCard'

export function OrderDetailPage() {
  const { id } = useParams()
  const detail = useOrder(id)
  const catalog = useCatalog()
  const ref = useReference()
  const settings = useShopSettings()
  const prefs = useDisplayPrefs()
  const isAdmin = useIsAdmin()
  const history = useOrderHistory(id, isAdmin)
  const action = useOrderAction(id ?? '')
  const returns = useReturns()
  const [error, setError] = useState<string | null>(null)
  const [tracking, setTracking] = useState<string | null>(null)   // typed in the dispatch step; saved together with the move to Dispatched
  const [cancelling, setCancelling] = useState(false)
  const [reason, setReason] = useState('')

  if (detail.isPending || catalog.isPending || ref.isPending || settings.isPending) return <><h1>Order</h1><LoadingState label="Loading order…" /></>
  if (detail.isError || catalog.isError || ref.isError || settings.isError) {
    return <><h1>Order</h1><ErrorState message="Could not load this order. Check your connection and try again." onRetry={() => { void detail.refetch(); void catalog.refetch(); void ref.refetch(); void settings.refetch() }} /></>
  }
  if (!detail.data) return <><h1>Order</h1><EmptyState title="Order not found">It may not exist or you may not have access. <Link to="/orders">Back to orders</Link></EmptyState></>

  const { order: o, items } = detail.data
  const cat = catalog.data
  const tz = settings.data.timezone
  const money = (n: number) => formatMinor(n, o.currency_code, o.currency_minor_digits)
  const day = (iso: string | null) => (iso ? todayIn(tz, new Date(iso)) : '—')
  const tb = ref.data?.tables ?? {}
  const nameOf = (table: string, rid: string | null, field = 'name') => (rid ? String(tb[table]?.find((r) => r.id === rid)?.[field] ?? 'Unknown') : '')
  const colorName = (cid: string) => cat.colors.find((c) => c.id === cid)?.name ?? nameOf('colors', cid)
  const legacyOrder = o.pricing_mode === 'legacy'
  const productLine = (it: (typeof items)[number]) => it.style_id
    ? <>{cat.styles.find((s) => s.id === it.style_id)?.name ?? 'Unknown style'} <span className="muted">({it.audience ? AUDIENCE_LABEL[it.audience] : ''})</span></>
    : <>{nameOf('products', it.product_id)} <span className="muted">({nameOf('product_variants', it.variant_id)})</span></>
  const detailLine = (it: (typeof items)[number]) => it.style_id
    ? <>{colorName(it.color_id)} · {it.size_label}</>
    : <>{colorName(it.color_id)} · {nameOf('sizes', it.size_id, 'label')}{specText(tb, it.gsm_id, it.fabric_id) && ` · ${specText(tb, it.gsm_id, it.fabric_id)}`}</>
  const returnsOf = (returns.data?.returns ?? []).filter((r) => r.order_id === o.id)
  const activeCount = items.filter((i) => i.status !== 'cancelled').length
  const finished = isFinished(o.status)

  const run = async (p: OrderPatch) => {
    setError(null)
    try { await action.mutateAsync(p); return true } catch (e) { setError((e as Error).message); return false }
  }
  const moves = offeredMoves(o.status)
  const confirmCancel = async () => {
    if (await run({ kind: 'status', status: 'cancelled', cancelReason: reason })) { setCancelling(false); setReason('') }
  }
  const cancelBlockers = transitionBlockers(o, items, 'cancelled', reason)

  return (
    <div className="stack">
      <div className="page-head">
        <h1>{o.display_id} <StatusBadge status={o.status} /></h1>
        <div className="row-actions">
          <Link className="btn" to="/orders"><ArrowLeft size={16} aria-hidden="true" />All orders</Link>
          {!finished && <Link className="btn btn--primary" to={`/orders/${o.id}/edit`}><Pencil size={16} aria-hidden="true" />Edit order</Link>}
        </div>
      </div>
      {error && <p role="alert" className="form-error">{error}</p>}

      <Panel id="sum" title="Order details" summary={`${o.customer_name} · ${o.contact_number}`}>
        <dl className="details">
          <div><dt>Customer</dt><dd>{o.customer_name}</dd></div>
          <div><dt>Contact number</dt><dd>{o.contact_number}</dd></div>
          {(o.extra_contact_numbers ?? []).length > 0 && <div><dt>Other numbers</dt><dd>{o.extra_contact_numbers.map((x) => <div key={x.phone}>{x.phone}{x.label ? <span className="muted"> ({x.label})</span> : null}</div>)}</dd></div>}
          <div><dt>Delivery address</dt><dd className="pre">{o.address}</dd></div>
          <div><dt>Ordered date</dt><dd>{formatDateOnly(o.ordered_date, prefs.format)}</dd></div>
          <div><dt>Payment</dt><dd>{PAYMENT_LABEL[o.payment_type]}{o.payment_type === 'cod' && (o.cod_collected_at ? ` — cash collected ${day(o.cod_collected_at)}` : ' — cash not yet collected')}</dd></div>
          <div><dt>{TRACKING_LABEL}</dt><dd>{o.tracking_number ?? <span className="muted">Not entered yet</span>}</dd></div>
          <div><dt>Completed date</dt><dd>{o.completed_at ? day(o.completed_at) : <span className="muted">Not completed</span>}</dd></div>
          {o.status === 'cancelled' && <div><dt>Cancelled</dt><dd>{day(o.cancelled_at)} — {o.cancel_reason}</dd></div>}
          {o.note && <div><dt>Note</dt><dd className="pre">{o.note}</dd></div>}
        </dl>
      </Panel>

      <TracksPanel o={o} isAdmin={isAdmin} day={day} setError={setError} />

      {isAdmin && o.courier_charge_minor === 0 && <FreeDeliveryCost orderId={o.id} currency={o.currency_code} digits={o.currency_minor_digits} />}

      {(o.status === 'dispatched' || o.status === 'completed' || returnsOf.length > 0) && (
        <Panel id="returns" title="Returns and refunds" summary={returnsOf.length ? `${returnsOf.length} return${returnsOf.length === 1 ? '' : 's'}` : 'None'}>
          <div className="stack">
            {returnsOf.map((r) => (
              <ReturnCard key={r.id} ret={r} lines={returns.data!.lines.filter((l) => l.return_id === r.id)} refunds={returns.data!.refunds.filter((f) => f.return_id === r.id)}
                tables={tb} isAdmin={isAdmin} today={todayIn(tz)} digits={o.currency_minor_digits} showOrder={false} />
            ))}
            {(o.status === 'dispatched' || o.status === 'completed') && <StartReturn orderId={o.id} items={items} taken={takenItems(returns.data?.lines.filter((l) => returnsOf.some((r) => r.id === l.return_id)) ?? [])} deliveryFailed={o.delivery_status === 'failed'} tables={tb} />}
          </div>
        </Panel>
      )}

      <Panel id="items-h" title="Items" summary={`${activeCount} of ${items.length} item${items.length === 1 ? '' : 's'} active`}>
        <div className="stack">
        <TableCard>
          <table className="cards-on-phone">
            <caption className="sr-only">{`Items in ${o.display_id}`}</caption>
            <thead><tr><th scope="col">Item</th><th scope="col">Garment</th><th scope="col">Prints and packing</th><th scope="col">Status</th><th scope="col" className="num">Price</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>
              {items.map((it) => {
                const toggle = it.status === 'done' ? 'todo' : 'done'
                const blockToggle = it.status === 'cancelled' ? 'x' : itemChangeBlocker(o.status, it, toggle, activeCount)
                const blockCancel = it.status === 'cancelled' ? 'x' : itemChangeBlocker(o.status, it, 'cancelled', activeCount)
                const prints = it.prints ?? []
                return (
                  <tr key={it.id} className={it.status === 'cancelled' ? 'row--cancelled' : undefined}>
                    <td data-label="Item">{it.line_no}<div className="muted">{DESIGN_SOURCE_LABEL[it.design_source]}{it.design_id ? ` · ID ${it.design_id}` : ''}</div></td>
                    <td data-label="Garment">{productLine(it)}<div className="muted">{detailLine(it)}</div></td>
                    <td data-label="Prints and packing">
                      {!it.style_id && <div>{prints.length === 0 ? 'No print' : `Prints: ${prints.map((p) => `${p.design_name} · ${nameOf('print_sizes', p.print_size_id)} · ${nameOf('print_locations', p.print_location_id)}`).join('; ')}`}</div>}
                      {it.packing.length > 0 && <div className="muted">{it.packing.map((p) => `${p.name} × ${p.quantity}`).join(', ')}</div>}
                      {it.design_option && <div className="muted">{it.design_option}</div>}
                    </td>
                    <td data-label="Status"><span className={`badge badge--item-${it.status}`}>{ITEM_STATUS_LABEL[it.status]}</span></td>
                    <td data-label="Price" className="num">{money(it.price_minor)}
                      {!it.style_id && it.unit_price_minor !== null && (it.margin_value ?? 0) > 0 && (
                        <div className="muted">Price {money(it.unit_price_minor)} + margin {it.margin_type === 'percent' ? `${it.margin_value}%` : money(it.margin_value ?? 0)}</div>)}
                      {it.catalog_product_id && <div className="muted">Loaded from product catalogue</div>}
                      {it.manual_reason && <div className="muted">Manual price reason: {it.manual_reason}</div>}
                    </td>
                    <td data-label="Actions">
                      {it.status !== 'cancelled' && itemsEditable(o.status) && (
                        <span className="row-actions">
                          <button type="button" className="btn btn--small" disabled={!!blockToggle || action.isPending} title={blockToggle ?? undefined}
                            onClick={() => void run({ kind: 'item', itemId: it.id, status: toggle })}>
                            {it.status === 'done' ? `Reopen item ${it.line_no}` : `Mark item ${it.line_no} done`}
                          </button>
                          <button type="button" className="btn btn--small" disabled={!!blockCancel || action.isPending} title={blockCancel ?? undefined}
                            onClick={() => void run({ kind: 'item', itemId: it.id, status: 'cancelled' })}>
                            Cancel item {it.line_no}
                          </button>
                        </span>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </TableCard>
        {o.extra_packing.length > 0 && (
          <div className="subpanel">
            <h3>Extra packing</h3>
            <p>{o.extra_packing.map((p) => `${p.name} x${p.quantity}`).join(', ')} — {money(o.extra_packing_minor)}{o.extra_packing_manual_minor !== null ? ' (manual)' : ''}</p>
            {o.extra_packing_reason && <p className="muted">Manual price reason: {o.extra_packing_reason}</p>}
          </div>
        )}
        </div>
      </Panel>

      <section className="card totals" aria-label="Totals">
          <dl className="totals__list">
            <div><dt>Subtotal</dt><dd>{money(o.items_total_minor)}</dd></div>
            {o.extra_packing_minor > 0 && <div><dt>Extra packing</dt><dd>{money(o.extra_packing_minor)}</dd></div>}
            {o.margin_percent > 0 && <div><dt>Margin ({o.margin_percent}%)</dt><dd>{money(o.margin_minor)}</dd></div>}
            {o.discount_minor > 0 && <div><dt>Discount{o.discount_type === 'percent' ? ` (${o.discount_value}%)` : ''}</dt><dd>− {money(o.discount_minor)}</dd></div>}
            <div><dt>Courier charge{o.courier_source === 'override' ? ' (manual)' : ''}</dt><dd>{money(o.courier_charge_minor)}</dd></div>
            <div className="totals__grand"><dt>Order total</dt><dd>{money(o.order_total_minor)}</dd></div>
          </dl>
          {o.courier_source === 'rate' && <p className="muted">Courier: {o.weight_kg} kg — first kg {money(o.courier_first_kg_minor ?? 0)} + {o.courier_extra_kg} extra kg x {money(o.courier_additional_kg_minor ?? 0)}.</p>}
          {o.courier_source === 'override' && <p className="muted">Manual courier charge. Reason: {o.courier_reason}</p>}
          {legacyOrder && <p className="muted">Created before automatic pricing; prices are as typed then and no margin applies.</p>}
          {o.status === 'cancelled' && <p className="muted">Totals are as they were when the order was cancelled.</p>}
      </section>

      {!finished && (
        <Panel id="act" title="Move this order on" summary={`Now ${ORDER_STATUS_LABEL[o.status]}`}>
          <p className="muted">{({
            new: 'Press and finish every item, tick each one Done, then mark the order Ready.',
            in_progress: 'Tick every item Done, then mark the order Ready.',
            ready: 'Verify the payment and enter the tracking number, then mark it Dispatched.',
            dispatched: 'When the customer has it (and COD cash is collected), mark it Completed.',
          } as Record<string, string>)[o.status] ?? ''}</p>
          {moves.map((to) => {
            const why = transitionBlockers(to === 'dispatched' ? { ...o, tracking_number: tracking ?? o.tracking_number } : o, items, to)
            return (
              <div key={to} className={to === 'dispatched' ? 'stack' : 'action-row'}>
                {to === 'dispatched' && (
                  <div className="field field--narrow">
                    <label htmlFor="dispatch-tracking">{TRACKING_LABEL}</label>
                    <input id="dispatch-tracking" value={tracking ?? o.tracking_number ?? ''} maxLength={120} onChange={(e) => setTracking(e.target.value)} />
                  </div>
                )}
                <div className="action-row">
                <button type="button" className="btn btn--primary" disabled={why.length > 0 || action.isPending} aria-describedby={why.length ? `why-${to}` : undefined}
                  onClick={() => void run({ kind: 'status', status: to, ...(to === 'dispatched' ? { trackingNumber: tracking ?? o.tracking_number ?? '' } : {}) })}>
                  {to === 'new' ? 'Move back to New to change items' : `Mark as ${ORDER_STATUS_LABEL[to]}`}
                </button>
                {why.length > 0 && <span id={`why-${to}`} className="muted">{why[0]}</span>}
                </div>
              </div>
            )
          })}
          {o.payment_type === 'cod' && (
            <div className="action-row">
              <button type="button" className="btn" disabled={action.isPending} onClick={() => void run({ kind: 'cod', collected: !o.cod_collected_at })}>
                {o.cod_collected_at ? 'Undo: COD cash collected' : 'Mark COD cash collected'}
              </button>
            </div>
          )}
          {!cancelling ? (
            <div className="action-row"><button type="button" className="btn" onClick={() => setCancelling(true)}>Cancel this order…</button></div>
          ) : (
            <div className="cancel-box" role="group" aria-label="Cancel order">
              <p>Cancelling keeps the order and its history, marks every open item Cancelled, and cannot be undone.</p>
              <div className="field">
                <label htmlFor="cancel-reason">Reason for cancelling</label>
                <textarea id="cancel-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={400} />
              </div>
              <div className="row-actions">
                <button type="button" className="btn btn--danger" disabled={cancelBlockers.length > 0 || action.isPending} onClick={() => void confirmCancel()}>Cancel order</button>
                <button type="button" className="btn" onClick={() => { setCancelling(false); setReason('') }}>Keep order</button>
              </div>
              {cancelBlockers.length > 0 && <p className="muted">{cancelBlockers[0]}</p>}
            </div>
          )}
        </Panel>
      )}

      {isAdmin && (
        <Panel id="hist" title="History" summary={history.data ? `${history.data.length} change${history.data.length === 1 ? '' : 's'}` : undefined}>
          {history.isPending ? <LoadingState label="Loading history…" />
            : history.isError ? <ErrorState message="Could not load the history." onRetry={() => void history.refetch()} />
            : history.data.length === 0 ? <EmptyState title="No history yet" />
            : (
              <ul className="history">
                {history.data.map((h) => (
                  <li key={h.id}>
                    <strong>{h.action}</strong> by {h.actor} on {formatDateTime(h.at, tz, prefs.format)}
                    <div className="muted">{h.new_data ? Object.keys(h.new_data).filter((k) => k !== 'id').join(', ') : ''}{h.new_data?.status ? ` → ${String(h.new_data.status).replace('_', ' ')}` : ''}</div>
                  </li>
                ))}
              </ul>
            )}
        </Panel>
      )}
    </div>
  )
}
