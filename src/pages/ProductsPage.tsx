import { Plus } from 'lucide-react'
import { useMemo, useState, type FormEvent } from 'react'
import { useAuth } from '../auth/AuthContext'
import { Field } from '../components/Field'
import { InfoTip } from '../components/InfoTip'
import { EmptyState, ErrorState, LoadingState } from '../components/StateViews'
import { RecipePanel } from '../products/RecipePanel'
import type { Recipe, RecipeLine } from '../products/resolve'
import { AUDIENCES, AUDIENCE_LABEL, useCatalog, useCatalogWrite, useRecipes, type Audience, type Catalog, type Design, type SellableProduct } from '../products/api'
import { ImageGallery } from '../products/ImageGallery'
import { imagesFor } from '../products/images'
import { useReference, type Row } from '../reference/api'

type RecipeLk = { gsm_options: Row[]; fabrics: Row[]; print_sizes: Row[]; print_types: Row[]; packing_items: Row[] }
const nm = (r: Row | undefined) => String(r?.name ?? r?.label ?? '—')
const active = (rows: Row[]) => rows.filter((r) => !r.archived_at)

function NewDesign({ printTypes, onDone }: { printTypes: Row[]; onDone: () => void }) {
  const write = useCatalogWrite()
  const [name, setName] = useState(''), [tech, setTech] = useState(''), [desc, setDesc] = useState('')
  const [error, setError] = useState<string | null>(null)
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setError(null)
    if (!name.trim()) return setError('Enter a name for the design.')
    try { await write.mutateAsync({ op: 'insert', table: 'designs', values: { name: name.trim(), description: desc.trim() || null, print_type_id: tech || null } }); onDone() }
    catch (err) { setError((err as Error).message) }
  }
  return (
    <form className="card stack" onSubmit={(e) => void submit(e)} noValidate aria-label="New design">
      <h2>New design <InfoTip label="About designs">A design is the artwork and how it is printed. Next you choose which garment types and audiences it is sold on; those are the products customers buy.</InfoTip></h2>
      {error && <p role="alert" className="form-error">{error}</p>}
      <div className="form-grid">
        <Field label="Design name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
        <div className="field"><div className="field__label"><label htmlFor="nd-tech">Print technique</label></div>
          <select id="nd-tech" value={tech} onChange={(e) => setTech(e.target.value)}><option value="">Not decided</option>{active(printTypes).filter((t) => !t.is_none).map((t) => <option key={t.id} value={t.id}>{nm(t)}</option>)}</select></div>
        <div className="field span-all"><div className="field__label"><label htmlFor="nd-desc">Description (optional)</label></div><textarea id="nd-desc" rows={2} value={desc} onChange={(e) => setDesc(e.target.value)} /></div>
      </div>
      <div className="row-actions"><button type="submit" className="btn btn--primary" disabled={write.isPending}>{write.isPending ? 'Saving…' : 'Save design'}</button><button type="button" className="btn" onClick={onDone}>Cancel</button></div>
    </form>
  )
}

function NewProduct({ design, lk, onDone }: { design: Design; lk: { variants: Row[]; products: Row[] }; onDone: () => void }) {
  const write = useCatalogWrite()
  const [type, setType] = useState(''), [aud, setAud] = useState<Audience>('unisex')
  const [error, setError] = useState<string | null>(null)
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setError(null)
    if (!type) return setError('Choose a garment type.')
    const t = lk.variants.find((v) => v.id === type)
    const name = `${design.name} · ${nm(t)} · ${AUDIENCE_LABEL[aud]}`
    try { await write.mutateAsync({ op: 'insert', table: 'sellable_products', values: { design_id: design.id, variant_id: type, audience: aud, name } }); onDone() }
    catch (err) { setError((err as Error).message) }
  }
  return (
    <form className="inline-form" onSubmit={(e) => void submit(e)} noValidate aria-label={`Add a product to ${design.name}`}>
      {error && <p role="alert" className="form-error span-all">{error}</p>}
      <div className="field"><label htmlFor={`np-t-${design.id}`}>Garment type</label>
        <select id={`np-t-${design.id}`} value={type} onChange={(e) => setType(e.target.value)}><option value="">Choose…</option>
          {active(lk.variants).map((v) => <option key={v.id} value={v.id}>{nm(lk.products.find((p) => p.id === v.product_id))} · {nm(v)}</option>)}</select></div>
      <div className="field"><label htmlFor={`np-a-${design.id}`}>Audience</label>
        <select id={`np-a-${design.id}`} value={aud} onChange={(e) => setAud(e.target.value as Audience)}>{AUDIENCES.map((a) => <option key={a} value={a}>{AUDIENCE_LABEL[a]}</option>)}</select></div>
      <button type="submit" className="btn btn--primary" disabled={write.isPending}>Add product</button>
      <button type="button" className="btn" onClick={onDone}>Cancel</button>
    </form>
  )
}

function AddVariants({ product, cat, lk }: { product: SellableProduct; cat: Catalog; lk: { colors: Row[]; sizes: Row[] } }) {
  const write = useCatalogWrite()
  const [colors, setColors] = useState<string[]>([]), [sizes, setSizes] = useState<string[]>([])
  const [error, setError] = useState<string | null>(null)
  const have = new Set(cat.variants.filter((v) => v.sellable_product_id === product.id).map((v) => `${v.color_id}|${v.size_id}`))
  const sizeRows = active(lk.sizes).filter((s) => s.variant_id === product.variant_id)
  const toggle = (set: (f: (a: string[]) => string[]) => void, id: string) => set((a) => (a.includes(id) ? a.filter((x) => x !== id) : [...a, id]))
  const rows = colors.flatMap((c) => sizes.map((s) => ({ sellable_product_id: product.id, variant_id: product.variant_id, color_id: c, size_id: s }))).filter((r) => !have.has(`${r.color_id}|${r.size_id}`))
  const add = async () => {
    setError(null)
    try { await write.mutateAsync({ op: 'insert', table: 'sellable_variants', values: rows }); setColors([]); setSizes([]) } catch (e) { setError((e as Error).message) }
  }
  if (sizeRows.length === 0) return <p className="muted">No sizes are set up for this garment type yet. Add them under Reference data first.</p>
  return (
    <fieldset className="card stack"><legend>Add colours and sizes</legend>
      {error && <p role="alert" className="form-error">{error}</p>}
      <div className="check-group" role="group" aria-label="Colours">{active(lk.colors).map((c) => <label key={c.id} className="check"><input type="checkbox" checked={colors.includes(c.id)} onChange={() => toggle(setColors, c.id)} />{nm(c)}</label>)}</div>
      <div className="check-group" role="group" aria-label="Sizes">{sizeRows.map((s) => <label key={s.id} className="check"><input type="checkbox" checked={sizes.includes(s.id)} onChange={() => toggle(setSizes, s.id)} />{nm(s)}</label>)}</div>
      <div className="row-actions"><button type="button" className="btn btn--primary" disabled={rows.length === 0 || write.isPending} onClick={() => void add()}>{rows.length ? `Add ${rows.length} variant${rows.length === 1 ? '' : 's'}` : 'Choose colours and sizes'}</button></div>
    </fieldset>
  )
}

function ProductCard({ product, cat, lk, isAdmin, rc }: { product: SellableProduct; cat: Catalog; lk: { variants: Row[]; colors: Row[]; sizes: Row[]; recipeLk: RecipeLk }; isAdmin: boolean; rc: { recipes: Recipe[]; lines: RecipeLine[] } }) {
  const write = useCatalogWrite()
  const [open, setOpen] = useState(false), [pics, setPics] = useState<string | null>(null), [error, setError] = useState<string | null>(null)
  const variants = cat.variants.filter((v) => v.sellable_product_id === product.id && !v.archived_at)
  const set = (id: string, archive: boolean) => write.mutate({ op: 'update', table: 'sellable_variants', id, values: { archived_at: archive ? new Date().toISOString() : null } }, { onError: (e) => setError((e as Error).message) })
  return (
    <div className="card stack">
      <h3>{product.name} <span className="badge">{variants.length} variant{variants.length === 1 ? '' : 's'}</span></h3>
      {error && <p role="alert" className="form-error">{error}</p>}
      <RecipePanel product={product} designPrintTypeId={cat.designs.find((d) => d.id === product.design_id)?.print_type_id ?? null} recipes={rc.recipes} lines={rc.lines} lk={lk.recipeLk} isAdmin={isAdmin} />
      <ImageGallery owner="product" ownerId={product.id} label={product.name} images={imagesFor(cat.images, 'product', product.id)} />
      {variants.length === 0 ? <p className="muted">No colours or sizes yet. Add them below.</p> : (
        <div className="table-wrap"><table className="cards-on-phone">
          <thead><tr><th scope="col">SKU <InfoTip label="About SKU">A code that identifies this exact colour and size of this product. It is not the blank garment's stock line.</InfoTip></th><th scope="col">Colour</th><th scope="col">Size</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>{variants.map((v) => (
            <tr key={v.id}>
              <td data-label="SKU">{v.sku}</td><td data-label="Colour">{nm(lk.colors.find((c) => c.id === v.color_id))}</td><td data-label="Size">{nm(lk.sizes.find((s) => s.id === v.size_id))}</td>
              <td><span className="row-actions">
                <button type="button" className="btn btn--small" aria-expanded={pics === v.id} onClick={() => setPics(pics === v.id ? null : v.id)}>Pictures ({imagesFor(cat.images, 'variant', v.id).length})<span className="sr-only"> for {v.sku}</span></button>
                {isAdmin && <button type="button" className="btn btn--small btn--soft-danger" disabled={write.isPending} onClick={() => set(v.id, true)}>Deactivate<span className="sr-only"> {v.sku}</span></button>}
              </span>
                {pics === v.id && <ImageGallery owner="variant" ownerId={v.id} label={v.sku} images={imagesFor(cat.images, 'variant', v.id)} />}</td>
            </tr>))}</tbody></table></div>)}
      {isAdmin && <><button type="button" className="btn" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Hide' : 'Add colours and sizes'}</button>{open && <AddVariants product={product} cat={cat} lk={lk} />}</>}
      {isAdmin && <button type="button" className="btn btn--small btn--soft-danger" disabled={write.isPending} onClick={() => write.mutate({ op: 'update', table: 'sellable_products', id: product.id, values: { archived_at: new Date().toISOString() } }, { onError: (e) => setError((e as Error).message) })}>Deactivate this product</button>}
    </div>
  )
}

function DesignCard({ design, cat, lk, isAdmin, rc }: { design: Design; cat: Catalog; lk: { variants: Row[]; products: Row[]; colors: Row[]; sizes: Row[]; printTypes: Row[]; recipeLk: RecipeLk }; isAdmin: boolean; rc: { recipes: Recipe[]; lines: RecipeLine[] } }) {
  const [adding, setAdding] = useState(false)
  const write = useCatalogWrite()
  const [error, setError] = useState<string | null>(null)
  const products = cat.products.filter((p) => p.design_id === design.id && !p.archived_at)
  const tech = lk.printTypes.find((t) => t.id === design.print_type_id)
  return (
    <section className="card stack" aria-labelledby={`d-${design.id}`}>
      <h2 id={`d-${design.id}`}>{design.name} <span className="badge">{design.code}</span>{tech && <> <span className="badge">{nm(tech)}</span></>}</h2>
      {design.description && <p className="muted">{design.description}</p>}
      {error && <p role="alert" className="form-error">{error}</p>}
      <ImageGallery owner="design" ownerId={design.id} label={design.name} images={imagesFor(cat.images, 'design', design.id)} />
      {products.map((p) => <ProductCard key={p.id} product={p} cat={cat} lk={lk} isAdmin={isAdmin} rc={rc} />)}
      {products.length === 0 && <p className="muted">Not sold on any garment yet. Add a product to choose the garment type and audience.</p>}
      {isAdmin && (adding ? <NewProduct design={design} lk={lk} onDone={() => setAdding(false)} />
        : <div className="row-actions"><button type="button" className="btn" onClick={() => setAdding(true)}><Plus size={16} aria-hidden="true" />Add product</button>
          <button type="button" className="btn btn--small btn--soft-danger" disabled={write.isPending} onClick={() => write.mutate({ op: 'update', table: 'designs', id: design.id, values: { archived_at: new Date().toISOString() } }, { onError: (e) => setError((e as Error).message) })}>Deactivate design</button></div>)}
    </section>
  )
}

export function ProductsPage() {
  const { state } = useAuth()
  const isAdmin = state.status === 'signedIn' && state.profile.role === 'admin'
  const cat = useCatalog()
  const refData = useReference()
  const recipes = useRecipes()
  const [creating, setCreating] = useState(false)
  const [q, setQ] = useState('')
  const lk = useMemo(() => {
    const t = refData.data?.tables ?? {}
    return { variants: t.product_variants ?? [], products: t.products ?? [], colors: t.colors ?? [], sizes: t.sizes ?? [], printTypes: t.print_types ?? [], recipeLk: { gsm_options: t.gsm_options ?? [], fabrics: t.fabrics ?? [], print_sizes: t.print_sizes ?? [], print_types: t.print_types ?? [], packing_items: t.packing_items ?? [] } }
  }, [refData.data])
  const designs = (cat.data?.designs ?? []).filter((d) => !d.archived_at && d.name.toLowerCase().includes(q.trim().toLowerCase()))

  return (
    <>
      <div className="page-head">
        <h1>Products <InfoTip label="About products">A design is the artwork. A product is that design on a garment type for an audience. A variant is one colour and size of a product, with its own SKU. Several designs can use the same blank garment stock.</InfoTip></h1>
        {isAdmin && <button type="button" className="btn btn--primary" onClick={() => setCreating(true)}><Plus size={16} aria-hidden="true" />New design</button>}
      </div>
      {creating && <NewDesign printTypes={lk.printTypes} onDone={() => setCreating(false)} />}
      {cat.isPending || refData.isPending ? <LoadingState label="Loading products…" />
        : cat.isError ? <ErrorState message={(cat.error as Error).message} onRetry={() => void cat.refetch()} />
        : refData.isError ? <ErrorState message={(refData.error as Error).message} onRetry={() => void refData.refetch()} />
        : (
          <div className="stack">
            <div className="field"><label htmlFor="p-search">Search designs</label><input id="p-search" type="search" value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off" /></div>
            {designs.length === 0
              ? <EmptyState title={q ? 'No designs match that search' : 'No designs yet'}>{q ? 'Try a different name.' : isAdmin ? 'Start with New design. Pictures are optional and can be added later.' : 'An administrator adds designs. You can add pictures once they exist.'}</EmptyState>
              : designs.map((d) => <DesignCard key={d.id} design={d} cat={cat.data} lk={lk} isAdmin={isAdmin} rc={recipes.data ?? { recipes: [], lines: [] }} />)}
          </div>
        )}
    </>
  )
}
