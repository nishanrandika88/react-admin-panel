import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { getSupabase } from '../lib/supabase'
import { AVAILABILITY_KEY } from '../products/api'
import { STOCK_KEY } from '../inventory/api'
import { explainOrderError, ORDERS_KEY } from '../orders/api'

export const RETURNS_KEY = ['returns'] as const
export class ReturnError extends Error {}

export type Disposition = 'restock' | 'resell' | 'scrap' | 'hold'
export const DISPOSITION_LABEL: Record<Disposition, string> = { restock: 'Back on the shelf', resell: 'Kept as a ready-made piece', scrap: 'Scrap', hold: 'On hold' }
export const KIND_LABEL = { customer_return: 'Customer return', failed_delivery: 'Failed delivery' } as const
export const RETURN_STATUS_LABEL = { expected: 'Waiting for the parcel', received: 'Received', cancelled: 'Cancelled' } as const

export interface ItemInfo { line_no: number; color_id: string | null; size_id: string | null; size_label: string | null; product_id: string | null; variant_id: string | null }
export interface OrderReturn {
  id: string; display_id: string; order_id: string; kind: keyof typeof KIND_LABEL; status: keyof typeof RETURN_STATUS_LABEL; reason: string
  received_on: string | null; cancel_reason: string | null; created_at: string; courier_cost_minor?: number | null
  orders: { display_id: string; customer_name: string; order_total_minor: number; currency_code: string; currency_minor_digits: number; payment_status: string } | null
}
export interface ReturnLine {
  id: string; return_id: string; order_item_id: string; stock_key: string | null; printed: boolean; disposition: Disposition | null; condition_note: string | null
  hold_resolved_at: string | null; hold_resolved_to: Disposition | null; hold_note: string | null; voided_at: string | null; order_items: ItemInfo | null
}
export interface Refund { id: string; display_id: string; order_id: string; return_id: string | null; amount_minor: number; reference: string; refunded_on: string; note: string | null; currency_code: string }
export interface ReturnsData { returns: OrderReturn[]; lines: ReturnLine[]; refunds: Refund[] }

export const useReturns = () => useQuery({
  queryKey: RETURNS_KEY,
  queryFn: async (): Promise<ReturnsData> => {
    const db = getSupabase()
    const [r, l, f] = await Promise.all([
      db.from('order_returns').select('id,display_id,order_id,kind,status,reason,received_on,cancel_reason,created_at,courier_cost_minor,orders(display_id,customer_name,order_total_minor,currency_code,currency_minor_digits,payment_status)').order('created_at', { ascending: false }),
      db.from('return_lines').select('id,return_id,order_item_id,stock_key,printed,disposition,condition_note,hold_resolved_at,hold_resolved_to,hold_note,voided_at,order_items(line_no,color_id,size_id,size_label,product_id,variant_id)').is('voided_at', null),
      db.from('order_refunds').select('id,display_id,order_id,return_id,amount_minor,reference,refunded_on,note,currency_code').order('created_at', { ascending: false }),
    ])
    if (r.error || l.error || f.error) throw new Error('Could not load returns. Check your connection and try again.')
    const returns = (r.data as unknown as OrderReturn[]).map((x) => ({ ...x, courier_cost_minor: x.courier_cost_minor == null ? null : Number(x.courier_cost_minor), orders: x.orders ? { ...x.orders, order_total_minor: Number(x.orders.order_total_minor) } : null }))
    return { returns, lines: l.data as unknown as ReturnLine[], refunds: (f.data as Refund[]).map((x) => ({ ...x, amount_minor: Number(x.amount_minor) })) }
  },
})

export type ReturnOp =
  | { op: 'open'; orderId: string; kind: OrderReturn['kind']; reason: string; itemIds: string[]; clientKey: string }
  | { op: 'receive'; returnId: string; lines: { line_id: string; disposition: Disposition; note: string }[]; receivedOn: string }
  | { op: 'resolve'; lineId: string; to: 'restock' | 'resell' | 'scrap'; note: string }
  | { op: 'cancel'; returnId: string; reason: string }
  | { op: 'courier'; returnId: string; amountMinor: number | null }
  | { op: 'refund'; orderId: string; returnId: string | null; amountMinor: number; reference: string; refundedOn: string; note: string; clientKey: string }

export function useReturnWrite() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (o: ReturnOp) => {
      const db = getSupabase()
      const { error } = o.op === 'open' ? await db.rpc('open_return', { p_order: o.orderId, p_kind: o.kind, p_reason: o.reason, p_items: o.itemIds, p_client_key: o.clientKey })
        : o.op === 'receive' ? await db.rpc('receive_return', { p_return: o.returnId, p_lines: o.lines, p_received_on: o.receivedOn })
        : o.op === 'resolve' ? await db.rpc('resolve_hold', { p_line: o.lineId, p_to: o.to, p_note: o.note })
        : o.op === 'courier' ? await db.rpc('set_return_courier_cost', { p_return: o.returnId, p_amount_minor: o.amountMinor })
        : o.op === 'cancel' ? await db.rpc('cancel_return', { p_return: o.returnId, p_reason: o.reason })
        : await db.rpc('record_refund', { p_order: o.orderId, p_return: o.returnId, p_amount_minor: o.amountMinor, p_reference: o.reference, p_refunded_on: o.refundedOn, p_note: o.note.trim() || null, p_client_key: o.clientKey })
      if (error) throw new ReturnError(explainOrderError(error))
    },
    onSuccess: () => { for (const k of [RETURNS_KEY, STOCK_KEY, AVAILABILITY_KEY, ORDERS_KEY]) void qc.invalidateQueries({ queryKey: k }) },
  })
}
