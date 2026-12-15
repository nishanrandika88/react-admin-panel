import { Navigate, Outlet, useLocation } from 'react-router-dom'
import { ErrorState, LoadingState } from '../components/StateViews'
import { useAuth } from './AuthContext'

export function RequireAuth() {
  const { state, retry } = useAuth()
  const location = useLocation()
  if (state.status === 'loading') return <LoadingState label="Checking your session…" />
  if (state.status === 'error') return <ErrorState message={state.message} onRetry={retry} />
  if (state.status === 'signedOut') return <Navigate to="/login" replace state={{ from: location.pathname }} />
  return <Outlet />
}

export function RequireAdmin() {
  const { state } = useAuth()
  if (state.status !== 'signedIn') return null // RequireAuth renders the loading/error/redirect states
  if (state.profile.role !== 'admin') {
    return <ErrorState title="No access" message="Only administrators can open this page." />
  }
  return <Outlet />
}
