import { Image as ImageIcon, Minus, Plus, ShoppingCart } from 'lucide-react'
import { useState } from 'react'
import { formatMinor } from '../lib/money'
import type { Tables } from '../orders/quote'
import type { Costs, Margin } from '../pricing/pricing'
import type { CatalogProduct } from '../pricing/types'
import { specText } from '../reference/specs'
import { useSignedUrls } from '../products/api'
import { addToCart, MAX_QUANTITY } from './cart'
import { choicePrice, type Choice } from './items'
import { Modal } from './Modal'

/** Colours are only names here, so a swatch without a picture uses the closest CSS colour, else a neutral dot. */
const swatchColor = (name: string) => {
  const css = name.toLowerCase().replace(/\s+/g, '')
  const known: Record<string, string> = { applegreen: '#8db600', bottlegreen: '#006a4e', royalblue: '#4169e1', navyblue: '#1f2a5c', offwhite: '#f5f1e8', ash: '#b2beb5', charcoal: '#36454f' }
  return known[css] ?? (typeof CSS !== 'undefined' && CSS.supports?.('color', css) ? css : '#d4d4d8')
}

const AXES = [
  { key: 'color_id', ids: 'color_ids', table: 'colors', title: 'Colour' },
  { key: 'size_id', ids: 'size_ids', table: 'sizes', title: 'Size' },
  { key: 'gsm_id', ids: 'gsm_ids', table: 'gsm_options', title: 'GSM' },
  { key: 'fabric_id', ids: 'fabric_ids', table: 'fabrics', title: 'Fabric' },
] as const

export function ProductPopup({ product: p, tables, costs, margin, currency, onClose, onAdded }: {
  product: CatalogProduct; tables: Tables; costs: Costs; margin: Margin; currency: { code: string; digits: number }; onClose: () => void; onAdded: () => void
}) {
  const [choice, setChoice] = useState<Choice>({ color_id: p.color_id, size_id: p.size_id, gsm_id: p.gsm_id, fabric_id: p.fabric_id })
  const [quantity, setQuantity] = useState(1)
  const urls = useSignedUrls([p.image_path, ...Object.values(p.color_images)].filter((x): x is string => !!x))
  const path = p.color_images[choice.color_id] ?? p.image_path
  const url = path ? urls.data?.[path] : undefined
  const { price, below } = choicePrice(p, choice, tables, costs, margin)
  const nameIn = (table: string, id: string) => { const r = tables[table]?.find((x) => x.id === id); return String(r?.name ?? r?.label ?? '?') }
  const money = (n: number) => formatMinor(n, currency.code, currency.digits)

  const type = `${nameIn('product_variants', p.variant_id)} ${nameIn('products', p.product_id)}`
  const packing = p.packing.map((x) => { const it = tables.packing_items?.find((r) => r.id === x.packing_item_id); return it ? `${String(it.group_name ?? it.name)}${x.quantity > 1 ? ` × ${x.quantity}` : ''}` : null }).filter(Boolean)
  const facts: [string, string][] = [
    ['Type', type],
    ...(specText(tables, choice.gsm_id, choice.fabric_id) ? [['Fabric', specText(tables, choice.gsm_id, choice.fabric_id)] as [string, string]] : []),
    ['Print', p.prints.length ? p.prints.map((x) => `${nameIn('print_sizes', x.print_size_id)} ${nameIn('print_locations', x.print_location_id)}`).join(', ') : 'Plain'],
    ...(packing.length ? [['Packing', packing.join(', ')] as [string, string]] : []),
  ]

  return (
    <Modal label={p.name} onClose={onClose} className="product-popup">
      <div className="product-popup__pic">
        {url ? <img key={path} src={url} alt={`${p.name}, ${nameIn('colors', choice.color_id)}`} />
          : <div className="artwork__empty"><ImageIcon size={48} aria-hidden="true" /><span>{path ? 'Loading…' : 'No picture'}</span></div>}
      </div>
      <div className="product-popup__details">
        <div className="product-popup__scroll">
          <header>
            <p className="product-popup__eyebrow">{type}</p>
            <h2>{p.name}</h2>
            <p className="product-popup__price" aria-live="polite">{money(price)}</p>
            {below && <p className="field__error">This price is below the cost, so the order will not save with it.</p>}
          </header>
          <div className="product-popup__options">
          {AXES.map((a) => {
            const offered = (tables[a.table] ?? []).filter((r) => p[a.ids].includes(r.id)).sort((x, y) => Number(x.sort_order ?? 0) - Number(y.sort_order ?? 0))
            const swatch = a.key === 'color_id'
            if (offered.every((r) => r.is_none === true)) return null        // nothing to choose for this category
            return (
              <fieldset key={a.key} className={`option option--${swatch ? 'colour' : a.key === 'size_id' ? 'size' : 'pill'}`}>
                <legend>{a.title} <span>{nameIn(a.table, choice[a.key])}</span></legend>
                <div className="option__list">
                  {offered.map((r) => {
                    const label = String(r.name ?? r.label)
                    const thumb = swatch && p.color_images[r.id] ? urls.data?.[p.color_images[r.id]!] : undefined
                    return (
                      <label key={r.id} className="option__item" title={swatch ? label : undefined}>
                        <input type="radio" className="sr-only" name={`popup-${a.key}`} checked={choice[a.key] === r.id} onChange={() => setChoice((c) => ({ ...c, [a.key]: r.id }))} />
                        {swatch ? (
                          <span className="option__face">
                            {thumb ? <img src={thumb} alt="" /> : <span className="option__dot" style={{ background: swatchColor(label) }} />}
                            <span className="sr-only">{label}</span>
                          </span>
                        ) : <span className="option__face">{label}</span>}
                      </label>
                    )
                  })}
                </div>
              </fieldset>
            )
          })}
          </div>
          <section className="product-popup__facts" aria-label="Product details">
            <h3>Product details</h3>
            <dl>{facts.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
          </section>
        </div>
        <div className="product-popup__foot">
          <div className="stepper" role="group" aria-label="Quantity">
            <button type="button" className="btn btn--icon" aria-label="One fewer" disabled={quantity <= 1} onClick={() => setQuantity(quantity - 1)}><Minus size={14} aria-hidden="true" /></button>
            <output>{quantity}</output>
            <button type="button" className="btn btn--icon" aria-label="One more" disabled={quantity >= MAX_QUANTITY} onClick={() => setQuantity(quantity + 1)}><Plus size={14} aria-hidden="true" /></button>
          </div>
          <button type="button" className="btn btn--primary product-popup__add" onClick={() => { addToCart({ product_id: p.id, ...choice, quantity }); onAdded() }}><ShoppingCart size={18} aria-hidden="true" />Add to cart{quantity > 1 && <span> · {money(price * quantity)}</span>}</button>
        </div>
      </div>
    </Modal>
  )
}
