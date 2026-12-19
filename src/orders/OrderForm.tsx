import { zodResolver } from '@hookform/resolvers/zod'
import { Check, Plus, Trash2, X } from 'lucide-react'
import { useId, useMemo, useState, type ReactNode } from 'react'
import { useFieldArray, useForm, useWatch, type Control, type FieldErrors, type Resolver, type UseFormRegister, type UseFormSetValue } from 'react-hook-form'
import { useCustomerByPhone } from '../customers/api'
import type { Need } from '../products/resolve'
import { ProductLine, ShortageNotice, type ProductCatalog } from './ProductLine'
import { InfoTip } from '../components/InfoTip'
import { Panel } from '../components/Panel'
import { Field } from '../components/Field'
import { formatMinor } from '../lib/money'
import type { Row } from '../reference/api'
import { blankKey, keyComplete, stockKey } from '../inventory/stock'
import { offeredFromPrices } from './offered'
import type { TshirtPriceRow } from '../reference/pricing'
import { courierKey, quoteCourier, quoteExtras, quoteItem, quoteOrder, type Part, type Tables } from './quote'
import { DESIGN_SOURCE_LABEL, PAYMENT_LABEL, TRACKING_LABEL } from './types'
import { makeOrderSchema, type ItemFormValues, type OrderFormValues } from './validation'

/** Packing that is added automatically: per-item defaults on a new item, per-order defaults on a new order. */
const defaultLines = (tables: Tables | undefined, perOrder: boolean) =>
  (tables?.packing_items ?? []).filter((r) => !r.archived_at && r.add_by_default === true && (r.per_order === true) === perOrder)
    .sort((a, b) => Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0)).map((r) => ({ packing_item_id: r.id, quantity: '1' }))

export const blankItem = (tables?: Tables): ItemFormValues => ({
  category_id: '', product_id: '', variant_id: '', color_id: '', gsm_id: '', fabric_id: '', importer_id: '', size_id: '',
  print_type_id: '', print_size_id: '', print_location_id: '', packing: defaultLines(tables, false), tshirt_manual: '', print_manual: '', packaging_manual: '', manual_reason: '',
  design_source: 'custom', design_option: '', design_id: '',
})
/** A new product-based line: the customer picks a design, colour and size; the recipe fills in the rest. */
export const blankProductItem = (tables?: Tables): ItemFormValues => ({ ...blankItem(tables), packing: [], sellable_variant_id: '' })
export const blankOrder = (today: string, tables?: Tables): OrderFormValues => ({
  ordered_date: today, customer_name: '', contact_number: '', address: '', payment_type: 'paid', tracking_number: '', note: '',
  courier_partner_id: '', courier_lane_id: '', courier_category_id: '', weight_kg: '', courier_override: '', courier_reason: '',
  extra_packing: defaultLines(tables, true), extra_packing_manual: '', extra_packing_reason: '', items: [blankItem(tables)],
})

interface Props {
  mode: 'create' | 'edit'
  defaults: OrderFormValues
  tables: Tables
  currency: { code: string; digits: number }
  /** margin that will be saved on this order: the current global margin for a new order, the order's own for an edit */
  marginPercent: number
  today: string
  onSubmit: (v: OrderFormValues) => Promise<void>
  onCancel: () => void
  /** Ready / Dispatched orders: order details can change, items cannot. */
  itemsLocked?: boolean
  /** created before pricing existed: only the order's details can be edited */
  legacy?: boolean
  courierSaved?: { key: string; charge: number }
  extrasSaved?: { key: string; total: number }
  /** stock_key -> on hand, to show what is in stock while choosing (a hint only; orders are never blocked) */
  stock?: Map<string, number>
  /** offer the saved name and address when the typed number belongs to a returning customer (needs the query client) */
  recognizeCustomers?: boolean
  /** products that can be ordered (published recipe). Without it only the older attribute-based lines are offered. */
  catalog?: ProductCatalog
  /** stock_availability.available by stock key, for the "not enough in stock" notice */
  availability?: Map<string, number>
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

function PartLine({ label, part, money }: { label: string; part: Part; money: (n: number) => string }) {
  const text = part.minor !== null ? money(part.minor) : part.state === 'incomplete' ? '—' : 'No price'
  const tag = part.state === 'manual' ? ' (manual)' : ''
  return <div><dt>{label}</dt><dd>{text}{tag}</dd></div>
}

function StockHint({ v, isNone, stock, tables }: { v: ItemFormValues; isNone: boolean; stock: Map<string, number>; tables: Tables }) {
  const parts: { label: string; n: number }[] = []
  const blank = { ...blankKey('blank'), variant_id: v.variant_id, color_id: v.color_id, gsm_id: v.gsm_id, fabric_id: v.fabric_id, size_id: v.size_id }
  if (keyComplete(blank)) parts.push({ label: 'garment', n: stock.get(stockKey(blank)) ?? 0 })
  const pr = { ...blankKey('print'), print_type_id: v.print_type_id, print_size_id: v.print_size_id }
  if (!isNone && keyComplete(pr)) parts.push({ label: 'print', n: stock.get(stockKey(pr)) ?? 0 })
  for (const p of v.packing) if (p.packing_item_id) parts.push({ label: String(tables.packing_items?.find((x) => x.id === p.packing_item_id)?.name ?? 'packing'), n: stock.get(stockKey({ ...blankKey('packing'), packing_item_id: p.packing_item_id })) ?? 0 })
  if (parts.length === 0) return null
  const short = parts.filter((p) => p.n <= 0)
  return (
    <p className="muted" role="status">
      In stock: {parts.map((p) => `${p.label} ${p.n}`).join(' · ')}.
      {short.length > 0 && ` ${short.map((p) => p.label).join(', ')} ${short.length === 1 ? 'is' : 'are'} out of stock. You can still save the order.`}
    </p>
  )
}

/** Offers the saved name and address when the typed number belongs to a returning customer. */
function ReturningCustomer({ phone, name, address, onUse }: { phone: string; name: string; address: string; onUse: (c: { name: string; address: string }) => void }) {
  const q = useCustomerByPhone(phone)
  const c = q.data
  if (!c) return null
  const same = c.name.trim() === name.trim() && c.address.trim() === address.trim()
  return (
    <div className="span-all card--note" role="status">
      <strong>Returning customer {c.display_id}:</strong> {c.name}{c.address ? `, ${c.address}` : ''}.{' '}
      {same ? 'These details are already filled in.' : <button type="button" className="btn btn--small" onClick={() => onUse({ name: c.name, address: c.address })}>Use these details</button>}
    </div>
  )
}

function ItemCard({ index, canRemoveNow, tables, control, register, setValue, errors, onRemove, currency, stock }: {
  stock?: Map<string, number>
  index: number; canRemoveNow: boolean; tables: Tables; control: Control<OrderFormValues>; register: UseFormRegister<OrderFormValues>
  setValue: UseFormSetValue<OrderFormValues>; errors: FieldErrors<OrderFormValues>; onRemove: () => void; currency: { code: string; digits: number }
}) {
  const item = useWatch({ control, name: `items.${index}` }) as ItemFormValues | undefined
  const e = errors.items?.[index]
  const saved = !!item?.id
  const money = (n: number) => formatMinor(n, currency.code, currency.digits)
  const v = item ?? blankItem()
  const q = useMemo(() => quoteItem(v, tables, currency.digits), [v, tables, currency.digits])  
  const [showAll, setShowAll] = useState(false)
  const offered = useMemo(() => offeredFromPrices((tables.tshirt_prices ?? []) as unknown as TshirtPriceRow[], v.variant_id,
    { colorId: v.color_id, gsmId: v.gsm_id, fabricId: v.fabric_id, sizeId: v.size_id }), [tables.tshirt_prices, v.variant_id, v.color_id, v.gsm_id, v.fabric_id, v.size_id])
  const narrowed = offered !== null && !showAll
  const only = (set: 'color' | 'gsm' | 'fabric' | 'size') => (r: Row) => !narrowed || offered![set].has(r.id)
  const isNone = (tables.print_types ?? []).find((t) => t.id === v.print_type_id)?.is_none === true
  const clear = (...keys: (keyof ItemFormValues)[]) => keys.forEach((k) => setValue(`items.${index}.${k}` as `items.${number}.size_id`, ''))
  const reg = <K extends keyof ItemFormValues>(k: K) => register(`items.${index}.${k}` as `items.${number}.size_id`)
  const err = (k: keyof ItemFormValues) => (e?.[k] as Err)?.message
  const packing = v.packing ?? []
  const used = new Set(packing.map((p) => p.packing_item_id))

  if (v.cancel) {
    return (
      <fieldset className="card item-card item-card--cancelled">
        <legend>Item {index + 1} — will be cancelled when you save</legend>
        <p className="muted">{(tables.products ?? []).find((p) => p.id === v.product_id)?.name as string} · {(tables.sizes ?? []).find((s) => s.id === v.size_id)?.label as string}. Cancelled items stay in the order history and no longer count towards the total.</p>
        <button type="button" className="btn" onClick={() => setValue(`items.${index}.cancel`, false)}>Keep this item</button>
      </fieldset>
    )
  }
  const productReg = reg('product_id'), variantReg = reg('variant_id'), typeReg = reg('print_type_id'), psReg = reg('print_size_id')
  const manualInput = (key: 'tshirt_manual' | 'print_manual' | 'packaging_manual', label: string, part: Part) =>
    (part.state === 'missing' || part.state === 'manual') && (
      <div className="manual-price">
        {part.message && <p className="muted" role="status">{part.message}</p>}
        <Field label={`${label} (${currency.code})`} inputMode="decimal" autoComplete="off" placeholder="0.00" error={err(key)} {...register(`items.${index}.${key}`)} />
      </div>
    )

  return (
    <fieldset className="card item-card">
      <legend>Item {index + 1}</legend>
      <h3 className="item-card__sub">Garment</h3>
      <div className="form-grid form-grid--3">
        <Select label="Category" error={err('product_id')} {...productReg}
          onChange={(ev) => { void productReg.onChange(ev); clear('variant_id', 'size_id') }}>
          <option value="">Choose a category…</option>
          {pick(tables, 'products', v.product_id).map((r) => <option key={r.id} value={r.id}>{name(r)}</option>)}
        </Select>
        <Select label="Type" error={err('variant_id')} disabled={!v.product_id} {...variantReg}
          onChange={(ev) => { void variantReg.onChange(ev); clear('size_id') }}>
          <option value="">{v.product_id ? 'Choose a type…' : 'Choose a category first'}</option>
          {pick(tables, 'product_variants', v.variant_id, (r) => r.product_id === v.product_id).map((r) => <option key={r.id} value={r.id}>{name(r)}</option>)}
        </Select>
        <Select label="Audience (optional)" {...reg('category_id')}>
          <option value="">None</option>
          {pick(tables, 'categories', v.category_id).map((r) => <option key={r.id} value={r.id}>{name(r)}</option>)}
        </Select>
        <Select label="Size" error={err('size_id')} disabled={!v.variant_id} {...reg('size_id')}>
          <option value="">{!v.variant_id ? 'Choose a type first' : 'Choose a size…'}</option>
          {pick(tables, 'sizes', v.size_id, (r) => r.variant_id === v.variant_id && only('size')(r)).map((r) => <option key={r.id} value={r.id}>{String(r.label)}</option>)}
        </Select>
        <Select label="Colour" error={err('color_id')} {...reg('color_id')}>
          <option value="">Choose a colour…</option>
          {pick(tables, 'colors', v.color_id, only('color')).map((r) => <option key={r.id} value={r.id}>{name(r)}</option>)}
        </Select>
        <Select label="GSM" error={err('gsm_id')} {...reg('gsm_id')}>
          <option value="">Choose a GSM…</option>
          {pick(tables, 'gsm_options', v.gsm_id, only('gsm')).map((r) => <option key={r.id} value={r.id}>{String(r.label)}</option>)}
        </Select>
        <Select label="Fabric" error={err('fabric_id')} {...reg('fabric_id')}>
          <option value="">Choose a fabric…</option>
          {pick(tables, 'fabrics', v.fabric_id, only('fabric')).map((r) => <option key={r.id} value={r.id}>{name(r)}</option>)}
        </Select>
        <Select label="Fabric importer (optional)" {...reg('importer_id')}>
          <option value="">Not specified</option>
          {pick(tables, 'importers', v.importer_id).map((r) => <option key={r.id} value={r.id}>{name(r)}</option>)}
        </Select>
      </div>
      {offered !== null && (
        <p className="muted" role="status">
          {narrowed ? 'Showing only the sizes, colours, GSMs and fabrics that have a price for this type.' : 'Showing every option, including ones with no price (they need a manual price).'}{' '}
          <button type="button" className="btn btn--small" onClick={() => setShowAll(!showAll)}>{narrowed ? 'Show all options' : 'Show priced options only'}</button>
        </p>
      )}
      {v.variant_id && pick(tables, 'sizes', '', (r) => r.variant_id === v.variant_id).length === 0 &&
        <p className="muted" role="status">No sizes are set up for this type yet. An admin can add them under Reference data.</p>}

      <h3 className="item-card__sub">Print</h3>
      <div className="form-grid form-grid--3">
        <Select label="Print type" error={err('print_type_id')} {...typeReg}
          onChange={(ev) => { void typeReg.onChange(ev); clear('print_size_id', 'print_location_id') }}>
          <option value="">Choose a print type…</option>
          {pick(tables, 'print_types', v.print_type_id).map((r) => <option key={r.id} value={r.id}>{name(r)}</option>)}
        </Select>
        {!isNone && <>
          <Select label="Print size" error={err('print_size_id')} disabled={!v.print_type_id} {...psReg}
            onChange={(ev) => { void psReg.onChange(ev); clear('print_location_id') }}>
            <option value="">{v.print_type_id ? 'Choose a print size…' : 'Choose a print type first'}</option>
            {pick(tables, 'print_sizes', v.print_size_id, (r) => r.print_type_id === v.print_type_id).map((r) => <option key={r.id} value={r.id}>{name(r)}</option>)}
          </Select>
          <Select label="Print location" error={err('print_location_id')} disabled={!v.print_size_id} {...reg('print_location_id')}>
            <option value="">{v.print_size_id ? 'Choose a location…' : 'Choose a print size first'}</option>
            {pick(tables, 'print_locations', v.print_location_id, (r) => r.print_size_id === v.print_size_id).map((r) => <option key={r.id} value={r.id}>{name(r)}</option>)}
          </Select>
        </>}
      </div>

      <div className="packing" role="group" aria-label={`Packing for item ${index + 1}`}>
        <h3 className="item-card__sub">Packing <InfoTip label="About item packing">Tags and bags used with this item. Packing used once for the whole order, such as the courier bag, goes under Extra packing for this order.</InfoTip></h3>
        {packing.map((p, pi) => (
          <div key={pi} className="line-row">
            <Select label={`Packing item ${pi + 1}`} error={(e?.packing?.[pi]?.packing_item_id as Err)?.message} {...register(`items.${index}.packing.${pi}.packing_item_id`)}>
              <option value="">Choose…</option>
              {pick(tables, 'packing_items', p.packing_item_id, (r) => r.id === p.packing_item_id || (!used.has(String(r.id)) && r.per_order !== true)).map((r) => <option key={r.id} value={r.id}>{name(r)}</option>)}
            </Select>
            <Field label={`Quantity ${pi + 1}`} inputMode="numeric" autoComplete="off" error={(e?.packing?.[pi]?.quantity as Err)?.message} {...register(`items.${index}.packing.${pi}.quantity`)} />
            <div className="line-row__end">
              <button type="button" className="btn btn--icon btn--soft-danger" aria-label={`Remove packing ${pi + 1}`} title="Remove" onClick={() => setValue(`items.${index}.packing`, packing.filter((_, j) => j !== pi))}><X size={16} aria-hidden="true" /></button>
            </div>
          </div>
        ))}
        <button type="button" className="btn btn--add btn--small" onClick={() => setValue(`items.${index}.packing`, [...packing, { packing_item_id: '', quantity: '1' }])}><Plus size={14} aria-hidden="true" />Add packing item</button>
      </div>

      <h3 className="item-card__sub">Design</h3>
      <div className="form-grid form-grid--3">
        <Select label="Custom or in-store design" {...reg('design_source')}>
          {(Object.keys(DESIGN_SOURCE_LABEL) as (keyof typeof DESIGN_SOURCE_LABEL)[]).map((k) => <option key={k} value={k}>{DESIGN_SOURCE_LABEL[k]}</option>)}
        </Select>
        <Field label="Design / product option" autoComplete="off" error={err('design_option')} {...reg('design_option')} />
        <Field label="Design ID" autoComplete="off" error={err('design_id')} {...reg('design_id')} />
      </div>

      <div className="price-box" aria-live="polite">
        <h3 className="item-card__sub">Price</h3>
        {manualInput('tshirt_manual', 'Manual t-shirt price', q.tshirt)}
        {manualInput('print_manual', 'Manual print price', q.print)}
        {manualInput('packaging_manual', 'Manual packaging price', q.packaging)}
        {(q.needsReason || v.manual_reason) && (
          <Field label="Reason for the manual price" autoComplete="off" error={err('manual_reason')} {...register(`items.${index}.manual_reason`)} />
        )}
        <dl className="totals__list">
          <PartLine label="T-shirt" part={q.tshirt} money={money} />
          <PartLine label="Print" part={q.print} money={money} />
          <PartLine label="Packaging" part={q.packaging} money={money} />
          <div className="totals__grand"><dt>Item price</dt><dd>{q.subtotal !== null ? money(q.subtotal) : 'Not complete yet'}</dd></div>
        </dl>
        {q.tshirt.state === 'saved' && <p className="muted">Prices are as saved on this order.<InfoTip label="About saved prices">Later price changes do not affect this order.</InfoTip></p>}
      </div>
      {stock && !saved && <StockHint v={v} isNone={isNone} stock={stock} tables={tables} />}
      <button type="button" className="btn btn--small btn--soft-danger item-card__remove" onClick={onRemove} disabled={!canRemoveNow}>
        <Trash2 size={14} aria-hidden="true" />{saved ? `Cancel item ${index + 1}` : `Remove item ${index + 1}`}
      </button>
    </fieldset>
  )
}

export function OrderForm({ mode, defaults, tables, currency, marginPercent, today, onSubmit, onCancel, itemsLocked = false, legacy = false, courierSaved, extrasSaved, stock, recognizeCustomers = false, catalog, availability }: Props) {
  const editing = mode === 'edit'
  const schema = useMemo(() => makeOrderSchema({ minorDigits: currency.digits, tables, today, editing, legacy, courierSaved, extrasSaved }), [currency.digits, tables, today, editing, legacy, courierSaved, extrasSaved])
  const { register, control, handleSubmit, setValue, formState: { errors, isSubmitting, submitCount } } = useForm<OrderFormValues>({
    defaultValues: defaults,
    resolver: zodResolver(schema) as unknown as Resolver<OrderFormValues>,
  })
  const { fields, append, remove } = useFieldArray({ control, name: 'items' })
  const w = useWatch({ control }) as Partial<OrderFormValues>
  const [serverError, setServerError] = useState<string | null>(null)
  const [needs, setNeeds] = useState<Record<string, Need[]>>({})
  const setNeedsFor = (k: string, n: Need[]) => setNeeds((p) => (JSON.stringify(p[k] ?? []) === JSON.stringify(n) ? p : { ...p, [k]: n }))

  const items = (w.items ?? []) as ItemFormValues[]
  const money = (n: number) => formatMinor(n, currency.code, currency.digits)
  const active = items.filter((i) => !i?.cancel)
  const courierInput = { partner: w.courier_partner_id ?? '', lane: w.courier_lane_id ?? '', category: w.courier_category_id ?? '', weight: w.weight_kg ?? '', override: w.courier_override ?? '', reason: w.courier_reason ?? '' }
  const courier = quoteCourier(courierInput, tables, currency.digits, courierSaved)
  const extras = quoteExtras(w.extra_packing ?? [], w.extra_packing_manual ?? '', tables, currency.digits, extrasSaved)
  const quote = quoteOrder(active.map((i) => quoteItem(i, tables, currency.digits)), marginPercent, courier, extras)
  const extraLines = w.extra_packing ?? []
  const usedExtra = new Set(extraLines.map((p) => p?.packing_item_id))
  const hasProblems = Object.keys(errors).length > 0
  /** Reopen a collapsed panel after a submit that found problems inside it. */
  const revealIf = (...keys: (keyof OrderFormValues)[]) => (keys.some((k) => errors[k]) ? submitCount : 0)
  const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`
  void courierKey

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
            onUse={(c) => { setValue('customer_name', c.name, { shouldDirty: true }); if (c.address) setValue('address', c.address, { shouldDirty: true }) }} />}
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
                catalog && items[i]?.sellable_variant_id !== undefined
                  ? <ProductLine key={f.id} fieldKey={f.id} index={i} catalog={catalog} tables={tables} control={control} register={register} setValue={setValue} errors={errors} currency={currency}
                      canRemoveNow={active.length > 1 || !!items[i]?.cancel} onNeeds={setNeedsFor}
                      onRemove={() => (items[i]?.id ? setValue(`items.${i}.cancel`, true) : remove(i))} />
                  : <ItemCard key={f.id} stock={stock} index={i} tables={tables} control={control} register={register} setValue={setValue} errors={errors} currency={currency}
                      canRemoveNow={active.length > 1 || !!items[i]?.cancel}
                      onRemove={() => (items[i]?.id ? setValue(`items.${i}.cancel`, true) : remove(i))} />
              ))}
              {catalog && <ShortageNotice available={availability} lines={fields.flatMap((f, i) => (items[i]?.cancel || items[i]?.sellable_variant_id === undefined || items[i]?.id ? [] : [needs[f.id] ?? []]))} />}
              <div className="row-actions">
                {catalog && <button type="button" className="btn btn--add" onClick={() => append(blankProductItem(tables))}><Plus size={16} aria-hidden="true" />Add a product</button>}
                <button type="button" className={catalog ? 'btn btn--add btn--small' : 'btn btn--add'} onClick={() => append(blankItem(tables))}><Plus size={16} aria-hidden="true" />{catalog ? 'Add a custom garment (advanced)' : 'Add another item'}</button>
              </div>
            </fieldset>
            </div>
          </Panel>

          <Panel id="xp" title="Extra packing for this order" summary={extraLines.length ? plural(extraLines.length, 'line') : 'None'}
            reveal={revealIf('extra_packing', 'extra_packing_manual', 'extra_packing_reason')}
            aside={<InfoTip label="About extra packing">Packing used once for the whole order, such as the courier bag, however many items there are. Packing that goes with each item (tags, ziplock bags) is on the item. The margin is not added to extra packing.</InfoTip>}>
            <div className="stack">
            {extraLines.map((p, pi) => (
              <div key={pi} className="line-row">
                <Select label={`Extra packing item ${pi + 1}`} error={(errors.extra_packing?.[pi]?.packing_item_id as Err)?.message} {...register(`extra_packing.${pi}.packing_item_id`)}>
                  <option value="">Choose…</option>
                  {pick(tables, 'packing_items', p.packing_item_id, (r) => r.id === p.packing_item_id || (!usedExtra.has(String(r.id)) && r.per_order === true)).map((r) => <option key={r.id} value={r.id}>{name(r)}</option>)}
                </Select>
                <Field label={`Extra packing quantity ${pi + 1}`} inputMode="numeric" autoComplete="off" error={(errors.extra_packing?.[pi]?.quantity as Err)?.message} {...register(`extra_packing.${pi}.quantity`)} />
                <div className="line-row__end">
                  <button type="button" className="btn btn--icon btn--soft-danger" aria-label={`Remove extra packing ${pi + 1}`} title="Remove" onClick={() => setValue('extra_packing', extraLines.filter((_, j) => j !== pi), { shouldDirty: true })}><X size={16} aria-hidden="true" /></button>
                </div>
                {stock && p.packing_item_id && <span className="muted line-row__stock">In stock: {stock.get(stockKey({ ...blankKey('packing'), packing_item_id: p.packing_item_id })) ?? 0}</span>}
              </div>
            ))}
            <button type="button" className="btn btn--add btn--small" onClick={() => setValue('extra_packing', [...extraLines, { packing_item_id: '', quantity: '1' }], { shouldDirty: true })}><Plus size={14} aria-hidden="true" />Add extra packing</button>
            {(extras.part.state === 'missing' || extras.part.state === 'manual') && (
              <div className="manual-price">
                {extras.part.message && <p className="muted" role="status">{extras.part.message}</p>}
                <Field label={`Manual extra packing price (${currency.code})`} inputMode="decimal" autoComplete="off" error={errors.extra_packing_manual?.message} {...register('extra_packing_manual')} />
                {extras.part.state === 'manual' && <Field label="Reason for the manual extra packing price" autoComplete="off" error={errors.extra_packing_reason?.message} {...register('extra_packing_reason')} />}
              </div>
            )}
            {extraLines.length > 0 && <p>Extra packing: <strong>{extras.part.minor !== null ? money(extras.part.minor) : 'No price'}</strong>{extras.part.state === 'manual' ? ' (manual)' : ''}</p>}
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
              <Field label={`Manual courier charge (${currency.code}, optional)`} inputMode="decimal" autoComplete="off" placeholder="Blank = use the rate" error={errors.courier_override?.message} {...register('courier_override')} />
              {(w.courier_override ?? '').trim() !== '' && <Field label="Reason for the manual courier charge" autoComplete="off" error={errors.courier_reason?.message} {...register('courier_reason')} />}
            </div>
            <p role="status" aria-live="polite">
              {courier.status === 'ok'
                ? <>Courier charge: <strong>{money(courier.chargeMinor)}</strong>{courier.source === 'rate' && courier.extraKg !== undefined ? <span className="muted"> (first kg {money(courier.first ?? 0)} + {courier.extraKg} extra kg x {money(courier.additional ?? 0)})</span> : courier.source === 'override' ? <span className="muted"> (manual)</span> : <span className="muted"> (as saved)</span>}</>
                : <span className="muted">{courier.message}</span>}
            </p>
          </Panel>

          <section className="card totals" aria-labelledby="tot-title" role="status" aria-live="polite">
            <h2 id="tot-title">Totals <InfoTip label="About totals">{editing ? 'This order keeps the margin it was saved with.' : 'The margin is saved on the order when you create it.'}</InfoTip></h2>
            <dl className="totals__list">
              <div><dt>Subtotal ({active.length} {active.length === 1 ? 'item' : 'items'})</dt><dd>{money(quote.subtotal)}</dd></div>
              {extraLines.length > 0 && <div><dt>Extra packing</dt><dd>{money(quote.extras)}</dd></div>}
              <div><dt>Margin ({marginPercent}%)</dt><dd>{money(quote.margin)}</dd></div>
              <div><dt>Courier charge</dt><dd>{money(quote.courier)}</dd></div>
              <div className="totals__grand"><dt>Order total</dt><dd>{money(quote.total)}</dd></div>
            </dl>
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
