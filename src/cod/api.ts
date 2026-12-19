import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { getSupabase } from '../lib/supabase'
import { explainOrderError, ORDERS_KEY } from '../orders/api'
import type { OrderStatus, PaymentStatus } from '../orders/types'

export const COD_KEY = ['cod'] as const
export class CodError extends Error {}

export interface CodOrder { id: string; display_id: string; ordered_date: string; customer_name: string; order_total_minor: number; status: OrderStatus; payment_status: PaymentStatus; delivery_status: string; cod_collected_at: string | null; currency_code: string; currency_minor_digits: number }
export interface Remittance { id: string; display_id: string; reference: string; received_on: string; expected_minor: number; received_minor: number; variance_minor: number; note: string | null; currency_code: string; created_at: string }
export interface CodData { open: CodOrder[]; remittances: Remittance[] }

const COLS = 'id,display_id,ordered_date,customer_name,order_total_minor,status,payment_status,delivery_status,cod_collected_at,currency_code,currency_minor_digits'

export const useCod = () => useQuery({
  queryKey: COD_KEY,
  queryFn: async (): Promise<CodData> => {
    const db = getSupabase()
    const [o, r] = await Promise.all([
      db.from('orders').select(COLS).eq('payment_type', 'cod').in('payment_status', ['cod_expected', 'cod_collected']).neq('status', 'cancelled').order('ordered_date'),
      db.from('cod_remittances').select('id,display_id,reference,received_on,expected_minor,received_minor,variance_minor,note,currency_code,created_at').order('created_at', { ascending: false }).limit(100),
    ])
    if (o.error || r.error) throw new Error('Could not load COD cash. Check your connection and try again.')
    return {
      open: (o.data as CodOrder[]).map((x) => ({ ...x, order_total_minor: Number(x.order_total_minor) })),
      remittances: (r.data as Remittance[]).map((x) => ({ ...x, expected_minor: Number(x.expected_minor), received_minor: Number(x.received_minor), variance_minor: Number(x.variance_minor) })),
    }
  },
})

export interface RemitArgs { orderIds: string[]; reference: string; receivedOn: string; receivedMinor: number; note: string; clientKey: string }
export function useRecordRemittance() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (a: RemitArgs): Promise<string> => {
      const { data, error } = await getSupabase().rpc('record_cod_remittance', {
        p_orders: a.orderIds, p_reference: a.reference, p_received_on: a.receivedOn, p_received_minor: a.receivedMinor, p_note: a.note.trim() || null, p_client_key: a.clientKey,
      })
      if (error) throw new CodError(explainOrderError(error))
      return data as string
    },
    onSuccess: () => { void qc.invalidateQueries({ queryKey: COD_KEY }); void qc.invalidateQueries({ queryKey: ORDERS_KEY }) },
  })
}
