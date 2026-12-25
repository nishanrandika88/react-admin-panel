import { describe, expect, it } from 'vitest'
import { suggestNames } from './names'

const parts = { category: 't-shirt', type: 'oversize', colour: 'apple green', size: 'M', gsm: '190', fabric: 'cotton', places: ['front', 'back'] }

describe('suggestNames', () => {
  it('builds readable names, the most descriptive short one first', () => {
    expect(suggestNames(parts)[0]).toBe('Apple Green Oversize T-shirt - M - Front & Back Print')
    expect(suggestNames({ ...parts, places: [] })[0]).toBe('Apple Green Oversize T-shirt - M - Plain')
  })
  it('leaves out names other products already have', () => {
    expect(suggestNames(parts, ['apple green oversize t-shirt - m - front & back print'])).not.toContain('Apple Green Oversize T-shirt - M - Front & Back Print')
  })
})
