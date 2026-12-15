import { zodResolver } from '@hookform/resolvers/zod'
import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { Link } from 'react-router-dom'
import type { z } from 'zod'
import { forgotSchema } from '../auth/schemas'
import { Field } from '../components/Field'
import { callFunction } from '../lib/functions'
import { getSupabase } from '../lib/supabase'

type Values = z.infer<typeof forgotSchema>

export function ForgotPasswordPage() {
  const [sent, setSent] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const { register, handleSubmit, formState: { errors, isSubmitting } } = useForm<Values>({
    resolver: zodResolver(forgotSchema),
    defaultValues: { identifier: '' },
  })

  const onSubmit = async (v: Values) => {
    setFormError(null)
    const res = await callFunction(getSupabase(), 'request-password-reset', v)
    if (res.error) setFormError(res.error.message)
    else setSent(true)
  }

  return (
    <main className="auth-page" id="main">
      <form className="card auth-card" onSubmit={handleSubmit(onSubmit)} noValidate aria-labelledby="forgot-title">
        <h1 id="forgot-title">Reset your password</h1>
        {sent ? (
          <p role="status">If that account exists, a reset link has been sent to its recovery email.</p>
        ) : (
          <>
            {formError && <p role="alert" className="form-error">{formError}</p>}
            <Field label="Username or recovery email" autoComplete="username" autoCapitalize="none" error={errors.identifier?.message} {...register('identifier')} />
            <button className="btn btn--primary" type="submit" disabled={isSubmitting}>
              {isSubmitting ? 'Sending…' : 'Send reset link'}
            </button>
          </>
        )}
        <p><Link to="/login">Back to sign in</Link></p>
      </form>
    </main>
  )
}
