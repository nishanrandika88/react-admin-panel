import { describe, expect, it } from 'vitest'
import { daysBetween, monthLabel, pctChange, rangeFor } from './period'

describe('rangeFor', () => {
  it('this month runs from the 1st to today', () => expect(rangeFor('this_month', '2026-12-21')).toEqual({ from: '2026-12-01', to: '2026-12-21' }))
  it('last month is the whole previous month, across a year end and a leap year', () => {
    expect(rangeFor('last_month', '2026-12-21')).toEqual({ from: '2026-11-01', to: '2026-11-30' })
    expect(rangeFor('last_month', '2027-01-05')).toEqual({ from: '2026-12-01', to: '2026-12-31' })
    expect(rangeFor('last_month', '2028-03-10')).toEqual({ from: '2028-02-01', to: '2028-02-29' })
  })
  it('last 30 days includes today', () => expect(rangeFor('last_30', '2026-12-21')).toEqual({ from: '2026-11-22', to: '2026-12-21' }))
  it('this year starts on 1 January', () => expect(rangeFor('this_year', '2026-12-21')).toEqual({ from: '2026-01-01', to: '2026-12-21' }))
})

describe('pctChange', () => {
  it('rounds the change and gives null with nothing before', () => {
    expect(pctChange(150, 100)).toBe(50)
    expect(pctChange(50, 100)).toBe(-50)
    expect(pctChange(10, 0)).toBeNull()
    expect(pctChange(Number.NaN, 5)).toBeNull()
  })
})

describe('daysBetween / monthLabel', () => {
  it('counts whole days and never goes negative', () => {
    expect(daysBetween('2026-12-14', '2026-12-21')).toBe(7)
    expect(daysBetween('2026-12-25', '2026-12-21')).toBe(0)
  })
  it('labels a month', () => expect(monthLabel('2026-12-01')).toBe('Dec 26'))
})
