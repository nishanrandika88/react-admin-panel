import { useId, useState } from 'react'
import { ARTWORK_SOURCE_LABEL, useCreateArtwork, useUploadImage, type ArtworkSource } from './api'
import { IMAGE_HELP } from './images'
import type { Row } from '../reference/api'

const nm = (r: Row) => String(r.name ?? r.label ?? '')

/**
 * Add an artwork without leaving the order. It is a plain group, not a form, because it sits inside the order form.
 * The picture is optional: if it fails to upload the artwork is still saved and can be given a picture later.
 */
export function NewArtworkInline({ source, customerId, customerName, printTypes, onCreated, onCancel }: {
  source: ArtworkSource; customerId: string | null; customerName?: string; printTypes: Row[]
  onCreated: (id: string, printTypeId: string) => void; onCancel: () => void
}) {
  const create = useCreateArtwork()
  const upload = useUploadImage()
  const uid = useId()
  const [name, setName] = useState(''), [tech, setTech] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState<{ id: string } | null>(null)
  const busy = create.isPending || upload.isPending
  const types = printTypes.filter((t) => !t.archived_at && !t.is_none)

  const save = async () => {
    setError(null)
    if (!name.trim()) return setError('Enter a name for the artwork.')
    if (!tech) return setError('Choose how it is printed.')
    let id: string
    try { id = await create.mutateAsync({ name, print_type_id: tech, source, customer_id: customerId }) } catch (e) { return setError((e as Error).message) }
    if (file) {
      try { await upload.mutateAsync({ owner: 'design', ownerId: id, file, kind: 'front', alt: '', onProgress: () => {} }) }
      catch (e) { setSaved({ id }); return setError(`The artwork was saved, but its picture was not: ${(e as Error).message} You can add the picture later under Artworks.`) }
    }
    onCreated(id, tech)
  }

  return (
    <div className="card--note stack" role="group" aria-label={`New ${ARTWORK_SOURCE_LABEL[source].toLowerCase()} artwork`}>
      <strong>New {ARTWORK_SOURCE_LABEL[source].toLowerCase()} artwork{source === 'custom' && customerName ? ` for ${customerName}` : ''}</strong>
      {error && <p role="alert" className="form-error">{error}</p>}
      {!saved && (
        <div className="form-grid form-grid--3">
          <div className="field"><div className="field__label"><label htmlFor={`${uid}-n`}>Artwork name</label></div>
            <input id={`${uid}-n`} value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" /></div>
          <div className="field"><div className="field__label"><label htmlFor={`${uid}-t`}>How it is printed</label></div>
            <select id={`${uid}-t`} value={tech} onChange={(e) => setTech(e.target.value)}><option value="">Choose…</option>{types.map((t) => <option key={t.id} value={t.id}>{nm(t)}</option>)}</select></div>
          <div className="field"><div className="field__label"><label htmlFor={`${uid}-f`}>Picture (optional)</label></div>
            <input id={`${uid}-f`} type="file" accept="image/png,image/jpeg,image/webp" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
            <span className="muted">{IMAGE_HELP}</span></div>
        </div>
      )}
      <div className="row-actions">
        {saved
          ? <button type="button" className="btn btn--primary" onClick={() => onCreated(saved.id, tech)}>Use this artwork</button>
          : <button type="button" className="btn btn--primary btn--small" disabled={busy} onClick={() => void save()}>{busy ? 'Saving…' : 'Save and use'}</button>}
        {!saved && <button type="button" className="btn btn--small" disabled={busy} onClick={onCancel}>Cancel</button>}
      </div>
    </div>
  )
}
