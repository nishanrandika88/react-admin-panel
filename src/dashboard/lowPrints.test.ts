import { describe, expect, it } from 'vitest'
import { lowPrints } from './lowPrints'

const line = (label: string, onHand: number, reserved: number, alertAt: number | null = null) => ({ key: label, label, onHand, reserved, alertAt })

describe('lowPrints', () => {
  it('flags short (held more than owned), and nothing left; ignores healthy and never-stocked lines', () => {
    const r = lowPrints([line('A', 5, 2), line('B', 2, 3), line('C', 3, 3), line('D', 0, 0)])
    expect(r.map((x) => [x.label, x.level, x.available])).toEqual([['B', 'short', -1], ['C', 'low', 0]])
  })
  it('uses the alert when one is set', () => {
    const r = lowPrints([line('A', 8, 3, 5), line('B', 9, 3, 5)])
    expect(r.map((x) => x.label)).toEqual(['A'])
  })
})
