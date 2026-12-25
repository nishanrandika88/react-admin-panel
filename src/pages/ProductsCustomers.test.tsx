import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { adminProfile, fakeAuth, renderWithAuth, staffProfile } from '../test/utils'
import { CustomersPage } from './CustomersPage'
import { ProductsPage } from './ProductsPage'

// Fixture values are test data, not business data.
const db = vi.hoisted(() => ({ data: {} as Record<string, Record<string, unknown>[]>, inserts: [] as { table: string; values: unknown }[], uploaded: [] as string[], rpcs: [] as { name: string; args: unknown }[], ors: [] as { table: string; filter: string }[], rpcError: null as null | { message: string; hint?: string } }))
vi.mock('../lib/supabase', () => ({
  getSupabase: () => ({
    from: (table: string) => {
      const q: Record<string, unknown> = {}
      for (const m of ['order', 'is', 'eq', 'range', 'limit', 'ilike', 'in']) q[m] = () => q
      q.or = (filter: string) => { db.ors.push({ table, filter }); return q }
      q.single = async () => ({ data: { currency_code: 'LKR', currency_minor_digits: 2, margin_percent: '30' }, error: null })
      q.maybeSingle = async () => ({ data: null, error: null })
      q.then = (f: (v: unknown) => unknown) => Promise.resolve({ data: db.data[table] ?? [], error: null, count: (db.data[table] ?? []).length }).then(f)
      return { select: () => q, insert: async (values: unknown) => { db.inserts.push({ table, values }); return { error: null } } }
    },
    rpc: async (name: string, args: unknown) => { db.rpcs.push({ name, args }); return { data: null, error: db.rpcError } },
    storage: { from: () => ({ createSignedUrls: async (paths: string[]) => ({ data: paths.map((p) => ({ path: p, signedUrl: `https://files.test/${p}?token=t` })), error: null }), remove: async () => ({ error: null }) }) },
    auth: { getSession: async () => ({ data: { session: null } }) },
  }),
}))

const admin = () => fakeAuth({ status: 'signedIn', profile: adminProfile })
const staff = () => fakeAuth({ status: 'signedIn', profile: staffProfile })

beforeEach(() => {
  db.inserts = []; db.rpcs = []; db.ors = []; db.rpcError = null
  db.data = {
    customer_aliases: [{ phone_key: '722222222', phone: '0722222222', label: 'WhatsApp', kind: 'added', customer_id: 'c1' }, { phone_key: '773333333', phone: '0773333333', label: null, kind: 'merged', customer_id: 'c1' }],
    customers: [{ id: 'c1', display_id: 'CUS-000001', name: 'Test Buyer', phone: '0771234567', email: null, address: '1 Test Road', notes: null, archived_at: null, created_at: '2026-12-01' }],
    designs: [{ id: 'd1', code: 'DES-0001', name: 'Sample Design', description: null, print_type_id: 'pt1', source: 'in_house', customer_id: null, archived_at: null }],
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
  it('shows each customer\'s other numbers under the main one', async () => {
    renderWithAuth(<CustomersPage />, staff())
    const cell = (await screen.findByText('0771234567')).closest('td')!
    expect(cell).toHaveTextContent('0722222222 (WhatsApp)')
    expect(cell).toHaveTextContent('0773333333')
  })
  it('a new customer can be given other numbers right away; they are checked on screen and saved together with the customer', async () => {
    renderWithAuth(<CustomersPage />, staff())
    await userEvent.click(await screen.findByRole('button', { name: 'New customer' }))
    await userEvent.type(screen.getByLabelText('Name'), 'Kamala')
    await userEvent.type(screen.getByLabelText('Mobile number'), '0779999999')
    const add = async (n: string, label = '') => {
      await userEvent.clear(screen.getByLabelText('New number')); await userEvent.clear(screen.getByLabelText('Label (optional)'))
      await userEvent.type(screen.getByLabelText('New number'), n)
      if (label) await userEvent.type(screen.getByLabelText('Label (optional)'), label)
      await userEvent.click(screen.getByRole('button', { name: 'Add number' }))
    }
    await add('12ab'); expect(await screen.findByText(/7 to 15 digits/, { selector: '[role=alert]' })).toBeInTheDocument()
    await add('+94 77 999 9999'); expect(screen.getByText('That is already the main number.')).toBeInTheDocument()
    await add('0712222222', 'WhatsApp'); expect(screen.getByText('0712222222', { selector: 'strong' })).toBeInTheDocument()
    await add('071 222 2222'); expect(screen.getByText('That number is already in the list.')).toBeInTheDocument()
    await add('0713333333'); await add('0714444444')
    await userEvent.click(screen.getByRole('button', { name: 'Remove 0714444444' }))
    expect(screen.queryByText('0714444444', { selector: 'strong' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Save customer' }))
    await waitFor(() => expect(db.rpcs).toEqual([{ name: 'create_customer', args: { p_name: 'Kamala', p_phone: '0779999999', p_email: null, p_address: '', p_notes: null,
      p_phones: [{ phone: '0712222222', label: 'WhatsApp' }, { phone: '0713333333', label: null }] } }]))
    expect(db.inserts).toHaveLength(0)
  })
  it('if the database refuses a number the form stays open with the reason and everything typed', async () => {
    db.rpcError = { message: 'That number belongs to CUS-000002 (Kamal).', hint: 'user' }
    renderWithAuth(<CustomersPage />, staff())
    await userEvent.click(await screen.findByRole('button', { name: 'New customer' }))
    await userEvent.type(screen.getByLabelText('Name'), 'Kamala')
    await userEvent.type(screen.getByLabelText('Mobile number'), '0779999999')
    await userEvent.type(screen.getByLabelText('New number'), '0712222222{Enter}')
    expect(db.rpcs).toHaveLength(0)                                     // Enter adds the number, it does not save the customer
    await userEvent.click(screen.getByRole('button', { name: 'Save customer' }))
    expect(await screen.findByText('That number belongs to CUS-000002 (Kamal).')).toBeInTheDocument()
    expect(screen.getByLabelText('Name')).toHaveValue('Kamala')
    expect(screen.getByText('0712222222', { selector: 'strong' })).toBeInTheDocument()
  })
  it('adds another number with a label for an existing customer, and shows the database message when it is refused', async () => {
    renderWithAuth(<CustomersPage />, staff())
    await userEvent.click(await screen.findByRole('button', { name: /Edit Test Buyer/ }))
    const form = await screen.findByRole('form', { name: 'Edit Test Buyer' })
    expect(await within(form).findByText('0722222222', { selector: 'strong' })).toBeInTheDocument()
    expect(screen.getByText('from a merged customer')).toBeInTheDocument()
    await userEvent.type(screen.getByLabelText('New number'), '0714444444')
    await userEvent.type(screen.getByLabelText('Label (optional)'), 'Home')
    await userEvent.click(screen.getByRole('button', { name: 'Add number' }))
    await waitFor(() => expect(db.rpcs).toEqual([{ name: 'add_customer_phone', args: { p_customer: 'c1', p_phone: '0714444444', p_label: 'Home' } }]))
    db.rpcError = { message: 'That number belongs to CUS-000002 (Kamal).', hint: 'user' }
    await userEvent.type(screen.getByLabelText('New number'), '0715555555')
    await userEvent.click(screen.getByRole('button', { name: 'Add number' }))
    expect(await screen.findByText('That number belongs to CUS-000002 (Kamal).')).toBeInTheDocument()
  })
  it('only numbers added by hand can be removed, and Enter adds the number instead of saving the customer', async () => {
    renderWithAuth(<CustomersPage />, staff())
    await userEvent.click(await screen.findByRole('button', { name: /Edit Test Buyer/ }))
    await within(await screen.findByRole('form', { name: 'Edit Test Buyer' })).findByText('0722222222', { selector: 'strong' })
    expect(screen.getAllByRole('button', { name: /^Remove / })).toHaveLength(1)
    await userEvent.click(screen.getByRole('button', { name: 'Remove 0722222222' }))
    await waitFor(() => expect(db.rpcs).toContainEqual({ name: 'remove_customer_phone', args: { p_phone_key: '722222222' } }))
    await userEvent.type(screen.getByLabelText('New number'), '0716666666{Enter}')
    await waitFor(() => expect(db.rpcs.at(-1)).toMatchObject({ name: 'add_customer_phone' }))
    expect(db.inserts).toHaveLength(0)
  })
  it('searching by a number also matches how it was saved, and finds customers through their other numbers', async () => {
    renderWithAuth(<CustomersPage />, staff())
    await screen.findByRole('cell', { name: 'Test Buyer' })
    await userEvent.type(screen.getByRole('searchbox', { name: /Search customers/ }), '0722222222')
    await waitFor(() => expect(db.ors.some((o) => o.table === 'customers' && o.filter.includes('phone_key.ilike."*722222222*"'))).toBe(true))
    const main = db.ors.findLast((o) => o.table === 'customers')!.filter
    expect(main).toContain('phone.ilike."*0722222222*"')                         // the number as typed
    expect(main).toContain('id.in.(c1)')                                         // the customer who has it as another number (found through customer_aliases)
    const other = db.ors.findLast((o) => o.table === 'customer_aliases')!.filter
    expect(other).toContain('phone_key.ilike."*722222222*"')
  })
  it('a name search stays a name search (no number matching)', async () => {
    renderWithAuth(<CustomersPage />, staff())
    await screen.findByRole('cell', { name: 'Test Buyer' })
    await userEvent.type(screen.getByRole('searchbox', { name: /Search customers/ }), 'Buyer')
    await waitFor(() => expect(db.ors.some((o) => o.table === 'customers' && o.filter.includes('name.ilike."*Buyer*"'))).toBe(true))
    expect(db.ors.filter((o) => o.table === 'customers').every((o) => !o.filter.includes('phone_key'))).toBe(true)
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
  it('keeps in-house and custom artworks apart in tabs, with a badge on each card', async () => {
    db.data.designs = [...(db.data.designs ?? []), { id: 'd9', code: 'DES-0009', name: 'Customer Logo', description: null, print_type_id: 'pt1', source: 'custom', customer_id: null, archived_at: null }]
    renderWithAuth(<ProductsPage />, staff())
    expect(await screen.findByRole('heading', { name: /Sample Design/, level: 2 })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'All (2)' })).toHaveAttribute('aria-pressed', 'true')       // opens on All: both kinds, each with its badge
    expect(screen.getByRole('heading', { name: /Customer Logo/, level: 2 })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'In-house (1)' }))
    expect(screen.queryByRole('heading', { name: /Customer Logo/ })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Custom (1)' }))
    expect(await screen.findByRole('heading', { name: /Customer Logo/, level: 2 })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: /Sample Design/ })).not.toBeInTheDocument()
    expect(screen.getByText('Not linked to a customer')).toBeInTheDocument()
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
    vi.spyOn(api, 'useCustomerByPhone').mockImplementation((phone: string) => ({ data: phone.replace(/\D/g, '').length >= 9 ? { id: 'c1', display_id: 'CUS-000001', name: 'Saved Name', phone: '0771234567', address: 'Saved Address' } : null }) as never)
    render(
      <QueryClientProvider client={new QueryClient()}>
        <OrderForm recognizeCustomers mode="create" defaults={blankOrder('2026-12-19')} tables={{}} currency={{ code: 'LKR', digits: 2 }} orderMarginPercent={0} pricing={{ costs: new Map(), products: [], margin: { type: 'percent', value: 30 } }} today="2026-12-19" onSubmit={async () => {}} onCancel={() => {}} />
      </QueryClientProvider>,
    )
    expect(screen.queryByText(/Returning customer/)).not.toBeInTheDocument()
    await userEvent.type(screen.getByLabelText('Contact number'), '0771234567')
    expect(await screen.findByText(/Returning customer CUS-000001/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Use these details' }))
    expect(screen.getByLabelText('Customer name')).toHaveValue('Saved Name')
    expect(screen.getByLabelText('Delivery address')).toHaveValue('Saved Address')
    // the customer's other numbers can be picked as this order's contact number
    await userEvent.click(await screen.findByRole('button', { name: '0722222222 (WhatsApp)' }))
    expect(screen.getByLabelText('Contact number')).toHaveValue('0722222222')
    expect(await screen.findByText(/already filled in/)).toBeInTheDocument()
  })
})
