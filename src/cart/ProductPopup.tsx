import { Image as ImageIcon, Minus, Plus, ShoppingCart } from 'lucide-react'
import { useState } from 'react'
import { formatMinor } from '../lib/money'
import type { Tables } from '../orders/quote'
import type { Costs, Margin } from '../pricing/pricing'
import type { CatalogProduct } from '../pricing/types'
import { useSignedUrls } from '../products/api'
import { addToCart, MAX_QUANTITY } from './cart'
import { choicePrice, type Choice } from './items'
import { Modal } from './Modal'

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

  return (
    <Modal label={p.name} onClose={onClose} className="product-popup">
      <div className="product-popup__pic">
        {url ? <img key={path} src={url} alt={`${p.name}, ${nameIn('colors', choice.color_id)}`} />
          : <div className="artwork__empty"><ImageIcon size={48} aria-hidden="true" /><span>{path ? 'Loading…' : 'No picture'}</span></div>}
      </div>
      <div className="product-popup__details">
        <h2>{p.name}</h2>
        {p.prints.length > 0 && <p className="muted">{p.prints.map((x) => `${nameIn('print_sizes', x.print_size_id)} print, ${nameIn('print_locations', x.print_location_id)}`).join(' · ')}</p>}
        <p className="product-popup__price" aria-live="polite">{money(price)}</p>
        {below && <p className="field__error">This price is below the cost, so the order will not save with it.</p>}
        {AXES.map((a) => {
          const offered = (tables[a.table] ?? []).filter((r) => p[a.ids].includes(r.id)).sort((x, y) => Number(x.sort_order ?? 0) - Number(y.sort_order ?? 0))
          return (
            <fieldset key={a.key} className="ticks">
              <legend>{a.title}</legend>
              {offered.map((r) => (
                <label key={r.id} className="ticks__item">
                  <input type="radio" name={`popup-${a.key}`} checked={choice[a.key] === r.id} onChange={() => setChoice((c) => ({ ...c, [a.key]: r.id }))} />
                  <span>{String(r.name ?? r.label)}</span>
                </label>
              ))}
            </fieldset>
          )
        })}
        <div className="product-popup__foot">
          <div className="stepper" role="group" aria-label="Quantity">
            <button type="button" className="btn btn--icon" aria-label="One fewer" disabled={quantity <= 1} onClick={() => setQuantity(quantity - 1)}><Minus size={14} aria-hidden="true" /></button>
            <output>{quantity}</output>
            <button type="button" className="btn btn--icon" aria-label="One more" disabled={quantity >= MAX_QUANTITY} onClick={() => setQuantity(quantity + 1)}><Plus size={14} aria-hidden="true" /></button>
          </div>
          <button type="button" className="btn btn--primary" onClick={() => { addToCart({ product_id: p.id, ...choice, quantity }); onAdded() }}><ShoppingCart size={16} aria-hidden="true" />Add to cart</button>
        </div>
      </div>
    </Modal>
  )
}
