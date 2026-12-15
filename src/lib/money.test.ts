import { describe, expect, it } from 'vitest'
import { assertMinor, formatMinor, parseToMinor } from './money'

describe('parseToMinor', () => {
  it('converts decimals without float error', () => {
    expect(parseToMinor('0.10', 2)).toBe(10)
    expect(parseToMinor('1,234.5', 2)).toBe(123450)
    expect(parseToMinor('19.99', 2)).toBe(1999)
    expect(parseToMinor('7', 2)).toBe(700)
  })
  it('rejects bad input and excess precision', () => {
    expect(parseToMinor('', 2)).toBeNull()
    expect(parseToMinor('-5', 2)).toBeNull()
    expect(parseToMinor('1.234', 2)).toBeNull()
    expect(parseToMinor('abc', 2)).toBeNull()
  })
})

describe('formatMinor', () => {
  it('formats using the configured digits', () => {
    expect(formatMinor(123456, 'LKR', 2, 'en-US')).toContain('1,234.56')
  })
  it('rejects non-integer amounts', () => {
    expect(() => formatMinor(1.5, 'LKR', 2)).toThrow(RangeError)
    expect(() => assertMinor(Number.NaN)).toThrow(RangeError)
  })
})
