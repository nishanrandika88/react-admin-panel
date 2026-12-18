import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { getSupabase } from '../lib/supabase'
import { cleanSearchText } from '../orders/search'
import { canLookUp, phoneKey } from './phone'

export const CUSTOMERS_KEY = ['customers'] as const
export const CUSTOMER_PAGE = 25

export interface Customer {
  id: string; display_id: string; name: string; phone: string; email: string | null; address: string; notes: string | null
  archived_at: string | null; created_at: string
}
const COLS = 'id,display_id,name,phone,email,address,notes,archived_at,created_at'

export class CustomerError extends Error {}
function explain(e: { code?: string; message?: string; hint?: string | null }): string {
  if (e.hint === 'user' && e.message) return e.message
  if (e.code === '23505') return 'A customer with that phone number already exists. Search for them instead.'
  if (e.code === '42501') return 'Only an administrator can do that.'
  if (e.code === '23514') return 'One of the values is not allowed. Check the phone number (7 to 15 digits) and email.'
  return 'Could not save. Check your connection and try again. What you typed is still on screen.'
}

export const useCustomers = (q: string, page: number, showInactive: boolean) => useQuery({
  queryKey: [...CUSTOMERS_KEY, 'list', q, page, showInactive],
  placeholderData: keepPreviousData,
  queryFn: async () => {
    let query = getSupabase().from('customers').select(COLS, { count: 'exact' })
    const text = cleanSearchText(q)
    if (text) {
      const v = `"*${text}*"`
      query = query.or(['name', 'phone', 'display_id'].map((c) => `${c}.ilike.${v}`).join(','))
    }
    if (!showInactive) query = query.is('archived_at', null)
    const { data, error, count } = await query.order('name').range(page * CUSTOMER_PAGE, (page + 1) * CUSTOMER_PAGE - 1)
    if (error) throw new Error('Could not load customers. Check your connection and try again.')
    return { rows: (data ?? []) as Customer[], total: count ?? 0 }
  },
})

/** The saved customer for a typed phone number (used on the order form to recognise a returning customer). */
export const useCustomerByPhone = (phone: string) => useQuery({
  queryKey: [...CUSTOMERS_KEY, 'phone', phoneKey(phone)],
  enabled: canLookUp(phone),
  staleTime: 30_000,
  queryFn: async () => {
    const { data, error } = await getSupabase().from('customers').select(COLS).eq('phone_key', phoneKey(phone)).is('archived_at', null).maybeSingle()
    if (error) return null          // a lookup problem must never block taking an order
    return (data as Customer | null) ?? null
  },
})

export interface CustomerInput { name: string; phone: string; email: string; address: string; notes: string }
const toRow = (v: CustomerInput) => ({ name: v.name.trim(), phone: v.phone.trim(), email: v.email.trim() || null, address: v.address.trim(), notes: v.notes.trim() || null })

export function useSaveCustomer() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, values }: { id?: string; values: CustomerInput }) => {
      const db = getSupabase().from('customers')
      if (!id) {
        const { error } = await db.insert(toRow(values))
        if (error) throw new CustomerError(explain(error))
        return
      }
      const { data, error } = await db.update(toRow(values)).eq('id', id).select('id')
      if (error) throw new CustomerError(explain(error))
      if (!data?.length) throw new CustomerError(explain({ code: '42501' }))
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: CUSTOMERS_KEY }),
  })
}

export function useSetCustomerActive() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, active }: { id: string; active: boolean }) => {
      const { data, error } = await getSupabase().from('customers').update({ archived_at: active ? null : new Date().toISOString() }).eq('id', id).select('id')
      if (error) throw new CustomerError(explain(error))
      if (!data?.length) throw new CustomerError(explain({ code: '42501' }))
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: CUSTOMERS_KEY }),
  })
}

/** Recent orders of one customer (newest first). */
export const useCustomerOrders = (customerId: string | null) => useQuery({
  queryKey: [...CUSTOMERS_KEY, 'orders', customerId],
  enabled: !!customerId,
  queryFn: async () => {
    const { data, error } = await getSupabase().from('orders').select('id,display_id,ordered_date,status,order_total_minor,currency_code,currency_minor_digits')
      .eq('customer_id', customerId!).order('ordered_date', { ascending: false }).limit(10)
    if (error) throw new Error('Could not load this customer\'s orders.')
    return (data ?? []) as { id: string; display_id: string; ordered_date: string; status: string; order_total_minor: number; currency_code: string; currency_minor_digits: number }[]
  },
})
