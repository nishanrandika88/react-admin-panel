import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { getSupabase } from '../lib/supabase'
import { AVAILABILITY_KEY } from '../products/api'
import { STOCK_KEY } from '../inventory/api'
import { explainOrderError, ORDERS_KEY } from '../orders/api'

export const PRODUCTION_KEY = ['production'] as const
export class ProductionError extends Error {}

export type JobStatus = 'queued' | 'pressing' | 'qc' | 'passed' | 'rework' | 'scrapped' | 'cancelled'
export const JOB_STATUS_LABEL: Record<JobStatus, string> = {
  queued: 'Queued', pressing: 'In the press', qc: 'Waiting for QC', passed: 'Passed QC', rework: 'Needs rework', scrapped: 'Scrapped', cancelled: 'Cancelled',
}
export interface JobItem { line_no: number; color_id: string | null; size_id: string | null; size_label: string | null; sku_snapshot: string | null; product_name_snapshot: string | null }
export interface Job {
  id: string; order_id: string; order_item_id: string; attempt_no: number; status: JobStatus; operator_id: string | null; rework_count: number; qc_note: string | null; created_at: string
  order_items: JobItem | null; orders: { display_id: string; customer_name: string } | null
}
export interface Operator { id: string; display_name: string }
export interface ProductionData { jobs: Job[]; operators: Operator[]; tracking: boolean }

export const useProduction = () => useQuery({
  queryKey: PRODUCTION_KEY,
  queryFn: async (): Promise<ProductionData> => {
    const db = getSupabase()
    const [j, p, s] = await Promise.all([
      db.from('production_jobs').select('id,order_id,order_item_id,attempt_no,status,operator_id,rework_count,qc_note,created_at,order_items(line_no,color_id,size_id,size_label,sku_snapshot,product_name_snapshot),orders(display_id,customer_name)').not('status', 'in', '(scrapped,cancelled)').order('created_at'),
      db.from('profiles').select('id,display_name').eq('is_active', true).order('display_name'),
      db.from('app_settings').select('production_tracking').single(),
    ])
    if (j.error || p.error || s.error) throw new Error('Could not load production. Check your connection and try again.')
    return { jobs: j.data as unknown as Job[], operators: p.data as Operator[], tracking: Boolean((s.data as { production_tracking: boolean }).production_tracking) }
  },
})

export type ProductionOp =
  | { op: 'start'; jobId: string; operatorId: string }
  | { op: 'press'; jobId: string }
  | { op: 'qc'; jobId: string; result: 'pass' | 'rework' | 'scrap'; note: string }
  | { op: 'back'; jobId: string; note: string }
  | { op: 'tracking'; on: boolean }

export function useProductionWrite() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (o: ProductionOp) => {
      const db = getSupabase()
      const { error } = o.op === 'start' ? await db.rpc('start_production', { p_job: o.jobId, p_operator: o.operatorId })
        : o.op === 'press' ? await db.rpc('finish_press', { p_job: o.jobId })
        : o.op === 'qc' ? await db.rpc('qc_result', { p_job: o.jobId, p_result: o.result, p_note: o.note.trim() || null })
        : o.op === 'back' ? await db.rpc('send_back_for_rework', { p_job: o.jobId, p_note: o.note })
        : await db.rpc('set_production_tracking', { p_on: o.on })
      if (error) throw new ProductionError(explainOrderError(error))
    },
    onSuccess: () => { for (const k of [PRODUCTION_KEY, STOCK_KEY, AVAILABILITY_KEY, ORDERS_KEY]) void qc.invalidateQueries({ queryKey: k }) },
  })
}
