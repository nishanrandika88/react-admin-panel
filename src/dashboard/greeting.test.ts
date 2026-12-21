import { describe, expect, it } from 'vitest'
import { attentionLine, firstName, greetingFor, hourIn } from './greeting'

describe('dashboard greeting', () => {
  it('picks the greeting from the hour', () => {
    expect([4, 5, 11, 12, 16, 17, 23].map(greetingFor)).toEqual(['Good evening', 'Good morning', 'Good morning', 'Good afternoon', 'Good afternoon', 'Good evening', 'Good evening'])
  })
  it('uses the shop time zone, not the device clock', () => {
    const t = new Date('2026-12-16T03:00:00Z')         // 08:30 in Colombo, 03:00 in UTC
    expect(hourIn('Asia/Colombo', t)).toBe(8)
    expect(hourIn('UTC', t)).toBe(3)
    expect(hourIn('Not/AZone', t)).toBe(t.getHours())
  })
  it('first name only', () => {
    expect(firstName('Ada Lovelace')).toBe('Ada')
    expect(firstName('  Sam ')).toBe('Sam')
  })
  it('builds the summary from the counts', () => {
    expect(attentionLine({ toStart: 3, toDispatch: 1, toComplete: 0, lowStock: 2 })).toBe('You have 3 orders to start, 1 to dispatch and 2 low-stock lines.')
    expect(attentionLine({ toStart: 0, toDispatch: 1, toComplete: 0, lowStock: 0 })).toBe('You have 1 order to dispatch.')
    expect(attentionLine({ toStart: 1, toDispatch: 0, toComplete: 0, lowStock: null })).toBe('You have 1 order to start.')
    expect(attentionLine({ toStart: 0, toDispatch: 0, toComplete: 2, lowStock: 1 })).toBe('You have 2 orders with the courier and 1 low-stock line.')
    expect(attentionLine({ toStart: 0, toDispatch: 0, toComplete: 0, lowStock: 0 })).toBe('Nothing is waiting on you right now.')
  })
})

describe('useHour', () => {
  it('moves on when the clock passes the hour while the page stays open', async () => {
    const { renderHook, act } = await import('@testing-library/react')
    const { useHour } = await import('./greeting')
    const { vi } = await import('vitest')
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    vi.setSystemTime(new Date('2026-12-21T05:50:00Z'))        // 11:20 in Colombo
    const { result } = renderHook(() => useHour('Asia/Colombo'))
    expect(result.current).toBe(11)
    act(() => { vi.setSystemTime(new Date('2026-12-21T06:40:00Z')); vi.advanceTimersByTime(30_000) })
    expect(result.current).toBe(12)
    vi.useRealTimers()
  })
})
