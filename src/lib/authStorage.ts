/**
 * Where Supabase keeps the session.
 *  - "Remember me" ticked   -> localStorage   (survives closing the browser)
 *  - not ticked (default)   -> sessionStorage (gone when the tab/browser closes; safer on shared devices)
 * The choice itself is a harmless flag kept in localStorage.
 */
const PREF_KEY = 'shopadmin.remember'

export interface AuthStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
  setRemember(remember: boolean): void
  isRemembered(): boolean
}

export function createAuthStorage(local: Storage, session: Storage): AuthStorage {
  const isRemembered = () => local.getItem(PREF_KEY) === '1'
  const primary = () => (isRemembered() ? local : session)
  const secondary = () => (isRemembered() ? session : local)
  return {
    getItem: (key) => primary().getItem(key) ?? secondary().getItem(key),
    setItem(key, value) {
      primary().setItem(key, value)
      secondary().removeItem(key) // never leave a stale copy in the other store
    },
    removeItem(key) {
      local.removeItem(key)
      session.removeItem(key)
    },
    setRemember(remember) {
      local.setItem(PREF_KEY, remember ? '1' : '0')
    },
    isRemembered,
  }
}

export const authStorage: AuthStorage = createAuthStorage(window.localStorage, window.sessionStorage)
