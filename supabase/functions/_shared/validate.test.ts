import { describe, expect, it } from 'vitest'
import { normalizeUsername, parseCreateUser, parseLogin, parseResetRequest, parseUpdateUser } from './validate.ts'

describe('validate', () => {
  it('normalises usernames and rejects bad ones', () => {
    expect(normalizeUsername('  Ada.L ')).toBe('ada.l')
    for (const bad of ['ab', 'a b c', 'x'.repeat(33), 'a@b.c', 5, null]) expect(normalizeUsername(bad)).toBeNull()
  })
  it('login: bad username still parses (so the handler can answer generically)', () => {
    expect(parseLogin({ username: '!!', password: 'p' })).toEqual({ ok: true, value: { username: null, password: 'p' } })
    expect(parseLogin({ username: 'ada' }).ok).toBe(false)
    expect(parseLogin({ username: 'ada', password: '' }).ok).toBe(false)
    expect(parseLogin('x').ok).toBe(false)
  })
  it('reset request', () => {
    expect(parseResetRequest({ identifier: ' ada ' })).toEqual({ ok: true, value: { identifier: 'ada' } })
    expect(parseResetRequest({ identifier: 'a' }).ok).toBe(false)
  })
  it('create user needs username, name, email and role', () => {
    const ok = { username: 'Sam', displayName: ' Sam S ', email: ' Sam@Example.TEST ', role: 'staff' }
    expect(parseCreateUser(ok)).toEqual({ ok: true, value: { username: 'sam', displayName: 'Sam S', email: 'sam@example.test', role: 'staff' } })
    for (const patch of [{ username: 'x' }, { displayName: '' }, { email: 'nope' }, { role: 'owner' }]) {
      expect(parseCreateUser({ ...ok, ...patch }).ok).toBe(false)
    }
  })
  it('update user needs a uuid and at least one change', () => {
    const id = '3f2504e0-4f89-11d3-9a0c-0305e82c3301'
    expect(parseUpdateUser({ id, isActive: false })).toEqual({ ok: true, value: { id, isActive: false } })
    expect(parseUpdateUser({ id }).ok).toBe(false)
    expect(parseUpdateUser({ id: 'x', role: 'admin' }).ok).toBe(false)
    expect(parseUpdateUser({ id, role: 'root' }).ok).toBe(false)
    expect(parseUpdateUser({ id, isActive: 'no' }).ok).toBe(false)
  })
})
