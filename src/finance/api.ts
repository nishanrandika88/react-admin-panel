import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { getSupabase } from '../lib/supabase'
import { explainOrderError, ORDERS_KEY } from '../orders/api'
import type { OrderStatus, PaymentStatus } from '../orders/types'

export interface FinanceRow {
  id: string; display_id: string; ordered_date: string; customer_name: string; status: OrderStatus; payment_status: PaymentStatus
  billed_minor: number; courier_charged_minor: number; stock_cost_minor: number; uncosted_units: number
  free_courier_minor: number; return_courier_minor: number; refunded_minor: number
}
export interface Finance { orders: FinanceRow[]; stock_bought_minor: number; currency_code: string; currency_minor_digits: number }

const NUMBERS = ['billed_minor', 'courier_charged_minor', 'stock_cost_minor', 'uncosted_units', 'free_courier_minor', 'return_courier_minor', 'refunded_minor'] as const

export function toFinance(raw: unknown): Finance {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<Finance>
  return {
    orders: (r.orders ?? []).map((o) => ({ ...o, ...Object.fromEntries(NUMBERS.map((k) => [k, Number(o[k] ?? 0)])) })),
    stock_bought_minor: Number(r.stock_bought_minor ?? 0),
    currency_code: r.currency_code ?? 'LKR',
    currency_minor_digits: Number(r.currency_minor_digits ?? 2),
  }
}

/** Sales are what was billed without the courier charge: the customer's courier money only passes through. */
export const salesOf = (o: FinanceRow) => o.billed_minor - o.courier_charged_minor
export const profitOf = (o: FinanceRow) => salesOf(o) - o.refunded_minor - o.stock_cost_minor - o.free_courier_minor - o.return_courier_minor

export function totalsOf(rows: FinanceRow[]) {
  const sum = (f: (o: FinanceRow) => number) => rows.reduce((n, o) => n + f(o), 0)
  const paidAs = (...s: PaymentStatus[]) => sum((o) => (s.includes(o.payment_status) ? o.billed_minor : 0))
  return {
    billed: sum((o) => o.billed_minor), courierCharged: sum((o) => o.courier_charged_minor), sales: sum(salesOf),
    refunded: sum((o) => o.refunded_minor), stockCost: sum((o) => o.stock_cost_minor), freeCourier: sum((o) => o.free_courier_minor),
    returnCourier: sum((o) => o.return_courier_minor), profit: sum(profitOf), uncosted: sum((o) => o.uncosted_units),
    received: paidAs('paid', 'cod_remitted'), withCourier: paidAs('cod_collected'), expected: paidAs('cod_expected'), unverified: paidAs('awaiting_verification'),
  }
}

export const useFinance = (from: string, to: string) => useQuery({
  queryKey: [...ORDERS_KEY, 'finance', from, to],
  queryFn: async () => {
    const { data, error } = await getSupabase().rpc('finance_report', { p_from: from, p_to: to })
    if (error) throw new Error('Could not load the finance figures. Check your connection and try again.')
    return toFinance(data)
  },
})

export const useCourierPaid = (orderId: string) => useQuery({
  queryKey: [...ORDERS_KEY, 'courier-paid', orderId],
  queryFn: async (): Promise<number> => {
    const { data, error } = await getSupabase().from('order_courier_paid').select('amount_minor').eq('order_id', orderId).maybeSingle()
    if (error) throw new Error('Could not load the courier charge.')
    return Number((data as { amount_minor?: number } | null)?.amount_minor ?? 0)
  },
})

export function useSetCourierPaid(orderId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (amountMinor: number | null) => {
      const { error } = await getSupabase().rpc('set_order_courier_paid', { p_order: orderId, p_amount_minor: amountMinor })
      if (error) throw new Error(explainOrderError(error))
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ORDERS_KEY }),
  })
}
