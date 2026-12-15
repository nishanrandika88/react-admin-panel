import { zodResolver } from '@hookform/resolvers/zod'
import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { Link, Navigate, useLocation } from 'react-router-dom'
import type { z } from 'zod'
import { useAuth } from '../auth/AuthContext'
import { loginSchema } from '../auth/schemas'
import { Field } from '../components/Field'
import { logoUrl, useBranding } from '../settings/api'

type Values = z.infer<typeof loginSchema>

export function LoginPage() {
  const { state, signIn } = useAuth()
  const location = useLocation()
  const [formError, setFormError] = useState<string | null>(null)
  const branding = useBranding()
  const logo = logoUrl(branding.data?.logo_path ?? null)
  const { register, handleSubmit, setValue, setFocus, formState: { errors, isSubmitting } } = useForm<Values>({
    resolver: zodResolver(loginSchema),
    defaultValues: { username: '', password: '', remember: false },
  })

  if (state.status === 'signedIn') {
    const from = (location.state as { from?: string } | null)?.from
    return <Navigate to={from && from !== '/login' ? from : '/'} replace />
  }
  const notice = state.status === 'signedOut' ? state.notice : undefined

  const onSubmit = async (v: Values) => {
    setFormError(null)
    const { error } = await signIn(v.username, v.password, v.remember)
    if (error) {
      setFormError(error)
      setValue('password', '') // keep the username, clear only the secret
      setFocus('password')
    }
  }

  return (
    <main className="auth-page" id="main">
      <form className="card auth-card" onSubmit={handleSubmit(onSubmit)} noValidate aria-labelledby="login-title">
        {(logo || branding.data) && (
          <div className="auth-brand">
            {logo && <img className="auth-brand__logo" src={logo} alt="" />}
            {branding.data && <span className="auth-brand__name">{branding.data.business_name}</span>}
          </div>
        )}
        <h1 id="login-title">Sign in</h1>
        {notice && <p role="status" className="notice">{notice}</p>}
        {formError && <p role="alert" className="form-error">{formError}</p>}
        <Field label="Username" autoComplete="username" autoCapitalize="none" spellCheck={false} error={errors.username?.message} {...register('username')} />
        <Field label="Password" type="password" autoComplete="current-password" error={errors.password?.message} {...register('password')} />
        <label className="check">
          <input type="checkbox" {...register('remember')} />
          Remember me on this device
        </label>
        <p className="muted field__hint">Leave unticked on shared computers: you will be signed out when the browser closes.</p>
        <button className="btn btn--primary" type="submit" disabled={isSubmitting}>
          {isSubmitting ? 'Signing in…' : 'Sign in'}
        </button>
        <p><Link to="/forgot-password">Forgot your password?</Link></p>
      </form>
    </main>
  )
}
