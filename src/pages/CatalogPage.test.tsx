import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { pricing, tables } from '../orders/testFixtures'
import { CatalogPage } from './CatalogPage'

const mutateAsync = vi.fn().mockResolvedValue('new')
const saved: unknown[] = []
const done = <T,>(data: T) => ({ data, isError: false, refetch: vi.fn() })
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ state: { status: 'signedIn', profile: { role: 'admin' } } }) }))
vi.mock('../reference/api', async (orig) => ({ ...(await orig<typeof import('../reference/api')>()), useReference: () => done({ tables, settings: { currency_code: 'LKR', currency_minor_digits: 2 } }) }))
vi.mock('../products/api', async (orig) => ({ ...(await orig<typeof import('../products/api')>()), useSignedUrls: () => ({ data: { 'main.png': '/main.png', 'sand.png': '/sand.png' } }) }))
vi.mock('../pricing/api', () => ({
  useProducts: () => done(saved), useCosts: () => done(pricing.costs), useGlobalMargin: () => done(pricing.margin),
  useSaveProduct: () => ({ mutateAsync, mutate: vi.fn(), isPending: false }),
}))

describe('CatalogPage: a product with variations', () => {
  beforeEach(() => mutateAsync.mockClear())

  it('saves the ticked options, the default choice and the price rows', async () => {
    render(<CatalogPage />)
    await userEvent.click(screen.getByRole('button', { name: 'New product' }))
    const form = within(screen.getByRole('form', { name: 'New product' }))
    await userEvent.selectOptions(form.getByLabelText('Type'), 'v1')
    const tick = async (group: string, name: string) => userEvent.click(within(form.getAllByRole('group', { name: group })[0]!).getByRole('checkbox', { name }))
    await tick('Colours', 'Sand'); await tick('Colours', 'Ink'); await tick('Sizes', 'M'); await tick('Sizes', 'L'); await tick('GSM', '180'); await tick('Fabrics', 'Fabric One')
    await userEvent.selectOptions(form.getByLabelText('Default size'), 'z2')
    await userEvent.click(form.getByRole('button', { name: 'Add a price row' }))
    await userEvent.type(form.getByLabelText('Row 1 price (LKR)'), '3000')
    const preview = within(form.getByRole('region', { name: 'Price preview' }))
    expect(preview.getAllByRole('row')).toHaveLength(3)          // heading + M and L
    expect(preview.getAllByText('LKR 3,000.00')).toHaveLength(2)
    expect(form.queryByRole('group', { name: 'Choices without a price row' })).not.toBeInTheDocument()
    await userEvent.click(form.getByRole('button', { name: 'Save product' }))
    expect(mutateAsync.mock.calls[0]![0].values).toMatchObject({
      variant_id: 'v1', color_id: 'c2', size_id: 'z2', color_ids: ['c2', 'c1'], size_ids: ['z2', 'z1'],
      price_rows: [{ size_ids: ['z2', 'z1'], gsm_ids: ['g1'], fabric_ids: ['f1'], price_minor: 300000 }], margin_type: null, margin_value: null,
    })
  })

  it('shows the main picture on the card, and a saved picture can be removed', async () => {
    saved.push({ id: 'cp', name: 'Saved tee', product_id: 'p1', variant_id: 'v1', color_id: 'c1', gsm_id: 'g1', fabric_id: 'f1', size_id: 'z1',
      color_ids: ['c1'], size_ids: ['z1'], gsm_ids: ['g1'], fabric_ids: ['f1'], prints: [], packing: [], price_minor: 100000, price_rows: [],
      margin_type: null, margin_value: null, image_path: 'main.png', color_images: { c1: 'sand.png' }, archived_at: null })
    render(<CatalogPage />)
    expect(screen.getByRole('img', { name: 'Saved tee' })).toHaveAttribute('src', '/main.png')
    await userEvent.click(screen.getByRole('button', { name: 'Edit' }))
    await userEvent.click(screen.getByRole('button', { name: 'Remove sand picture' }))
    await userEvent.click(screen.getByRole('button', { name: 'Save product' }))
    expect(mutateAsync.mock.calls[0]![0].removeImages).toEqual(['c1'])
    saved.length = 0
  })
})
