import { useMutation } from '@tanstack/react-query'
import { getSupabase } from '../lib/supabase'
import { explainRefError } from '../reference/api'
import { IMAGE_BUCKET } from './upload'

export interface OrphanFile { name: string; created_at: string }
export class OrphanError extends Error {}
const fail = (e: { code?: string; message?: string; hint?: string | null }): never => { throw new OrphanError(explainRefError(e)) }

/** Admin only. Looks only; nothing is deleted. Files younger than a day are never listed (an upload may still be running). */
export function useScanOrphans() {
  return useMutation({
    mutationFn: async (): Promise<OrphanFile[]> => {
      const { data, error } = await getSupabase().rpc('list_orphan_images')
      if (error) fail(error)
      return (data ?? []) as OrphanFile[]
    },
  })
}

/** Re-checks the chosen files on the server right before deleting, then removes only those through the Storage API. */
export function useDeleteOrphans() {
  return useMutation({
    mutationFn: async (paths: string[]): Promise<{ removed: number; skipped: number }> => {
      const { data, error } = await getSupabase().rpc('confirm_orphan_images', { p_paths: paths })
      if (error) fail(error)
      const still = (data ?? []) as string[]
      if (still.length) {
        const { error: rmError } = await getSupabase().storage.from(IMAGE_BUCKET).remove(still)
        if (rmError) throw new OrphanError('Could not remove the files. Nothing was changed on your pictures; try again.')
      }
      return { removed: still.length, skipped: paths.length - still.length }
    },
  })
}
