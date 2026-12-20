import { Plus } from 'lucide-react'
import { useMemo, useState, type FormEvent } from 'react'
import { useAuth } from '../auth/AuthContext'
import { Field } from '../components/Field'
import { InfoTip } from '../components/InfoTip'
import { EmptyState, ErrorState, LoadingState } from '../components/StateViews'
import { useCatalog, useCatalogWrite, type Design } from '../products/api'
import { ImageGallery } from '../products/ImageGallery'
import { imagesFor } from '../products/images'
import { useReference, type Row } from '../reference/api'

const nm = (r: Row | undefined) => String(r?.name ?? r?.label ?? '—')
const active = (rows: Row[]) => rows.filter((r) => !r.archived_at)

function NewDesign({ printTypes, onDone }: { printTypes: Row[]; onDone: () => void }) {
  const write = useCatalogWrite()
  const [name, setName] = useState(''), [tech, setTech] = useState(''), [desc, setDesc] = useState('')
  const [error, setError] = useState<string | null>(null)
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setError(null)
    if (!name.trim()) return setError('Enter a name for the artwork.')
    if (!tech) return setError('Choose how it is printed. Prints are bought and priced per technique and size.')
    try { await write.mutateAsync({ op: 'insert', table: 'designs', values: { name: name.trim(), description: desc.trim() || null, print_type_id: tech } }); onDone() }
    catch (err) { setError((err as Error).message) }
  }
  return (
    <form className="card stack" onSubmit={(e) => void submit(e)} noValidate aria-label="New artwork">
      <h2>New artwork <InfoTip label="About artworks">An artwork is a picture you give the print supplier. On an order you pick the artwork, the print size and where it goes on the shirt.</InfoTip></h2>
      {error && <p role="alert" className="form-error">{error}</p>}
      <div className="form-grid">
        <Field label="Artwork name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
        <div className="field"><div className="field__label"><label htmlFor="nd-tech">How it is printed</label></div>
          <select id="nd-tech" value={tech} onChange={(e) => setTech(e.target.value)}><option value="">Choose…</option>{active(printTypes).filter((t) => !t.is_none).map((t) => <option key={t.id} value={t.id}>{nm(t)}</option>)}</select></div>
        <div className="field span-all"><div className="field__label"><label htmlFor="nd-desc">Description (optional)</label></div><textarea id="nd-desc" rows={2} value={desc} onChange={(e) => setDesc(e.target.value)} /></div>
      </div>
      <div className="row-actions"><button type="submit" className="btn btn--primary" disabled={write.isPending}>{write.isPending ? 'Saving…' : 'Save artwork'}</button><button type="button" className="btn" onClick={onDone}>Cancel</button></div>
    </form>
  )
}

function DesignCard({ design, cat, printTypes, isAdmin }: { design: Design; cat: NonNullable<ReturnType<typeof useCatalog>['data']>; printTypes: Row[]; isAdmin: boolean }) {
  const write = useCatalogWrite()
  const [error, setError] = useState<string | null>(null)
  const tech = printTypes.find((t) => t.id === design.print_type_id)
  return (
    <section className="card stack" aria-labelledby={`d-${design.id}`}>
      <h2 id={`d-${design.id}`}>{design.name} <span className="badge">{design.code}</span>{tech && <> <span className="badge">{nm(tech)}</span></>}</h2>
      {design.description && <p className="muted">{design.description}</p>}
      {error && <p role="alert" className="form-error">{error}</p>}
      <ImageGallery owner="design" ownerId={design.id} label={design.name} images={imagesFor(cat.images, 'design', design.id)} />
      {isAdmin && (
        <div className="row-actions">
          <button type="button" className="btn btn--small btn--soft-danger" disabled={write.isPending}
            onClick={() => write.mutate({ op: 'update', table: 'designs', id: design.id, values: { archived_at: new Date().toISOString() } }, { onError: (e) => setError((e as Error).message) })}>Deactivate artwork</button>
        </div>
      )}
    </section>
  )
}

export function ProductsPage() {
  const { state } = useAuth()
  const isAdmin = state.status === 'signedIn' && state.profile.role === 'admin'
  const cat = useCatalog()
  const refData = useReference()
  const [creating, setCreating] = useState(false)
  const [q, setQ] = useState('')
  const printTypes = useMemo(() => refData.data?.tables.print_types ?? [], [refData.data])
  const designs = (cat.data?.designs ?? []).filter((d) => !d.archived_at && d.name.toLowerCase().includes(q.trim().toLowerCase()))

  return (
    <>
      <div className="page-head">
        <h1>Artworks <InfoTip label="About artworks">The pictures you give your print suppliers. Prints are bought per artwork and print size (for example Artwork 1: 2 x A3 and 1 x A2), and each order line says which artwork goes where on the shirt.</InfoTip></h1>
        {isAdmin && <button type="button" className="btn btn--primary" onClick={() => setCreating(true)}><Plus size={16} aria-hidden="true" />New artwork</button>}
      </div>
      {creating && <NewDesign printTypes={printTypes} onDone={() => setCreating(false)} />}
      {cat.isPending || refData.isPending ? <LoadingState label="Loading artworks…" />
        : cat.isError ? <ErrorState message={(cat.error as Error).message} onRetry={() => void cat.refetch()} />
        : refData.isError ? <ErrorState message={(refData.error as Error).message} onRetry={() => void refData.refetch()} />
        : (
          <div className="stack">
            <div className="field"><label htmlFor="p-search">Search artworks</label><input id="p-search" type="search" value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off" /></div>
            {designs.length === 0
              ? <EmptyState title={q ? 'No artworks match that search' : 'No artworks yet'}>{q ? 'Try a different name.' : isAdmin ? 'Start with New artwork. Pictures are optional and can be added later.' : 'An administrator adds artworks. You can add pictures once they exist.'}</EmptyState>
              : designs.map((d) => <DesignCard key={d.id} design={d} cat={cat.data} printTypes={printTypes} isAdmin={isAdmin} />)}
          </div>
        )}
    </>
  )
}
