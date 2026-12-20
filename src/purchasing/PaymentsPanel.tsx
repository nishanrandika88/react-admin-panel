import { useState, type FormEvent } from 'react'
import { InfoTip } from '../components/InfoTip'
import { parseMoney } from '../orders/totals'
import { METHOD_LABEL, usePaymentWrite, useSupplierPayments } from './payments'

/** Admin only. What was paid to the supplier for this order, what is still owed for goods received, and what is prepaid. */
export function PaymentsPanel({ poId, today, digits, money }: { poId: string; today: string; digits: number; money: (minor: number) => string }) {
  const q = useSupplierPayments(true), write = usePaymentWrite()
  const [amount, setAmount] = useState(''), [method, setMethod] = useState('bank_transfer'), [ref, setRef] = useState(''), [on, setOn] = useState(today)
  const [key, setKey] = useState(() => crypto.randomUUID())
  const [reversing, setReversing] = useState<string | null>(null), [reason, setReason] = useState('')
  const [err, setErr] = useState<string | null>(null)

  if (q.isPending) return <p role="status">Loading payments…</p>
  if (q.isError) return <p role="alert" className="field-error">{(q.error as Error).message}</p>
  const b = q.data.balances.find((x) => x.purchase_id === poId)
  const list = q.data.payments.filter((p) => p.purchase_id === poId)
  const reversed = new Set(list.map((p) => p.reverses_id).filter(Boolean))

  const submit = async (e: FormEvent) => {
    e.preventDefault(); setErr(null)
    const minor = parseMoney(amount, digits)
    if (minor === null || minor <= 0) return setErr('Enter an amount greater than zero.')
    if (b && minor > b.total_minor - b.paid_minor)
      return setErr(`That is more than is left to pay on this order. The order total is ${money(b.total_minor)} and ${money(b.paid_minor)} is already paid, so at most ${money(Math.max(0, b.total_minor - b.paid_minor))} can still be paid.`)
    try { await write.mutateAsync({ op: 'pay', purchaseId: poId, amountMinor: minor, paidOn: on, method, reference: ref, note: '', clientKey: key }); setAmount(''); setRef(''); setKey(crypto.randomUUID()) }
    catch (x) { setErr((x as Error).message) }
  }
  const reverse = async (id: string) => {
    setErr(null)
    if (!reason.trim()) return setErr('Enter a reason for the reversal.')
    try { await write.mutateAsync({ op: 'reverse', paymentId: id, reason, clientKey: crypto.randomUUID() }); setReversing(null); setReason('') }
    catch (x) { setErr((x as Error).message) }
  }

  return (
    <section className="stack" aria-labelledby="pay-title">
      <h3 id="pay-title">Supplier payments <InfoTip label="About supplier payments">Only administrators see this. You can pay before the goods arrive (a prepayment). "Owed" counts only goods already received. A payment cannot be edited; reverse it and enter it again.</InfoTip></h3>
      {b && <p>Paid {money(b.paid_minor)} · Owed for goods received {money(b.owed_minor)}{b.prepaid_minor > 0 ? ` · Prepaid ${money(b.prepaid_minor)}` : ''}</p>}
      {err && <p role="alert" className="field-error">{err}</p>}
      {list.length > 0 && (
        <ul aria-label="Payments">{list.map((p) => (
          <li key={p.id}>{p.display_id} · {p.paid_on} · {p.amount_minor < 0 ? `−${money(-p.amount_minor)} (reversal)` : money(p.amount_minor)} · {METHOD_LABEL[p.method]}{p.reference ? ` · ${p.reference}` : ''}{p.reverses_id && p.note ? ` · ${p.note}` : ''}
            {p.amount_minor > 0 && !reversed.has(p.id) && (reversing === p.id ? (
              <span> <label>Reason <input value={reason} onChange={(e) => setReason(e.target.value)} /></label> <button type="button" className="btn btn--danger" onClick={() => void reverse(p.id)} disabled={write.isPending}>Confirm reversal</button> <button type="button" className="btn" onClick={() => setReversing(null)}>Keep it</button></span>
            ) : <> <button type="button" className="btn" onClick={() => { setReversing(p.id); setReason('') }}>Reverse</button></>)}
          </li>))}</ul>
      )}
      <form onSubmit={(e) => void submit(e)} className="form-grid" aria-label="Record a payment" noValidate>
        <label>Amount <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></label>
        <label>Paid on <input type="date" value={on} onChange={(e) => setOn(e.target.value)} /></label>
        <label>How <select value={method} onChange={(e) => setMethod(e.target.value)}>{Object.entries(METHOD_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
        <label>Reference (optional) <input value={ref} onChange={(e) => setRef(e.target.value)} /></label>
        <div className="row-actions"><button type="submit" className="btn btn--primary" disabled={write.isPending}>{write.isPending ? 'Saving…' : 'Record payment'}</button></div>
      </form>
    </section>
  )
}
