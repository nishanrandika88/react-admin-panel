import { expect, it } from 'vitest'
import { CATALOG_KEY as LEGACY } from './api'
import { CATALOG_KEY as PRODUCTS } from '../products/api'

// Two different hooks cache different data. Under one key, whichever page loaded first
// handed the other page data of the wrong shape (a blank page after saving an order).
it('the older catalog and the product catalog use different query keys', () => {
  expect(PRODUCTS).not.toEqual(LEGACY)
})
