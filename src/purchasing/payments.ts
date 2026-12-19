import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { getSupabase } from '../lib/supabase'
import { explainRefError } from '../reference/api'

export const PAYMENTS_KEY = ['supplier_payments'] as const
export class PaymentError extends Error {}
const fail = (e: { code?: string; message?: string; hint?: string | null }): never => { throw new PaymentError(explainRefError(e)) }

export const METHOD_LABEL: Record<string, string> = { cash: 'Cash', bank_transfer: 'Bank transfer', other: 'Other' }
export interface Payment { id: string; display_id: string; purchase_id: string; paid_on: string; amount_minor: number; method: string; reference: string | null; note: string | null; reverses_id: string | null }
export interface Balance { purchase_id: string; total_minor: number; received_value_minor: number; paid_minor: number; owed_minor: number; prepaid_minor: number }

/** Admin only: the server returns nothing to anyone else. */
export const useSupplierPayments = (enabled: boolean) => useQuery({
  queryKey: PAYMENTS_KEY,
  enabled,
  queryFn: async () => {
    const db = getSupabase()
    const [p, b] = await Promise.all([
      db.from('supplier_payments').select('id,display_id,purchase_id,paid_on,amount_minor,method,reference,note,reverses_id').order('created_at'),
      db.from('purchase_balances').select('purchase_id,total_minor,received_value_minor,paid_minor,owed_minor,prepaid_minor'),
    ])
    if (p.error || b.error) throw new PaymentError('Could not load the supplier payments. Check your connection and try again.')
    const n = (x: unknown) => Number(x)
    return {
      payments: (p.data as Payment[]).map((x) => ({ ...x, amount_minor: n(x.amount_minor) })),
      balances: (b.data as Balance[]).map((x) => ({ ...x, total_minor: n(x.total_minor), received_value_minor: n(x.received_value_minor), paid_minor: n(x.paid_minor), owed_minor: n(x.owed_minor), prepaid_minor: n(x.prepaid_minor) })),
    }
  },
})

export type PaymentOp =
  | { op: 'pay'; purchaseId: string; amountMinor: number; paidOn: string; method: string; reference: string; note: string; clientKey: string }
  | { op: 'reverse'; paymentId: string; reason: string; clientKey: string }

export function usePaymentWrite() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (o: PaymentOp) => {
      const db = getSupabase()
      const { error } = o.op === 'pay'
        ? await db.rpc('record_supplier_payment', { p_purchase: o.purchaseId, p_amount: o.amountMinor, p_paid_on: o.paidOn, p_method: o.method, p_reference: o.reference.trim() || null, p_note: o.note.trim() || null, p_client_key: o.clientKey })
        : await db.rpc('reverse_supplier_payment', { p_payment: o.paymentId, p_reason: o.reason, p_client_key: o.clientKey })
      if (error) fail(error)
    },
    onSuccess: () => { void qc.invalidateQueries({ queryKey: PAYMENTS_KEY }); void qc.invalidateQueries({ queryKey: ['purchasing'] }) },
  })
}
