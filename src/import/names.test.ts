import { describe, expect, it } from 'vitest'
import { newValues, replaceName, similarName, type Existing } from './names'
import { COLUMNS, readRows } from './rows'

describe('look-alike names', () => {
  it('finds other spellings', () => {
    expect(similarName('Cloth Tag', ['Clothe tag', 'Tag code'])).toBe('Clothe tag')
    expect(similarName("Ziplock Bag 10' 14'", ['Zip lock bag · 12 x 16', 'Zip lock bag · 10 x 14'])).toBe('Zip lock bag · 10 x 14')
    expect(similarName("Currier Bag 12' 16'", ['Courier bag · 12 x 16'])).toBe('Courier bag · 12 x 16')
  })

  it('does not guess between short names or different numbers', () => {
    for (const [v, have] of [['2XL', 'XL'], ['XS', 'XL'], ['A3', 'A4'], ['240', '260'], ['Pink', 'Peach'], ["Bag 10' 14'", "Bag 12' 16'"]]) expect(similarName(v!, [have!])).toBeNull()
  })

  it('suggests the existing name and writes it into every cell', () => {
    const rows = readRows([[...COLUMNS], COLUMNS.map((c) => (c === 'Item packing' ? 'Cloth Tag; Tag Code' : null))])
    const have = { packing_items: ['Clothe tag', 'Tag code'] } as Partial<Existing>
    const all = new Proxy(have, { get: (t, k) => t[k as keyof Existing] ?? [] }) as Existing
    expect(newValues(rows, all)).toEqual([{ title: 'Packing items', value: 'Cloth Tag', similar: 'Clothe tag' }])
    expect(replaceName(rows, 'Packing items', 'Cloth Tag', 'Clothe tag')[0]!.cells['Item packing']).toBe('Clothe tag; Tag Code')
  })
})
