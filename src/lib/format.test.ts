import { describe, expect, it } from 'vitest'
import { formatDateOnly, formatDateTime } from './format'

describe('date display preference', () => {
  it('formats a plain date three ways and leaves non-dates alone', () => {
    expect(formatDateOnly('2026-12-31', 'dmy')).toBe('31/12/2026')
    expect(formatDateOnly('2026-12-31', 'mdy')).toBe('12/31/2026')
    expect(formatDateOnly('2026-12-31', 'ymd')).toBe('2026-12-31')
    expect(formatDateOnly('soon', 'dmy')).toBe('soon')
  })
  it('formats a timestamp in the shop time zone', () => {
    expect(formatDateTime('2026-12-31T20:00:00Z', 'Asia/Colombo', 'dmy')).toBe('01/01/2027 01:30')
    expect(formatDateTime('2026-12-31T20:00:00Z', 'UTC', 'ymd')).toBe('2026-12-31 20:00')
    expect(formatDateTime('nope', 'UTC', 'dmy')).toBe('nope')
  })
})
