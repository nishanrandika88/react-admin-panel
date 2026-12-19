import { screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { adminProfile, fakeAuth, renderWithAuth } from '../test/utils'
import { describePriceChange, type PriceAudit } from './history'
import { PriceHistory } from './PriceHistory'
import type { RefData } from '../reference/api'

const db = vi.hoisted(() => ({ audit: [] as unknown[], fail: false }))
vi.mock('../lib/supabase', () => ({
  getSupabase: () => ({
    from: (table: string) => {
      const rows = table === 'audit_log' ? db.audit : table === 'profiles' ? [{ id: 'u1', display_name: 'Ada' }] : []
      const q: Record<string, unknown> = {
        select: () => q, in: () => q, order: () => q, limit: () => q,
        single: async () => ({ data: { business_name: 'T', currency_code: 'LKR', currency_minor_digits: 2, timezone: 'Asia/Colombo', margin_percent: '30', date_format: 'dmy', logo_path: null }, error: null }),
        then: (f: (v: unknown) => unknown) => Promise.resolve(table === 'audit_log' && db.fail ? { data: null, error: { message: 'x' } } : { data: rows, error: null }).then(f),
      }
      return q
    },
  }),
}))

const tables = {
  products: [{ id: 'p1', name: 'Prod A' }],
  product_variants: [{ id: 'v1', product_id: 'p1', name: 'Type X' }],
  sizes: [{ id: 'z1', variant_id: 'v1', label: 'S' }],
  colors: [{ id: 'c1', name: 'Sand' }], gsm_options: [{ id: 'g1', label: '190' }], fabrics: [{ id: 'f1', name: 'Cotton' }],
  print_types: [{ id: 'pt1', name: 'DTF' }], print_sizes: [{ id: 'ps1', name: 'A4' }], packing_items: [{ id: 'k1', name: 'Bag' }],
}
const data = { tables, settings: { currency_code: 'LKR', currency_minor_digits: 2, margin_percent: 30 } } as unknown as RefData
const ts = { variant_id: 'v1', color_id: 'c1', gsm_id: 'g1', fabric_id: 'f1', size_id: 'z1' }
const e = (id: number, table_name: string, old_data: unknown, new_data: unknown): PriceAudit & { who: string } =>
  ({ id, at: '2026-12-10T08:00:00Z', actor_id: 'u1', action: 'update', table_name, old_data, new_data, who: 'Ada' } as PriceAudit & { who: string })

beforeEach(() => { db.audit = []; db.fail = false })

describe('describePriceChange', () => {
  it('describes a changed, a new and a removed t-shirt price', () => {
    expect(describePriceChange(e(1, 'tshirt_prices', { ...ts, price_minor: 150000, archived_at: null }, { ...ts, price_minor: 160000, archived_at: null }), tables, 2)).toMatchObject({ from: '1500.00', to: '1600.00' })
    expect(describePriceChange(e(2, 'tshirt_prices', null, { ...ts, price_minor: 100, archived_at: null }), tables, 2)).toMatchObject({ from: 'No price', to: '1.00' })
    expect(describePriceChange(e(3, 'tshirt_prices', { ...ts, price_minor: 100, archived_at: null }, { ...ts, price_minor: 100, archived_at: '2026-12-11' }), tables, 2)).toMatchObject({ from: '1.00', to: 'No price' })
    expect(describePriceChange(e(1, 'tshirt_prices', { ...ts, price_minor: 150000, archived_at: null }, { ...ts, price_minor: 160000, archived_at: null }), tables, 2)!.what).toContain('Sand')
  })
  it('describes print and packing prices and skips edits that did not touch the price', () => {
    expect(describePriceChange(e(4, 'print_prices', { print_type_id: 'pt1', print_size_id: 'ps1', price_minor: 500, archived_at: null }, { print_type_id: 'pt1', print_size_id: 'ps1', price_minor: 600, archived_at: null }), tables, 2)).toMatchObject({ what: 'Print: DTF · A4', to: '6.00' })
    expect(describePriceChange(e(5, 'packing_items', { id: 'k1', name: 'Bag', unit_price_minor: null }, { id: 'k1', name: 'Bag', unit_price_minor: 250 }), tables, 2)).toMatchObject({ what: 'Packing: Bag', from: 'No price', to: '2.50' })
    expect(describePriceChange(e(6, 'packing_items', { id: 'k1', name: 'Bag', unit_price_minor: 250 }, { id: 'k1', name: 'Bags', unit_price_minor: 250 }), tables, 2)).toBeNull()
  })
})

describe('PriceHistory', () => {
  const show = () => renderWithAuth(<PriceHistory data={data} />, fakeAuth({ status: 'signedIn', profile: adminProfile }))
  it('lists changes with who, what, from and to', async () => {
    db.audit = [{ id: 1, at: '2026-12-10T08:00:00Z', actor_id: 'u1', action: 'update', table_name: 'tshirt_prices', old_data: { ...ts, price_minor: 150000, archived_at: null }, new_data: { ...ts, price_minor: 160000, archived_at: null } }]
    show()
    expect(await screen.findByText('Ada')).toBeInTheDocument()
    expect(screen.getByText('1500.00')).toBeInTheDocument()
    expect(screen.getByText('1600.00')).toBeInTheDocument()
  })
  it('says so when there are no changes, and shows a load error', async () => {
    show()
    expect(await screen.findByText('No price changes recorded yet.')).toBeInTheDocument()
  })
  it('shows an error when the history cannot load', async () => {
    db.fail = true
    show()
    expect(await screen.findByText('Could not load the price history.')).toBeInTheDocument()
  })
})
