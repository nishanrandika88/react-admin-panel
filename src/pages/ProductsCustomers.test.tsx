import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { adminProfile, fakeAuth, renderWithAuth, staffProfile } from '../test/utils'
import { CustomersPage } from './CustomersPage'
import { ProductsPage } from './ProductsPage'

// Fixture values are test data, not business data.
const db = vi.hoisted(() => ({ data: {} as Record<string, Record<string, unknown>[]>, inserts: [] as { table: string; values: unknown }[], uploaded: [] as string[] }))
vi.mock('../lib/supabase', () => ({
  getSupabase: () => ({
    from: (table: string) => {
      const q: Record<string, unknown> = {}
      for (const m of ['order', 'is', 'eq', 'or', 'range', 'limit', 'ilike']) q[m] = () => q
      q.single = async () => ({ data: { currency_code: 'LKR', currency_minor_digits: 2, margin_percent: '30' }, error: null })
      q.maybeSingle = async () => ({ data: null, error: null })
      q.then = (f: (v: unknown) => unknown) => Promise.resolve({ data: db.data[table] ?? [], error: null, count: (db.data[table] ?? []).length }).then(f)
      return { select: () => q, insert: async (values: unknown) => { db.inserts.push({ table, values }); return { error: null } } }
    },
    storage: { from: () => ({ createSignedUrls: async (paths: string[]) => ({ data: paths.map((p) => ({ path: p, signedUrl: `https://files.test/${p}?token=t` })), error: null }), remove: async () => ({ error: null }) }) },
    auth: { getSession: async () => ({ data: { session: null } }) },
  }),
}))

const admin = () => fakeAuth({ status: 'signedIn', profile: adminProfile })
const staff = () => fakeAuth({ status: 'signedIn', profile: staffProfile })

beforeEach(() => {
  db.inserts = []
  db.data = {
    customers: [{ id: 'c1', display_id: 'CUS-000001', name: 'Test Buyer', phone: '0771234567', email: null, address: '1 Test Road', notes: null, archived_at: null, created_at: '2026-12-01' }],
    designs: [{ id: 'd1', code: 'DES-0001', name: 'Sample Design', description: null, print_type_id: 'pt1', archived_at: null }],
    product_images: [{ id: 'i1', design_id: 'd1', storage_path: 'design/d1/f1.png', mime_type: 'image/png', size_bytes: 10, kind: 'front', alt_text: null, sort_order: 0, is_cover: true }],
    products: [{ id: 'pr1', name: 'T-shirt' }], product_variants: [{ id: 'v1', product_id: 'pr1', name: 'Type X', archived_at: null }],
    colors: [{ id: 'c1', name: 'Sand', archived_at: null }], sizes: [{ id: 'z1', variant_id: 'v1', label: 'M', archived_at: null }],
    print_types: [{ id: 'pt1', name: 'DTF', is_none: false, archived_at: null }],
  }
})

describe('CustomersPage', () => {
  it('lists customers and lets staff edit but not deactivate', async () => {
    renderWithAuth(<CustomersPage />, staff())
    expect(await screen.findByRole('cell', { name: 'Test Buyer' })).toBeInTheDocument()
    expect(screen.getByText('CUS-000001')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Edit Test Buyer/ })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Deactivate/ })).not.toBeInTheDocument()
  })
  it('admin sees Deactivate', async () => {
    renderWithAuth(<CustomersPage />, admin())
    expect(await screen.findByRole('button', { name: /Deactivate Test Buyer/ })).toBeInTheDocument()
  })
  it('validates a new customer before saving, then saves trimmed values', async () => {
    renderWithAuth(<CustomersPage />, staff())
    await userEvent.click(await screen.findByRole('button', { name: 'New customer' }))
    await userEvent.click(screen.getByRole('button', { name: 'Save customer' }))
    expect(await screen.findByText(/Enter the customer's name/)).toBeInTheDocument()
    expect(screen.getByText(/7 to 15 digits/, { selector: '.field__error' })).toBeInTheDocument()
    expect(db.inserts).toHaveLength(0)
    await userEvent.type(screen.getByLabelText('Name'), '  Kamala ')
    await userEvent.type(screen.getByLabelText('Mobile number'), '0779999999')
    await userEvent.click(screen.getByRole('button', { name: 'Save customer' }))
    await waitFor(() => expect(db.inserts).toEqual([{ table: 'customers', values: { name: 'Kamala', phone: '0779999999', email: null, address: '', notes: null } }]))
  })
  it('shows a helpful empty state', async () => {
    db.data.customers = []
    renderWithAuth(<CustomersPage />, staff())
    expect(await screen.findByText('No customers yet')).toBeInTheDocument()
  })
})

describe('ProductsPage (artworks)', () => {
  it('shows artworks and their pictures; staff can add pictures but not change the list', async () => {
    renderWithAuth(<ProductsPage />, staff())
    expect(await screen.findByRole('heading', { name: /Sample Design/, level: 2 })).toBeInTheDocument()
    expect(await screen.findByAltText('Sample Design')).toHaveAttribute('src', expect.stringContaining('design/d1/f1.png'))   // the cover on the card
    await userEvent.click(screen.getByRole('button', { name: /^Picture$/ }))
    expect(screen.getByRole('button', { name: /Remove/ })).toBeInTheDocument()          // one picture: replace it by removing it first
    expect(screen.queryByLabelText('Choose a picture')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'New artwork' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Deactivate/ })).not.toBeInTheDocument()
  })
  it('artworks can be shown as thumbnails or as a list, and the choice is remembered', async () => {
    localStorage.removeItem('artworks-view')
    const first = renderWithAuth(<ProductsPage />, staff())
    await screen.findByRole('heading', { name: /Sample Design/, level: 2 })
    const grid = () => document.querySelector('.artwork-grid')!
    expect(grid()).not.toHaveClass('artwork-grid--list')
    expect(screen.getByRole('button', { name: 'Thumbnails' })).toHaveAttribute('aria-pressed', 'true')
    await userEvent.click(screen.getByRole('button', { name: 'List' }))
    expect(grid()).toHaveClass('artwork-grid--list')
    first.unmount()
    renderWithAuth(<ProductsPage />, staff())
    await screen.findByRole('heading', { name: /Sample Design/, level: 2 })
    expect(grid()).toHaveClass('artwork-grid--list')
    localStorage.removeItem('artworks-view')
  })
  it('admin can start a new artwork; it needs a name and a print technique', async () => {
    renderWithAuth(<ProductsPage />, admin())
    await userEvent.click(await screen.findByRole('button', { name: 'New artwork' }))
    await userEvent.click(screen.getByRole('button', { name: 'Save artwork' }))
    expect(await screen.findByText('Enter a name for the artwork.')).toBeInTheDocument()
    await userEvent.type(screen.getByLabelText('Artwork name'), 'Another')
    await userEvent.click(screen.getByRole('button', { name: 'Save artwork' }))
    expect(await screen.findByText(/Choose how it is printed/)).toBeInTheDocument()
    await userEvent.selectOptions(screen.getByLabelText('How it is printed'), 'pt1')
    await userEvent.click(screen.getByRole('button', { name: 'Save artwork' }))
    await waitFor(() => expect(db.inserts[0]).toMatchObject({ table: 'designs', values: { name: 'Another', print_type_id: 'pt1' } }))
  })
  it('rejects a disguised file with a plain message and uploads nothing', async () => {
    renderWithAuth(<ProductsPage />, staff())
    db.data.product_images = []
    await userEvent.click(await screen.findByRole('button', { name: /^Add picture$/ }))
    const inputs = await screen.findAllByLabelText('Choose a picture')
    const fake = new File([new Uint8Array([0x4d, 0x5a, 0x90, 0, 1, 2, 3, 4])], 'virus.png', { type: 'image/png' })
    await userEvent.upload(inputs[0]!, fake)
    expect(await screen.findByText(/content does not match/)).toBeInTheDocument()
    expect(db.inserts.filter((i) => i.table === 'product_images')).toHaveLength(0)
  })
  it('shows an empty state when there are no artworks', async () => {
    db.data.designs = []
    renderWithAuth(<ProductsPage />, admin())
    expect(await screen.findByText('No artworks yet')).toBeInTheDocument()
  })
})

describe('returning customer on the order form', () => {
  it('offers the saved details for a known number and fills them on request', async () => {
    const { OrderForm, blankOrder } = await import('../orders/OrderForm')
    const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query')
    const { render } = await import('@testing-library/react')
    const api = await import('../customers/api')
    vi.spyOn(api, 'useCustomerByPhone').mockImplementation((phone: string) => ({ data: phone.replace(/\D/g, '').length >= 9 ? { id: 'c1', display_id: 'CUS-000001', name: 'Saved Name', address: 'Saved Address' } : null }) as never)
    render(
      <QueryClientProvider client={new QueryClient()}>
        <OrderForm recognizeCustomers mode="create" defaults={blankOrder('2026-12-19')} tables={{}} currency={{ code: 'LKR', digits: 2 }} marginPercent={30} today="2026-12-19" onSubmit={async () => {}} onCancel={() => {}} />
      </QueryClientProvider>,
    )
    expect(screen.queryByText(/Returning customer/)).not.toBeInTheDocument()
    await userEvent.type(screen.getByLabelText('Contact number'), '0771234567')
    expect(await screen.findByText(/Returning customer CUS-000001/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Use these details' }))
    expect(screen.getByLabelText('Customer name')).toHaveValue('Saved Name')
    expect(screen.getByLabelText('Delivery address')).toHaveValue('Saved Address')
    expect(await screen.findByText(/already filled in/)).toBeInTheDocument()
  })
})
