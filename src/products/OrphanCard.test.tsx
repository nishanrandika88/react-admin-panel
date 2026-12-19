import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { OrphanCard } from './OrphanCard'
import { adminProfile, fakeAuth, renderWithAuth } from '../test/utils'

const db = vi.hoisted(() => ({
  orphans: [] as { name: string; created_at: string }[],
  stillOrphans: null as string[] | null,
  scanError: false,
  removed: [] as string[][],
  confirmed: [] as string[][],
}))
vi.mock('../lib/supabase', () => ({
  getSupabase: () => ({
    rpc: async (fn: string, args?: { p_paths: string[] }) => {
      if (fn === 'list_orphan_images') return db.scanError ? { data: null, error: { code: '42501', message: 'x', hint: 'user' } } : { data: db.orphans, error: null }
      db.confirmed.push(args!.p_paths)
      return { data: db.stillOrphans ?? args!.p_paths, error: null }
    },
    storage: { from: () => ({ remove: async (p: string[]) => { db.removed.push(p); return { error: null } } }) },
  }),
}))

const A = 'design/11111111-1111-1111-1111-111111111111/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.jpg'
const B = 'product/22222222-2222-2222-2222-222222222222/bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb.png'
beforeEach(() => {
  db.orphans = [{ name: A, created_at: '2026-12-01T10:00:00Z' }, { name: B, created_at: '2026-12-02T10:00:00Z' }]
  db.stillOrphans = null; db.scanError = false; db.removed = []; db.confirmed = []
})
const open = () => renderWithAuth(<OrphanCard />, fakeAuth({ status: 'signedIn', profile: adminProfile }))

describe('OrphanCard', () => {
  it('does nothing until asked, lists files, and deletes nothing without the confirm click', async () => {
    open()
    expect(screen.queryByRole('list', { name: 'Unused files' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Look for unused files' }))
    expect(await screen.findByRole('list', { name: 'Unused files' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: /Remove selected \(2\)/ }))
    expect(screen.getByRole('alertdialog')).toHaveTextContent('Remove 2 files')
    expect(db.removed).toEqual([])
    await userEvent.click(screen.getByRole('button', { name: 'Keep them' }))
    expect(db.removed).toEqual([])
  })

  it('removes only the ticked files after the server re-check', async () => {
    open()
    await userEvent.click(screen.getByRole('button', { name: 'Look for unused files' }))
    await userEvent.click(await screen.findByRole('checkbox', { name: new RegExp(B.slice(0, 20)) }))
    await userEvent.click(screen.getByRole('button', { name: /Remove selected \(1\)/ }))
    await userEvent.click(screen.getByRole('button', { name: 'Yes, remove' }))
    await waitFor(() => expect(db.removed).toEqual([[A]]))
    expect(db.confirmed).toEqual([[A]])
    expect(await screen.findByText(/1 unused file removed/)).toBeInTheDocument()
  })

  it('skips a file that became used after the scan', async () => {
    open()
    await userEvent.click(screen.getByRole('button', { name: 'Look for unused files' }))
    await screen.findByRole('list', { name: 'Unused files' })
    db.stillOrphans = [A]
    await userEvent.click(screen.getByRole('button', { name: /Remove selected \(2\)/ }))
    await userEvent.click(screen.getByRole('button', { name: 'Yes, remove' }))
    await waitFor(() => expect(db.removed).toEqual([[A]]))
    expect(await screen.findByText(/1 skipped because it is in use now/)).toBeInTheDocument()
  })

  it('says so when nothing is unused, and shows server errors', async () => {
    db.orphans = []
    open()
    await userEvent.click(screen.getByRole('button', { name: 'Look for unused files' }))
    expect(await screen.findByText('No unused files found.')).toBeInTheDocument()
    db.scanError = true
    await userEvent.click(screen.getByRole('button', { name: 'Look for unused files' }))
    expect(await screen.findByRole('alert')).toBeInTheDocument()
  })
})
