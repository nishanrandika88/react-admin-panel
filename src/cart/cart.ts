import { useSyncExternalStore } from 'react'

/** The cart is only what was picked; prices are always worked out afresh from the product. Kept in this browser. */
export interface CartLine { product_id: string; color_id: string; size_id: string; gsm_id: string; fabric_id: string; quantity: number }

const KEY = 'order-cart'
export const MAX_QUANTITY = 99
export const lineKey = (l: Omit<CartLine, 'quantity'>) => [l.product_id, l.color_id, l.size_id, l.gsm_id, l.fabric_id].join(':')
const clamp = (n: number) => Math.min(MAX_QUANTITY, Math.max(1, Math.trunc(n) || 1))

const listeners = new Set<() => void>()
let memory = ''          // used when storage is not available (private mode)
const read = (): string => { try { return localStorage.getItem(KEY) ?? '' } catch { return memory } }
let cache: { raw: string; lines: CartLine[] } = { raw: '', lines: [] }

export function cartLines(): CartLine[] {
  const raw = read()
  if (raw !== cache.raw) {
    let lines: CartLine[] = []
    try { const v: unknown = JSON.parse(raw || '[]'); if (Array.isArray(v)) lines = (v as CartLine[]).filter((l) => l && typeof l.product_id === 'string' && l.quantity > 0) } catch { /* a damaged cart starts empty */ }
    cache = { raw, lines }
  }
  return cache.lines
}

function write(lines: CartLine[]) {
  memory = lines.length ? JSON.stringify(lines) : ''
  try { if (memory) localStorage.setItem(KEY, memory); else localStorage.removeItem(KEY) } catch { /* kept in memory */ }
  listeners.forEach((f) => f())
}

export function addToCart(line: CartLine) {
  const key = lineKey(line), lines = cartLines()
  write(lines.some((l) => lineKey(l) === key)
    ? lines.map((l) => (lineKey(l) === key ? { ...l, quantity: clamp(l.quantity + line.quantity) } : l))
    : [...lines, { ...line, quantity: clamp(line.quantity) }])
}
export const setQuantity = (key: string, quantity: number) => write(cartLines().map((l) => (lineKey(l) === key ? { ...l, quantity: clamp(quantity) } : l)))
export const removeLine = (key: string) => write(cartLines().filter((l) => lineKey(l) !== key))
export const clearCart = () => write([])

const subscribe = (f: () => void) => {
  listeners.add(f); window.addEventListener('storage', f)          // another tab changed it
  return () => { listeners.delete(f); window.removeEventListener('storage', f) }
}
export const useCart = () => useSyncExternalStore(subscribe, cartLines)
