import { describe, expect, it } from 'vitest'
import { passwordLinkTarget } from './emailLink'

describe('passwordLinkTarget', () => {
  it('sends invite and recovery links to the choose-a-password page, keeping the tokens', () => {
    expect(passwordLinkTarget('/', '#access_token=a&refresh_token=b&type=invite')).toBe('/reset-password#access_token=a&refresh_token=b&type=invite')
    expect(passwordLinkTarget('/login', '#access_token=a&type=recovery')).toBe('/reset-password#access_token=a&type=recovery')
  })
  it('leaves everything else alone', () => {
    expect(passwordLinkTarget('/reset-password', '#access_token=a&type=invite')).toBeNull()
    expect(passwordLinkTarget('/', '#access_token=a&type=magiclink')).toBeNull()
    expect(passwordLinkTarget('/', '#type=invite')).toBeNull()
    expect(passwordLinkTarget('/orders', '')).toBeNull()
  })
})
