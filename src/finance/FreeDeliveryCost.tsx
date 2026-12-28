import { useState } from 'react'
import { parseMoney } from '../orders/totals'
import { useCourierPaid, useSetCourierPaid } from './api'

/** An order with no courier charge: if we paid the courier for it (free delivery), the admin records how much. */
export function FreeDeliveryCost({ orderId, currency, digits }: { orderId: string; currency: string; digits: number }) {
  const saved = useCourierPaid(orderId)
  if (!saved.isSuccess) return saved.isError ? <p role="alert" className="field-error">{saved.error.message}</p> : null
  return <Field key={saved.data} orderId={orderId} currency={currency} digits={digits} saved={saved.data} />
}

function Field({ orderId, currency, digits, saved }: { orderId: string; currency: string; digits: number; saved: number }) {
  const w = useSetCourierPaid(orderId)
  const [value, setValue] = useState(saved ? (saved / 10 ** digits).toFixed(digits) : '')
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null)
  const save = async () => {
    const minor = value.trim() === '' ? null : parseMoney(value, digits)
    if (value.trim() !== '' && minor === null) return setMessage({ error: true, text: 'Enter the amount paid to the courier, e.g. 450.00.' })
    try { await w.mutateAsync(minor); setMessage({ error: false, text: 'Saved' }) } catch (e) { setMessage({ error: true, text: (e as Error).message }) }
  }
  return (
    <section className="card stack" aria-label="Free delivery">
      <h2 className="form-title">Free delivery</h2>
      <p className="muted">This order has no courier charge. If you delivered it free, enter what you paid the courier. Leave it empty if you paid nothing.</p>
      <div className="inline-form">
        <div className="field"><label htmlFor="free-courier">{`Courier charge we paid (${currency})`}</label>
          <input id="free-courier" inputMode="decimal" value={value} onChange={(e) => { setValue(e.target.value); setMessage(null) }} /></div>
        <button type="button" className="btn" disabled={w.isPending} onClick={() => void save()}>Save courier charge</button>
        {message && <span role={message.error ? 'alert' : 'status'} className={message.error ? 'field-error' : 'muted'}>{message.text}</span>}
      </div>
    </section>
  )
}
