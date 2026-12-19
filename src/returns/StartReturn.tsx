import { useState } from 'react'
import type { OrderItem } from '../orders/types'
import type { Row } from '../reference/api'
import { KIND_LABEL, useReturnWrite, type OrderReturn, type ReturnLine } from './api'

/** Starts a return for items on a sent order. Items already in a return are not offered again. */
export function StartReturn({ orderId, items, taken, deliveryFailed, tables }: { orderId: string; items: OrderItem[]; taken: Set<string>; deliveryFailed: boolean; tables: Record<string, Row[]> }) {
  const w = useReturnWrite()
  const [open, setOpen] = useState(false)
  const [kind, setKind] = useState<OrderReturn['kind']>('customer_return')
  const [reason, setReason] = useState('')
  const [chosen, setChosen] = useState<Set<string>>(new Set())
  const [key, setKey] = useState(() => crypto.randomUUID())
  const [err, setErr] = useState<string | null>(null)
  const avail = items.filter((i) => i.status !== 'cancelled' && !taken.has(i.id))
  if (avail.length === 0) return null
  const name = (i: OrderItem) => `Item ${i.line_no}: ${i.product_name_snapshot ?? (tables.products?.find((p) => p.id === i.product_id)?.name as string | undefined) ?? 'Garment'} · ${String(tables.colors?.find((c) => c.id === i.color_id)?.name ?? '')}`
  if (!open) return <div><button type="button" className="btn" onClick={() => setOpen(true)}>Start a return…</button></div>
  const submit = async () => {
    setErr(null)
    if (chosen.size === 0) return setErr('Tick the items that are coming back.')
    if (!reason.trim()) return setErr('Enter the reason for the return.')
    try { await w.mutateAsync({ op: 'open', orderId, kind, reason, itemIds: [...chosen], clientKey: key }); setOpen(false); setChosen(new Set()); setReason(''); setKey(crypto.randomUUID()) } catch (e) { setErr((e as Error).message) }
  }
  return (
    <div className="card stack" role="group" aria-label="Start a return">
      <div className="field"><label htmlFor="ret-kind">Type</label>
        <select id="ret-kind" value={kind} onChange={(e) => setKind(e.target.value as OrderReturn['kind'])}>
          <option value="customer_return">{KIND_LABEL.customer_return}</option>
          <option value="failed_delivery" disabled={!deliveryFailed}>{KIND_LABEL.failed_delivery}{deliveryFailed ? '' : ' (mark the delivery failed first)'}</option>
        </select></div>
      <fieldset><legend>Items coming back</legend>
        {avail.map((i) => <label key={i.id} className="check"><input type="checkbox" checked={chosen.has(i.id)} onChange={() => setChosen((c) => { const n = new Set(c); if (n.has(i.id)) n.delete(i.id); else n.add(i.id); return n })} /> {name(i)}</label>)}
      </fieldset>
      <div className="field"><label htmlFor="ret-reason">Reason</label><input id="ret-reason" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} /></div>
      {err && <p role="alert" className="field-error">{err}</p>}
      <div className="row-actions">
        <button type="button" className="btn btn--primary" disabled={w.isPending} onClick={() => void submit()}>Open return</button>
        <button type="button" className="btn" onClick={() => setOpen(false)}>Never mind</button>
      </div>
    </div>
  )
}
export const takenItems = (lines: ReturnLine[]): Set<string> => new Set(lines.map((l) => l.order_item_id))
