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

export interface RecentOrder { id: string; display_id: string; customer_name: string; status: OrderStatus; order_total_minor: number; currency_code: string; currency_minor_digits: number; updated_at: string }

export const RECENT_COUNT = 6

export const useRecentOrders = () => useQuery({
  queryKey: ['orders', 'dashboard-recent'],
  queryFn: async (): Promise<RecentOrder[]> => {
    const { data, error } = await getSupabase().from('orders')
      .select('id,display_id,customer_name,status,order_total_minor,currency_code,currency_minor_digits,updated_at')
      .order('updated_at', { ascending: false }).limit(RECENT_COUNT)
    if (error) throw new Error('Could not load recent orders. Check your connection and try again.')
    return (data as RecentOrder[]).map((o) => ({ ...o, order_total_minor: Number(o.order_total_minor), currency_minor_digits: Number(o.currency_minor_digits) }))
  },
})
