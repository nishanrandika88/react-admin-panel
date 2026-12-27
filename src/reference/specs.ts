/** What each category uses: its own sizes, and whether it has a GSM and a fabric at all. */
import type { Row } from './api'

type Tables = Record<string, Row[]>
export type Spec = 'gsm_options' | 'fabrics'
const FLAG: Record<Spec, 'needs_gsm' | 'needs_fabric'> = { gsm_options: 'needs_gsm', fabrics: 'needs_fabric' }

const category = (t: Tables, productId: string) => t.products?.find((r) => r.id === productId)

/** The category of a type. */
export const categoryOf = (t: Tables, variantId: string): string => String(t.product_variants?.find((r) => r.id === variantId)?.product_id ?? '')

/** The "N/A" entry that stands for "this item has no GSM / fabric". */
export const noneId = (t: Tables, table: Spec): string => t[table]?.find((r) => r.is_none === true)?.id ?? ''

export const needsSpec = (t: Tables, table: Spec, productId: string): boolean => category(t, productId)?.[FLAG[table]] !== false

/** Shown when the category needs it, or when something real is already recorded. */
export const showSpec = (t: Tables, table: Spec, productId: string, current = ''): boolean =>
  needsSpec(t, table, productId) || (current !== '' && current !== noneId(t, table))

/** What the field holds after the category changes. */
export const specFor = (t: Tables, table: Spec, productId: string, current: string): string =>
  !needsSpec(t, table, productId) ? noneId(t, table) : current === noneId(t, table) ? '' : current

export function sizeFits(t: Tables, productId: string, sizeId: string): boolean {
  const ids = (category(t, productId)?.size_ids as string[] | undefined) ?? []
  return ids.length === 0 || ids.includes(sizeId)
}

/** "190 GSM · Cotton", leaving out what the item does not have. */
export function specText(t: Tables, gsmId: string | null, fabricId: string | null): string {
  const gsm = t.gsm_options?.find((r) => r.id === gsmId), fabric = t.fabrics?.find((r) => r.id === fabricId)
  return [gsmId && !gsm?.is_none ? `${String(gsm?.label ?? '?')} GSM` : '', fabricId && !fabric?.is_none ? String(fabric?.name ?? '?') : ''].filter(Boolean).join(' · ')
}
