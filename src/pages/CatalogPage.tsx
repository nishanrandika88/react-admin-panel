import { Image as ImageIcon, LayoutGrid, List, Plus, X } from 'lucide-react'
import { useId, useMemo, useState, type FormEvent, type ReactNode } from 'react'
import { useAuth } from '../auth/AuthContext'
import { Field } from '../components/Field'
import { ImageDrop } from '../components/ImageDrop'
import { WarningNotice } from '../components/Notice'
import { InfoTip } from '../components/InfoTip'
import { EmptyState, ErrorState, LoadingState } from '../components/StateViews'
import { Paged } from '../components/usePaged'
import { formatMinor } from '../lib/money'
import { PackingPicker } from '../orders/PackingPicker'
import { itemCost } from '../orders/quote'
import { minorToInput, parseMoney } from '../orders/totals'
import type { PackingLine } from '../orders/validation'
import { useCosts, useGlobalMargin, useProducts, useSaveProduct } from '../pricing/api'
import { suggestNames } from '../pricing/names'
import { configComplete, configKey, marginFromTotal, marginMinor, parseMargin, storedMargin, type Costs, type Margin, type MarginType } from '../pricing/pricing'
import type { CatalogProduct } from '../pricing/types'
import { useSignedUrls } from '../products/api'
import { useReference, type Row } from '../reference/api'
import { variantLabel } from '../reference/config'

type Tables = Record<string, Row[]>
interface Currency { code: string; digits: number }

const sorted = (rows: Row[] | undefined, keep = '') => [...(rows ?? [])].filter((r) => !r.archived_at || r.id === keep)
  .sort((a, b) => Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0) || String(a.name ?? a.label).localeCompare(String(b.name ?? b.label)))
const nameIn = (t: Tables, table: string, id: string) => { const r = t[table]?.find((x) => x.id === id); return String(r?.name ?? r?.label ?? '?') }
const marginOf = (p: CatalogProduct, global: Margin): Margin => (p.margin_type && p.margin_value !== null ? { type: p.margin_type, value: p.margin_value } : global)
const finalPrice = (p: CatalogProduct, global: Margin) => p.final_price_minor ?? p.price_minor + marginMinor(p.price_minor, marginOf(p, global))

function Select({ label, value, onChange, children }: { label: string; value: string; onChange: (v: string) => void; children: ReactNode }) {
  const id = useId()
  return (
    <div className="field">
      <div className="field__label"><label htmlFor={id}>{label}</label></div>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)}>{children}</select>
    </div>
  )
}

interface Draft {
  name: string; product_id: string; variant_id: string; color_id: string; gsm_id: string; fabric_id: string; size_id: string
  prints: { print_size_id: string; print_location_id: string }[]
  packing: PackingLine[]
  /** typed cost, used only while the component cost is not known */
  price: string | null
  /** a typed final price; null = cost + margin */
  final: string | null
  /** null = the global margin */
  margin: string | null
  margin_type: MarginType
}

function toDraft(p: CatalogProduct | null, global: Margin, digits: number): Draft {
  return {
    name: p?.name ?? '', product_id: p?.product_id ?? '', variant_id: p?.variant_id ?? '', color_id: p?.color_id ?? '', gsm_id: p?.gsm_id ?? '', fabric_id: p?.fabric_id ?? '', size_id: p?.size_id ?? '',
    prints: p?.prints.map((x) => ({ print_size_id: x.print_size_id, print_location_id: x.print_location_id })) ?? [],
    packing: p?.packing.map((x) => ({ packing_item_id: x.packing_item_id, quantity: String(x.quantity) })) ?? [],
    price: p ? minorToInput(p.price_minor, digits) : null,
    final: p ? minorToInput(finalPrice(p, global), digits) : null,          // a saved final price stays put
    margin: null,
    margin_type: p?.margin_type ?? global.type,
  }
}

function ProductForm({ product, copyOf, tables, currency, costs, global, products, onDone }: {
  product: CatalogProduct | null; copyOf: CatalogProduct | null; tables: Tables; currency: Currency; costs: Costs; global: Margin; products: CatalogProduct[]; onDone: () => void
}) {
  const save = useSaveProduct()
  const saved = useSignedUrls(product?.image_path ? [product.image_path] : [])
  const currentImage = product?.image_path ? saved.data?.[product.image_path] : undefined
  const [d, setD] = useState<Draft>(() => ({ ...toDraft(product ?? copyOf, global, currency.digits), ...(copyOf ? { name: '' } : {}) }))
  const [image, setImage] = useState<File | null>(null)
  const [optimising, setOptimising] = useState(false)
  const [progress, setProgress] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const set = (patch: Partial<Draft>) => setD((x) => ({ ...x, ...patch }))

  const complete = configComplete(d)
  const cost = complete ? itemCost({ ...d, packing: d.packing } as never, tables, costs) : null
  const computed = cost && cost.missing.length === 0 ? cost.total : null
  const costText = computed !== null ? minorToInput(computed, currency.digits) : (d.price ?? '')
  const price = parseMoney(costText, currency.digits)
  const marginType = d.margin === null && d.final === null ? global.type : d.margin_type
  const margin = d.margin === null ? global : parseMargin(marginType, d.margin, (x) => parseMoney(x, currency.digits))
  const typedTotal = d.final === null ? null : parseMoney(d.final, currency.digits)
  const total = d.final !== null ? typedTotal : price !== null && margin ? price + marginMinor(price, margin) : null
  const marginText = d.margin ?? (d.final !== null ? (price === null || typedTotal === null ? '' : marginFromTotal(price, typedTotal, marginType, currency.digits))
    : global.type === 'amount' ? minorToInput(global.value, currency.digits) : String(global.value))
  const totalText = d.final ?? (total === null ? '' : minorToInput(total, currency.digits))
  const belowCost = price !== null && total !== null && total < price
  /** Keep the final price now showing, so that what changes next moves the margin and not the price. */
  const held = (): Partial<Draft> => (total === null ? {} : { final: minorToInput(total, currency.digits), margin: null, margin_type: marginType })
  const clash = complete ? products.find((p) => !p.archived_at && p.id !== product?.id && configKey(p) === configKey(d)) : undefined
  const variant = tables.product_variants?.find((x) => x.id === d.variant_id)
  const ideas = complete ? suggestNames({
    category: nameIn(tables, 'products', String(variant?.product_id ?? '')), type: String(variant?.name ?? ''), colour: nameIn(tables, 'colors', d.color_id), size: nameIn(tables, 'sizes', d.size_id),
    gsm: nameIn(tables, 'gsm_options', d.gsm_id), fabric: nameIn(tables, 'fabrics', d.fabric_id), places: d.prints.map((x) => nameIn(tables, 'print_locations', x.print_location_id)),
  }, products.filter((p) => !p.archived_at && p.id !== product?.id).map((p) => p.name)) : []
  const autoName = ideas[0] ?? ''

  const submit = async (e: FormEvent) => {
    e.preventDefault(); setError(null)
    if (!complete) return setError('Choose the type, colour, size, GSM and fabric, and a size and place for every print.')
    if (clash) return setError(`"${clash.name}" already has this garment and these prints.`)
    if (price === null) return setError('Enter the total cost (0 or more).')
    if (d.final === null && margin === null) return setError('Enter the margin as a percentage from 0 to 1000, or an amount of 0 or more.')
    if (total === null) return setError('Enter the final price (0 or more).')
    if (belowCost) return setError('The final price is below the total cost.')
    const stored = d.final !== null ? storedMargin(price, total, marginType) : d.margin !== null ? margin : null
    const values = {
      name: (d.name.trim() || autoName || `Product ${products.length + 1}`).slice(0, 160), product_id: d.product_id, variant_id: d.variant_id, color_id: d.color_id, gsm_id: d.gsm_id, fabric_id: d.fabric_id, size_id: d.size_id,
      prints: d.prints, packing: d.packing.filter((l) => l.packing_item_id).map((l) => ({ packing_item_id: l.packing_item_id, quantity: Number(l.quantity) || 1 })),
      price_minor: price, final_price_minor: d.final === null ? null : total,
      margin_type: stored?.type ?? null, margin_value: stored === null ? null : stored.type === 'amount' ? Math.max(0, stored.value) : stored.value,
    }
    try { await save.mutateAsync({ id: product?.id, values, image, onProgress: setProgress }); onDone() } catch (x) { setError((x as Error).message); setProgress(null) }
  }

  return (
    <form className="card stack product-form" onSubmit={(e) => void submit(e)} noValidate aria-label={product ? 'Edit product' : 'New product'}>
      <h2>{product ? `Edit ${product.name}` : 'New product'}</h2>
      {error && <p role="alert" className="form-error">{error}</p>}
      <div className="form-grid form-grid--3">
        <Select label="Type" value={d.variant_id} onChange={(v) => set({ variant_id: v, product_id: String(tables.product_variants?.find((x) => x.id === v)?.product_id ?? '') })}>
          <option value="">Choose…</option>{sorted(tables.product_variants, d.variant_id).map((r) => <option key={r.id} value={r.id}>{variantLabel(r, tables)}</option>)}
        </Select>
        {([['Colour', 'color_id', 'colors'], ['Size', 'size_id', 'sizes'], ['GSM', 'gsm_id', 'gsm_options'], ['Fabric', 'fabric_id', 'fabrics']] as const).map(([label, key, table]) => (
          <Select key={key} label={label} value={d[key]} onChange={(v) => set({ [key]: v })}>
            <option value="">Choose…</option>{sorted(tables[table], d[key]).map((r) => <option key={r.id} value={r.id}>{String(r.name ?? r.label)}</option>)}
          </Select>
        ))}
      </div>

      <div role="group" aria-label="Prints" className="product-form__section">
        <h3 className="item-card__sub">Prints <InfoTip label="About product prints">Each print has a size and a place. The artwork is chosen on the order and does not change the price.</InfoTip></h3>
        {d.prints.map((p, i) => {
          const change = (patch: Partial<typeof p>) => set({ prints: d.prints.map((x, j) => (j === i ? { ...x, ...patch } : x)) })
          return (
            <div key={i} className="line-row line-row--product">
              <Select label={`Print ${i + 1} size`} value={p.print_size_id} onChange={(v) => change({ print_size_id: v })}>
                <option value="">Choose…</option>{sorted(tables.print_sizes, p.print_size_id).map((r) => <option key={r.id} value={r.id}>{String(r.name)}</option>)}
              </Select>
              <Select label={`Print ${i + 1} location`} value={p.print_location_id} onChange={(v) => change({ print_location_id: v })}>
                <option value="">Choose…</option>{sorted(tables.print_locations, p.print_location_id).map((r) => <option key={r.id} value={r.id}>{String(r.name)}</option>)}
              </Select>
              <div className="line-row__end"><button type="button" className="btn btn--icon btn--soft-danger" aria-label={`Remove print ${i + 1}`} onClick={() => set({ prints: d.prints.filter((_, j) => j !== i) })}><X size={16} aria-hidden="true" /></button></div>
            </div>
          )
        })}
        <button type="button" className="btn btn--add btn--small" onClick={() => set({ prints: [...d.prints, { print_size_id: '', print_location_id: '' }] })}><Plus size={14} aria-hidden="true" />Add a print</button>
      </div>

      <div role="group" aria-label="Tags and packaging" className="product-form__section">
        <h3 className="item-card__sub">Tags and packaging</h3>
        <PackingPicker rows={tables.packing_items ?? []} perOrder={false} lines={d.packing} label="Product packaging" onChange={(packing) => set({ ...held(), packing, price: costText })} />
      </div>

      {cost && (cost.missing.length > 0
        ? <WarningNotice title="Cost is not complete">No purchase cost is recorded for {cost.missing.join(', ')}. Type the product price, or record the cost under Inventory (Receive stock).</WarningNotice>
        : null)}
      <div className="form-grid price-row">
        <Field label={`Total cost (${currency.code})`} inputMode="decimal" autoComplete="off" placeholder="0.00" value={costText} disabled={computed !== null} onChange={(e) => set({ price: e.target.value })} />
        <Select label="Margin type" value={marginType} onChange={(v) => set({ ...held(), margin: null, margin_type: v as MarginType })}>
          <option value="percent">Percentage (%)</option><option value="amount">Fixed amount ({currency.code})</option>
        </Select>
        <Field label={marginType === 'amount' ? `Margin (${currency.code})` : 'Margin (%)'} inputMode="decimal" autoComplete="off" value={marginText} onChange={(e) => set({ margin: e.target.value, margin_type: marginType, final: null })} />
        <Field label={`Final price (${currency.code})`} inputMode="decimal" autoComplete="off" placeholder="0.00" value={totalText} error={belowCost ? 'Below the total cost.' : undefined}
          onChange={(e) => set({ final: e.target.value, margin: null, margin_type: marginType })} />
      </div>
      {(d.final !== null || d.margin !== null) && <p><button type="button" className="btn btn--small" onClick={() => set({ final: null, margin: null, price: null, margin_type: global.type })}>Make default</button></p>}
      <div className="product-form__section">
        <Field label="Product name" value={d.name} maxLength={160} autoComplete="off" placeholder={autoName || 'Choose the garment to see suggestions'} onChange={(e) => set({ name: e.target.value })} />
        {ideas.length > 0 && (
          <div className="name-ideas" role="group" aria-label="Suggested names">
            <span className="muted">Suggestions</span>
            {ideas.map((n) => <button key={n} type="button" className="name-ideas__chip" aria-pressed={d.name === n} onClick={() => set({ name: n })}>{n}</button>)}
          </div>
        )}
        {ideas.length > 0 && d.name.trim() === '' && <p className="muted name-ideas__note">Left blank, the first suggestion is used.</p>}
      </div>
      <ImageDrop label={product?.image_path ? 'Replace picture' : 'Picture (optional)'} file={image} current={currentImage} onChange={setImage} onBusy={setOptimising} />
      {progress !== null && <progress max={1} value={progress} aria-label="Uploading picture">{Math.round(progress * 100)}%</progress>}
      <div className="row-actions">
        <button type="submit" className="btn btn--primary" disabled={save.isPending || optimising}>{save.isPending ? 'Saving…' : optimising ? 'Optimising picture…' : 'Save product'}</button>
        <button type="button" className="btn" onClick={onDone}>Cancel</button>
      </div>
    </form>
  )
}

export function CatalogPage() {
  const { state } = useAuth()
  const isAdmin = state.status === 'signedIn' && state.profile.role === 'admin'
  const products = useProducts()
  const ref = useReference()
  const costs = useCosts()
  const margin = useGlobalMargin()
  const save = useSaveProduct()
  const [editing, setEditing] = useState<{ product: CatalogProduct | null; copyOf: CatalogProduct | null } | null>(null)
  const [q, setQ] = useState(''), [type, setType] = useState(''), [color, setColor] = useState(''), [size, setSize] = useState('')
  const [view, setViewState] = useState<'grid' | 'list'>(() => { try { return localStorage.getItem('products-view') === 'list' ? 'list' : 'grid' } catch { return 'grid' } })
  const setView = (v: 'grid' | 'list') => { setViewState(v); try { localStorage.setItem('products-view', v) } catch { /* private mode */ } }
  const live = useMemo(() => (products.data ?? []).filter((p) => !p.archived_at), [products.data])
  const paths = useMemo(() => live.map((p) => p.image_path).filter((x): x is string => !!x), [live])
  const urls = useSignedUrls(paths)

  const failed = products.isError || ref.isError || costs.isError || margin.isError
  const ready = products.data && ref.data && costs.data && margin.data
  const head = (
    <div className="page-head">
      <h1>Products <InfoTip label="About products">Finished items you sell: garment, prints and packaging with a price and margin. Orders offer a matching product to load, and can save new ones here.</InfoTip></h1>
      {isAdmin && ready && <button type="button" className="btn btn--primary" onClick={() => setEditing({ product: null, copyOf: null })}><Plus size={16} aria-hidden="true" />New product</button>}
    </div>
  )
  if (failed) return <>{head}<ErrorState message="Could not load products. Check your connection and try again." onRetry={() => { void products.refetch(); void ref.refetch(); void costs.refetch(); void margin.refetch() }} /></>
  if (!products.data || !ref.data || !costs.data || !margin.data) return <>{head}<LoadingState label="Loading products…" /></>

  const tables = ref.data.tables
  const currency = { code: ref.data.settings.currency_code, digits: ref.data.settings.currency_minor_digits }
  const money = (n: number) => formatMinor(n, currency.code, currency.digits)
  const text = q.trim().toLowerCase()
  const rows = live.filter((p) => (!type || p.variant_id === type) && (!color || p.color_id === color) && (!size || p.size_id === size) && p.name.toLowerCase().includes(text))
  const used = (table: string, key: 'variant_id' | 'color_id' | 'size_id') => sorted(tables[table]).filter((r) => live.some((p) => p[key] === r.id))

  return (
    <>
      {head}
      <div className="stack">
        {editing && <ProductForm key={editing.product?.id ?? editing.copyOf?.id ?? 'new'} product={editing.product} copyOf={editing.copyOf} tables={tables} currency={currency}
          costs={costs.data} global={margin.data} products={products.data} onDone={() => setEditing(null)} />}
        <div className="inline-form">
          <div className="field"><div className="field__label"><label htmlFor="pr-search">Search products</label></div><input id="pr-search" type="search" value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off" /></div>
          <Select label="Type" value={type} onChange={setType}><option value="">All types</option>{used('product_variants', 'variant_id').map((r) => <option key={r.id} value={r.id}>{variantLabel(r, tables)}</option>)}</Select>
          <Select label="Colour" value={color} onChange={setColor}><option value="">All colours</option>{used('colors', 'color_id').map((r) => <option key={r.id} value={r.id}>{String(r.name)}</option>)}</Select>
          <Select label="Size" value={size} onChange={setSize}><option value="">All sizes</option>{used('sizes', 'size_id').map((r) => <option key={r.id} value={r.id}>{String(r.label)}</option>)}</Select>
          <div className="view-toggle" role="group" aria-label="View">
            <button type="button" className="btn btn--small" aria-pressed={view === 'grid'} onClick={() => setView('grid')}><LayoutGrid size={14} aria-hidden="true" />Grid</button>
            <button type="button" className="btn btn--small" aria-pressed={view === 'list'} onClick={() => setView('list')}><List size={14} aria-hidden="true" />List</button>
          </div>
        </div>
        {rows.length === 0
          ? <EmptyState title={live.length ? 'No products match' : 'No products yet'}>{live.length ? 'Try different filters.' : 'Add one here, or tick "Save as product" on an order item.'}</EmptyState>
          : <Paged rows={rows} size={24}>{(page, footer) => (<>
            <div className={`artwork-grid${view === 'list' ? ' artwork-grid--list' : ''}`}>
              {page.map((p) => {
                const url = p.image_path ? urls.data?.[p.image_path] : undefined
                return (
                  <article key={p.id} className="artwork" aria-labelledby={`p-${p.id}`}>
                    <div className="artwork__pic">{url ? <img src={url} alt={p.name} loading="lazy" /> : <div className="artwork__empty"><ImageIcon size={32} aria-hidden="true" /><span>{p.image_path ? 'Loading…' : 'No picture'}</span></div>}</div>
                    <div className="artwork__body">
                      <h2 id={`p-${p.id}`}>{p.name}</h2>
                      <p className="muted">{nameIn(tables, 'colors', p.color_id)} · {nameIn(tables, 'sizes', p.size_id)} · {nameIn(tables, 'gsm_options', p.gsm_id)} GSM · {nameIn(tables, 'fabrics', p.fabric_id)}</p>
                      {p.prints.length > 0 && <p className="muted">{p.prints.map((x) => `${nameIn(tables, 'print_sizes', x.print_size_id)} ${nameIn(tables, 'print_locations', x.print_location_id)}`).join(', ')}</p>}
                      <p><strong>{money(finalPrice(p, margin.data))}</strong> <span className="muted">cost {money(p.price_minor)}</span></p>
                      {isAdmin && <div className="row-actions">
                        <button type="button" className="btn btn--small" onClick={() => setEditing({ product: p, copyOf: null })}>Edit</button>
                        <button type="button" className="btn btn--small" onClick={() => setEditing({ product: null, copyOf: p })}>Copy</button>
                        <button type="button" className="btn btn--small btn--soft-danger" disabled={save.isPending} onClick={() => save.mutate({ id: p.id, values: { archived_at: new Date().toISOString() } })}>Deactivate</button>
                      </div>}
                    </div>
                  </article>
                )
              })}
            </div>
            {footer}</>)}</Paged>}
      </div>
    </>
  )
}
