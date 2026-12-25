import { ImagePlus, Trash2 } from 'lucide-react'
import { useEffect, useId, useMemo, useState, type DragEvent } from 'react'
import { compressImage } from '../products/compress'

const TYPES = ['image/png', 'image/jpeg', 'image/webp']
const kb = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`)

/** One picture: click or drop to choose, with a preview. `current` is the picture already saved. */
export function ImageDrop({ label, file, current, onChange, onBusy, onRemoveCurrent }: {
  label: string; file: File | null; current?: string; onChange: (f: File | null) => void; onBusy?: (busy: boolean) => void
  /** offered while the saved picture is showing */
  onRemoveCurrent?: () => void
}) {
  const id = useId()
  const [over, setOver] = useState(false)
  const preview = useMemo(() => (file && typeof URL.createObjectURL === 'function' ? URL.createObjectURL(file) : undefined), [file])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [sizes, setSizes] = useState<{ before: number; after: number } | null>(null)
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview) }, [preview])

  // optimised as soon as it is chosen, like the other picture uploads, so the preview is what gets stored
  const take = async (f: File | null | undefined) => {
    if (!f) return
    if (!TYPES.includes(f.type)) return setError('Choose a PNG, JPEG or WebP picture.')
    setError(null); setBusy(true); onBusy?.(true)
    const c = await compressImage(f)
    setSizes(c.changed ? { before: c.before, after: c.after } : null); onChange(c.file)
    setBusy(false); onBusy?.(false)
  }
  const drop = (e: DragEvent) => { e.preventDefault(); setOver(false); void take(e.dataTransfer.files[0]) }
  const shown = preview ?? current

  return (
    <div className="field">
      <div className="field__label"><label htmlFor={id}>{label}</label></div>
      <div className={`image-drop${over ? ' image-drop--over' : ''}`} onDragOver={(e) => { e.preventDefault(); setOver(true) }} onDragLeave={() => setOver(false)} onDrop={drop}>
        <input id={id} className="sr-only" type="file" accept={TYPES.join(',')} onChange={(e) => { void take(e.target.files?.[0]); e.target.value = '' }} />
        <label htmlFor={id} className="image-drop__zone">
          {shown ? <img src={shown} alt="" className="image-drop__preview" /> : <span className="image-drop__icon"><ImagePlus size={24} aria-hidden="true" /></span>}
          <span className="image-drop__text">
            <strong>{busy ? 'Optimising…' : file ? file.name : shown ? 'Change picture' : 'Choose a picture'}</strong>
            <span className="muted">{file && sizes ? `Optimised: ${kb(sizes.before)} → ${kb(sizes.after)}` : 'Click to browse or drag a file here · PNG, JPEG or WebP'}</span>
          </span>
        </label>
        {(file || (current && onRemoveCurrent)) && <button type="button" className="btn btn--small btn--soft-danger" aria-label={`Remove ${label.toLowerCase()}`}
          onClick={() => (file ? onChange(null) : onRemoveCurrent!())}><Trash2 size={14} aria-hidden="true" />Remove</button>}
      </div>
      {error && <div className="field__error" role="alert">{error}</div>}
    </div>
  )
}
