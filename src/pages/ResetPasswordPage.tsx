import { zodResolver } from '@hookform/resolvers/zod'
import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { Link, useNavigate } from 'react-router-dom'
import type { z } from 'zod'
import { useAuth } from '../auth/AuthContext'
import { newPasswordSchema } from '../auth/schemas'
import { Field } from '../components/Field'
import { LoadingState } from '../components/StateViews'
import { getSupabase } from '../lib/supabase'

type Values = z.infer<typeof newPasswordSchema>

/** Landing page for both password-reset and invite emails: the link signs the user in, then they choose a password. */
export function ResetPasswordPage() {
  const { state } = useAuth()
  const navigate = useNavigate()
  const [formError, setFormError] = useState<string | null>(null)
  const { register, handleSubmit, formState: { errors, isSubmitting } } = useForm<Values>({
    resolver: zodResolver(newPasswordSchema),
    defaultValues: { password: '', confirm: '' },
  })

  if (state.status === 'loading') return <LoadingState label="Checking your link…" />
  if (state.status !== 'signedIn') {
    return (
      <main className="auth-page" id="main">
        <div className="card auth-card">
          <h1>Link expired or invalid</h1>
          <p>Request a new reset link and try again.</p>
          <p><Link to="/forgot-password">Request a new link</Link></p>
        </div>
      </main>
    )
  }

  const onSubmit = async (v: Values) => {
    setFormError(null)
    const { error } = await getSupabase().auth.updateUser({ password: v.password })
    if (error) setFormError(error.message)
    else navigate('/', { replace: true })
  }

  return (
    <main className="auth-page" id="main">
      <form className="card auth-card" onSubmit={handleSubmit(onSubmit)} noValidate aria-labelledby="reset-title">
        <h1 id="reset-title">Choose a password</h1>
        {formError && <p role="alert" className="form-error">{formError}</p>}
        <Field label="New password" type="password" autoComplete="new-password" hint="10 to 72 characters." error={errors.password?.message} {...register('password')} />
        <Field label="Confirm new password" type="password" autoComplete="new-password" error={errors.confirm?.message} {...register('confirm')} />
        <button className="btn btn--primary" type="submit" disabled={isSubmitting}>
          {isSubmitting ? 'Saving…' : 'Save password'}
        </button>
      </form>
    </main>
  )
}
