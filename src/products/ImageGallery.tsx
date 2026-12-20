import { ImagePlus, Trash2 } from 'lucide-react'
import { useId, useRef, useState } from 'react'
import { InfoTip } from '../components/InfoTip'
import { useRemoveImage, useSignedUrls, useUploadImage } from './api'
import { IMAGE_HELP, type OwnerKind, type ProductImage } from './images'

/** The one picture of an artwork. Optional: nothing else in the app waits for it. Big files are shrunk before upload. */
export function ImageGallery({ owner, ownerId, label, images }: { owner: OwnerKind; ownerId: string; label: string; images: ProductImage[] }) {
  const img = images[0]
  const urls = useSignedUrls(img ? [img.storage_path] : [])
  const upload = useUploadImage()
  const remove = useRemoveImage()
  const input = useRef<HTMLInputElement>(null)
  const fileId = useId()
  const [progress, setProgress] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [confirm, setConfirm] = useState(false)

  const pick = async (files: FileList | null) => {
    const file = files?.[0]
    if (!file) return
    setError(null); setProgress(0)
    try { await upload.mutateAsync({ owner, ownerId, file, kind: 'front', alt: '', onProgress: setProgress }) } catch (e) { setError((e as Error).message) }
    setProgress(null)
    if (input.current) input.current.value = ''
  }

  return (
    <section className="gallery" aria-label={`Picture of ${label}`}>
      <h4>Picture <InfoTip label="About the picture">Optional. The artwork as you give it to the print supplier. {IMAGE_HELP}</InfoTip></h4>
      {error && <p role="alert" className="form-error">{error}</p>}
      {urls.isError && <p role="alert" className="form-error">{(urls.error as Error).message}</p>}
      {img ? (
        <div className="gallery__item">
          {urls.data?.[img.storage_path]
            ? <img src={urls.data[img.storage_path]} alt={img.alt_text || `Picture of ${label}`} loading="lazy" />
            : <div className="gallery__ph" role="status">{urls.isPending ? 'Loading…' : 'Unavailable'}</div>}
          <div className="row-actions">
            {confirm
              ? <><button type="button" className="btn btn--small btn--soft-danger" disabled={remove.isPending} onClick={() => remove.mutateAsync(img).then(() => setConfirm(false)).catch((e: Error) => setError(e.message))}>Yes, remove</button><button type="button" className="btn btn--small" onClick={() => setConfirm(false)}>Keep</button></>
              : <button type="button" className="btn btn--small btn--soft-danger" onClick={() => setConfirm(true)}><Trash2 size={14} aria-hidden="true" />Remove<span className="sr-only"> picture</span></button>}
          </div>
        </div>
      ) : (
        <div className="inline-form">
          <div className="field"><label htmlFor={fileId}>Choose a picture</label>
            <input ref={input} id={fileId} type="file" accept="image/png,image/jpeg,image/webp" disabled={progress !== null} onChange={(e) => void pick(e.target.files)} /></div>
          {progress !== null ? <progress max={1} value={progress} aria-label="Uploading">{Math.round(progress * 100)}%</progress>
            : <span className="muted"><ImagePlus size={14} aria-hidden="true" /> {IMAGE_HELP}</span>}
        </div>
      )}
    </section>
  )
}
