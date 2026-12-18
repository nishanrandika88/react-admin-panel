import { ArrowDown, ArrowUp, ImagePlus, Star, Trash2 } from 'lucide-react'
import { useId, useRef, useState } from 'react'
import { InfoTip } from '../components/InfoTip'
import { useImageRpc, useRemoveImage, useSignedUrls, useUploadImage } from './api'
import { IMAGE_HELP, IMAGE_KINDS, IMAGE_KIND_LABEL, IMAGE_MAX_PER_ITEM, moveId, type ImageKind, type OwnerKind, type ProductImage } from './images'

interface Pending { key: number; name: string; progress: number; error?: string }

/** Pictures of one design, product or variant. Optional everywhere: nothing else in the app waits for a picture. */
export function ImageGallery({ owner, ownerId, label, images }: { owner: OwnerKind; ownerId: string; label: string; images: ProductImage[] }) {
  const urls = useSignedUrls(images.map((i) => i.storage_path))
  const upload = useUploadImage()
  const remove = useRemoveImage()
  const rpc = useImageRpc()
  const input = useRef<HTMLInputElement>(null)
  const kindId = useId()
  const altId = useId()
  const [kind, setKind] = useState<ImageKind>(images.length ? 'other' : 'front')
  const [alt, setAlt] = useState('')
  const [pending, setPending] = useState<Pending[]>([])
  const [error, setError] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<string | null>(null)
  const seq = useRef(0)
  const room = IMAGE_MAX_PER_ITEM - images.length
  const ids = images.map((i) => i.id)

  const pick = async (files: FileList | null) => {
    if (!files?.length) return
    setError(null)
    const list = Array.from(files)
    if (list.length > room) setError(`This item has room for ${Math.max(room, 0)} more picture${room === 1 ? '' : 's'}. The first ${Math.max(room, 0)} will be uploaded.`)
    for (const file of list.slice(0, Math.max(room, 0))) {   // one at a time: keeps the order predictable and the server calm
      const key = ++seq.current
      setPending((p) => [...p, { key, name: file.name, progress: 0 }])
      try {
        await upload.mutateAsync({ owner, ownerId, file, kind, alt, onProgress: (f) => setPending((p) => p.map((x) => (x.key === key ? { ...x, progress: f } : x))) })
        setPending((p) => p.filter((x) => x.key !== key))
      } catch (e) {
        setPending((p) => p.map((x) => (x.key === key ? { ...x, error: (e as Error).message } : x)))
      }
    }
    setAlt('')
    if (input.current) input.current.value = ''
  }
  const run = (fn: () => Promise<unknown>) => { setError(null); fn().catch((e: Error) => setError(e.message)) }

  return (
    <section className="gallery" aria-label={`Pictures of ${label}`}>
      <h4>Pictures <span className="muted">({images.length} of {IMAGE_MAX_PER_ITEM})</span> <InfoTip label="About pictures">Optional. Add front, back, print close-up, size chart or lifestyle pictures. The cover is the one shown first. {IMAGE_HELP}</InfoTip></h4>
      {error && <p role="alert" className="form-error">{error}</p>}
      {images.length === 0 && pending.length === 0 && <p className="muted">No pictures yet. You can add them any time; orders and stock do not need them.</p>}
      {urls.isError && <p role="alert" className="form-error">{(urls.error as Error).message}</p>}
      <ul className="gallery__list">
        {images.map((img, idx) => (
          <li key={img.id} className="gallery__item">
            {urls.data?.[img.storage_path]
              ? <img src={urls.data[img.storage_path]} alt={img.alt_text || `${IMAGE_KIND_LABEL[img.kind]} picture of ${label}`} loading="lazy" />
              : <div className="gallery__ph" role="status">{urls.isPending ? 'Loading…' : 'Unavailable'}</div>}
            <div className="gallery__meta">
              <span>{IMAGE_KIND_LABEL[img.kind]}</span>{img.is_cover && <span className="badge badge--item-done">Cover</span>}
            </div>
            <div className="row-actions">
              <button type="button" className="btn btn--small btn--icon" aria-label={`Move ${IMAGE_KIND_LABEL[img.kind]} picture ${idx + 1} earlier`} disabled={idx === 0 || rpc.isPending} onClick={() => run(() => rpc.mutateAsync({ fn: 'reorder_images', ids: moveId(ids, img.id, -1) }))}><ArrowUp size={14} aria-hidden="true" /></button>
              <button type="button" className="btn btn--small btn--icon" aria-label={`Move ${IMAGE_KIND_LABEL[img.kind]} picture ${idx + 1} later`} disabled={idx === images.length - 1 || rpc.isPending} onClick={() => run(() => rpc.mutateAsync({ fn: 'reorder_images', ids: moveId(ids, img.id, 1) }))}><ArrowDown size={14} aria-hidden="true" /></button>
              {!img.is_cover && <button type="button" className="btn btn--small" disabled={rpc.isPending} onClick={() => run(() => rpc.mutateAsync({ fn: 'set_cover_image', image: img.id }))}><Star size={14} aria-hidden="true" />Make cover</button>}
              {confirm === img.id
                ? <><button type="button" className="btn btn--small btn--soft-danger" disabled={remove.isPending} onClick={() => run(async () => { await remove.mutateAsync(img); setConfirm(null) })}>Yes, remove</button><button type="button" className="btn btn--small" onClick={() => setConfirm(null)}>Keep</button></>
                : <button type="button" className="btn btn--small btn--soft-danger" onClick={() => setConfirm(img.id)}><Trash2 size={14} aria-hidden="true" />Remove<span className="sr-only"> {IMAGE_KIND_LABEL[img.kind]} picture {idx + 1}</span></button>}
            </div>
          </li>
        ))}
        {pending.map((p) => (
          <li key={p.key} className="gallery__item">
            <div className="gallery__ph">{p.name}</div>
            {p.error
              ? <><p role="alert" className="form-error">{p.error}</p><button type="button" className="btn btn--small" onClick={() => setPending((x) => x.filter((y) => y.key !== p.key))}>Dismiss</button></>
              : <progress max={1} value={p.progress} aria-label={`Uploading ${p.name}`}>{Math.round(p.progress * 100)}%</progress>}
          </li>
        ))}
      </ul>
      {room > 0 && (
        <div className="inline-form">
          <div className="field"><label htmlFor={kindId}>Picture type</label>
            <select id={kindId} value={kind} onChange={(e) => setKind(e.target.value as ImageKind)}>{IMAGE_KINDS.map((k) => <option key={k} value={k}>{IMAGE_KIND_LABEL[k]}</option>)}</select></div>
          <div className="field"><label htmlFor={altId}>Description (optional)</label>
            <input id={altId} value={alt} maxLength={200} onChange={(e) => setAlt(e.target.value)} placeholder="For screen readers and search" /></div>
          <div className="field"><label htmlFor={`${kindId}-f`}>Choose pictures</label>
            <input ref={input} id={`${kindId}-f`} type="file" multiple accept="image/png,image/jpeg,image/webp" onChange={(e) => void pick(e.target.files)} /></div>
          <span className="muted"><ImagePlus size={14} aria-hidden="true" /> {IMAGE_HELP}</span>
        </div>
      )}
    </section>
  )
}
