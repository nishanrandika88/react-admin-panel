import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { getSupabase } from '../lib/supabase'
import { cleanSearchText, PAGE_SIZE, searchFilter, type ListParams } from './search'
import type { ItemStatus, Order, OrderItem, OrderStatus, OrderSummary } from './types'

export const ORDERS_KEY = ['orders'] as const

/** Text safe to show staff. Database triggers mark their own messages with hint 'user'; anything else stays generic. */
export function explainOrderError(e: { code?: string; message?: string; hint?: string | null }): string {
  if (e.hint === 'user' && e.message) return e.message
  if (e.code === '42501') return 'You do not have permission to do that.'
  if (e.code === '23514') return 'One of the values is not allowed. Check the form and try again.'
  if (e.code === '23503' || e.code === 'P0002') return 'That order or item no longer exists.'
  return 'Could not save. Check your connection and try again. Nothing you typed has been lost.'
}
export class OrderError extends Error {}
const fail = (e: { code?: string; message?: string; hint?: string | null }): never => { throw new OrderError(explainOrderError(e)) }

// ---------------------------------------------------------------- settings (currency, time zone)
export interface ShopSettings { currency_code: string; currency_minor_digits: number; timezone: string }
export const useShopSettings = () => useQuery({
  queryKey: ['app_settings'],
  staleTime: 5 * 60_000,
  queryFn: async (): Promise<ShopSettings> => {
    const { data, error } = await getSupabase().from('app_settings').select('currency_code,currency_minor_digits,timezone').single()
    if (error || !data) throw new Error('Could not load shop settings.')
    return data as ShopSettings
  },
})

/** Today's date (yyyy-mm-dd) in the shop's time zone. */
export function todayIn(timezone: string, now: Date = new Date()): string {
  try { return new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now) }
  catch { return now.toISOString().slice(0, 10) }
}

// ---------------------------------------------------------------- list
const SUMMARY_COLS = 'id,display_id,ordered_date,customer_name,contact_number,payment_type,status,order_total_minor,currency_code,currency_minor_digits,tracking_number,completed_at,payment_status,delivery_status'

export interface OrderPage { rows: OrderSummary[]; total: number }

export async function fetchOrders(p: ListParams): Promise<OrderPage> {
  let q = getSupabase().from('orders').select(SUMMARY_COLS, { count: 'exact' })
  const or = searchFilter(p.q)
  if (or) q = q.or(or)
  const customer = cleanSearchText(p.customer)
  if (customer) q = q.ilike('customer_name', `%${customer}%`)
  if (p.status) q = q.eq('status', p.status)
  if (p.payment) q = q.eq('payment_type', p.payment)
  if (p.from) q = q.gte('ordered_date', p.from)
  if (p.to) q = q.lte('ordered_date', p.to)
  const from = (p.page - 1) * PAGE_SIZE
  const { data, error, count } = await q
    .order(p.sort, { ascending: p.dir === 'asc' })
    .order('created_at', { ascending: false })
    .range(from, from + PAGE_SIZE - 1)
  if (error) throw new Error('Could not load orders. Check your connection and try again.')
  return { rows: (data ?? []) as OrderSummary[], total: count ?? 0 }
}
export const useOrderList = (p: ListParams) => useQuery({ queryKey: [...ORDERS_KEY, 'list', p], queryFn: () => fetchOrders(p), placeholderData: keepPreviousData })

// ---------------------------------------------------------------- detail
export interface OrderDetail { order: Order; items: OrderItem[] }
const num = <T extends object>(r: T, keys: (keyof T)[]): T => { const o = { ...r }; for (const k of keys) if (o[k] !== null && o[k] !== undefined) (o[k] as unknown) = Number(o[k]); return o }

/** numeric(…) and bigint columns can arrive as strings; null stays null */
function normaliseOrder(o: Order): Order {
  const f = o as unknown as Record<string, unknown>
  for (const k of ['weight_kg', 'courier_override_minor', 'courier_first_kg_minor', 'courier_additional_kg_minor', 'courier_extra_kg', 'extra_packing_manual_minor']) if (f[k] !== null && f[k] !== undefined) f[k] = Number(f[k])
  return o
}

export async function fetchOrder(id: string): Promise<OrderDetail | null> {
  const db = getSupabase()
  const [o, i] = await Promise.all([
    db.from('orders').select('*').eq('id', id).maybeSingle(),
    db.from('order_items').select('*').eq('order_id', id).order('line_no'),
  ])
  if (o.error || i.error) throw new Error('Could not load this order. Check your connection and try again.')
  if (!o.data) return null
  return {
    order: normaliseOrder(num(o.data as Order, ['courier_charge_minor', 'items_total_minor', 'order_total_minor', 'currency_minor_digits', 'margin_percent', 'margin_minor', 'extra_packing_minor', 'discount_value', 'discount_minor'])),
    items: (i.data as OrderItem[]).map((x) => num(x, ['price_minor', 'tshirt_price_minor', 'print_price_minor', 'packaging_price_minor', 'tshirt_manual_minor', 'print_manual_minor', 'packaging_manual_minor', 'unit_price_minor', 'margin_value', 'cost_minor', 'final_price_minor'])),
  }
}
export const useOrder = (id: string | undefined) => useQuery({ queryKey: [...ORDERS_KEY, 'detail', id], queryFn: () => fetchOrder(id!), enabled: !!id })

export interface AuditEntry { id: number; at: string; actor_id: string | null; action: string; table_name: string; new_data: Record<string, unknown> | null; old_data: Record<string, unknown> | null }
/** Admin-only (RLS): staff get an empty list. */
export const useOrderHistory = (id: string | undefined, enabled: boolean) => useQuery({
  queryKey: [...ORDERS_KEY, 'history', id],
  enabled: enabled && !!id,
  queryFn: async () => {
    const db = getSupabase()
    const [o, people] = await Promise.all([
      db.from('audit_log').select('id,at,actor_id,action,table_name,old_data,new_data').eq('table_name', 'orders').eq('row_id', id!).order('id', { ascending: false }).limit(50),
      db.from('profiles').select('id,display_name'),
    ])
    if (o.error) throw new Error('Could not load the history.')
    const names = new Map((people.data ?? []).map((p) => [p.id as string, p.display_name as string]))
    return (o.data as AuditEntry[]).map((e) => ({ ...e, actor: e.actor_id ? names.get(e.actor_id) ?? 'Unknown user' : 'System' }))
  },
})

// ---------------------------------------------------------------- writes
export interface SaveArgs { orderId: string | null; order: Record<string, unknown>; items: unknown[]; expectedUpdatedAt?: string | null }

export function useSaveOrder() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (a: SaveArgs): Promise<string> => {
      const { data, error } = await getSupabase().rpc('save_order', {
        p_order_id: a.orderId, p_order: a.order, p_items: a.items, p_expected_updated_at: a.expectedUpdatedAt ?? null,
      })
      if (error) fail(error)
      return data as string
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ORDERS_KEY }),
  })
}

export type OrderPatch =
  | { kind: 'status'; status: OrderStatus; cancelReason?: string; trackingNumber?: string }
  | { kind: 'cod'; collected: boolean }
  | { kind: 'item'; itemId: string; status: ItemStatus }

/** Status changes, COD collection and item status. RLS-filtered updates affect 0 rows without an error, so that is treated as forbidden. */
export function useOrderAction(orderId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (p: OrderPatch) => {
      const db = getSupabase()
      const res = p.kind === 'item'
        ? await db.from('order_items').update({ status: p.status }).eq('id', p.itemId).eq('order_id', orderId).select('id')
        : await db.from('orders').update(
            p.kind === 'cod' ? { cod_collected_at: p.collected ? new Date().toISOString() : null }
              : { status: p.status, ...(p.cancelReason ? { cancel_reason: p.cancelReason.trim() } : {}), ...(p.trackingNumber !== undefined ? { tracking_number: p.trackingNumber.trim() } : {}) },
          ).eq('id', orderId).select('id')
      if (res.error) fail(res.error)
      if (!res.data?.length) fail({ code: '42501' })
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ORDERS_KEY }),
  })
}

// ---------------------------------------------------------------- payment and delivery tracks (server functions)
export type TrackOp =
  | { op: 'verify'; reference: string }
  | { op: 'reopen'; reason: string }
  | { op: 'delivery'; to: 'delivered' | 'failed' | 'in_transit'; note: string }

export function useTrackAction(orderId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (o: TrackOp) => {
      const db = getSupabase()
      const { error } = o.op === 'verify' ? await db.rpc('verify_payment', { p_order: orderId, p_reference: o.reference })
        : o.op === 'reopen' ? await db.rpc('reopen_payment_verification', { p_order: orderId, p_reason: o.reason })
        : await db.rpc('set_delivery', { p_order: orderId, p_to: o.to, p_note: o.note.trim() || null })
      if (error) fail(error)
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ORDERS_KEY }),
  })
}
