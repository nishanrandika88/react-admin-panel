import { Image as ImageIcon, Minus, Plus, ShoppingCart, Trash2 } from 'lucide-react'
import { formatMinor } from '../lib/money'
import type { Tables } from '../orders/quote'
import type { Costs, Margin } from '../pricing/pricing'
import type { CatalogProduct } from '../pricing/types'
import { specText } from '../reference/specs'
import { useSignedUrls } from '../products/api'
import { clearCart, lineKey, MAX_QUANTITY, removeLine, setQuantity, useCart, type CartLine } from './cart'
import { choicePrice, stillOffered } from './items'
import { Modal } from './Modal'

export function CartPopup({ products, tables, costs, margin, currency, onClose, onProceed }: {
  products: CatalogProduct[]; tables: Tables; costs: Costs; margin: Margin; currency: { code: string; digits: number }; onClose: () => void; onProceed: () => void
}) {
  const lines = useCart()
  const money = (n: number) => formatMinor(n, currency.code, currency.digits)
  const nameIn = (table: string, id: string) => { const r = tables[table]?.find((x) => x.id === id); return String(r?.name ?? r?.label ?? '?') }
  const picture = (l: CartLine, p?: CatalogProduct) => p?.color_images[l.color_id] ?? p?.image_path ?? null
  const rows = lines.map((l) => {
    const p = products.find((x) => x.id === l.product_id)
    return { l, p, path: picture(l, p), quote: stillOffered(p, l) ? choicePrice(p, l, tables, costs, margin) : null }
  })
  const urls = useSignedUrls(rows.map((r) => r.path).filter((x): x is string => !!x))
  const items = rows.reduce((n, r) => n + (r.quote ? r.l.quantity : 0), 0)
  const total = rows.reduce((n, r) => n + (r.quote ? r.quote.price * r.l.quantity : 0), 0)

  return (
    <Modal label="Cart" onClose={onClose} className="cart-popup">
      <h2 className="cart-popup__title">Cart {items > 0 && <span className="badge">{items}</span>}</h2>
      {rows.length === 0 ? <div className="cart-empty"><ShoppingCart size={36} aria-hidden="true" /><p>The cart is empty. Open a product and add it.</p></div> : (
        <ul className="cart-list">
          {rows.map(({ l, p, path, quote }) => {
            const key = lineKey(l), name = p?.name ?? 'Product no longer available'
            const url = path ? urls.data?.[path] : undefined
            return (
              <li key={key} className="cart-line">
                <div className="cart-line__pic">{url ? <img src={url} alt="" /> : <ImageIcon size={20} aria-hidden="true" />}</div>
                <div className="cart-line__what">
                  <strong>{name}</strong>
                  <span className="muted">{nameIn('colors', l.color_id)} · {nameIn('sizes', l.size_id)}{specText(tables, l.gsm_id, l.fabric_id) && ` · ${specText(tables, l.gsm_id, l.fabric_id)}`}</span>
                  {quote ? <span className="muted">{money(quote.price)} each</span> : <span className="field__error">No longer offered. It will not be added to the order.</span>}
                </div>
                <div className="stepper" role="group" aria-label={`Quantity of ${name}`}>
                  <button type="button" className="btn btn--icon" aria-label="One fewer" disabled={l.quantity <= 1} onClick={() => setQuantity(key, l.quantity - 1)}><Minus size={14} aria-hidden="true" /></button>
                  <output>{l.quantity}</output>
                  <button type="button" className="btn btn--icon" aria-label="One more" disabled={l.quantity >= MAX_QUANTITY} onClick={() => setQuantity(key, l.quantity + 1)}><Plus size={14} aria-hidden="true" /></button>
                </div>
                <strong className="cart-line__sum">{quote ? money(quote.price * l.quantity) : '—'}</strong>
                <button type="button" className="btn btn--icon btn--soft-danger" aria-label={`Remove ${name}`} onClick={() => removeLine(key)}><Trash2 size={14} aria-hidden="true" /></button>
              </li>
            )
          })}
        </ul>
      )}
      {rows.length > 0 && (
        <div className="cart-popup__foot">
          <p>Subtotal ({items} {items === 1 ? 'item' : 'items'}) <strong>{money(total)}</strong></p>
          <div className="row-actions">
            <button type="button" className="btn" onClick={clearCart}>Empty cart</button>
            <button type="button" className="btn btn--primary" disabled={items === 0} onClick={onProceed}>Proceed to order</button>
          </div>
        </div>
      )}
    </Modal>
  )
}
