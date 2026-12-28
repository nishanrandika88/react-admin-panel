import { zodResolver } from '@hookform/resolvers/zod'
import { Check, ChevronDown, Plus, Trash2, X } from 'lucide-react'
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { useFieldArray, useForm, useWatch, type Control, type FieldErrors, type Resolver, type UseFormRegister, type UseFormSetValue } from 'react-hook-form'
import { useCustomerByPhone, useCustomerNumbers } from '../customers/api'
import { phoneKey } from '../customers/phone'
import { PackingPicker } from './PackingPicker'
import { orderNeeds, readyMadeKey, shortages } from './needs'
import { InfoTip } from '../components/InfoTip'
import { WarningNotice } from '../components/Notice'
import { Panel } from '../components/Panel'
import { Field } from '../components/Field'
import { formatMinor } from '../lib/money'
import { configComplete, configKey, covers, productPrice, marginFromTotal } from '../pricing/pricing'
import type { CatalogProduct } from '../pricing/types'
import type { Row } from '../reference/api'
import { showSpec, sizeFits, specFor } from '../reference/specs'
import { defaultMargin, defaultPrice, itemCost, linkedProduct, matchProduct, pinnedTotal, NO_PRICING, quoteCourier, extraKey, quoteExtras, quoteItem, quoteOrder, type PricingContext, type Tables } from './quote'
import { minorToInput, parseMoney } from './totals'
import { ARTWORK_SOURCE_LABEL, type ArtworkSource } from '../products/api'
import { NewArtworkInline } from '../products/NewArtworkInline'
import { PAYMENT_LABEL, TRACKING_LABEL } from './types'
import { makeOrderSchema, MAX_EXTRA_CONTACTS, type ItemFormValues, type OrderFormValues } from './validation'

/** Packing that is added automatically: per-item defaults on a new item, per-order defaults on a new order. */
const defaultLines = (tables: Tables | undefined, perOrder: boolean) => {
  const seen = new Set<string>()      // sizes of one item are a choice: only the first ticked size is added
  return (tables?.packing_items ?? []).filter((r) => !r.archived_at && r.add_by_default === true && (r.per_order === true) === perOrder)
    .sort((a, b) => Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0))
    .filter((r) => { const k = String(r.group_name ?? r.name ?? r.id); if (seen.has(k)) return false; seen.add(k); return true })
    .map((r) => ({ packing_item_id: r.id, quantity: '1' }))
}

export const blankItem = (tables?: Tables): ItemFormValues => ({
  category_id: '', product_id: '', variant_id: '', color_id: '', gsm_id: '', fabric_id: '', importer_id: '', size_id: '',
  prints: [], packing: defaultLines(tables, false), price: '', final: null, price_touched: false, margin: null, margin_type: '', catalog_product_id: '', save_as_product: true,
  design_source: 'in_store', design_option: '', design_id: '',
})
export const blankOrder = (today: string, tables?: Tables): OrderFormValues => ({
  ordered_date: today, customer_name: '', contact_number: '', extra_contacts: [], address: '', payment_type: 'paid', tracking_number: '', note: '',
  courier_partner_id: '', courier_lane_id: '', courier_category_id: '', weight_kg: '', courier_override: '', courier_reason: '',
  extra_packing: defaultLines(tables, true), extra_packing_manual: null, discount_type: 'percent', discount: '', items: [blankItem(tables)],
})

interface Props {
  mode: 'create' | 'edit'
  defaults: OrderFormValues
  tables: Tables
  currency: { code: string; digits: number }
  /** purchase costs, saved products and the margin from Settings */
  pricing?: PricingContext
  /** > 0 only for an order saved with a margin on the order: its items have none of their own */
  orderMarginPercent?: number
  today: string
  onSubmit: (v: OrderFormValues) => Promise<void>
  onCancel: () => void
  /** Ready / Dispatched orders: order details can change, items cannot. */
  itemsLocked?: boolean
  /** created before pricing existed: only the order's details can be edited */
  legacy?: boolean
  courierSaved?: { key: string; charge: number }
  extrasSaved?: { key: string; total: number }
  /** stock_key -> available now (on hand minus reserved), to warn while choosing (a hint only; orders are never blocked) */
  stock?: Map<string, number>
  /** offer the saved name and address when the typed number belongs to a returning customer (needs the query client) */
  recognizeCustomers?: boolean
}

type Err = { message?: string } | undefined
const name = (r: Row) => String(r.name ?? r.label ?? '')

function Select({ label, error, hint, children, ...rest }: { label: string; error?: string; hint?: ReactNode; children: ReactNode } & React.SelectHTMLAttributes<HTMLSelectElement>) {
  const id = useId()
  return (
    <div className="field">
      <div className="field__label">
        <label htmlFor={id}>{label}</label>
        {hint && <InfoTip label="More information">{hint}</InfoTip>}
      </div>
      <select id={id} aria-invalid={error ? true : undefined} aria-describedby={error ? `${id}-err` : undefined} {...rest}>{children}</select>
      {error && <div id={`${id}-err`} className="field__error">{error}</div>}
    </div>
  )
}

const sortRows = (rows: Row[]) => [...rows].sort((a, b) => Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0) || name(a).localeCompare(name(b)))
/** Active rows, plus the one currently chosen (so an order keeps showing a value that has since been deactivated). */
const pick = (t: Tables, table: string, selected: string, where: (r: Row) => boolean = () => true) =>
  sortRows((t[table] ?? []).filter((r) => where(r) && (!r.archived_at || r.id === selected)))

function ShortageNotice({ needs, stock }: { needs: ReturnType<typeof orderNeeds>; stock: Map<string, number> }) {
  const short = shortages(needs, stock)
  if (short.length === 0) return null
  return (
    <WarningNotice title={`Not enough in stock for ${short.length} ${short.length === 1 ? 'thing' : 'things'}`}>
      <ul className="callout__list">
        {short.map((x) => (
          <li key={x.label}><span>{x.label}</span><span className="callout__qty">need {x.needed} · {x.available} available</span></li>
        ))}
      </ul>
      <span className="muted">You can still save the order and receive the stock later.</span>
    </WarningNotice>
  )
}

/** Offers the saved name and address when the typed number belongs to a returning customer. */
function ReturningCustomer({ phone, name, address, onUse, onUseNumber }: { phone: string; name: string; address: string; onUse: (c: { name: string; address: string }) => void; onUseNumber: (phone: string) => void }) {
  const q = useCustomerByPhone(phone)
  const c = q.data
  const nums = useCustomerNumbers(c?.id ?? null)
  if (!c) return null
  const key = phoneKey(phone)
  const choices = [{ phone: c.phone ?? '', label: 'main' as string | null }, ...(nums.data ?? []).map((n) => ({ phone: n.phone, label: n.label }))].filter((n) => n.phone && phoneKey(n.phone) !== key)
  const same = c.name.trim() === name.trim() && c.address.trim() === address.trim()
  return (
    <div className="span-all card--note" role="status">
      <strong>Returning customer {c.display_id}:</strong> {c.name}{c.address ? `, ${c.address}` : ''}.{' '}
      {same ? 'These details are already filled in.' : <button type="button" className="btn btn--small" onClick={() => onUse({ name: c.name, address: c.address })}>Use these details</button>}
      {choices.length > 0 && (nums.data?.length ?? 0) > 0 && (
        <div className="returning__numbers">Other numbers: {choices.map((n) => (
          <button key={n.phone} type="button" className="btn btn--small" onClick={() => onUseNumber(n.phone)}>{n.phone}{n.label ? ` (${n.label})` : ''}</button>))}
        </div>)}
    </div>
  )
}

const NEW_ARTWORK = '__new'
const plural1 = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`

function ArtworkChoices({ source, rows }: { source: ArtworkSource; rows: Row[] }) {
  return (
    <>
      <option value="">Choose an artwork…</option>
      {rows.map((r) => <option key={r.id} value={r.id}>{name(r)}</option>)}
      <option value={NEW_ARTWORK}>＋ Add a new {ARTWORK_SOURCE_LABEL[source].toLowerCase()} artwork…</option>
    </>
  )
}
/** Custom artworks are limited to the customer on this order (or to ones not tied to anyone yet). Only this path looks the customer up. */
function CustomArtworkOptions({ all, phone, selected }: { all: Row[]; phone: string; selected: string }) {
  const c = useCustomerByPhone(phone).data
  return <ArtworkChoices source="custom" rows={all.filter((r) => r.id === selected || (c ? r.customer_id === c.id : !r.customer_id))} />
}
function ArtworkOptions({ source, tables, phone, selected }: { source: ArtworkSource; tables: Tables; phone: string; selected: string }) {
  const all = pick(tables, 'designs', selected, (r) => (r.source ?? 'in_house') === source)
  return source === 'custom' ? <CustomArtworkOptions all={all} phone={phone} selected={selected} /> : <ArtworkChoices source="in_house" rows={all} />
}

/** The add-an-artwork box of a custom print line: it knows the customer, so the artwork is saved against them. */
function NewCustomArtwork({ phone, customerName, tables, onCreated, onCancel }: { phone: string; customerName: string; tables: Tables; onCreated: (id: string, t: string) => void; onCancel: () => void }) {
  const c = useCustomerByPhone(phone).data
  return <NewArtworkInline source="custom" customerId={c?.id ?? null} customerName={c?.name ?? (customerName.trim() || undefined)} printTypes={tables.print_types ?? []} onCreated={onCreated} onCancel={onCancel} />
}

function ItemCard({ index, canRemoveNow, tables, control, register, setValue, errors, onRemove, currency, stock, phone, customerName, pricing, orderMarginPercent }: {
  stock?: Map<string, number>; phone: string; customerName: string; pricing: PricingContext; orderMarginPercent: number
  index: number; canRemoveNow: boolean; tables: Tables; control: Control<OrderFormValues>; register: UseFormRegister<OrderFormValues>
  setValue: UseFormSetValue<OrderFormValues>; errors: FieldErrors<OrderFormValues>; onRemove: () => void; currency: { code: string; digits: number }
}) {
  const item = useWatch({ control, name: `items.${index}` }) as ItemFormValues | undefined
  const e = errors.items?.[index]
  const saved = !!item?.id
  const money = (n: number) => formatMinor(n, currency.code, currency.digits)
  const v = item ?? blankItem()
  const q = quoteItem(v, pricing, currency.digits, orderMarginPercent)
  const [collapsed, setCollapsed] = useState(false)
  const open = !collapsed || !!e        // an item with problems always opens, so nothing is hidden after a failed save
  const label = (t: string, id: string) => String((tables[t] ?? []).find((r) => r.id === id)?.name ?? (tables[t] ?? []).find((r) => r.id === id)?.label ?? '')
  const summary = [label('product_variants', v.variant_id) || label('products', v.product_id), label('sizes', v.size_id), label('colors', v.color_id), `${plural1(v.prints.length, 'print')}`].filter(Boolean).join(' · ')
  const [adding, setAdding] = useState<number | null>(null)       // the print line that is adding a new artwork
  const prints = v.prints ?? []
  const clear = (...keys: (keyof ItemFormValues)[]) => keys.forEach((k) => setValue(`items.${index}.${k}` as `items.${number}.size_id`, ''))
  const reg = <K extends keyof ItemFormValues>(k: K) => register(`items.${index}.${k}` as `items.${number}.size_id`)
  const err = (k: keyof ItemFormValues) => (e?.[k] as Err)?.message
  const packing = v.packing ?? []

  const complete = configComplete(v)
  const linked = linkedProduct(v, pricing.products)
  const match = matchProduct(v, pricing.products)
  const def = defaultPrice(v, tables, pricing)
  const cost = complete ? itemCost(v, tables, pricing.costs) : null
  // The cost follows the garment, prints and packing. A typed item total stays put and the margin moves instead.
  const garmentFor = complete ? `${configKey(v)}|${linked?.id ?? ''}` : ''
  const priceFor = complete ? `${garmentFor}|${extraKey(packing)}` : ''
  const filledFor = useRef({ garment: garmentFor, price: priceFor })
  useEffect(() => {
    const was = filledFor.current
    const changed = was.price !== priceFor
    filledFor.current = { garment: garmentFor, price: priceFor }
    if (v.cancel || (!changed && (v.price !== '' || v.price_touched))) return
    if (def === null) {
      // only packing changed and its cost is unknown: keep the figure shown, which can then be corrected
      if (was.garment !== garmentFor && !v.price_touched && v.price !== '') setValue(`items.${index}.price`, '', { shouldDirty: true })
      return
    }
    const next = minorToInput(def, currency.digits)
    if (next !== v.price) setValue(`items.${index}.price`, next, { shouldDirty: true })
    if (v.price_touched) setValue(`items.${index}.price_touched`, false)
    if (changed && v.final !== null && v.margin !== null) setValue(`items.${index}.margin`, null)
  }, [garmentFor, priceFor, def, v.price, v.price_touched, v.final, v.margin, v.cancel, index, currency.digits, setValue])

  /** Keep the total now showing, so that what changes next moves the margin and not the total. */
  const holdTotal = () => {
    // a product's price row is already fixed, and must keep following the size
    if (orderMarginPercent > 0 || q.subtotal === null || (v.final === null && pinned !== null)) return
    setValue(`items.${index}.final`, minorToInput(q.subtotal, currency.digits), { shouldDirty: true })
    setValue(`items.${index}.margin`, null)
  }

  /** Load a saved product into this item. Editing the item afterwards never changes the product. */
  const load = (p: CatalogProduct) => {
    const set = (k: keyof ItemFormValues, val: unknown) => setValue(`items.${index}.${k}` as `items.${number}.size_id`, val as string, { shouldDirty: true })
    const to = configComplete(v) && covers(p, v) ? v : p      // keep what is already chosen if the product offers it
    set('product_id', p.product_id); set('variant_id', p.variant_id); set('color_id', to.color_id); set('gsm_id', to.gsm_id); set('fabric_id', to.fabric_id); set('size_id', to.size_id)
    set('prints', p.prints.map((x) => {
      const had = (v.prints ?? []).find((o) => o.print_location_id === x.print_location_id && o.print_size_id === x.print_size_id)
      const art = x.design_id || had?.design_id || ''
      const source = (tables.designs ?? []).find((d) => d.id === art)?.source
      return { design_id: art, print_size_id: x.print_size_id, print_location_id: x.print_location_id, art_source: source ? (source as ArtworkSource) : had?.art_source }
    }))
    set('packing', p.packing.map((x) => ({ packing_item_id: x.packing_item_id, quantity: String(x.quantity) })))
    set('catalog_product_id', p.id); set('price_touched', false); set('margin', null); set('margin_type', '')
    set('final', null)                  // the product's price row applies until a price is typed
    set('price', minorToInput(p.price_minor, currency.digits))
  }
  const marginDefault = defaultMargin(v, pricing)
  const marginType = v.margin_type || marginDefault.type
  const costMinor = parseMoney(v.price, currency.digits)
  const pinned = orderMarginPercent > 0 ? null : pinnedTotal(v, pricing, currency.digits)
  const totalMinor = pinned === null ? null : parseMoney(pinned, currency.digits)
  const marginText = v.margin ?? (pinned !== null ? (costMinor === null || totalMinor === null ? '' : marginFromTotal(costMinor, totalMinor, marginType, currency.digits))
    : marginDefault.type === 'amount' ? minorToInput(marginDefault.value, currency.digits) : String(marginDefault.value))
  const offered = pricing.products.find((p) => p.id === v.catalog_product_id)
  const totalText = pinned ?? (q.subtotal === null ? '' : minorToInput(q.subtotal, currency.digits))
  const changedFromDefault = v.final !== null || v.margin !== null
  const makeDefault = () => {
    setValue(`items.${index}.final`, null, { shouldDirty: true })
    setValue(`items.${index}.margin`, null, { shouldDirty: true }); setValue(`items.${index}.margin_type`, '')
    setValue(`items.${index}.price_touched`, false)
    if (def !== null) setValue(`items.${index}.price`, minorToInput(def, currency.digits), { shouldDirty: true })
  }

  if (v.cancel) {
    return (
      <fieldset className="card item-card item-card--cancelled">
        <legend>Item {index + 1} — will be cancelled when you save</legend>
        <p className="muted">{(tables.products ?? []).find((p) => p.id === v.product_id)?.name as string} · {(tables.sizes ?? []).find((s) => s.id === v.size_id)?.label as string}. Cancelled items stay in the order history and no longer count towards the total.</p>
        <button type="button" className="btn" onClick={() => setValue(`items.${index}.cancel`, false)}>Keep this item</button>
      </fieldset>
    )
  }
  const productReg = reg('product_id'), variantReg = reg('variant_id')
  return (
    <fieldset className="card item-card">
      <legend className="sr-only">Item {index + 1}</legend>
      <div className={`panel__head item-card__bar${open ? '' : ' panel--closed'}`}>
        <h2 className="panel__title item-card__title">
          <button type="button" className="panel__toggle" aria-expanded={open} onClick={() => setCollapsed(open)}>
            <ChevronDown className="panel__chev" size={16} strokeWidth={2} aria-hidden="true" />
            Item {index + 1}
          </button>
        </h2>
        {!open && <span className="panel__summary muted">{summary} · <strong>{q.subtotal !== null ? money(q.subtotal) : 'Price not complete'}</strong></span>}
      </div>
      <div className="item-card__body" hidden={!open}>
      {!saved && pricing.products.some((p) => !p.archived_at) && (
        <Select label="Start from a saved product (optional)" value="" onChange={(ev) => { const p = pricing.products.find((x) => x.id === ev.target.value); if (p) load(p) }}>
          <option value="">Choose a product…</option>
          {pricing.products.filter((p) => !p.archived_at).map((p) => <option key={p.id} value={p.id}>{p.name} · {money(productPrice(p, pricing.margin))}</option>)}
        </Select>
      )}
      <h3 className="item-card__sub">Item details</h3>
      <div className="form-grid form-grid--3">
        <Select label="Category" error={err('product_id')} {...productReg}
          onChange={(ev) => {
            void productReg.onChange(ev); clear('variant_id')
            const next = ev.target.value
            const to = (k: 'gsm_id' | 'fabric_id' | 'size_id', val: string) => setValue(`items.${index}.${k}`, val, { shouldDirty: true })
            to('gsm_id', specFor(tables, 'gsm_options', next, v.gsm_id)); to('fabric_id', specFor(tables, 'fabrics', next, v.fabric_id))
            if (v.size_id && !sizeFits(tables, next, v.size_id)) to('size_id', '')
          }}>
          <option value="">Choose a category…</option>
          {pick(tables, 'products', v.product_id).map((r) => <option key={r.id} value={r.id}>{name(r)}</option>)}
        </Select>
        <Select label="Type" error={err('variant_id')} disabled={!v.product_id} {...variantReg}>
          <option value="">{v.product_id ? 'Choose a type…' : 'Choose a category first'}</option>
          {pick(tables, 'product_variants', v.variant_id, (r) => r.product_id === v.product_id).map((r) => <option key={r.id} value={r.id}>{name(r)}</option>)}
        </Select>
        <Select label="Audience (optional)" {...reg('category_id')}>
          <option value="">None</option>
          {pick(tables, 'categories', v.category_id).map((r) => <option key={r.id} value={r.id}>{name(r)}</option>)}
        </Select>
        <Select label="Size" error={err('size_id')} {...reg('size_id')}>
          <option value="">Choose a size…</option>
          {pick(tables, 'sizes', v.size_id, (r) => r.id === v.size_id || sizeFits(tables, v.product_id, r.id)).map((r) => <option key={r.id} value={r.id}>{String(r.label)}</option>)}
        </Select>
        <Select label="Colour" error={err('color_id')} {...reg('color_id')}>
          <option value="">Choose a colour…</option>
          {pick(tables, 'colors', v.color_id).map((r) => <option key={r.id} value={r.id}>{name(r)}</option>)}
        </Select>
        {showSpec(tables, 'gsm_options', v.product_id, v.gsm_id) && <Select label="GSM" error={err('gsm_id')} {...reg('gsm_id')}>
          <option value="">Choose a GSM…</option>
          {pick(tables, 'gsm_options', v.gsm_id, (r) => r.is_none !== true).map((r) => <option key={r.id} value={r.id}>{String(r.label)}</option>)}
        </Select>}
        {showSpec(tables, 'fabrics', v.product_id, v.fabric_id) && <Select label="Fabric" error={err('fabric_id')} {...reg('fabric_id')}>
          <option value="">Choose a fabric…</option>
          {pick(tables, 'fabrics', v.fabric_id, (r) => r.is_none !== true).map((r) => <option key={r.id} value={r.id}>{name(r)}</option>)}
        </Select>}
        <Select label="Fabric importer (optional)" {...reg('importer_id')}>
          <option value="">Not specified</option>
          {pick(tables, 'importers', v.importer_id).map((r) => <option key={r.id} value={r.id}>{name(r)}</option>)}
        </Select>
      </div>
      <div className="packing" role="group" aria-label={`Prints for item ${index + 1}`}>
        <h3 className="item-card__sub">Prints <InfoTip label="About prints">Add one row for every print on this item: the artwork, its print size and where it goes. Leave it empty for a plain item.</InfoTip></h3>
        {prints.map((p, pi) => {
          const art = (tables.designs ?? []).find((d) => d.id === p.design_id)
          const src: ArtworkSource = p.art_source ?? (art?.source as ArtworkSource | undefined) ?? 'in_house'
          const pe = e?.prints?.[pi]
          const at = `items.${index}.prints.${pi}` as const
          // the print size and place are independent of the artwork, so changing it keeps both
          const pick1 = (id: string) => setValue(`${at}.design_id`, id, { shouldDirty: true, shouldValidate: !!pe?.design_id })
          return (
            <div key={pi} className="print-line" role="group" aria-label={`Print ${pi + 1}`}>
              <span className="print-line__title" aria-hidden="true">Print {pi + 1}</span>
              <div className="line-row line-row--print">
                <Select label="Type" value={src}
                  onChange={(ev) => { setValue(`${at}.art_source`, ev.target.value as ArtworkSource, { shouldDirty: true }); pick1(''); setAdding(null) }}>
                  {(Object.keys(ARTWORK_SOURCE_LABEL) as ArtworkSource[]).map((k) => <option key={k} value={k}>{ARTWORK_SOURCE_LABEL[k]}</option>)}
                </Select>
                <Select label="Artwork" error={(pe?.design_id as Err)?.message} {...register(`${at}.design_id`)}
                  onChange={(ev) => { if (ev.target.value === NEW_ARTWORK) { pick1(''); setAdding(pi) } else { void register(`${at}.design_id`).onChange(ev); setAdding(null); pick1(ev.target.value) } }}>
                  <ArtworkOptions source={src} tables={tables} phone={phone} selected={p.design_id} />
                </Select>
                <Select label="Print size" error={(pe?.print_size_id as Err)?.message} {...register(`${at}.print_size_id`)}>
                  <option value="">Choose a size…</option>
                  {pick(tables, 'print_sizes', p.print_size_id).map((r) => <option key={r.id} value={r.id}>{name(r)}</option>)}
                </Select>
                <Select label="Location" error={(pe?.print_location_id as Err)?.message} {...register(`${at}.print_location_id`)}>
                  <option value="">Choose where…</option>
                  {pick(tables, 'print_locations', p.print_location_id).map((r) => <option key={r.id} value={r.id}>{name(r)}</option>)}
                </Select>
                <div className="line-row__end">
                  <button type="button" className="btn btn--icon btn--soft-danger" aria-label={`Remove print ${pi + 1}`} title="Remove" onClick={() => { setAdding(null); setValue(`items.${index}.prints`, prints.filter((_, j) => j !== pi), { shouldDirty: true }) }}><X size={16} aria-hidden="true" /></button>
                </div>
              </div>
              {adding === pi && (src === 'custom'
                ? <NewCustomArtwork phone={phone} customerName={customerName} tables={tables} onCancel={() => setAdding(null)} onCreated={(id) => { pick1(id); setAdding(null) }} />
                : <NewArtworkInline source="in_house" customerId={null} printTypes={tables.print_types ?? []} onCancel={() => setAdding(null)} onCreated={(id) => { pick1(id); setAdding(null) }} />)}
            </div>
          )
        })}
        {prints.length === 0 && <p className="muted">No print: a plain item.</p>}
        {(() => {
          const rk = item ? readyMadeKey(item) : null
          const have = rk && stock ? (stock.get(rk) ?? 0) : 0
          if (!rk || (have < 1 && !item?.use_ready_made)) return null
          return <label className="check"><input type="checkbox" {...register(`items.${index}.use_ready_made`)} /> {`Use a ready-made piece (${have} in stock)`}</label>
        })()}
        <button type="button" className="btn btn--add btn--small" onClick={() => setValue(`items.${index}.prints`, [...prints, { design_id: '', print_size_id: '', print_location_id: '', art_source: 'in_house' as const }], { shouldDirty: true })}><Plus size={14} aria-hidden="true" />Add a print</button>
      </div>

      <div className="packing" role="group" aria-label={`Packing for item ${index + 1}`}>
        <h3 className="item-card__sub">Packing <InfoTip label="About item packing">Tags and bags used with this item. Packing used once for the whole order, such as the courier bag, goes under Extra packing for this order.</InfoTip></h3>
        {(tables.packing_items ?? []).some((r) => r.per_order !== true && !r.archived_at)
          ? <PackingPicker rows={tables.packing_items ?? []} perOrder={false} lines={packing} label={`Packing choices for item ${index + 1}`}
              errorAt={(i) => (e?.packing?.[i]?.quantity as Err)?.message}
              onChange={(next) => { holdTotal(); setValue(`items.${index}.packing`, next, { shouldDirty: true, shouldValidate: !!e?.packing }) }} />
          : <p className="muted">No packing items are set up yet. An admin can add them under Reference data.</p>}
      </div>

      {(v.design_option || v.design_id) && <p className="muted">Earlier design notes on this item: {[v.design_option, v.design_id && `ID ${v.design_id}`].filter(Boolean).join(' · ')}</p>}

      <div className="price-box">
        <h3 className="item-card__sub">Price</h3>
        {linked && <p role="status"><span className="badge badge--house">Loaded from product catalogue</span> {linked.name}<span className="muted"> · changes here do not change the saved product</span></p>}
        {offered && complete && !linked && <p className="muted" role="status">{offered.name} is not offered with this choice, so it is priced as cost plus margin.</p>}
        {!linked && match && <p role="status">A saved product matches: <strong>{match.name}</strong> ({money(productPrice(match, pricing.margin))}). <button type="button" className="btn btn--small" onClick={() => load(match)}>Load product</button></p>}
        <div className={`form-grid ${orderMarginPercent > 0 ? 'form-grid--3' : 'price-row'}`}>
          <Field label={`${orderMarginPercent > 0 ? 'Item price' : 'Item cost'} (${currency.code})`} inputMode="decimal" autoComplete="off" placeholder="0.00" error={err('price')} value={v.price}
            disabled={orderMarginPercent === 0 && def !== null}
            onChange={(ev) => { setValue(`items.${index}.price_touched`, true); setValue(`items.${index}.price`, ev.target.value, { shouldDirty: true, shouldValidate: !!e?.price }) }} />
          {orderMarginPercent > 0 ? null : (<>
            <Select label="Margin type" value={marginType} onChange={(ev) => {
              holdTotal(); setValue(`items.${index}.margin_type`, ev.target.value as 'percent' | 'amount', { shouldDirty: true }); setValue(`items.${index}.margin`, null) }}>
              <option value="percent">Percentage (%)</option>
              <option value="amount">Fixed amount ({currency.code})</option>
            </Select>
            <Field label={marginType === 'amount' ? `Margin (${currency.code})` : 'Margin (%)'} inputMode="decimal" autoComplete="off" value={marginText} error={err('margin')}
              onChange={(ev) => {
                setValue(`items.${index}.margin_type`, marginType); setValue(`items.${index}.margin`, ev.target.value, { shouldDirty: true }); setValue(`items.${index}.final`, null) }} />
            <Field label={`Item total (${currency.code})`} inputMode="decimal" autoComplete="off" placeholder="0.00" error={err('final')} value={totalText}
              onChange={(ev) => { setValue(`items.${index}.final`, ev.target.value, { shouldDirty: true, shouldValidate: !!e?.final }); setValue(`items.${index}.margin`, null) }} />
          </>)}
        </div>
        {cost && (cost.missing.length > 0
          ? <WarningNotice title="Cost is not complete">No purchase cost is recorded for {cost.missing.join(', ')}. {v.price.trim() === '' && 'Type the item cost.'}</WarningNotice>
          : null)}
        {changedFromDefault && orderMarginPercent === 0 && <p><button type="button" className="btn btn--small" onClick={makeDefault}>Make default</button></p>}
        {orderMarginPercent > 0 && <dl className="totals__list" aria-live="polite">
          <div className="totals__grand"><dt>Item total</dt><dd>{q.subtotal !== null ? money(q.subtotal) : 'Not complete yet'}</dd></div>
        </dl>}
        {complete && !match && <label className="check"><input type="checkbox" {...register(`items.${index}.save_as_product`)} /> Save as product</label>}
      </div>
      <button type="button" className="btn btn--small btn--soft-danger item-card__remove" onClick={onRemove} disabled={!canRemoveNow}>
        <Trash2 size={14} aria-hidden="true" />{saved ? `Cancel item ${index + 1}` : `Remove item ${index + 1}`}
      </button>
      </div>
    </fieldset>
  )
}

const FREE_DELIVERY = 'Free delivery'

export function OrderForm({ mode, defaults, tables, currency, pricing = NO_PRICING, orderMarginPercent = 0, today, onSubmit, onCancel, itemsLocked = false, legacy = false, courierSaved, extrasSaved, stock, recognizeCustomers = false }: Props) {
  const editing = mode === 'edit'
  const schema = useMemo(() => makeOrderSchema({ minorDigits: currency.digits, tables, today, editing, legacy, courierSaved, extrasSaved, pricing, orderMarginPercent }), [currency.digits, tables, today, editing, legacy, courierSaved, extrasSaved, pricing, orderMarginPercent])
  const { register, control, handleSubmit, setValue, formState: { errors, isSubmitting, submitCount } } = useForm<OrderFormValues>({
    defaultValues: defaults,
    resolver: zodResolver(schema) as unknown as Resolver<OrderFormValues>,
  })
  const { fields, append, remove } = useFieldArray({ control, name: 'items' })
  const w = useWatch({ control }) as Partial<OrderFormValues>
  const [serverError, setServerError] = useState<string | null>(null)

  const items = (w.items ?? []) as ItemFormValues[]
  const money = (n: number) => formatMinor(n, currency.code, currency.digits)
  const active = items.filter((i) => !i?.cancel)
  const courierInput = { partner: w.courier_partner_id ?? '', lane: w.courier_lane_id ?? '', category: w.courier_category_id ?? '', weight: w.weight_kg ?? '', override: w.courier_override ?? '', reason: w.courier_reason ?? '' }
  const courier = quoteCourier(courierInput, tables, currency.digits, courierSaved)
  const extras = quoteExtras(w.extra_packing ?? [], w.extra_packing_manual ?? null, tables, pricing.costs, currency.digits, extrasSaved)
  const quote = quoteOrder(active.map((i) => quoteItem(i, pricing, currency.digits, orderMarginPercent)), orderMarginPercent, courier, extras,
    { type: w.discount_type ?? 'percent', value: w.discount ?? '', digits: currency.digits })
  const extraLines = w.extra_packing ?? []
  const perOrderAll = pick(tables, 'packing_items', '', (r) => r.per_order === true)
  const hasProblems = Object.keys(errors).length > 0
  /** Reopen a collapsed panel after a submit that found problems inside it. */
  const revealIf = (...keys: (keyof OrderFormValues)[]) => (keys.some((k) => errors[k]) ? submitCount : 0)
  const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`

  const submit = handleSubmit(async (v) => {
    setServerError(null)
    try { await onSubmit(v) } catch (e) { setServerError((e as Error).message) }
  })

  return (
    <form onSubmit={(e) => void submit(e)} noValidate aria-label={editing ? 'Edit order' : 'New order'} className="stack">
      {serverError && <p role="alert" className="form-error">{serverError}</p>}
      {submitCount > 0 && hasProblems && !serverError && <p role="alert" className="form-error">Some details need fixing. They are marked below; nothing you typed has been lost.</p>}

      <Panel id="od" title="Order details" summary={w.customer_name?.trim() || 'No customer yet'}
        reveal={revealIf('customer_name', 'contact_number', 'address', 'ordered_date', 'tracking_number', 'note')}>
        <div className="form-grid form-grid--3">
          <Field label="Customer name" autoComplete="off" error={errors.customer_name?.message} {...register('customer_name')} />
          <Field label="Contact number" type="tel" inputMode="tel" autoComplete="off" error={errors.contact_number?.message} hint="7 to 15 digits. A leading + is fine." {...register('contact_number')} />
          {recognizeCustomers && !editing && !legacy && <ReturningCustomer phone={w.contact_number ?? ''} name={w.customer_name ?? ''} address={w.address ?? ''}
            onUse={(c) => { setValue('customer_name', c.name, { shouldDirty: true }); if (c.address) setValue('address', c.address, { shouldDirty: true }) }}
            onUseNumber={(p) => setValue('contact_number', p, { shouldDirty: true, shouldValidate: true })} />}
          <div className="span-all contacts">
            {(w.extra_contacts ?? []).map((_, ci) => (
              <div key={ci} className="contacts__row">
                <Field label={`Other number ${ci + 1}`} type="tel" inputMode="tel" autoComplete="off" error={(errors.extra_contacts?.[ci]?.phone as Err)?.message} {...register(`extra_contacts.${ci}.phone`)} />
                <Field label={`Label for other number ${ci + 1} (optional)`} autoComplete="off" hint="For example WhatsApp" error={(errors.extra_contacts?.[ci]?.label as Err)?.message} {...register(`extra_contacts.${ci}.label`)} />
                <button type="button" className="btn btn--icon btn--soft-danger" aria-label={`Remove other number ${ci + 1}`} title="Remove"
                  onClick={() => setValue('extra_contacts', (w.extra_contacts ?? []).filter((_, k) => k !== ci), { shouldDirty: true, shouldValidate: true })}><Trash2 size={16} aria-hidden="true" /></button>
              </div>))}
            {(w.extra_contacts ?? []).length < MAX_EXTRA_CONTACTS && (
              <button type="button" className="btn btn--add btn--small" onClick={() => setValue('extra_contacts', [...(w.extra_contacts ?? []), { phone: '', label: '' }], { shouldDirty: true })}>
                <Plus size={14} aria-hidden="true" />Add another number</button>)}
          </div>
          <div className="field span-all">
            <div className="field__label"><label htmlFor="of-address">Delivery address</label></div>
            <textarea id="of-address" rows={2} aria-invalid={errors.address ? true : undefined} aria-describedby={errors.address ? 'of-address-err' : undefined} {...register('address')} />
            {errors.address && <div id="of-address-err" className="field__error">{errors.address.message}</div>}
          </div>
          {editing
            ? <div className="field"><div className="field__label"><span className="label-like">Ordered date</span><InfoTip label="About Ordered date">Set once when the order is created; it cannot be changed.</InfoTip></div><div className="field__static">{defaults.ordered_date}</div></div>
            : <Field label="Ordered date" type="date" max={today} error={errors.ordered_date?.message} {...register('ordered_date')} />}
          <Select label="Payment type" {...register('payment_type')}>
            {(Object.keys(PAYMENT_LABEL) as (keyof typeof PAYMENT_LABEL)[]).map((k) => <option key={k} value={k}>{PAYMENT_LABEL[k]}</option>)}
          </Select>
          <Field label={TRACKING_LABEL} autoComplete="off" error={errors.tracking_number?.message}
            hint="The reference the courier gives you for this parcel. Needed before dispatching; can be added later." {...register('tracking_number')} />
          <div className="field span-all">
            <div className="field__label"><label htmlFor="of-note">Note</label></div>
            <textarea id="of-note" rows={2} aria-invalid={errors.note ? true : undefined} {...register('note')} />
            {errors.note && <div className="field__error">{errors.note.message}</div>}
          </div>
        </div>
      </Panel>

      {legacy ? (
        <p className="notice">This order was created before automatic pricing. Its items, prices and courier charge are kept exactly as they were and cannot be edited here. You can still change the order details above.</p>
      ) : (
        <>
          <Panel id="items" title="Items" summary={plural(active.length, 'item')} reveal={revealIf('items')}>
            <div className="stack">
            {(errors.items as Err)?.message && <p role="alert" className="field__error">{(errors.items as Err)?.message}</p>}
            {itemsLocked && <p className="notice">Items cannot be changed while the order is Ready or Dispatched. Move it back to In progress first. You can still edit the order details and courier.</p>}
            <fieldset disabled={itemsLocked} className="bare">
              {fields.map((f, i) => (
                <ItemCard key={f.id} index={i} pricing={pricing} orderMarginPercent={orderMarginPercent} tables={tables} control={control} register={register} setValue={setValue} errors={errors} currency={currency} stock={stock} phone={w.contact_number ?? ''} customerName={w.customer_name ?? ''}
                  canRemoveNow={active.length > 1 || !!items[i]?.cancel}
                  onRemove={() => (items[i]?.id ? setValue(`items.${i}.cancel`, true) : remove(i))} />
              ))}
              {stock && <ShortageNotice needs={orderNeeds(items, w.extra_packing ?? [], tables)} stock={stock} />}
              <div className="row-actions">
                <button type="button" className="btn btn--add" onClick={() => append(blankItem(tables))}><Plus size={16} aria-hidden="true" />Add another item</button>
              </div>
            </fieldset>
            </div>
          </Panel>

          <Panel id="xp" title="Extra packing for this order" summary={extraLines.length ? plural(extraLines.length, 'line') : 'None'}
            reveal={revealIf('extra_packing')}
            aside={<InfoTip label="About extra packing">Packing used once for the whole order, such as the courier bag, however many items there are. Packing that goes with each item (tags, ziplock bags) is on the item. Change its price under Totals.</InfoTip>}>
            <div className="stack">
            {perOrderAll.length === 0
              ? <p className="muted" role="status">No packing item is set up as "once per order" yet, so there is nothing to add here. In Reference data, under Packing items, tick "Once per order" on the courier bag (each size is its own item).</p>
              : <PackingPicker rows={tables.packing_items ?? []} perOrder lines={extraLines} label="Extra packing choices"
                  errorAt={(i) => (errors.extra_packing?.[i]?.quantity as Err)?.message}
                  onChange={(next) => setValue('extra_packing', next, { shouldDirty: true, shouldValidate: !!errors.extra_packing })} />}
            </div>
          </Panel>

          <Panel id="courier" title="Courier" summary={courier.status === 'ok' ? money(courier.chargeMinor) : 'Not complete'}
            reveal={revealIf('courier_partner_id', 'courier_lane_id', 'courier_category_id', 'weight_kg', 'courier_override', 'courier_reason')}
            aside={<InfoTip label="About the courier charge">The charge comes from the courier rate table: first kg plus the additional-kg price for each extra kg (rounded up). Use the manual charge only when no rate fits.</InfoTip>}>
            <div className="form-grid form-grid--3">
              <Select label="Courier partner" error={errors.courier_partner_id?.message} {...register('courier_partner_id')}>
                <option value="">Choose…</option>
                {pick(tables, 'courier_partners', w.courier_partner_id ?? '').map((r) => <option key={r.id} value={r.id}>{name(r)}</option>)}
              </Select>
              <Select label="Shipping method" error={errors.courier_lane_id?.message} {...register('courier_lane_id')}>
                <option value="">Choose…</option>
                {pick(tables, 'courier_lanes', w.courier_lane_id ?? '').map((r) => <option key={r.id} value={r.id}>{name(r)}</option>)}
              </Select>
              <Select label="Delivery area" error={errors.courier_category_id?.message} {...register('courier_category_id')}>
                <option value="">Choose…</option>
                {pick(tables, 'courier_categories', w.courier_category_id ?? '').map((r) => <option key={r.id} value={r.id}>{name(r)}</option>)}
              </Select>
              <Field label="Parcel weight (kg)" inputMode="decimal" autoComplete="off" placeholder="1.5" error={errors.weight_kg?.message} {...register('weight_kg')} />
              <label className="check span-all">
                <input type="checkbox" checked={(w.courier_override ?? '').trim() === '0' && w.courier_reason === FREE_DELIVERY}
                  onChange={(e) => { setValue('courier_override', e.target.checked ? '0' : '', { shouldDirty: true }); setValue('courier_reason', e.target.checked ? FREE_DELIVERY : '', { shouldDirty: true }) }} />
                {' '}Free delivery (we pay the courier)
              </label>
              <Field label={`Manual courier charge (${currency.code}, optional)`} inputMode="decimal" autoComplete="off" placeholder="Blank = use the rate" error={errors.courier_override?.message} {...register('courier_override')} />
              {(w.courier_override ?? '').trim() !== '' && <Field label="Reason for the manual courier charge" autoComplete="off" error={errors.courier_reason?.message} {...register('courier_reason')} />}
            </div>
            <p role="status" aria-live="polite">
              {courier.status === 'ok'
                ? <>Courier charge: <strong>{money(courier.chargeMinor)}</strong>{courier.source === 'rate' && courier.extraKg !== undefined ? <span className="muted"> (first kg {money(courier.first ?? 0)} + {courier.extraKg} extra kg x {money(courier.additional ?? 0)})</span> : courier.source === 'override' ? <span className="muted"> (manual)</span> : <span className="muted"> (as saved)</span>}</>
                : <span className="muted">{courier.message}</span>}
            </p>
          </Panel>

          <section className="card totals" aria-labelledby="tot-title">
            <h2 id="tot-title">Totals <InfoTip label="About totals">Each item total already includes its margin. The extra packing price is filled from the items chosen above; change it, or set it to 0, if you charge differently. The discount comes off items and extra packing, not the courier charge.</InfoTip></h2>
            <dl className="totals__list">
              <div><dt>Subtotal ({active.length} {active.length === 1 ? 'item' : 'items'})</dt><dd>{money(quote.subtotal)}</dd></div>
              <div className="totals__edit"><dt>Extra packing</dt><dd>
                <input aria-label={`Extra packing price (${currency.code})`} inputMode="decimal" autoComplete="off" placeholder="0.00" aria-invalid={errors.extra_packing_manual ? true : undefined}
                  value={w.extra_packing_manual ?? (extras.auto === null ? '' : minorToInput(extras.auto, currency.digits))}
                  onChange={(ev) => setValue('extra_packing_manual', ev.target.value, { shouldDirty: true, shouldValidate: !!errors.extra_packing_manual })} />
              </dd></div>
              {orderMarginPercent > 0 && <div><dt>Margin ({orderMarginPercent}%, saved on this order)</dt><dd>{money(quote.margin)}</dd></div>}
              <div className="totals__edit"><dt>Discount</dt><dd>
                <select aria-label="Discount type" {...register('discount_type')}><option value="percent">%</option><option value="amount">{currency.code}</option></select>
                <input aria-label={w.discount_type === 'amount' ? `Discount (${currency.code})` : 'Discount (%)'} inputMode="decimal" autoComplete="off" placeholder="0" aria-invalid={errors.discount ? true : undefined} {...register('discount')} />
                <span className="totals__off">− {money(quote.discount)}</span>
              </dd></div>
              <div><dt>Courier charge</dt><dd>{money(quote.courier)}</dd></div>
              <div className="totals__grand" role="status"><dt>Order total</dt><dd>{money(quote.total)}</dd></div>
            </dl>
            {errors.extra_packing_manual?.message && <p className="field__error" role="alert">{errors.extra_packing_manual.message}</p>}
            {errors.discount?.message && <p className="field__error" role="alert">{errors.discount.message}</p>}
            {extras.auto === null && <WarningNotice title="Extra packing has no cost yet">{extras.missing}</WarningNotice>}
            {!quote.complete && <p className="muted">Some prices or the courier charge are not complete yet, so the total is not final.</p>}
          </section>
        </>
      )}

      <div className="row-actions form-actions">
        <button type="submit" className="btn btn--primary" disabled={isSubmitting}><Check size={16} aria-hidden="true" />{isSubmitting ? 'Saving…' : editing ? 'Save changes' : 'Create order'}</button>
        <button type="button" className="btn" onClick={onCancel}>Discard</button>
      </div>
    </form>
  )
}
