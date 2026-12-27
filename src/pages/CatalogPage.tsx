import { Image as ImageIcon, LayoutGrid, List, Plus, ShoppingCart, X } from 'lucide-react'
import { useId, useMemo, useState, type FormEvent, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../auth/AuthContext'
import { useCart } from '../cart/cart'
import { CartPopup } from '../cart/CartPopup'
import { ProductPopup } from '../cart/ProductPopup'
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
import { configComplete, marginFromTotal, marginMinor, parseMargin, productPrice, type Costs, type Margin, type MarginType } from '../pricing/pricing'
import type { CatalogProduct } from '../pricing/types'
import { useSignedUrls } from '../products/api'
import { useReference, type Row } from '../reference/api'
import { variantLabel } from '../reference/config'
import { categoryOf, needsSpec, noneId, showSpec, sizeFits, specFor, type Spec } from '../reference/specs'

type Tables = Record<string, Row[]>
interface Currency { code: string; digits: number }

const sorted = (rows: Row[] | undefined, keep = '') => [...(rows ?? [])].filter((r) => !r.archived_at || r.id === keep)
  .sort((a, b) => Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0) || String(a.name ?? a.label).localeCompare(String(b.name ?? b.label)))
const nameIn = (t: Tables, table: string, id: string) => { const r = t[table]?.find((x) => x.id === id); return String(r?.name ?? r?.label ?? '?') }
function Select({ label, value, onChange, children }: { label: string; value: string; onChange: (v: string) => void; children: ReactNode }) {
  const id = useId()
  return (
    <div className="field">
      <div className="field__label"><label htmlFor={id}>{label}</label></div>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)}>{children}</select>
    </div>
  )
}

const AXES = [
  { ids: 'color_ids', one: 'color_id', table: 'colors', title: 'Colours', label: 'Default colour' },
  { ids: 'size_ids', one: 'size_id', table: 'sizes', title: 'Sizes', label: 'Default size' },
  { ids: 'gsm_ids', one: 'gsm_id', table: 'gsm_options', title: 'GSM', label: 'Default GSM' },
  { ids: 'fabric_ids', one: 'fabric_id', table: 'fabrics', title: 'Fabrics', label: 'Default fabric' },
] as const

/** Tick any number of options. */
function Ticks({ label, options, value, onChange }: { label: string; options: Row[]; value: string[]; onChange: (v: string[]) => void }) {
  const all = options.every((r) => value.includes(r.id))
  return (
    <fieldset className="ticks">
      <legend>{label}</legend>
      {options.map((r) => (
        <label key={r.id} className="ticks__item">
          <input type="checkbox" checked={value.includes(r.id)} onChange={(e) => onChange(options.filter((o) => (o.id === r.id ? e.target.checked : value.includes(o.id))).map((o) => o.id))} />
          <span>{String(r.name ?? r.label)}</span>
        </label>
      ))}
      {options.length > 2 && <button type="button" className="btn btn--small" onClick={() => onChange(all ? [] : options.map((r) => r.id))}>{all ? 'Clear' : 'All'}</button>}
    </fieldset>
  )
}

interface DraftRow { size_ids: string[]; gsm_ids: string[]; fabric_ids: string[]; price: string }
interface Draft {
  name: string; product_id: string; variant_id: string; color_id: string; gsm_id: string; fabric_id: string; size_id: string
  color_ids: string[]; gsm_ids: string[]; fabric_ids: string[]; size_ids: string[]
  prints: { print_size_id: string; print_location_id: string; design_id: string }[]
  packing: PackingLine[]
  /** typed cost, used only while the component cost is not known */
  price: string | null
  rows: DraftRow[]
  /** margin for choices without a price row; null = the global margin */
  margin: string | null
  margin_type: MarginType
}

function toDraft(p: CatalogProduct | null, global: Margin, digits: number): Draft {
  return {
    name: p?.name ?? '', product_id: p?.product_id ?? '', variant_id: p?.variant_id ?? '', color_id: p?.color_id ?? '', gsm_id: p?.gsm_id ?? '', fabric_id: p?.fabric_id ?? '', size_id: p?.size_id ?? '',
    color_ids: p?.color_ids ?? [], gsm_ids: p?.gsm_ids ?? [], fabric_ids: p?.fabric_ids ?? [], size_ids: p?.size_ids ?? [],
    prints: p?.prints.map((x) => ({ print_size_id: x.print_size_id, print_location_id: x.print_location_id, design_id: x.design_id ?? '' })) ?? [],
    packing: p?.packing.map((x) => ({ packing_item_id: x.packing_item_id, quantity: String(x.quantity) })) ?? [],
    price: p ? minorToInput(p.price_minor, digits) : null,
    rows: p?.price_rows.map((r) => ({ size_ids: r.size_ids, gsm_ids: r.gsm_ids, fabric_ids: r.fabric_ids, price: minorToInput(r.price_minor, digits) })) ?? [],
    margin: p?.margin_type && p.margin_value !== null ? (p.margin_type === 'amount' ? minorToInput(p.margin_value, digits) : String(p.margin_value)) : null,
    margin_type: p?.margin_type ?? global.type,
  }
}

/** Lowest and highest cost over every combination a price row covers. */
function rowCosts(d: Draft, r: DraftRow, tables: Tables, costs: Costs) {
  const found: number[] = []
  let unknown = false
  for (const color_id of d.color_ids) for (const size_id of r.size_ids) for (const gsm_id of r.gsm_ids) for (const fabric_id of r.fabric_ids) {
    const c = itemCost({ ...d, color_id, size_id, gsm_id, fabric_id } as never, tables, costs)
    if (c.missing.length) unknown = true; else found.push(c.total)
  }
  return { min: found.length ? Math.min(...found) : null, max: found.length ? Math.max(...found) : null, unknown }
}

/** Every size, GSM and fabric with the price an order would get. Colour never changes a row price, but it can change the cost. */
function PricePreview({ d, def, tables, costs, margin, fallback, digits, money }: {
  d: Draft; def: Pick<Draft, 'size_id' | 'gsm_id' | 'fabric_id'>; tables: Tables; costs: Costs; margin: Margin | null; fallback: number | null; digits: number; money: (n: number) => string
}) {
  const ordered = (table: string, ids: string[]) => sorted(tables[table]).filter((r) => ids.includes(r.id))
  const span = (values: number[], text: (n: number) => string) => {
    const lo = Math.min(...values), hi = Math.max(...values)
    return lo === hi ? text(lo) : `${text(lo)} to ${text(hi)}`
  }
  const lines = ordered('sizes', d.size_ids).flatMap((size) => ordered('gsm_options', d.gsm_ids).flatMap((gsm) => ordered('fabrics', d.fabric_ids).map((fabric) => {
    const found = d.color_ids.map((color_id) => itemCost({ ...d, color_id, size_id: size.id, gsm_id: gsm.id, fabric_id: fabric.id } as never, tables, costs))
    const known = found.filter((c) => c.missing.length === 0).map((c) => c.total)
    const at = d.rows.findIndex((r) => r.size_ids.includes(size.id) && r.gsm_ids.includes(gsm.id) && r.fabric_ids.includes(fabric.id))
    // without a row: cost + margin, using the typed cost where no purchase cost is recorded (as an order does)
    const bases = found.map((c) => (c.missing.length === 0 ? c.total : fallback)).filter((x): x is number => x !== null)
    const rowPrice = at < 0 ? null : parseMoney(d.rows[at]!.price, digits)
    const prices = at >= 0 ? (rowPrice === null ? [] : [rowPrice]) : margin ? bases.map((b) => b + marginMinor(b, margin)) : []
    const below = at >= 0 && rowPrice !== null && known.some((c) => rowPrice < c)
    return { size, gsm, fabric, at, known, prices, below, isDefault: size.id === def.size_id && gsm.id === def.gsm_id && fabric.id === def.fabric_id, unknown: known.length < found.length }
  })))
  if (lines.length === 0) return null
  const percent = margin?.type !== 'amount'
  const withGsm = lines.some((l) => l.gsm.is_none !== true), withFabric = lines.some((l) => l.fabric.is_none !== true)
  return (
    // focusable so the scrolling table can be moved with the keyboard
    // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
    <div className="price-preview" role="region" aria-label="Price preview" tabIndex={0}>
      <table>
        <caption>Price preview ({lines.length} {lines.length === 1 ? 'choice' : 'choices'}, any colour)</caption>
        <thead><tr><th scope="col">Size</th>{withGsm && <th scope="col">GSM</th>}{withFabric && <th scope="col">Fabric</th>}<th scope="col">Price</th><th scope="col">Cost</th><th scope="col">Margin</th><th scope="col">From</th></tr></thead>
        <tbody>
          {lines.map((l) => {
            const margins = l.prices.length && l.known.length
              ? l.known.flatMap((c) => (l.at >= 0 ? l.prices : [c + marginMinor(c, margin!)]).map((price) => (percent ? (c > 0 ? Math.round(((price - c) * 10000) / c) / 100 : null) : price - c))).filter((x): x is number => x !== null)
              : []
            return (
              <tr key={`${l.size.id}${l.gsm.id}${l.fabric.id}`} className={l.below ? 'price-preview__bad' : l.at < 0 ? 'price-preview__open' : undefined}>
                <td>{String(l.size.label)}{l.isDefault && <span className="badge">Default</span>}</td>{withGsm && <td>{String(l.gsm.label)}</td>}{withFabric && <td>{String(l.fabric.name)}</td>}
                <td><strong>{l.prices.length ? span(l.prices, money) : '—'}</strong></td>
                <td>{l.known.length ? span(l.known, money) : 'Not recorded'}{l.known.length > 0 && l.unknown ? ' (some colours not recorded)' : ''}</td>
                <td>{margins.length ? span(margins, percent ? (n) => `${n}%` : money) : '—'}</td>
                <td>{l.below ? `Row ${l.at + 1}, below cost` : l.at >= 0 ? `Row ${l.at + 1}` : 'Cost + margin'}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

/** The main picture; a product with only colour pictures shows the default colour's. */
const cardPicture = (p: CatalogProduct) => p.image_path ?? p.color_images[p.color_id] ?? Object.values(p.color_images)[0] ?? null

function ProductForm({ product, copyOf, tables, currency, costs, global, products, onDone }: {
  product: CatalogProduct | null; copyOf: CatalogProduct | null; tables: Tables; currency: Currency; costs: Costs; global: Margin; products: CatalogProduct[]; onDone: () => void
}) {
  const save = useSaveProduct()
  const saved = useSignedUrls(product ? [product.image_path, ...Object.values(product.color_images)].filter((x): x is string => !!x) : [])
  const urlOf = (path?: string | null) => (path ? saved.data?.[path] : undefined)
  const [d, setD] = useState<Draft>(() => ({ ...toDraft(product ?? copyOf, global, currency.digits), ...(copyOf ? { name: '' } : {}) }))
  const [image, setImage] = useState<File | null>(null)
  const [colorImages, setColorImages] = useState<Record<string, File>>({})
  const [removed, setRemoved] = useState<string[]>([])          // saved pictures to delete on save: 'main' or a colour id
  const [busy, setBusy] = useState(0)
  const [progress, setProgress] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const set = (patch: Partial<Draft>) => setD((x) => ({ ...x, ...patch }))
  const onBusy = (b: boolean) => setBusy((n) => n + (b ? 1 : -1))
  const money = (n: number) => formatMinor(n, currency.code, currency.digits)
  const read = (s: string) => parseMoney(s, currency.digits)

  // the choice shown first: what was picked, as long as it is still ticked
  const def = Object.fromEntries(AXES.map((a) => [a.one, d[a.ids].includes(d[a.one]) ? d[a.one] : d[a.ids][0] ?? ''])) as Pick<Draft, 'color_id' | 'size_id' | 'gsm_id' | 'fabric_id'>
  const first = { ...d, ...def }
  const complete = configComplete(first)
  const cost = complete ? itemCost(first as never, tables, costs) : null
  const computed = cost && cost.missing.length === 0 ? cost.total : null
  const costText = computed !== null ? minorToInput(computed, currency.digits) : (d.price ?? '')
  const marginType = d.margin === null ? global.type : d.margin_type
  const margin = d.margin === null ? global : parseMargin(marginType, d.margin, read)
  const marginText = d.margin ?? (global.type === 'amount' ? minorToInput(global.value, currency.digits) : String(global.value))
  const uncovered = d.size_ids.flatMap((size_id) => d.gsm_ids.flatMap((gsm_id) => d.fabric_ids.map((fabric_id) => ({ size_id, gsm_id, fabric_id }))))
    .filter((c) => !d.rows.some((r) => r.size_ids.includes(c.size_id) && r.gsm_ids.includes(c.gsm_id) && r.fabric_ids.includes(c.fabric_id)))

  // what the chosen type's category uses
  const category = categoryOf(tables, d.variant_id)
  const fits = (table: string, r: Row, keep: string[]) => keep.includes(r.id) || (r.is_none !== true && (table !== 'sizes' || sizeFits(tables, category, r.id)))
  const options = (table: string, keep: string[]) => sorted(tables[table]).concat((tables[table] ?? []).filter((r) => r.archived_at && keep.includes(r.id))).filter((r) => fits(table, r, keep))
  const axes = AXES.filter((a) => (a.table !== 'gsm_options' && a.table !== 'fabrics') || showSpec(tables, a.table, category, d[a.ids].find((x) => x !== noneId(tables, a.table)) ?? ''))
  /** Changing the type drops sizes its category does not use, and sets or clears "no GSM / fabric". */
  const chooseType = (variant: string) => {
    const to = categoryOf(tables, variant)
    const specs = (table: Spec, mine: string[]) => {
      const none = noneId(tables, table)
      return needsSpec(tables, table, to) ? mine.filter((x) => x !== none) : none ? [none] : []
    }
    const size_ids = d.size_ids.filter((x) => sizeFits(tables, to, x)), gsm_ids = specs('gsm_options', d.gsm_ids), fabric_ids = specs('fabrics', d.fabric_ids)
    const rows = d.rows.map((r) => ({ ...r, size_ids: r.size_ids.filter((x) => size_ids.includes(x)), gsm_ids: specs('gsm_options', r.gsm_ids).filter((x) => gsm_ids.includes(x)), fabric_ids: specs('fabrics', r.fabric_ids).filter((x) => fabric_ids.includes(x)) }))
    // a category without a GSM or fabric has just the one "N/A" choice in every price row
    for (const r of rows) {
      if (!needsSpec(tables, 'gsm_options', to)) r.gsm_ids = gsm_ids
      if (!needsSpec(tables, 'fabrics', to)) r.fabric_ids = fabric_ids
    }
    set({ variant_id: variant, product_id: to, size_ids, gsm_ids, fabric_ids, rows, gsm_id: specFor(tables, 'gsm_options', to, d.gsm_id), fabric_id: specFor(tables, 'fabrics', to, d.fabric_id) })
  }
  const designName = (id: string) => (id ? nameIn(tables, 'designs', id) : '')
  const variant = tables.product_variants?.find((x) => x.id === d.variant_id)
  const ideas = complete ? suggestNames({
    category: nameIn(tables, 'products', String(variant?.product_id ?? '')), type: String(variant?.name ?? ''),
    colour: d.color_ids.length === 1 ? nameIn(tables, 'colors', def.color_id) : '', size: d.size_ids.length === 1 ? nameIn(tables, 'sizes', def.size_id) : '',
    gsm: def.gsm_id === noneId(tables, 'gsm_options') ? '' : nameIn(tables, 'gsm_options', def.gsm_id), fabric: def.fabric_id === noneId(tables, 'fabrics') ? '' : nameIn(tables, 'fabrics', def.fabric_id), places: d.prints.map((x) => nameIn(tables, 'print_locations', x.print_location_id)),
    artwork: designName(d.prints.find((x) => x.design_id)?.design_id ?? ''),
  }, products.filter((p) => !p.archived_at && p.id !== product?.id).map((p) => p.name)) : []
  const autoName = ideas[0] ?? ''

  const setRow = (i: number, patch: Partial<DraftRow>) => set({ rows: d.rows.map((r, j) => (j === i ? { ...r, ...patch } : r)) })
  const addRow = () => {
    const left = [...new Set(uncovered.map((c) => c.size_id))]        // start with the sizes that have no price yet
    set({ rows: [...d.rows, { size_ids: left.length ? left : d.size_ids, gsm_ids: d.gsm_ids, fabric_ids: d.fabric_ids, price: '' }] })
  }
  const copyPrices = (id: string) => {
    const from = products.find((p) => p.id === id)
    if (!from) return
    const merged = (mine: string[], key: 'size_ids' | 'gsm_ids' | 'fabric_ids') => [...new Set([...mine, ...from.price_rows.flatMap((r) => r[key])])]
    set({ rows: toDraft(from, global, currency.digits).rows, size_ids: merged(d.size_ids, 'size_ids'), gsm_ids: merged(d.gsm_ids, 'gsm_ids'), fabric_ids: merged(d.fabric_ids, 'fabric_ids') })
  }
  const priced = products.filter((p) => !p.archived_at && p.id !== product?.id && p.price_rows.length > 0 && (!category || p.product_id === category))

  const submit = async (e: FormEvent) => {
    e.preventDefault(); setError(null)
    if (!complete) return setError('Choose the type, tick at least one of each variation, and give every print a size and place.')
    const rows = d.rows.map((r) => ({
      size_ids: r.size_ids.filter((x) => d.size_ids.includes(x)), gsm_ids: r.gsm_ids.filter((x) => d.gsm_ids.includes(x)), fabric_ids: r.fabric_ids.filter((x) => d.fabric_ids.includes(x)),
      price_minor: read(r.price),
    }))
    if (rows.some((r) => !r.size_ids.length || !r.gsm_ids.length || !r.fabric_ids.length || r.price_minor === null)) return setError('Every price row needs at least one of each variation and a price of 0 or more.')
    if (margin === null) return setError('Enter the margin as a percentage from 0 to 1000, or an amount of 0 or more.')
    const fallback = read(costText)
    if (fallback === null && (uncovered.length > 0 || costText.trim() !== '')) return setError('Enter the total cost (0 or more), or add price rows for every choice.')
    const values = {
      name: (d.name.trim() || autoName || `Product ${products.length + 1}`).slice(0, 160), product_id: d.product_id, variant_id: d.variant_id, ...def,
      color_ids: d.color_ids, size_ids: d.size_ids, gsm_ids: d.gsm_ids, fabric_ids: d.fabric_ids,
      prints: d.prints.map((x) => ({ print_size_id: x.print_size_id, print_location_id: x.print_location_id, design_id: x.design_id || null })),
      packing: d.packing.filter((l) => l.packing_item_id).map((l) => ({ packing_item_id: l.packing_item_id, quantity: Number(l.quantity) || 1 })),
      price_minor: fallback ?? 0, price_rows: rows,
      margin_type: d.margin === null ? null : margin.type, margin_value: d.margin === null ? null : margin.value,
    }
    const pictures = Object.fromEntries(Object.entries(colorImages).filter(([color]) => d.color_ids.includes(color)))
    try { await save.mutateAsync({ id: product?.id, values, image, colorImages: pictures, removeImages: removed, onProgress: setProgress }); onDone() } catch (x) { setError((x as Error).message); setProgress(null) }
  }

  return (
    <form className="card stack product-form" onSubmit={(e) => void submit(e)} noValidate aria-label={product ? 'Edit product' : 'New product'}>
      <h2>{product ? `Edit ${product.name}` : 'New product'}</h2>
      {error && <p role="alert" className="form-error">{error}</p>}
      <div className="form-grid form-grid--3">
        <Select label="Type" value={d.variant_id} onChange={chooseType}>
          <option value="">Choose…</option>{sorted(tables.product_variants, d.variant_id).map((r) => <option key={r.id} value={r.id}>{variantLabel(r, tables)}</option>)}
        </Select>
      </div>

      <div role="group" aria-label="Variations" className="product-form__section">
        <h3 className="item-card__sub">Variations <InfoTip label="About variations">Tick everything this design is sold in. One product covers all the combinations.</InfoTip></h3>
        {axes.map((a) => <Ticks key={a.ids} label={a.title} options={options(a.table, d[a.ids])} value={d[a.ids]} onChange={(v) => set({ [a.ids]: v })} />)}
        <div className="form-grid price-row">
          {axes.map((a) => (
            <Select key={a.one} label={a.label} value={def[a.one]} onChange={(v) => set({ [a.one]: v })}>
              {d[a.ids].length === 0 && <option value="">Tick some first</option>}
              {options(a.table, d[a.ids]).filter((r) => d[a.ids].includes(r.id)).map((r) => <option key={r.id} value={r.id}>{String(r.name ?? r.label)}</option>)}
            </Select>
          ))}
        </div>
      </div>

      <div role="group" aria-label="Prints" className="product-form__section">
        <h3 className="item-card__sub">Prints <InfoTip label="About product prints">Each print has a size and a place. Choosing the artwork fills it in on orders; it does not change the price.</InfoTip></h3>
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
              <Select label={`Print ${i + 1} artwork (optional)`} value={p.design_id} onChange={(v) => change({ design_id: v })}>
                <option value="">Choose on the order</option>{sorted(tables.designs, p.design_id).map((r) => <option key={r.id} value={r.id}>{String(r.name)}</option>)}
              </Select>
              <div className="line-row__end"><button type="button" className="btn btn--icon btn--soft-danger" aria-label={`Remove print ${i + 1}`} onClick={() => set({ prints: d.prints.filter((_, j) => j !== i) })}><X size={16} aria-hidden="true" /></button></div>
            </div>
          )
        })}
        <button type="button" className="btn btn--add btn--small" onClick={() => set({ prints: [...d.prints, { print_size_id: '', print_location_id: '', design_id: '' }] })}><Plus size={14} aria-hidden="true" />Add a print</button>
      </div>

      <div role="group" aria-label="Tags and packaging" className="product-form__section">
        <h3 className="item-card__sub">Tags and packaging</h3>
        <PackingPicker rows={tables.packing_items ?? []} perOrder={false} lines={d.packing} label="Product packaging" onChange={(packing) => set({ packing })} />
      </div>

      <div role="group" aria-label="Prices" className="product-form__section">
        <h3 className="item-card__sub">Prices <InfoTip label="About prices">Each row is one selling price for the choices ticked in it, in any colour. A choice with no row is priced as cost plus margin.</InfoTip></h3>
        {priced.length > 0 && (
          <div className="form-grid form-grid--3">
            <Select label="Copy prices from" value="" onChange={copyPrices}><option value="">Choose a product…</option>{priced.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select>
          </div>
        )}
        {d.rows.map((r, i) => {
          const c = rowCosts(d, r, tables, costs)
          const price = read(r.price)
          const pct = (of: number) => marginFromTotal(of, price!, global.type, currency.digits)
          const span = (a: string, b: string) => (a === b ? a : `${a} to ${b}`)
          return (
            <fieldset key={i} className="price-block">
              <legend>Price row {i + 1}</legend>
              {axes.slice(1).map((a) => {
                const key = a.ids as 'size_ids' | 'gsm_ids' | 'fabric_ids'
                return <Ticks key={key} label={a.title} options={options(a.table, d[key]).filter((o) => d[key].includes(o.id))} value={r[key]} onChange={(v) => setRow(i, { [key]: v })} />
              })}
              <div className="price-block__foot">
                <Field label={`Row ${i + 1} price (${currency.code})`} inputMode="decimal" autoComplete="off" placeholder="0.00" value={r.price} onChange={(e) => setRow(i, { price: e.target.value })} />
                <div className="price-block__info">
                  {c.min !== null && <span className="muted">Cost {span(money(c.min), money(c.max!))}</span>}
                  {c.min !== null && price !== null && <span className="muted">Margin {global.type === 'percent' ? `${span(pct(c.max!), pct(c.min))}%` : span(money(price - c.max!), money(price - c.min))}</span>}
                  {c.unknown && <span className="muted">Some purchase costs are not recorded</span>}
                  {c.max !== null && price !== null && price < c.max && <span className="field__error">Below the cost of some choices</span>}
                </div>
                {c.max !== null && margin && <button type="button" className="btn btn--small" onClick={() => setRow(i, { price: minorToInput(c.max! + marginMinor(c.max!, margin), currency.digits) })}>Make default</button>}
                <button type="button" className="btn btn--icon btn--soft-danger" aria-label={`Remove price row ${i + 1}`} onClick={() => set({ rows: d.rows.filter((_, j) => j !== i) })}><X size={16} aria-hidden="true" /></button>
              </div>
            </fieldset>
          )
        })}
        <button type="button" className="btn btn--add btn--small" onClick={addRow}><Plus size={14} aria-hidden="true" />Add a price row</button>
        {d.rows.length > 0 && uncovered.length > 0 && (
          <WarningNotice title={`${uncovered.length} ${uncovered.length === 1 ? 'choice has' : 'choices have'} no price row`}>
            They are priced as cost plus margin.
          </WarningNotice>
        )}
        {cost && cost.missing.length > 0 && (d.rows.length === 0 || uncovered.length > 0) && (
          <WarningNotice title="Cost is not complete">No purchase cost is recorded for {cost.missing.join(', ')}. Type the total cost, or record it under Inventory (Receive stock).</WarningNotice>
        )}
        {(d.rows.length === 0 || uncovered.length > 0) && (
          <div role="group" aria-label="Choices without a price row">
            <h4 className="item-card__sub">Choices without a price row</h4>
            <div className="form-grid price-row">
              <Field label={`Total cost, default choice (${currency.code})`} inputMode="decimal" autoComplete="off" placeholder="0.00" value={costText} disabled={computed !== null} onChange={(e) => set({ price: e.target.value })} />
              <Select label="Margin type" value={marginType} onChange={(v) => set({ margin: v === global.type ? null : '', margin_type: v as MarginType })}>
                <option value="percent">Percentage (%)</option><option value="amount">Fixed amount ({currency.code})</option>
              </Select>
              <Field label={marginType === 'amount' ? `Margin without a row (${currency.code})` : 'Margin without a row (%)'} inputMode="decimal" autoComplete="off" value={marginText} onChange={(e) => set({ margin: e.target.value, margin_type: marginType })} />
            </div>
            {d.margin !== null && <p><button type="button" className="btn btn--small" onClick={() => set({ margin: null, margin_type: global.type })}>Use the default margin</button></p>}
          </div>
        )}
        <PricePreview d={d} def={def} tables={tables} costs={costs} margin={margin} fallback={read(costText)} digits={currency.digits} money={money} />
      </div>

      <div className="product-form__section">
        <Field label="Product name" value={d.name} maxLength={160} autoComplete="off" placeholder={autoName || 'Choose the variations to see suggestions'} onChange={(e) => set({ name: e.target.value })} />
        {ideas.length > 0 && (
          <div className="name-ideas" role="group" aria-label="Suggested names">
            <span className="muted">Suggestions</span>
            {ideas.map((n) => <button key={n} type="button" className="name-ideas__chip" aria-pressed={d.name === n} onClick={() => set({ name: n })}>{n}</button>)}
          </div>
        )}
        {ideas.length > 0 && d.name.trim() === '' && <p className="muted name-ideas__note">Left blank, the first suggestion is used.</p>}
      </div>
      <ImageDrop label="Main picture (optional)" file={image} current={removed.includes('main') ? undefined : urlOf(product?.image_path)} onChange={setImage} onBusy={onBusy}
        onRemoveCurrent={() => setRemoved((r) => [...r, 'main'])} />
      {d.color_ids.length > 0 && (
        <div role="group" aria-label="Colour pictures" className="product-form__section">
          <h3 className="item-card__sub">Colour pictures <InfoTip label="About colour pictures">Shown when that colour is picked. A colour without one shows the main picture.</InfoTip></h3>
          <div className="color-pics">
            {d.color_ids.map((id) => (
              <ImageDrop key={id} label={`${nameIn(tables, 'colors', id)} picture`} file={colorImages[id] ?? null} current={removed.includes(id) ? undefined : urlOf(product?.color_images[id])} onBusy={onBusy} onRemoveCurrent={() => setRemoved((r) => [...r, id])}
                onChange={(f) => setColorImages((all) => { const next = { ...all }; if (f) next[id] = f; else delete next[id]; return next })} />
            ))}
          </div>
        </div>
      )}
      {removed.length > 0 && <p className="muted" role="status">Removed pictures are deleted when you save. Cancel keeps them.</p>}
      {progress !== null && <progress max={1} value={progress} aria-label="Uploading pictures">{Math.round(progress * 100)}%</progress>}
      <div className="row-actions">
        <button type="submit" className="btn btn--primary" disabled={save.isPending || busy > 0}>{save.isPending ? 'Saving…' : busy > 0 ? 'Optimising picture…' : 'Save product'}</button>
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
  const nav = useNavigate()
  const inCart = useCart().reduce((n, l) => n + l.quantity, 0)
  const [viewing, setViewing] = useState<CatalogProduct | null>(null)
  const [cartOpen, setCartOpen] = useState(false)
  const [editing, setEditing] = useState<{ product: CatalogProduct | null; copyOf: CatalogProduct | null } | null>(null)
  const [category, setCategory] = useState('')
  const [q, setQ] = useState(''), [type, setType] = useState(''), [color, setColor] = useState(''), [size, setSize] = useState('')
  const [view, setViewState] = useState<'grid' | 'list'>(() => { try { return localStorage.getItem('products-view') === 'list' ? 'list' : 'grid' } catch { return 'grid' } })
  const setView = (v: 'grid' | 'list') => { setViewState(v); try { localStorage.setItem('products-view', v) } catch { /* private mode */ } }
  const live = useMemo(() => (products.data ?? []).filter((p) => !p.archived_at), [products.data])
  const paths = useMemo(() => live.map(cardPicture).filter((x): x is string => !!x), [live])
  const urls = useSignedUrls(paths)

  const failed = products.isError || ref.isError || costs.isError || margin.isError
  const ready = products.data && ref.data && costs.data && margin.data
  const head = (
    <div className="page-head">
      <h1>Products <InfoTip label="About products">Finished items you sell: garment, prints and packaging with a price and margin. Orders offer a matching product to load, and can save new ones here.</InfoTip></h1>
      {ready && <div className="row-actions">
        <button type="button" className="btn" onClick={() => setCartOpen(true)}><ShoppingCart size={16} aria-hidden="true" />Cart ({inCart})</button>
        {isAdmin && <button type="button" className="btn btn--primary" onClick={() => setEditing({ product: null, copyOf: null })}><Plus size={16} aria-hidden="true" />New product</button>}
      </div>}
    </div>
  )
  if (failed) return <>{head}<ErrorState message="Could not load products. Check your connection and try again." onRetry={() => { void products.refetch(); void ref.refetch(); void costs.refetch(); void margin.refetch() }} /></>
  if (!products.data || !ref.data || !costs.data || !margin.data) return <>{head}<LoadingState label="Loading products…" /></>

  const tables = ref.data.tables
  const currency = { code: ref.data.settings.currency_code, digits: ref.data.settings.currency_minor_digits }
  const money = (n: number) => formatMinor(n, currency.code, currency.digits)
  const text = q.trim().toLowerCase()
  const rows = live.filter((p) => (!category || p.product_id === category) && (!type || p.variant_id === type) && (!color || p.color_ids.includes(color)) && (!size || p.size_ids.includes(size)) && p.name.toLowerCase().includes(text))
  const used = (table: string, key: 'variant_id' | 'color_ids' | 'size_ids') => sorted(tables[table]).filter((r) => live.some((p) => p[key].includes(r.id)))
  const list = (table: string, ids: string[]) => sorted(tables[table]).filter((r) => ids.includes(r.id) && r.is_none !== true).map((r) => String(r.name ?? r.label)).join(', ')
  const specList = (p: CatalogProduct) => [list('gsm_options', p.gsm_ids) && `${list('gsm_options', p.gsm_ids)} GSM`, list('fabrics', p.fabric_ids)].filter(Boolean).join(' · ')

  return (
    <>
      {head}
      <div className="stack">
        {editing && <ProductForm key={editing.product?.id ?? editing.copyOf?.id ?? 'new'} product={editing.product} copyOf={editing.copyOf} tables={tables} currency={currency}
          costs={costs.data} global={margin.data} products={products.data} onDone={() => setEditing(null)} />}
        {viewing && <ProductPopup product={viewing} tables={tables} costs={costs.data} margin={margin.data} currency={currency} onClose={() => setViewing(null)} onAdded={() => { setViewing(null); setCartOpen(true) }} />}
        {cartOpen && <CartPopup products={products.data} tables={tables} costs={costs.data} margin={margin.data} currency={currency} onClose={() => setCartOpen(false)} onProceed={() => nav('/orders/new?cart=1')} />}
        <div className="inline-form">
          <div className="field"><div className="field__label"><label htmlFor="pr-search">Search products</label></div><input id="pr-search" type="search" value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off" /></div>
          <Select label="Category" value={category} onChange={(v) => { setCategory(v); setType(''); setSize('') }}><option value="">All categories</option>{sorted(tables.products).filter((r) => live.some((p) => p.product_id === r.id)).map((r) => <option key={r.id} value={r.id}>{String(r.name)}</option>)}</Select>
          <Select label="Type" value={type} onChange={setType}><option value="">All types</option>{used('product_variants', 'variant_id').filter((r) => !category || r.product_id === category).map((r) => <option key={r.id} value={r.id}>{variantLabel(r, tables)}</option>)}</Select>
          <Select label="Colour" value={color} onChange={setColor}><option value="">All colours</option>{used('colors', 'color_ids').map((r) => <option key={r.id} value={r.id}>{String(r.name)}</option>)}</Select>
          <Select label="Size" value={size} onChange={setSize}><option value="">All sizes</option>{used('sizes', 'size_ids').filter((r) => !category || sizeFits(tables, category, r.id)).map((r) => <option key={r.id} value={r.id}>{String(r.label)}</option>)}</Select>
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
                const path = cardPicture(p)
                const url = path ? urls.data?.[path] : undefined
                const price = productPrice(p, margin.data)
                const low = Math.min(price, ...p.price_rows.map((r) => r.price_minor))
                const varies = p.price_rows.some((r) => r.price_minor !== price)
                return (
                  <article key={p.id} className="artwork" aria-labelledby={`p-${p.id}`}>
                    <button type="button" className="artwork__pic artwork__open" aria-label={`View ${p.name}`} onClick={() => setViewing(p)}>{url ? <img src={url} alt={p.name} loading="lazy" /> : <span className="artwork__empty"><ImageIcon size={32} aria-hidden="true" /><span>{path ? 'Loading…' : 'No picture'}</span></span>}</button>
                    <div className="artwork__body">
                      <h2 id={`p-${p.id}`}><button type="button" className="artwork__title" onClick={() => setViewing(p)}>{p.name}</button></h2>
                      <p className="muted">{list('colors', p.color_ids)}</p>
                      <p className="muted">{list('sizes', p.size_ids)}</p>
                      <p className="muted">{specList(p)}</p>
                      {p.prints.length > 0 && <p className="muted">{p.prints.map((x) => `${nameIn(tables, 'print_sizes', x.print_size_id)} ${nameIn(tables, 'print_locations', x.print_location_id)}`).join(', ')}</p>}
                      <p><strong>{varies ? `From ${money(low)}` : money(price)}</strong></p>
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
