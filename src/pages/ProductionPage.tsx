import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../auth/AuthContext'
import { useIsAdmin } from '../catalog/api'
import { EmptyState, ErrorState, LoadingState } from '../components/StateViews'
import { InfoTip } from '../components/InfoTip'
import { useReference, type Row } from '../reference/api'
import { JOB_STATUS_LABEL, useProduction, useProductionWrite, type Job, type JobStatus, type Operator } from '../production/api'

const STAGES: JobStatus[] = ['queued', 'pressing', 'qc', 'rework']

function jobLabel(j: Job, t: Record<string, Row[]>): string {
  const it = j.order_items
  if (!it) return 'Item'
  const colour = it.color_id ? String(t.colors?.find((c) => c.id === it.color_id)?.name ?? '') : ''
  const size = it.size_label ?? (it.size_id ? String(t.sizes?.find((s) => s.id === it.size_id)?.label ?? '') : '')
  return `Item ${it.line_no}: ${it.product_name_snapshot ?? 'Garment'}${colour ? ` · ${colour}` : ''}${size ? ` · ${size}` : ''}`
}

function JobCard({ job, t, operators, me }: { job: Job; t: Record<string, Row[]>; operators: Operator[]; me: string }) {
  const w = useProductionWrite()
  const [op, setOp] = useState(job.operator_id ?? me)
  const [note, setNote] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const go = async (o: Parameters<typeof w.mutateAsync>[0]) => { setErr(null); try { await w.mutateAsync(o); setNote('') } catch (e) { setErr((e as Error).message) } }
  const who = operators.find((o) => o.id === job.operator_id)?.display_name
  return (
    <article className="card stack" aria-label={`${job.orders?.display_id ?? ''} item ${job.order_items?.line_no ?? ''}`}>
      <div><Link to={`/orders/${job.order_id}`}>{job.orders?.display_id}</Link> · {job.orders?.customer_name}</div>
      <div>{jobLabel(job, t)}</div>
      <div className="muted">{JOB_STATUS_LABEL[job.status]}{job.attempt_no > 1 ? ` · replacement (attempt ${job.attempt_no})` : ''}{job.rework_count > 0 ? ` · reworked ${job.rework_count}×` : ''}{who ? ` · ${who}` : ''}{job.qc_note ? ` · ${job.qc_note}` : ''}</div>
      {(job.status === 'queued' || job.status === 'rework') && (
        <div className="form-grid form-grid--3">
          <div className="field"><label htmlFor={`op-${job.id}`}>{`Operator, item ${job.order_items?.line_no ?? ''} of ${job.orders?.display_id ?? ''}`}</label>
            <select id={`op-${job.id}`} value={op} onChange={(e) => setOp(e.target.value)}>{operators.map((o) => <option key={o.id} value={o.id}>{o.display_name}</option>)}</select></div>
          <div><button type="button" className="btn btn--primary" disabled={w.isPending} onClick={() => void go({ op: 'start', jobId: job.id, operatorId: op })}>{job.status === 'rework' ? 'Press again' : 'Start pressing'}</button></div>
        </div>
      )}
      {job.status === 'pressing' && <div><button type="button" className="btn btn--primary" disabled={w.isPending} onClick={() => void go({ op: 'press', jobId: job.id })}>Finished pressing: send to QC</button></div>}
      {job.status === 'qc' && (
        <div className="stack">
          <div className="field"><label htmlFor={`qn-${job.id}`}>{`QC note, item ${job.order_items?.line_no ?? ''} (needed for rework or scrap)`}</label><input id={`qn-${job.id}`} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} /></div>
          <div className="row-actions">
            <button type="button" className="btn btn--primary" disabled={w.isPending} onClick={() => void go({ op: 'qc', jobId: job.id, result: 'pass', note })}>Pass</button>
            <button type="button" className="btn" disabled={w.isPending || !note.trim()} onClick={() => void go({ op: 'qc', jobId: job.id, result: 'rework', note })}>Needs rework</button>
            <button type="button" className="btn btn--danger" disabled={w.isPending || !note.trim()} onClick={() => void go({ op: 'qc', jobId: job.id, result: 'scrap', note })}>Scrap</button>
          </div>
        </div>
      )}
      {err && <p role="alert" className="field-error">{err}</p>}
    </article>
  )
}

/** The press queue. Starting a piece uses its materials from stock; QC then passes, reworks or scraps it. */
export function ProductionPage() {
  const isAdmin = useIsAdmin(); const { state } = useAuth()
  const prod = useProduction(); const ref = useReference(); const w = useProductionWrite()
  const [stage, setStage] = useState<JobStatus>('queued')
  const [err, setErr] = useState<string | null>(null)
  if (prod.isPending || ref.isPending) return <LoadingState label="Loading production…" />
  if (prod.isError || ref.isError) return <ErrorState message="Could not load production. Check your connection and try again." onRetry={() => { void prod.refetch(); void ref.refetch() }} />
  const { jobs, operators, tracking } = prod.data
  const me = state.status === 'signedIn' ? state.profile.id : operators[0]?.id ?? ''
  const count = (s: JobStatus) => jobs.filter((j) => j.status === s).length
  const shown = jobs.filter((j) => j.status === stage)
  const toggle = async () => { setErr(null); try { await w.mutateAsync({ op: 'tracking', on: !tracking }) } catch (e) { setErr((e as Error).message) } }
  return (
    <>
      <div className="page-head"><h1>Production <InfoTip label="About production">When an order goes In progress, each item joins the queue. Starting a piece uses its garment, transfer and packing from stock. QC then passes it (the item becomes Done), sends it for rework (no new materials), or scraps it (materials are lost and a replacement is queued).</InfoTip></h1></div>
      <section className="card stack" aria-label="Production tracking">
        <p>Production tracking is <strong>{tracking ? 'on' : 'off'}</strong>.{!tracking && ' Orders work as before: tick items Done by hand. Turn it on to use the press queue and QC.'}</p>
        {isAdmin ? <div><button type="button" className="btn" disabled={w.isPending} onClick={() => void toggle()}>{tracking ? 'Turn production tracking off' : 'Turn production tracking on'}</button>
          {tracking && <span className="muted"> Orders already In progress keep working the old way.</span>}</div> : <p className="muted">Only an administrator can change this.</p>}
        {err && <p role="alert" className="field-error">{err}</p>}
      </section>
      <nav aria-label="Production stages"><ul className="tabs">
        {STAGES.map((s) => <li key={s}><button type="button" className="btn" aria-pressed={stage === s} onClick={() => setStage(s)}>{`${JOB_STATUS_LABEL[s]} (${count(s)})`}</button></li>)}
      </ul></nav>
      {shown.length === 0 ? <EmptyState title="Nothing here">{tracking ? 'Pieces appear when an order is moved to In progress.' : 'Turn production tracking on to use the queue.'}</EmptyState> : (
        <div className="stack">{shown.map((j) => <JobCard key={j.id} job={j} t={ref.data.tables} operators={operators} me={me} />)}</div>
      )}
    </>
  )
}
