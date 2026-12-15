import { ORDER_STATUSES, type OrderStatus, type PaymentType } from './types'

export const PAGE_SIZE = 20
export const SORT_COLUMNS = ['ordered_date', 'display_id', 'customer_name', 'status', 'order_total_minor'] as const
export type SortColumn = (typeof SORT_COLUMNS)[number]

export interface ListParams {
  q: string
  customer: string
  status: OrderStatus | ''
  payment: PaymentType | ''
  from: string
  to: string
  sort: SortColumn
  dir: 'asc' | 'desc'
  page: number
}

export const DEFAULT_PARAMS: ListParams = { q: '', customer: '', status: '', payment: '', from: '', to: '', sort: 'ordered_date', dir: 'desc', page: 1 }

const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s))

/** URL query string -> safe list params. Anything unrecognised falls back to the default. */
export function parseListParams(sp: URLSearchParams): ListParams {
  const get = (k: string) => sp.get(k) ?? ''
  const status = get('status')
  const payment = get('payment')
  const sort = get('sort')
  const page = Number.parseInt(get('page'), 10)
  return {
    q: get('q').slice(0, 80),
    customer: get('customer').slice(0, 80),
    status: (ORDER_STATUSES as readonly string[]).includes(status) ? (status as OrderStatus) : '',
    payment: payment === 'paid' || payment === 'cod' ? payment : '',
    from: isDate(get('from')) ? get('from') : '',
    to: isDate(get('to')) ? get('to') : '',
    sort: (SORT_COLUMNS as readonly string[]).includes(sort) ? (sort as SortColumn) : DEFAULT_PARAMS.sort,
    dir: get('dir') === 'asc' ? 'asc' : 'desc',
    page: Number.isSafeInteger(page) && page > 0 ? page : 1,
  }
}

/** Only non-default values go in the URL. */
export function toSearchParams(p: ListParams): URLSearchParams {
  const sp = new URLSearchParams()
  for (const k of ['q', 'customer', 'status', 'payment', 'from', 'to'] as const) if (p[k]) sp.set(k, p[k])
  if (p.sort !== DEFAULT_PARAMS.sort) sp.set('sort', p.sort)
  if (p.dir !== DEFAULT_PARAMS.dir) sp.set('dir', p.dir)
  if (p.page > 1) sp.set('page', String(p.page))
  return sp
}

/**
 * Makes free text safe to embed in a PostgREST `ilike` pattern inside `or(...)`: characters that are filter
 * syntax (, ( ) " \ : *) or LIKE wildcards (% _) become spaces. Returns '' when nothing searchable remains.
 */
export function cleanSearchText(raw: string): string {
  return raw.replace(/[,()"\\:*%_]/g, ' ').replace(/\s+/g, ' ').trim()
}

/** The `or` filter for the main search box: order ID, customer, contact number or tracking number. */
export function searchFilter(raw: string): string | null {
  const t = cleanSearchText(raw)
  if (!t) return null
  const v = `"*${t}*"`
  return ['display_id', 'customer_name', 'contact_number', 'tracking_number'].map((c) => `${c}.ilike.${v}`).join(',')
}

/** Date-range problem to show before querying (null = fine). */
export const rangeError = (p: Pick<ListParams, 'from' | 'to'>): string | null =>
  p.from && p.to && p.from > p.to ? 'The start date is after the end date.' : null
