import { Image as ImageIcon, LayoutGrid, List, Plus } from 'lucide-react'
import { useMemo, useState, type FormEvent } from 'react'
import { useAuth } from '../auth/AuthContext'
import { Field } from '../components/Field'
import { InfoTip } from '../components/InfoTip'
import { EmptyState, ErrorState, LoadingState } from '../components/StateViews'
import { Paged } from '../components/usePaged'
import { useCustomers } from '../customers/api'
import { ARTWORK_SOURCE_LABEL, useAvailability, useCatalog, useCatalogWrite, useCustomerNames, useSignedUrls, type ArtworkSource, type Availability, type Design } from '../products/api'
import { ImageGallery } from '../products/ImageGallery'
import { imagesFor } from '../products/images'
import { useReference, type Row } from '../reference/api'

const nm = (r: Row | undefined) => String(r?.name ?? r?.label ?? '—')
const active = (rows: Row[]) => rows.filter((r) => !r.archived_at)

function CustomerPick({ value, onChange }: { value: string; onChange: (id: string) => void }) {
  const [q, setQ] = useState('')
  const list = useCustomers(q, 0, false)
  const rows = list.data?.rows ?? []
  return (
    <div className="field"><div className="field__label"><label htmlFor="nd-cust">Customer (optional)</label></div>
      <input type="search" aria-label="Search customers" placeholder="Search name or number" value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off" />
      <select id="nd-cust" value={value} onChange={(e) => onChange(e.target.value)}><option value="">Not linked to a customer</option>{rows.map((c) => <option key={c.id} value={c.id}>{c.name} ({c.display_id})</option>)}</select></div>
  )
}

function NewDesign({ printTypes, source: initial, onDone }: { printTypes: Row[]; source: ArtworkSource; onDone: () => void }) {
  const write = useCatalogWrite()
  const [name, setName] = useState(''), [tech, setTech] = useState(''), [desc, setDesc] = useState('')
  const [source, setSource] = useState<ArtworkSource>(initial), [customer, setCustomer] = useState('')
  const [error, setError] = useState<string | null>(null)
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setError(null)
    if (!name.trim()) return setError('Enter a name for the artwork.')
    if (!tech) return setError('Choose how it is printed. Prints are bought and priced per technique and size.')
    try { await write.mutateAsync({ op: 'insert', table: 'designs', values: { name: name.trim(), description: desc.trim() || null, print_type_id: tech, source, customer_id: source === 'custom' && customer ? customer : null } }); onDone() }
    catch (err) { setError((err as Error).message) }
  }
  return (
    <form className="card stack" onSubmit={(e) => void submit(e)} noValidate aria-label="New artwork">
      <h2>New artwork <InfoTip label="About artworks">An artwork is a picture you give the print supplier. On an order you pick the artwork, the print size and where it goes on the shirt.</InfoTip></h2>
      {error && <p role="alert" className="form-error">{error}</p>}
      <div className="form-grid">
        <div className="field"><div className="field__label"><label htmlFor="nd-src">Artwork type</label></div>
          <select id="nd-src" value={source} onChange={(e) => setSource(e.target.value as ArtworkSource)}>{(Object.keys(ARTWORK_SOURCE_LABEL) as ArtworkSource[]).map((k) => <option key={k} value={k}>{ARTWORK_SOURCE_LABEL[k]}{k === 'custom' ? ' (the customer gave us the design)' : ' (our own design)'}</option>)}</select></div>
        <Field label="Artwork name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
        <div className="field"><div className="field__label"><label htmlFor="nd-tech">How it is printed</label></div>
          <select id="nd-tech" value={tech} onChange={(e) => setTech(e.target.value)}><option value="">Choose…</option>{active(printTypes).filter((t) => !t.is_none).map((t) => <option key={t.id} value={t.id}>{nm(t)}</option>)}</select></div>
        {source === 'custom' && <CustomerPick value={customer} onChange={setCustomer} />}
        <div className="field span-all"><div className="field__label"><label htmlFor="nd-desc">Description (optional)</label></div><textarea id="nd-desc" rows={2} value={desc} onChange={(e) => setDesc(e.target.value)} /></div>
      </div>
      <div className="row-actions"><button type="submit" className="btn btn--primary" disabled={write.isPending}>{write.isPending ? 'Saving…' : 'Save artwork'}</button><button type="button" className="btn" onClick={onDone}>Cancel</button></div>
    </form>
  )
}

function DesignCard({ design, cat, printTypes, printSizes, stock, isAdmin, customerName }: {
  customerName?: string; design: Design; cat: NonNullable<ReturnType<typeof useCatalog>['data']>; printTypes: Row[]; printSizes: Row[]; stock: Availability[]; isAdmin: boolean
}) {
  const write = useCatalogWrite()
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const images = imagesFor(cat.images, 'design', design.id)
  const cover = images.find((i) => i.is_cover) ?? images[0]
  const urls = useSignedUrls(cover ? [cover.storage_path] : [])
  const url = cover ? urls.data?.[cover.storage_path] : undefined
  const tech = printTypes.find((t) => t.id === design.print_type_id)
  const prints = stock.filter((a) => a.stock_key.startsWith(`transfer:${design.id}:`))
    .map((a) => ({ size: nm(printSizes.find((x) => x.id === a.stock_key.split(':')[2])), left: a.available, onHand: a.on_hand }))
    .sort((x, y) => x.size.localeCompare(y.size))
  return (
    <article className={`artwork artwork--${design.source === 'custom' ? 'custom' : 'house'}`} aria-labelledby={`d-${design.id}`}>
      <div className="artwork__pic">
        {url ? <img src={url} alt={`${design.name}`} loading="lazy" /> : <div className="artwork__empty"><ImageIcon size={32} aria-hidden="true" /><span>{cover ? 'Loading…' : 'No picture yet'}</span></div>}
      </div>
      <div className="artwork__body">
        <h2 id={`d-${design.id}`}>{design.name}</h2>
        <p className="artwork__tags"><span className={`badge ${design.source === 'custom' ? 'badge--custom' : 'badge--house'}`}>{ARTWORK_SOURCE_LABEL[design.source]}</span><span className="badge">{design.code}</span>{tech && <span className="badge">{nm(tech)}</span>}</p>
        {design.source === 'custom' && <p className="muted">{customerName ? `For ${customerName}` : 'Not linked to a customer'}</p>}
        {design.description && <p className="muted">{design.description}</p>}
        <div className="artwork__stock" aria-label="Prints in stock">
          {prints.length === 0 ? <span className="muted">No prints in stock</span>
            : prints.map((p) => <span key={p.size} className={`badge ${p.left <= 0 ? 'badge--danger' : ''}`} title={`${p.onHand} on hand`}>{p.size}: {p.left} left</span>)}
        </div>
        {error && <p role="alert" className="form-error">{error}</p>}
        <div className="row-actions">
          <button type="button" className="btn btn--small" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Hide picture' : images.length ? 'Picture' : 'Add picture'}</button>
          {isAdmin && <button type="button" className="btn btn--small btn--soft-danger" disabled={write.isPending}
            onClick={() => write.mutate({ op: 'update', table: 'designs', id: design.id, values: { archived_at: new Date().toISOString() } }, { onError: (e) => setError((e as Error).message) })}>Deactivate artwork</button>}
        </div>
      </div>
      {open && <div className="artwork__gallery"><ImageGallery owner="design" ownerId={design.id} label={design.name} images={images} /></div>}
    </article>
  )
}

export function ProductsPage() {
  const { state } = useAuth()
  const isAdmin = state.status === 'signedIn' && state.profile.role === 'admin'
  const cat = useCatalog()
  const refData = useReference()
  const avail = useAvailability()
  const [creating, setCreating] = useState(false)
  const [tab, setTab] = useState<ArtworkSource | 'all'>('all')
  const [q, setQ] = useState('')
  // thumbnails or a compact list; remembered on this device
  const [view, setViewState] = useState<'grid' | 'list'>(() => { try { return localStorage.getItem('artworks-view') === 'list' ? 'list' : 'grid' } catch { return 'grid' } })
  const setView = (v: 'grid' | 'list') => { setViewState(v); try { localStorage.setItem('artworks-view', v) } catch { /* private mode: the choice just is not remembered */ } }
  const printTypes = useMemo(() => refData.data?.tables.print_types ?? [], [refData.data])
  const printSizes = useMemo(() => refData.data?.tables.print_sizes ?? [], [refData.data])
  const live = (cat.data?.designs ?? []).filter((d) => !d.archived_at)
  const count = (k: ArtworkSource | 'all') => (k === 'all' ? live.length : live.filter((d) => d.source === k).length)
  const text = q.trim().toLowerCase()
  const designs = live.filter((d) => (tab === 'all' || d.source === tab) && (d.name.toLowerCase().includes(text) || d.code.toLowerCase().includes(text)))
  const custNames = useCustomerNames(live.filter((d) => d.source === 'custom' && d.customer_id).map((d) => d.customer_id as string))

  return (
    <>
      <div className="page-head">
        <h1>Artworks <InfoTip label="About artworks">The pictures you give your print suppliers. Prints are bought per artwork and print size (for example Artwork 1: 2 x A3 and 1 x A2), and each order line says which artwork goes where on the shirt.</InfoTip></h1>
        {isAdmin && <button type="button" className="btn btn--primary" onClick={() => setCreating(true)}><Plus size={16} aria-hidden="true" />New artwork</button>}
      </div>
      {creating && <NewDesign key={tab} source={tab === 'all' ? 'in_house' : tab} printTypes={printTypes} onDone={() => setCreating(false)} />}
      {cat.isPending || refData.isPending ? <LoadingState label="Loading artworks…" />
        : cat.isError ? <ErrorState message={(cat.error as Error).message} onRetry={() => void cat.refetch()} />
        : refData.isError ? <ErrorState message={(refData.error as Error).message} onRetry={() => void refData.refetch()} />
        : (
          <div className="stack">
            <ul className="tabs" aria-label="Artwork type">
              {(['all', 'in_house', 'custom'] as const).map((k) => (
                <li key={k}><button type="button" className="btn" aria-pressed={tab === k} onClick={() => setTab(k)}>{k === 'all' ? 'All' : ARTWORK_SOURCE_LABEL[k]} ({count(k)})</button></li>))}
            </ul>
            <div className="inline-form">
              <div className="field"><label htmlFor="p-search">Search artworks</label><input id="p-search" type="search" value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off" /></div>
              <div className="view-toggle" role="group" aria-label="View">
                <button type="button" className="btn btn--small" aria-pressed={view === 'grid'} onClick={() => setView('grid')}><LayoutGrid size={14} aria-hidden="true" />Thumbnails</button>
                <button type="button" className="btn btn--small" aria-pressed={view === 'list'} onClick={() => setView('list')}><List size={14} aria-hidden="true" />List</button>
              </div>
            </div>
            {designs.length === 0
              ? <EmptyState title={q ? 'No artworks match that search' : tab === 'all' ? 'No artworks yet' : `No ${ARTWORK_SOURCE_LABEL[tab].toLowerCase()} artworks yet`}>{q ? 'Try a different name.' : isAdmin ? 'Start with New artwork. The picture is optional and can be added later.' : 'An administrator adds artworks. You can add a picture once they exist.'}</EmptyState>
              : <Paged rows={designs} size={24}>{(page, footer) => (<>
                <div className={`artwork-grid${view === 'list' ? ' artwork-grid--list' : ''}`}>{page.map((d) => <DesignCard key={d.id} design={d} cat={cat.data} printTypes={printTypes} printSizes={printSizes} stock={avail.data ?? []} isAdmin={isAdmin} customerName={d.customer_id ? custNames.data?.[d.customer_id] : undefined} />)}</div>
                {footer}</>)}</Paged>}
          </div>
        )}
    </>
  )
}
