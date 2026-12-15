import { beforeEach, describe, expect, it } from 'vitest'
import { createAuthStorage } from './authStorage'

let local: Storage, session: Storage
beforeEach(() => {
  localStorage.clear(); sessionStorage.clear()
  local = localStorage; session = sessionStorage
})

describe('authStorage', () => {
  it('defaults to session-only storage', () => {
    const s = createAuthStorage(local, session)
    s.setItem('k', 'v')
    expect(session.getItem('k')).toBe('v')
    expect(local.getItem('k')).toBeNull()
  })
  it('persists in localStorage when remember me is on', () => {
    const s = createAuthStorage(local, session)
    s.setRemember(true)
    s.setItem('k', 'v')
    expect(local.getItem('k')).toBe('v')
    expect(session.getItem('k')).toBeNull()
  })
  it('moves the value when the preference changes and never keeps two copies', () => {
    const s = createAuthStorage(local, session)
    s.setRemember(true); s.setItem('k', 'v1')
    s.setRemember(false); s.setItem('k', 'v2')
    expect(session.getItem('k')).toBe('v2')
    expect(local.getItem('k')).toBeNull()
  })
  it('reads from whichever store holds it, and removes from both', () => {
    const s = createAuthStorage(local, session)
    local.setItem('k', 'old')
    expect(s.getItem('k')).toBe('old')
    session.setItem('k', 'x')
    s.removeItem('k')
    expect(local.getItem('k')).toBeNull()
    expect(session.getItem('k')).toBeNull()
  })
  it('after a "browser restart" (session cleared) a non-remembered session is gone, a remembered one stays', () => {
    const s = createAuthStorage(local, session)
    s.setItem('a', '1')
    s.setRemember(true); s.setItem('b', '2')
    session.clear()
    expect(s.getItem('a')).toBeNull()
    expect(s.getItem('b')).toBe('2')
  })
})
