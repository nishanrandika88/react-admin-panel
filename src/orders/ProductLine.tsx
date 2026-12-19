import { Trash2 } from 'lucide-react'
import { useEffect, useId, useState, type ReactNode } from 'react'
import { useWatch, type Control, type FieldErrors, type UseFormRegister, type UseFormSetValue } from 'react-hook-form'
import { Field } from '../components/Field'
import { InfoTip } from '../components/InfoTip'
import { formatMinor } from '../lib/money'
import type { Design, SellableProduct, SellableVariant } from '../products/api'
import { activeRecipe, resolveVariant, shortages, type Need, type Recipe, type RecipeLine } from '../products/resolve'
import type { Row } from '../reference/api'
import { quoteItem, type Part, type Tables } from './quote'
import type { ItemFormValues, OrderFormValues } from './validation'

export interface ProductCatalog { designs: Design[]; products: SellableProduct[]; variants: SellableVariant[]; recipes: Recipe[]; lines: RecipeLine[] }

const nm = (r: Row | undefined) => String(r?.name ?? r?.label ?? '—')
type Err = { message?: string } | undefined

function Pick({ label, value, onChange, disabled, children, error }: { label: string; value: string; onChange: (v: string) => void; disabled?: boolean; children: ReactNode; error?: string }) {
  const id = useId()
  return (
    <div className="field">
      <div className="field__label"><label htmlFor={id}>{label}</label></div>
      <select id={id} value={value} disabled={disabled} aria-invalid={error ? true : undefined} onChange={(e) => onChange(e.target.value)}>{children}</select>
      {error && <div className="field__error">{error}</div>}
    </div>
  )
}

/** Tells the shop what is short before the order is saved. Never blocks the order. */
export function ShortageNotice({ lines, available }: { lines: Need[][]; available: Map<string, number> | undefined }) {
  if (!available) return null
  const short = shortages(lines, available)
  if (short.length === 0) return null
  return (
    <p className="notice" role="status">
      <strong>Not enough in stock:</strong> {short.map((s) => `${s.label} (need ${s.needed}, available ${Math.max(s.available, 0)})`).join('; ')}.
      You can still save the order; it will be waiting for stock.
    </p>
  )
}

export function ProductLine({ index, catalog, tables, control, register, setValue, errors, currency, onRemove, canRemoveNow, onNeeds, fieldKey }: {
  index: number; catalog: ProductCatalog; tables: Tables; control: Control<OrderFormValues>; register: UseFormRegister<OrderFormValues>
  setValue: UseFormSetValue<OrderFormValues>; errors: FieldErrors<OrderFormValues>; currency: { code: string; digits: number }
  onRemove: () => void; canRemoveNow: boolean; onNeeds: (key: string, needs: Need[]) => void; fieldKey: string
}) {
  const item = useWatch({ control, name: `items.${index}` }) as ItemFormValues
  const saved = !!item.id
  const money = (n: number) => formatMinor(n, currency.code, currency.digits)
  const err = (k: keyof ItemFormValues) => (errors.items?.[index]?.[k] as Err)?.message
  const current = catalog.variants.find((v) => v.id === item.sellable_variant_id)
  const currentProduct = catalog.products.find((p) => p.id === current?.sellable_product_id)
  const [designId, setDesignId] = useState(currentProduct?.design_id ?? '')
  const [productId, setProductId] = useState(currentProduct?.id ?? '')
  const [colorId, setColorId] = useState(current?.color_id ?? '')
  const [sizeId, setSizeId] = useState(current?.size_id ?? '')

  const orderable = catalog.products.filter((p) => !p.archived_at && activeRecipe(catalog.recipes, p.id))
  const designs = catalog.designs.filter((d) => !d.archived_at && orderable.some((p) => p.design_id === d.id))
  const products = orderable.filter((p) => p.design_id === designId)
  const variants = catalog.variants.filter((v) => !v.archived_at && v.sellable_product_id === productId)
  const colors = [...new Set(variants.map((v) => v.color_id))]
  const sizes = variants.filter((v) => v.color_id === colorId).map((v) => v.size_id)
  const chosen = variants.find((v) => v.color_id === colorId && v.size_id === sizeId)

  const resolved = (() => {
    if (saved || !chosen) return null
    const product = catalog.products.find((p) => p.id === chosen.sellable_product_id)!
    const design = catalog.designs.find((d) => d.id === product.design_id)!
    return resolveVariant(chosen, product, design, catalog.recipes, catalog.lines, tables)
  })()
  const resolvedKey = JSON.stringify(resolved)

  // writing the resolved fields into the form so the existing price preview and validation work unchanged
  useEffect(() => {
    if (saved) return
    if (!chosen || !resolved?.ok) { setValue(`items.${index}.sellable_variant_id`, ''); onNeeds(fieldKey, []); return }
    const keep = chosen.id === item.sellable_variant_id
    for (const [k, val] of Object.entries(resolved.patch)) {
      if (k === 'print_location_id' && keep) continue
      setValue(`items.${index}.${k}` as `items.${number}.size_id`, val as never, { shouldDirty: true })
    }
    setValue(`items.${index}.sellable_variant_id`, chosen.id, { shouldDirty: true })
    onNeeds(fieldKey, resolved.needs)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resolvedKey])

  const problem = resolved && !resolved.ok ? resolved.message : null
  const q = quoteItem(item, tables, currency.digits)
  const locations = (tables.print_locations ?? []).filter((l) => !l.archived_at && l.print_size_id === item.print_size_id)
  const manual = (key: 'tshirt_manual' | 'print_manual' | 'packaging_manual', label: string, part: Part) =>
    (part.state === 'missing' || part.state === 'manual') && (
      <div className="manual-price">
        {part.message && <p className="muted" role="status">{part.message}</p>}
        <Field label={`${label} (${currency.code})`} inputMode="decimal" autoComplete="off" placeholder="0.00" error={err(key)} {...register(`items.${index}.${key}`)} />
      </div>
    )

  if (item.cancel) {
    return (
      <fieldset className="card item-card item-card--cancelled">
        <legend>Item {index + 1} — will be cancelled when you save</legend>
        <p className="muted">{currentProduct?.name ?? 'Product'}. Cancelled items stay in the order history, give their stock back and no longer count towards the total.</p>
        <button type="button" className="btn" onClick={() => setValue(`items.${index}.cancel`, false)}>Keep this item</button>
      </fieldset>
    )
  }
  return (
    <fieldset className="card item-card">
      <legend>Item {index + 1}</legend>
      {saved ? (
        <p>{currentProduct?.name ?? 'Product'} · {current ? `${nm(tables.colors?.find((c) => c.id === current.color_id))} · ${nm(tables.sizes?.find((s) => s.id === current.size_id))}` : ''}{current && <> · <span className="muted">{current.sku}</span></>}
          <br /><span className="muted">A saved product line cannot be edited. Cancel it and add a new one to change it.</span></p>
      ) : (
        <>
          <div className="form-grid form-grid--3">
            <Pick label="Design" value={designId} error={err('sellable_variant_id')} onChange={(v) => { setDesignId(v); setProductId(''); setColorId(''); setSizeId('') }}>
              <option value="">{designs.length ? 'Choose a design…' : 'No design is ready to order yet'}</option>
              {designs.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </Pick>
            <Pick label="Product" value={productId} disabled={!designId} onChange={(v) => { setProductId(v); setColorId(''); setSizeId('') }}>
              <option value="">{designId ? 'Choose a product…' : 'Choose a design first'}</option>
              {products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </Pick>
            <Pick label="Colour" value={colorId} disabled={!productId} onChange={(v) => { setColorId(v); setSizeId('') }}>
              <option value="">{productId ? 'Choose a colour…' : 'Choose a product first'}</option>
              {colors.map((c) => <option key={c} value={c}>{nm(tables.colors?.find((x) => x.id === c))}</option>)}
            </Pick>
            <Pick label="Size" value={sizeId} disabled={!colorId} onChange={setSizeId}>
              <option value="">{colorId ? 'Choose a size…' : 'Choose a colour first'}</option>
              {sizes.map((s) => <option key={s} value={s}>{nm(tables.sizes?.find((x) => x.id === s))}</option>)}
            </Pick>
            {item.print_size_id && (
              <Pick label="Print location" value={item.print_location_id} error={err('print_location_id')} onChange={(v) => setValue(`items.${index}.print_location_id`, v, { shouldDirty: true })}>
                <option value="">Choose a location…</option>
                {locations.map((l) => <option key={l.id} value={l.id}>{nm(l)}</option>)}
              </Pick>
            )}
          </div>
          {problem && <p role="alert" className="form-error">{problem}</p>}
          {productId && variants.length === 0 && <p className="muted" role="status">This product has no colours and sizes yet. An administrator adds them on the Products page.</p>}
        </>
      )}
      {(saved || (chosen && resolved?.ok)) && (
        <div className="totals totals--item" aria-live="polite">
          <dl className="totals__list">
            <div><dt>Garment</dt><dd>{q.tshirt.minor !== null ? money(q.tshirt.minor) : q.tshirt.state === 'incomplete' ? '—' : 'No price'}{q.tshirt.state === 'manual' ? ' (manual)' : ''}</dd></div>
            <div><dt>Print</dt><dd>{q.print.minor !== null ? money(q.print.minor) : q.print.state === 'incomplete' ? '—' : 'No price'}{q.print.state === 'manual' ? ' (manual)' : ''}</dd></div>
            <div><dt>Packaging</dt><dd>{q.packaging.minor !== null ? money(q.packaging.minor) : q.packaging.state === 'incomplete' ? '—' : 'No price'}{q.packaging.state === 'manual' ? ' (manual)' : ''}</dd></div>
            <div className="totals__grand"><dt>Item price <InfoTip label="About the item price">Garment + print + packaging from the Price list. The margin is added to the order total.</InfoTip></dt><dd>{q.subtotal !== null ? money(q.subtotal) : 'Not complete yet'}</dd></div>
          </dl>
        </div>
      )}
      {!saved && manual('tshirt_manual', 'Manual garment price', q.tshirt)}
      {!saved && manual('print_manual', 'Manual print price', q.print)}
      {!saved && manual('packaging_manual', 'Manual packaging price', q.packaging)}
      {!saved && (q.tshirt.state === 'manual' || q.print.state === 'manual' || q.packaging.state === 'manual') && <Field label="Reason for the manual price" autoComplete="off" error={err('manual_reason')} {...register(`items.${index}.manual_reason`)} />}
      <button type="button" className="btn btn--small btn--soft-danger item-card__remove" onClick={onRemove} disabled={!canRemoveNow}>
        <Trash2 size={14} aria-hidden="true" />{saved ? `Cancel item ${index + 1}` : `Remove item ${index + 1}`}
      </button>
    </fieldset>
  )
}
