import { parseToMinor } from '../lib/money'
import type { ItemStatus } from './types'

/**
 * The order-total rule (docs/DECISIONS.md, Part 3), mirrored by the SQL triggers in 20261212000800_order_pricing.sql:
 *   subtotal    = sum of item prices, excluding Cancelled items
 *   margin      = subtotal x the margin % saved on the order (half-up, integer math)
 *   order total = subtotal + margin + courier charge
 * Integer minor units only. (The old rule, subtotal + courier, still applies to orders created before pricing, whose margin is 0.)
 */
export function itemsTotal(items: { price_minor: number; status?: ItemStatus }[]): number {
  return items.reduce((sum, i) => (i.status === 'cancelled' ? sum : sum + i.price_minor), 0)
}
export const orderTotal = (subtotalMinor: number, marginMinorAmt: number, courierMinor: number): number => subtotalMinor + marginMinorAmt + courierMinor

export const MAX_MINOR = 10_000_000_000 // sanity cap, same as the DB check

/** Parses a money input to minor units; null when blank/invalid/negative/too large. */
export function parseMoney(input: string, minorDigits: number): number | null {
  const v = parseToMinor(input, minorDigits)
  return v === null || v > MAX_MINOR ? null : v
}

/** Minor units -> editable input text ("250000", 2 -> "2500.00"). String math, no floats. */
export function minorToInput(minor: number, minorDigits: number): string {
  if (minorDigits === 0) return String(minor)
  const s = String(minor).padStart(minorDigits + 1, '0')
  return `${s.slice(0, -minorDigits)}.${s.slice(-minorDigits)}`
}
