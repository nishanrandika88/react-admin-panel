import { useQuery } from '@tanstack/react-query'
import { getSupabase } from '../lib/supabase'
import { ORDER_STATUSES, type OrderStatus } from '../orders/types'

export type StatusCounts = Record<OrderStatus, number>

/** Counts come from the database (dashboard_counts), under the caller's own row-level security. Missing statuses are 0. */
export function toStatusCounts(raw: unknown): StatusCounts {
  const src = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  return Object.fromEntries(ORDER_STATUSES.map((s) => [s, Math.max(0, Number(src[s] ?? 0) || 0)])) as StatusCounts
}

export const useStatusCounts = () => useQuery({
  queryKey: ['orders', 'dashboard-counts'],
  queryFn: async () => {
    const { data, error } = await getSupabase().rpc('dashboard_counts')
    if (error) throw new Error('Could not load order counts. Check your connection and try again.')
    return toStatusCounts(data)
  },
})

export interface Top { name: string; units: number }
export interface Totals { orders: number; items: number; sales_minor: number; profit_minor: number | null }
export interface Report {
  period: Totals & { uncosted_units: number | null; return_courier_minor: number | null }
  previous: Totals
  months: { month: string; orders: number; items: number; sales_minor: number; profit_minor: number | null }[]
  days: { day: string; orders: number; items: number; sales_minor: number; profit_minor: number | null }[]
  designs: Top[]; colors: Top[]; sizes: Top[]; products: Top[]; places: Top[]
}

const num = (v: unknown) => Number(v ?? 0) || 0
const numOrNull = (v: unknown) => (v === null || v === undefined ? null : num(v))
/** Profit uses average stock costs, so it can arrive with a fraction of a minor unit. */
const whole = (v: unknown) => (v === null || v === undefined ? null : Math.round(num(v)))
const totals = (r: Record<string, unknown> | undefined): Totals => ({ orders: num(r?.orders), items: num(r?.items), sales_minor: num(r?.sales_minor), profit_minor: whole(r?.profit_minor) })
const tops = (v: unknown): Top[] => (Array.isArray(v) ? v : []).map((x: Record<string, unknown>) => ({ name: String(x.name ?? '?'), units: num(x.units) }))

/** Sales, profit and best sellers from the database (dashboard_report) for one date range, plus the same number of days before it. */
export function toReport(raw: unknown): Report {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const period = (r.period ?? {}) as Record<string, unknown>
  return {
    period: { ...totals(period), uncosted_units: numOrNull(period.uncosted_units), return_courier_minor: numOrNull(period.return_courier_minor) },
    previous: totals(r.previous as Record<string, unknown> | undefined),
    months: (Array.isArray(r.months) ? r.months : []).map((m: Record<string, unknown>) => ({ month: String(m.month).slice(0, 10), orders: num(m.orders), items: num(m.items), sales_minor: num(m.sales_minor), profit_minor: numOrNull(m.profit_minor) })),
    days: (Array.isArray(r.days) ? r.days : []).map((d: Record<string, unknown>) => ({ day: String(d.day).slice(0, 10), orders: num(d.orders), items: num(d.items), sales_minor: num(d.sales_minor), profit_minor: numOrNull(d.profit_minor) })),
    designs: tops(r.designs), colors: tops(r.colors), sizes: tops(r.sizes), products: tops(r.products), places: tops(r.places),
  }
}

export const useReport = (from: string, to: string) => useQuery({
  queryKey: ['orders', 'dashboard-report', from, to],
  queryFn: async () => {
    const { data, error } = await getSupabase().rpc('dashboard_report', { p_from: from, p_to: to, p_months: 12 })
    if (error) throw new Error('Could not load the sales figures. Check your connection and try again.')
    return toReport(data)
  },
})

export interface OpenOrder { id: string; display_id: string; customer_name: string; status: OrderStatus; ordered_date: string; order_total_minor: number; currency_code: string; currency_minor_digits: number }
export const OPEN_COUNT = 8
export const OPEN_STATUSES: OrderStatus[] = ['new', 'in_progress', 'ready', 'dispatched']

/** Orders that are not finished yet (not completed, not cancelled), oldest first. */
export const useOpenOrders = () => useQuery({
  queryKey: ['orders', 'dashboard-open'],
  queryFn: async (): Promise<OpenOrder[]> => {
    const { data, error } = await getSupabase().from('orders')
      .select('id,display_id,customer_name,status,ordered_date,order_total_minor,currency_code,currency_minor_digits')
      .in('status', OPEN_STATUSES).order('ordered_date', { ascending: true }).order('created_at', { ascending: true }).limit(OPEN_COUNT)
    if (error) throw new Error('Could not load open orders. Check your connection and try again.')
    return (data as OpenOrder[]).map((o) => ({ ...o, order_total_minor: Number(o.order_total_minor), currency_minor_digits: Number(o.currency_minor_digits) }))
  },
})
