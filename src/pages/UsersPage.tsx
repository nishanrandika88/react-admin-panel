import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useForm } from 'react-hook-form'
import type { z } from 'zod'
import { useAuth, type Profile, type Role } from '../auth/AuthContext'
import { createUserSchema } from '../auth/schemas'
import { Field } from '../components/Field'
import { EmptyState, ErrorState, LoadingState } from '../components/StateViews'
import { callFunction } from '../lib/functions'
import { getSupabase } from '../lib/supabase'
import { TableCard } from '../components/TableCard'
import { Paged } from '../components/usePaged'

type CreateValues = z.input<typeof createUserSchema>

const ERRORS: Record<string, string> = {
  username_taken: 'That username is already in use.',
  email_taken: 'That email already has an account.',
  last_admin: 'There must always be at least one active administrator.',
  forbidden: 'You do not have permission to do that.',
  unauthorized: 'Your session has expired. Sign in again.',
}
const explain = (code: string, fallback: string) => ERRORS[code] ?? fallback

function CreateUserForm({ onCreated }: { onCreated: () => void }) {
  const [formError, setFormError] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)
  const { register, handleSubmit, reset, formState: { errors, isSubmitting } } = useForm<CreateValues>({
    resolver: zodResolver(createUserSchema),
    defaultValues: { username: '', displayName: '', email: '', role: 'staff' },
  })

  const onSubmit = async (v: CreateValues) => {
    setFormError(null)
    setDone(null)
    const res = await callFunction(getSupabase(), 'admin-create-user', v)
    if (res.error) return setFormError(explain(res.error.code, res.error.message)) // form values stay as typed
    setDone(`Invitation sent to ${v.email}. They choose their own password from the email link.`)
    reset()
    onCreated()
  }

  return (
    <form className="card" onSubmit={handleSubmit(onSubmit)} noValidate aria-labelledby="create-user-title">
      <h2 id="create-user-title">Add a user</h2>
      {formError && <p role="alert" className="form-error">{formError}</p>}
      {done && <p role="status" className="notice">{done}</p>}
      <div className="form-grid">
        <Field label="Username" autoCapitalize="none" spellCheck={false} error={errors.username?.message} {...register('username')} />
        <Field label="Display name" error={errors.displayName?.message} {...register('displayName')} />
        <Field label="Recovery email" type="email" autoComplete="off" hint="Used for the invitation and password recovery." error={errors.email?.message} {...register('email')} />
        <div className="field">
          <label htmlFor="new-role">Role</label>
          <select id="new-role" {...register('role')}>
            <option value="staff">Staff</option>
            <option value="admin">Admin</option>
          </select>
        </div>
      </div>
      <button className="btn btn--primary" type="submit" disabled={isSubmitting}>
        {isSubmitting ? 'Sending invitation…' : 'Send invitation'}
      </button>
    </form>
  )
}

export function UsersPage() {
  const { state } = useAuth()
  const me = state.status === 'signedIn' ? state.profile.id : ''
  const qc = useQueryClient()
  const [confirming, setConfirming] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)

  const users = useQuery({
    queryKey: ['profiles'],
    queryFn: async () => {
      const { data, error } = await getSupabase()
        .from('profiles')
        .select('id, username, display_name, role, is_active')
        .order('username')
      if (error) throw new Error('Could not load users.')
      return data as Profile[]
    },
  })

  const update = useMutation({
    mutationFn: async (v: { id: string; role?: Role; isActive?: boolean }) => {
      const res = await callFunction(getSupabase(), 'admin-update-user', v)
      if (res.error) throw new Error(explain(res.error.code, res.error.message))
    },
    onSuccess: () => { setActionError(null); setConfirming(null); void qc.invalidateQueries({ queryKey: ['profiles'] }) },
    onError: (e: Error) => setActionError(e.message),
  })

  return (
    <>
      <h1>Users</h1>
      <CreateUserForm onCreated={() => void qc.invalidateQueries({ queryKey: ['profiles'] })} />
      <h2>Team</h2>
      {actionError && <p role="alert" className="form-error">{actionError}</p>}
      {users.isPending && <LoadingState label="Loading users…" />}
      {users.isError && <ErrorState message={users.error.message} onRetry={() => void users.refetch()} />}
      {users.isSuccess && users.data.length === 0 && <EmptyState title="No users yet" />}
      {users.isSuccess && users.data.length > 0 && (
        <Paged rows={users.data}>{(page, footer) => (
        <TableCard subtitle={`${users.data.length} ${users.data.length === 1 ? 'user' : 'users'}`} footer={footer}>
          <table className="cards-on-phone">
            <caption className="sr-only">Users</caption>
            <thead>
              <tr><th scope="col">Username</th><th scope="col">Name</th><th scope="col">Role</th><th scope="col">Status</th><th scope="col">Actions</th></tr>
            </thead>
            <tbody>
              {page.map((u) => {
                const self = u.id === me
                return (
                  <tr key={u.id}>
                    <td data-label="Username">{u.username}{self && <span className="muted"> (you)</span>}</td>
                    <td data-label="Name">{u.display_name}</td>
                    <td data-label="Role">
                      <select
                        aria-label={`Role for ${u.username}`}
                        value={u.role}
                        disabled={self || update.isPending}
                        onChange={(e) => update.mutate({ id: u.id, role: e.target.value as Role })}
                      >
                        <option value="staff">Staff</option>
                        <option value="admin">Admin</option>
                      </select>
                    </td>
                    <td data-label="Status">{u.is_active ? <span className="badge badge--ok">Active</span> : <span className="badge">Inactive</span>}</td>
                    <td data-label="Actions">
                      {self ? (
                        <span className="muted">—</span>
                      ) : !u.is_active ? (
                        <button type="button" className="btn btn--small btn--soft-success" disabled={update.isPending} onClick={() => update.mutate({ id: u.id, isActive: true })}>
                          Reactivate {u.username}
                        </button>
                      ) : confirming === u.id ? (
                        <span className="row-actions">
                          <button type="button" className="btn btn--small btn--danger" disabled={update.isPending} onClick={() => update.mutate({ id: u.id, isActive: false })}>
                            Confirm deactivate {u.username}
                          </button>
                          <button type="button" className="btn" onClick={() => setConfirming(null)}>Cancel</button>
                        </span>
                      ) : (
                        <button type="button" className="btn btn--small btn--soft-danger" onClick={() => setConfirming(u.id)}>
                          Deactivate {u.username}
                        </button>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </TableCard>)}</Paged>
      )}
    </>
  )
}
