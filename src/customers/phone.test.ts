import { describe, expect, it } from 'vitest'
import { canLookUp, phoneKey } from './phone'

describe('phoneKey', () => {
  it('matches the usual ways of writing one number', () => {
    expect(phoneKey('0771234567')).toBe('771234567')
    expect(phoneKey('+94 77 123 4567')).toBe('771234567')
    expect(phoneKey('077-123-4567')).toBe('771234567')
  })
  it('keeps short numbers whole and tells different numbers apart', () => {
    expect(phoneKey('1234567')).toBe('1234567')
    expect(phoneKey('0771234568')).not.toBe(phoneKey('0771234567'))
    expect(phoneKey('')).toBe('')
  })
  it('only looks up once there are enough digits', () => {
    expect(canLookUp('077123')).toBe(false)
    expect(canLookUp('0771234567')).toBe(true)
  })
})
