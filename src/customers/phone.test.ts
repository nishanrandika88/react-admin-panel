import { describe, expect, it } from 'vitest'
import { canLookUp, numberSearchTerms, phoneKey } from './phone'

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

describe('numberSearchTerms', () => {
  it('matches the same number however it was saved or typed', () => {
    // 0771234567 is stored as 771234567 (the last 9 digits); +94 77 123 4567 gives the same key
    expect(numberSearchTerms('0771234567')).toContain('771234567')
    expect(numberSearchTerms('+94 77 123 4567')).toContain('771234567')
    expect(numberSearchTerms('(077) 123-4567')).toContain('771234567')
    expect(phoneKey('+94 77 123 4567')).toBe('771234567')
  })
  it('works for part of a number as it is typed: leading 0 and the 94 country code are dropped', () => {
    expect(numberSearchTerms('07712')).toEqual(['07712', '7712'])
    expect(numberSearchTerms('+94771')).toContain('771')
    expect(numberSearchTerms('9477123')).toContain('77123')
  })
  it('is empty for names, IDs and very short input, so those stay ordinary searches', () => {
    for (const t of ['', 'Nimal', 'CUS-000012', 'Nimal 0771234567', '12', '+9']) expect(numberSearchTerms(t), t).toEqual([])
  })
})
