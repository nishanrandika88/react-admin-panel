import { useState } from 'react'
import { Link } from 'react-router-dom'
import { formatMinor } from '../lib/money'
import { parseMoney } from '../orders/totals'
import type { Row } from '../reference/api'
import { DISPOSITION_LABEL, KIND_LABEL, RETURN_STATUS_LABEL, useReturnWrite, type Disposition, type OrderReturn, type Refund, type ReturnLine } from './api'

export const itemLabel = (l: ReturnLine, t: Record<string, Row[]>): string => {
  const it = l.order_items
  if (!it) return 'Item'
  const colour = it.color_id ? String(t.colors?.find((c) => c.id === it.color_id)?.name ?? '') : ''
  const size = it.size_label ?? (it.size_id ? String(t.sizes?.find((s) => s.id === it.size_id)?.label ?? '') : '')
  const product = it.product_id ? String(t.products?.find((p) => p.id === it.product_id)?.name ?? '') : ''
  const type = it.variant_id ? String(t.product_variants?.find((v) => v.id === it.variant_id)?.name ?? '') : ''
  const what = product ? `${product}${type ? ` (${type})` : ''}` : 'Garment'
  return `Item ${it.line_no}: ${what}${colour ? ` · ${colour}` : ''}${size ? ` · ${size}` : ''}`
}

/** One return: inspect the parcel, decide held pieces, cancel, and (admin) record refunds. The server enforces every rule. */
export function ReturnCard({ ret, lines, refunds, tables, isAdmin, today, digits, showOrder = true }: {
  ret: OrderReturn; lines: ReturnLine[]; refunds: Refund[]; tables: Record<string, Row[]>; isAdmin: boolean; today: string; digits: number; showOrder?: boolean
}) {
  const w = useReturnWrite()
  const [err, setErr] = useState<string | null>(null)
  const [pick, setPick] = useState<Record<string, { d: Disposition | ''; note: string }>>({})
  const [date, setDate] = useState(today)
  const [reason, setReason] = useState('')
  const [cancelling, setCancelling] = useState(false)
  const [hold, setHold] = useState<Record<string, string>>({})
  const [amount, setAmount] = useState(''); const [ref, setRef] = useState(''); const [rdate, setRdate] = useState(today); const [rnote, setRnote] = useState('')
  const [rkey, setRkey] = useState(() => crypto.randomUUID())
  const cur = ret.orders?.currency_code ?? 'LKR'
  const money = (n: number) => formatMinor(n, cur, digits)
  const refunded = refunds.reduce((s, r) => s + r.amount_minor, 0)

  const [courier, setCourier] = useState(ret.courier_cost_minor ? (ret.courier_cost_minor / 10 ** digits).toFixed(digits) : '')
  const [saved, setSaved] = useState(false)

  const go = async (op: Parameters<typeof w.mutateAsync>[0]) => { setErr(null); try { await w.mutateAsync(op); return true } catch (e) { setErr((e as Error).message); return false } }

  const receive = async () => {
    const out = lines.map((l) => ({ line_id: l.id, disposition: pick[l.id]?.d ?? '', note: pick[l.id]?.note ?? '' }))
    if (out.some((x) => !x.disposition)) return setErr('Choose what to do with every item.')
    await go({ op: 'receive', returnId: ret.id, lines: out as { line_id: string; disposition: Disposition; note: string }[], receivedOn: date })
  }
  const saveCourier = async () => {
    setSaved(false)
    const minor = courier.trim() === '' ? null : parseMoney(courier, digits)
    if (courier.trim() !== '' && minor === null) return setErr('Enter the amount paid to the courier, e.g. 450.00.')
    if (await go({ op: 'courier', returnId: ret.id, amountMinor: minor })) setSaved(true)
  }
  const refund = async () => {
    const minor = parseMoney(amount, digits)
    if (minor === null || minor <= 0) return setErr('Enter the amount refunded, e.g. 1500.00.')
    if (!ref.trim()) return setErr('Enter the bank reference of the refund.')
    if (await go({ op: 'refund', orderId: ret.order_id, returnId: ret.id, amountMinor: minor, reference: ref, refundedOn: rdate, note: rnote, clientKey: rkey })) { setAmount(''); setRef(''); setRnote(''); setRkey(crypto.randomUUID()) }
  }

  return (
    <article className="card stack" aria-label={ret.display_id}>
      <h3>{ret.display_id} · {KIND_LABEL[ret.kind]} <span className="badge">{RETURN_STATUS_LABEL[ret.status]}</span></h3>
      <p>{showOrder && ret.orders && <><Link to={`/orders/${ret.order_id}`}>{ret.orders.display_id}</Link> · {ret.orders.customer_name} · </>}Reason: {ret.reason}{ret.received_on ? ` · received ${ret.received_on}` : ''}{ret.cancel_reason ? ` · cancelled: ${ret.cancel_reason}` : ''}</p>
      <ul className="stack">
        {lines.map((l) => (
          <li key={l.id}>
            <div>{itemLabel(l, tables)}{l.printed ? ' · printed' : ''}</div>
            {ret.status === 'expected' && (
              <div className="form-grid form-grid--3">
                <div className="field"><label htmlFor={`d-${l.id}`}>{`What to do with item ${l.order_items?.line_no ?? ''}`}</label>
                  <select id={`d-${l.id}`} value={pick[l.id]?.d ?? ''} onChange={(e) => setPick((p) => ({ ...p, [l.id]: { d: e.target.value as Disposition | '', note: p[l.id]?.note ?? '' } }))}>
                    <option value="">Choose…</option>
                    <option value="restock" disabled={l.printed || !l.stock_key}>{l.printed ? 'Back on the shelf (not for printed pieces)' : DISPOSITION_LABEL.restock}</option>
                    <option value="resell" disabled={!l.printed}>{l.printed ? 'Keep as a ready-made piece (good condition)' : 'Ready-made (printed pieces only)'}</option>
                    <option value="hold">{DISPOSITION_LABEL.hold}</option><option value="scrap">{DISPOSITION_LABEL.scrap}</option>
                  </select></div>
                <div className="field"><label htmlFor={`n-${l.id}`}>{`Condition note, item ${l.order_items?.line_no ?? ''} (needed for scrap or hold)`}</label>
                  <input id={`n-${l.id}`} maxLength={300} value={pick[l.id]?.note ?? ''} onChange={(e) => setPick((p) => ({ ...p, [l.id]: { d: p[l.id]?.d ?? '', note: e.target.value } }))} /></div>
              </div>
            )}
            {ret.status === 'received' && l.disposition && (
              <div className="muted">
                {l.disposition === 'hold' && l.hold_resolved_to ? `Held, then ${DISPOSITION_LABEL[l.hold_resolved_to].toLowerCase()} (${l.hold_note})` : DISPOSITION_LABEL[l.disposition]}
                {l.condition_note ? ` — ${l.condition_note}` : ''}
              </div>
            )}
            {l.disposition === 'hold' && !l.hold_resolved_at && (
              <div className="form-grid form-grid--3">
                <div className="field"><label htmlFor={`h-${l.id}`}>{`Decision note, item ${l.order_items?.line_no ?? ''}`}</label>
                  <input id={`h-${l.id}`} maxLength={300} value={hold[l.id] ?? ''} onChange={(e) => setHold((p) => ({ ...p, [l.id]: e.target.value }))} /></div>
                <div className="row-actions">
                  {!l.printed && l.stock_key && <button type="button" className="btn" disabled={w.isPending || !(hold[l.id] ?? '').trim()} onClick={() => void go({ op: 'resolve', lineId: l.id, to: 'restock', note: hold[l.id]! })}>{`Put item ${l.order_items?.line_no ?? ''} back on the shelf`}</button>}
                  {l.printed && <button type="button" className="btn" disabled={w.isPending || !(hold[l.id] ?? '').trim()} onClick={() => void go({ op: 'resolve', lineId: l.id, to: 'resell', note: hold[l.id]! })}>{`Keep item ${l.order_items?.line_no ?? ''} as a ready-made piece`}</button>}
                  <button type="button" className="btn" disabled={w.isPending || !(hold[l.id] ?? '').trim()} onClick={() => void go({ op: 'resolve', lineId: l.id, to: 'scrap', note: hold[l.id]! })}>{`Scrap item ${l.order_items?.line_no ?? ''}`}</button>
                </div>
              </div>
            )}
          </li>
        ))}
      </ul>
      {ret.status === 'expected' && (
        <div className="stack">
          <div className="field"><label htmlFor={`rd-${ret.id}`}>Received on</label><input id={`rd-${ret.id}`} type="date" max={today} value={date} onChange={(e) => setDate(e.target.value)} /></div>
          <div className="row-actions">
            <button type="button" className="btn btn--primary" disabled={w.isPending} onClick={() => void receive()}>Parcel received: save inspection</button>
            <button type="button" className="btn" onClick={() => setCancelling((c) => !c)} aria-pressed={cancelling}>Cancel this return</button>
          </div>
          {cancelling && (
            <div className="cancel-box" role="group" aria-label="Cancel return">
              <div className="field"><label htmlFor={`cr-${ret.id}`}>Reason for cancelling</label><input id={`cr-${ret.id}`} value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} /></div>
              <button type="button" className="btn btn--danger" disabled={w.isPending || !reason.trim()} onClick={() => void go({ op: 'cancel', returnId: ret.id, reason })}>Confirm cancel</button>
            </div>
          )}
        </div>
      )}
      {ret.status !== 'cancelled' && (isAdmin ? (
        <div className="inline-form">
          <div className="field"><label htmlFor={`cc-${ret.id}`}>{`Courier charge we paid (${cur})`}</label>
            <input id={`cc-${ret.id}`} inputMode="decimal" value={courier} onChange={(e) => { setCourier(e.target.value); setSaved(false) }} /></div>
          <button type="button" className="btn" disabled={w.isPending} onClick={() => void saveCourier()}>Save courier charge</button>
          {saved && <span role="status" className="muted">Saved</span>}
        </div>
      ) : ret.courier_cost_minor ? <p>Courier charge we paid: {money(ret.courier_cost_minor)}</p> : null)}
      {ret.status !== 'cancelled' && (
        <section aria-label="Refunds" className="stack">
          <h4>Refunds{refunds.length > 0 ? ` — ${money(refunded)} so far` : ''}</h4>
          {refunds.length > 0 && <ul>{refunds.map((r) => <li key={r.id}>{r.display_id} · {money(r.amount_minor)} · {r.refunded_on} · {r.reference}{r.note ? ` · ${r.note}` : ''}</li>)}</ul>}
          {isAdmin ? (
            <div className="form-grid form-grid--3">
              <div className="field"><label htmlFor={`ra-${ret.id}`}>{`Refund amount (${cur})`}</label><input id={`ra-${ret.id}`} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></div>
              <div className="field"><label htmlFor={`rr-${ret.id}`}>Bank reference</label><input id={`rr-${ret.id}`} maxLength={120} value={ref} onChange={(e) => setRef(e.target.value)} /></div>
              <div className="field"><label htmlFor={`rt-${ret.id}`}>Refunded on</label><input id={`rt-${ret.id}`} type="date" max={today} value={rdate} onChange={(e) => setRdate(e.target.value)} /></div>
              <div className="field"><label htmlFor={`rn-${ret.id}`}>Note (optional)</label><input id={`rn-${ret.id}`} maxLength={300} value={rnote} onChange={(e) => setRnote(e.target.value)} /></div>
              <div className="form-grid__end"><button type="button" className="btn btn--primary" disabled={w.isPending} onClick={() => void refund()}>Record refund</button></div>
            </div>
          ) : <p className="muted">Only an administrator records refunds.</p>}
        </section>
      )}
      {err && <p role="alert" className="field-error">{err}</p>}
    </article>
  )
}
