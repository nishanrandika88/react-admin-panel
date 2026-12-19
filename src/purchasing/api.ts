import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { getSupabase } from '../lib/supabase'
import { AVAILABILITY_KEY, CATALOG_KEY } from '../products/api'
import { REF_KEY, explainRefError, type Row } from '../reference/api'
import { STOCK_KEY } from '../inventory/api'
import { shapeToDb, type ItemShape } from './items'

export const PURCHASING_KEY = ['purchasing'] as const
export class PurchasingError extends Error {}
const fail = (e: { code?: string; message?: string; hint?: string | null }): never => { throw new PurchasingError(explainRefError(e)) }

export interface PurchaseOrder {
  id: string; display_id: string; supplier_id: string; status: string; expected_on: string | null; note: string | null
  currency_code: string; currency_minor_digits: number; total_minor: number; placed_at: string | null
  cancel_reason: string | null; closed_short: boolean; closed_reason: string | null; created_at: string
}
export interface PurchaseLine extends Row { id: string; purchase_id: string; line_no: number; quantity: number; received_qty: number; unit_cost_minor: number; supplier_code: string | null }
export interface Receipt { id: string; display_id: string; purchase_id: string; received_on: string; note: string | null; created_at: string }
export interface PurchasingData { orders: PurchaseOrder[]; lines: PurchaseLine[]; receipts: Receipt[]; supplierItems: Row[] }

const num = (v: unknown) => Number(v)

export const usePurchasing = () => useQuery({
  queryKey: PURCHASING_KEY,
  queryFn: async (): Promise<PurchasingData> => {
    const db = getSupabase()
    const [o, l, r, s] = await Promise.all([
      db.from('purchase_orders').select('*').order('created_at', { ascending: false }),
      db.from('purchase_lines').select('*').order('line_no'),
      db.from('goods_receipts').select('id,display_id,purchase_id,received_on,note,created_at').order('created_at', { ascending: false }),
      db.from('supplier_items').select('*').order('created_at'),
    ])
    if (o.error || l.error || r.error || s.error) throw new Error('Could not load purchasing. Check your connection and try again.')
    return {
      orders: (o.data as PurchaseOrder[]).map((x) => ({ ...x, total_minor: num(x.total_minor) })),
      lines: (l.data as PurchaseLine[]).map((x) => ({ ...x, quantity: num(x.quantity), received_qty: num(x.received_qty), unit_cost_minor: num(x.unit_cost_minor) })),
      receipts: r.data as Receipt[],
      supplierItems: (s.data as Row[]).map((x) => ({ ...x, unit_cost_minor: x.unit_cost_minor == null ? null : num(x.unit_cost_minor) })),
    }
  },
})

export interface LineInput { shape: ItemShape; quantity: number; unit_cost_minor: number; supplier_code: string }
export const linePayload = (l: LineInput) => ({ ...shapeToDb(l.shape), quantity: l.quantity, unit_cost_minor: l.unit_cost_minor, supplier_code: l.supplier_code.trim() || null })

export type PurchasingOp =
  | { op: 'save'; id: string | null; order: { supplier_id: string; expected_on: string; note: string }; lines: LineInput[]; clientKey: string }
  | { op: 'place'; id: string }
  | { op: 'cancel'; id: string; reason: string }
  | { op: 'close'; id: string; reason: string }
  | { op: 'receive'; id: string; lines: { purchase_line_id: string; quantity: number }[]; receivedOn: string; note: string; clientKey: string }
  | { op: 'supplier_item'; id: string | null; values: Record<string, unknown> }

export function usePurchasingWrite() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (o: PurchasingOp): Promise<string | null> => {
      const db = getSupabase()
      switch (o.op) {
        case 'save': {
          const { data, error } = await db.rpc('save_purchase_order', { p_id: o.id, p_order: o.order, p_lines: o.lines.map(linePayload), p_client_key: o.id ? null : o.clientKey })
          if (error) fail(error)
          return data as string
        }
        case 'place': { const { error } = await db.rpc('place_purchase_order', { p_id: o.id }); if (error) fail(error); return o.id }
        case 'cancel': { const { error } = await db.rpc('cancel_purchase_order', { p_id: o.id, p_reason: o.reason }); if (error) fail(error); return o.id }
        case 'close': { const { error } = await db.rpc('close_purchase_order', { p_id: o.id, p_reason: o.reason }); if (error) fail(error); return o.id }
        case 'receive': {
          const { data, error } = await db.rpc('receive_goods', { p_purchase: o.id, p_lines: o.lines, p_received_on: o.receivedOn, p_note: o.note.trim() || null, p_client_key: o.clientKey })
          if (error) fail(error)
          return data as string
        }
        case 'supplier_item': {
          const t = db.from('supplier_items')
          if (o.id === null) { const { error } = await t.insert(o.values as never); if (error) fail(error) }
          else {
            const { data, error } = await t.update(o.values).eq('id', o.id).select('id')
            if (error) fail(error)
            if (!data?.length) fail({ code: '42501' })
          }
          return o.id
        }
      }
    },
    onSuccess: () => {
      for (const k of [PURCHASING_KEY, STOCK_KEY, REF_KEY, CATALOG_KEY, AVAILABILITY_KEY]) void qc.invalidateQueries({ queryKey: k })
    },
  })
}
