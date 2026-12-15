/**
 * An invite or reset email link signs the user in through the URL hash (`#access_token=…&type=invite`).
 * When it lands anywhere but /reset-password (a dashboard invite uses the Site URL root), send it there,
 * keeping the hash, so the user always chooses a password. Runs before the Supabase client reads the URL.
 */
export function passwordLinkTarget(pathname: string, hash: string): string | null {
  if (pathname === '/reset-password') return null
  const params = new URLSearchParams(hash.replace(/^#/, ''))
  const type = params.get('type')
  if ((type === 'invite' || type === 'recovery') && params.has('access_token')) return `/reset-password${hash}`
  return null
}
