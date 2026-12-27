import { describe, expect, it } from 'vitest'
import { categoryOf, noneId, showSpec, sizeFits, specFor, specText } from './specs'

const t = {
  products: [{ id: 'tee' }, { id: 'denim', needs_gsm: false, needs_fabric: true, size_ids: ['s32'] }],
  product_variants: [{ id: 'slim', product_id: 'denim' }],
  gsm_options: [{ id: 'g220', label: '220' }, { id: 'nog', label: 'N/A', is_none: true }],
  fabrics: [{ id: 'cot', name: 'Cotton' }, { id: 'nof', name: 'N/A', is_none: true }],
}

describe('category rules', () => {
  it('offers only the sizes a category lists, or all of them', () => {
    expect([sizeFits(t, 'tee', 'sM'), sizeFits(t, 'denim', 'sM'), sizeFits(t, categoryOf(t, 'slim'), 's32')]).toEqual([true, false, true])
  })

  it('fills "none" for what a category does not have, and clears it for one that does', () => {
    expect(specFor(t, 'gsm_options', 'denim', 'g220')).toBe(noneId(t, 'gsm_options'))
    expect(specFor(t, 'gsm_options', 'tee', 'nog')).toBe('')
    expect([showSpec(t, 'gsm_options', 'denim', 'nog'), showSpec(t, 'gsm_options', 'denim', 'g220'), showSpec(t, 'fabrics', 'denim')]).toEqual([false, true, true])
  })

  it('writes only what the item has', () => {
    expect([specText(t, 'g220', 'cot'), specText(t, 'nog', 'cot'), specText(t, 'nog', 'nof')]).toEqual(['220 GSM · Cotton', 'Cotton', ''])
  })
})
