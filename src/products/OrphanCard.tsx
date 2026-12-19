import { useState } from 'react'
import { InfoTip } from '../components/InfoTip'
import { useDeleteOrphans, useScanOrphans, type OrphanFile } from './orphans'

/** Admin tool: find and remove picture files that no product, design or variant uses any more. Nothing is deleted without a click. */
export function OrphanCard() {
  const scan = useScanOrphans(), del = useDeleteOrphans()
  const [files, setFiles] = useState<OrphanFile[] | null>(null)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [confirming, setConfirming] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const run = async () => {
    setError(null); setMsg(null); setConfirming(false)
    try { const f = await scan.mutateAsync(); setFiles(f); setPicked(new Set(f.map((x) => x.name))) } catch (e) { setError((e as Error).message) }
  }
  const remove = async () => {
    setError(null)
    try {
      const r = await del.mutateAsync([...picked])
      setMsg(`${r.removed} unused ${r.removed === 1 ? 'file' : 'files'} removed.${r.skipped ? ` ${r.skipped} skipped because ${r.skipped === 1 ? 'it is' : 'they are'} in use now.` : ''}`)
      setFiles(null); setConfirming(false)
    } catch (e) { setError((e as Error).message); setConfirming(false) }
  }
  const toggle = (n: string) => setPicked((p) => { const s = new Set(p); if (s.has(n)) s.delete(n); else s.add(n); return s })

  return (
    <section className="card stack" aria-labelledby="orphan-title">
      <h2 id="orphan-title">Unused picture files <InfoTip label="About unused pictures">A file is unused when no product, design or variant picture record points at it, for example after an upload that failed half way. Files from the last day are never listed. Pictures you removed from a product stay as history, so their files are kept.</InfoTip></h2>
      {error && <p role="alert" className="form-error">{error}</p>}
      {msg && <p role="status">{msg}</p>}
      <div className="row-actions"><button type="button" className="btn" onClick={() => void run()} disabled={scan.isPending}>{scan.isPending ? 'Looking…' : 'Look for unused files'}</button></div>
      {files && (files.length === 0 ? <p role="status">No unused files found.</p> : (
        <>
          <ul className="plain-list" aria-label="Unused files">
            {files.map((f) => (
              <li key={f.name}><label><input type="checkbox" checked={picked.has(f.name)} onChange={() => toggle(f.name)} /> {f.name} <span className="muted">· added {f.created_at.slice(0, 10)}</span></label></li>
            ))}
          </ul>
          {confirming ? (
            <div className="row-actions" role="alertdialog" aria-label="Confirm removal">
              <span>Remove {picked.size} {picked.size === 1 ? 'file' : 'files'} for good? This cannot be undone.</span>
              <button type="button" className="btn btn--danger" onClick={() => void remove()} disabled={del.isPending}>{del.isPending ? 'Removing…' : 'Yes, remove'}</button>
              <button type="button" className="btn" onClick={() => setConfirming(false)}>Keep them</button>
            </div>
          ) : (
            <div className="row-actions"><button type="button" className="btn btn--danger" disabled={picked.size === 0} onClick={() => setConfirming(true)}>Remove selected ({picked.size})</button></div>
          )}
        </>
      ))}
    </section>
  )
}
