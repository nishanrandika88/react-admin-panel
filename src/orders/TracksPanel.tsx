import { useState } from 'react'
import { Panel } from '../components/Panel'
import { useTrackAction, type TrackOp } from './api'
import { DELIVERY_STATUS_LABEL, PAYMENT_STATUS_LABEL, type Order } from './types'

/** Payment and delivery are tracked separately from the order status. The server decides what is allowed; this only asks. */
export function TracksPanel({ o, isAdmin, day, setError }: { o: Order; isAdmin: boolean; day: (iso: string | null) => string; setError: (m: string | null) => void }) {
  const track = useTrackAction(o.id)
  const [ref, setRef] = useState('')
  const [reason, setReason] = useState('')
  const [note, setNote] = useState('')
  const [reopen, setReopen] = useState(false)
  const run = async (op: TrackOp) => {
    setError(null)
    try { await track.mutateAsync(op); setRef(''); setReason(''); setNote(''); setReopen(false) } catch (e) { setError((e as Error).message) }
  }
  const live = o.status !== 'cancelled'
  const shipped = o.status === 'dispatched' || o.status === 'completed'
  return (
    <Panel id="tracks" title="Payment and delivery" summary={`${PAYMENT_STATUS_LABEL[o.payment_status]} · ${DELIVERY_STATUS_LABEL[o.delivery_status]}`}>
      <dl className="details">
        <div><dt>Payment</dt><dd>{PAYMENT_STATUS_LABEL[o.payment_status]}
          {o.payment_status === 'paid' && o.payment_reference ? ` — reference ${o.payment_reference}, verified ${day(o.payment_verified_at)}` : ''}
          {o.payment_status === 'cod_remitted' ? ' — the courier has paid this to you' : ''}</dd></div>
        <div><dt>Delivery</dt><dd>{DELIVERY_STATUS_LABEL[o.delivery_status]}{o.delivered_at ? ` — ${day(o.delivered_at)}` : ''}{o.delivery_note ? ` — ${o.delivery_note}` : ''}</dd></div>
      </dl>
      {live && o.payment_status === 'awaiting_verification' && (
        <div className="stack">
          <div className="field field--narrow">
            <label htmlFor="pay-ref">Bank reference or slip number</label>
            <input id="pay-ref" value={ref} maxLength={120} onChange={(e) => setRef(e.target.value)} />
          </div>
          <div className="action-row">
            <button type="button" className="btn btn--primary" disabled={track.isPending || !ref.trim()} onClick={() => void run({ op: 'verify', reference: ref })}>Verify payment</button>
            <span className="muted">The order cannot be dispatched until the transfer is verified.</span>
          </div>
        </div>
      )}
      {live && isAdmin && o.payment_status === 'paid' && o.payment_type === 'paid' && ['new', 'in_progress', 'ready'].includes(o.status) && (
        !reopen ? <div className="action-row"><button type="button" className="btn" onClick={() => setReopen(true)}>Undo payment verification…</button></div> : (
          <div className="cancel-box" role="group" aria-label="Undo payment verification">
            <div className="field"><label htmlFor="reopen-reason">Reason</label><input id="reopen-reason" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} /></div>
            <div className="row-actions">
              <button type="button" className="btn btn--danger" disabled={track.isPending || !reason.trim()} onClick={() => void run({ op: 'reopen', reason })}>Undo verification</button>
              <button type="button" className="btn" onClick={() => { setReopen(false); setReason('') }}>Keep it</button>
            </div>
          </div>
        )
      )}
      {live && shipped && o.delivery_status !== 'delivered' && (
        <div className="stack">
          <div className="field field--narrow"><label htmlFor="del-note">Delivery note {o.delivery_status === 'in_transit' ? '(needed if it failed)' : '(optional)'}</label>
            <input id="del-note" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} /></div>
          <div className="row-actions">
            <button type="button" className="btn btn--primary" disabled={track.isPending} onClick={() => void run({ op: 'delivery', to: 'delivered', note })}>Mark delivered</button>
            {o.delivery_status === 'in_transit' && <button type="button" className="btn" disabled={track.isPending || !note.trim()} onClick={() => void run({ op: 'delivery', to: 'failed', note })}>Delivery failed</button>}
            {o.delivery_status === 'failed' && <button type="button" className="btn" disabled={track.isPending} onClick={() => void run({ op: 'delivery', to: 'in_transit', note })}>Try delivery again</button>}
          </div>
        </div>
      )}
    </Panel>
  )
}
