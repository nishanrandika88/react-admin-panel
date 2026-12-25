import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SettingsPage } from './SettingsPage'
import { adminProfile, fakeAuth, renderWithAuth } from '../test/utils'

const db = vi.hoisted(() => ({
  settings: {} as Record<string, unknown>,
  loadError: false,
  writes: [] as Record<string, unknown>[],
  updateResult: 'ok' as 'ok' | 'rls' | 'error',
  uploads: [] as { path: string; type: string }[],
  removed: [] as string[][],
  uploadError: false,
}))
vi.mock('../lib/supabase', () => ({
  getSupabase: () => ({
    from: () => ({
      select: () => ({ single: async () => (db.loadError ? { data: null, error: { message: 'x' } } : { data: db.settings, error: null }) }),
      update: (values: Record<string, unknown>) => ({ eq: () => ({ select: async () => {
        db.writes.push(values)
        if (db.updateResult === 'error') return { data: null, error: { code: 'XX000', message: 'boom' } }
        if (db.updateResult === 'rls') return { data: [], error: null }
        db.settings = { ...db.settings, ...values }
        return { data: [{ id: true }], error: null }
      } }) }),
    }),
    storage: { from: () => ({
      upload: async (path: string, _f: File, o: { contentType: string }) => { if (db.uploadError) return { error: { message: 'big' } }; db.uploads.push({ path, type: o.contentType }); return { error: null } },
      remove: async (p: string[]) => { db.removed.push(p); return { error: null } },
      getPublicUrl: (p: string) => ({ data: { publicUrl: `https://files.test/branding/${p}` } }),
    }) },
  }),
}))

const PNG = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])], 'logo.png', { type: 'image/png' })
const admin = () => fakeAuth({ status: 'signedIn', profile: adminProfile })

beforeEach(() => {
  db.writes = []; db.uploads = []; db.removed = []; db.updateResult = 'ok'; db.loadError = false; db.uploadError = false
  db.settings = { business_name: 'Test Shop', currency_code: 'LKR', currency_minor_digits: 2, timezone: 'Asia/Colombo', margin_percent: '30.00', date_format: 'dmy', logo_path: null, favicon_path: null, tab_title: null }
  URL.createObjectURL = vi.fn(() => 'blob:preview'); URL.revokeObjectURL = vi.fn()
  vi.stubGlobal('crypto', { randomUUID: () => '11111111-2222-3333-4444-555555555555' })
})

describe('SettingsPage', () => {
  it('shows loading, then every setting with a label saying what it affects', async () => {
    renderWithAuth(<SettingsPage />, admin())
    expect(screen.getByRole('status')).toHaveTextContent('Loading settings')
    expect(await screen.findByLabelText('Business name')).toHaveValue('Test Shop')
    expect(screen.getByLabelText('Global margin (%)')).toHaveValue('30')
    expect(screen.getByLabelText('Currency code')).toHaveValue('LKR')
    expect(screen.getByLabelText('Time zone')).toHaveValue('Asia/Colombo')
    // scope labels: margin and currency affect new orders only; name, date style and logo are display-only
    const group = (label: string) => screen.getByLabelText(label).closest('.field')!.textContent
    expect(group('Global margin (%)')).toContain('New orders only')
    expect(group('Currency code')).toContain('New orders only')
    expect(group('Business name')).toContain('Display only')
    expect(group('Date style')).toContain('Display only')
    expect(screen.getByRole('heading', { name: /Logo/ }).textContent).toContain('Display only')
  })

  it('tab title: saved trimmed with the other settings; empty means "use the business name"', async () => {
    renderWithAuth(<SettingsPage />, admin())
    const tab = await screen.findByLabelText('Browser tab title')
    expect(tab).toHaveValue('')
    expect(tab).toHaveAttribute('placeholder', 'Test Shop')
    await userEvent.type(tab, '  Orders - Test Shop ')
    await userEvent.click(screen.getByRole('button', { name: 'Save settings' }))
    await waitFor(() => expect(db.writes.at(-1)).toMatchObject({ tab_title: 'Orders - Test Shop' }))
  })

  it('tab title: more than 60 characters is refused and nothing is written', async () => {
    renderWithAuth(<SettingsPage />, admin())
    await userEvent.type(await screen.findByLabelText('Browser tab title'), 'x'.repeat(61))
    await userEvent.click(screen.getByRole('button', { name: 'Save settings' }))
    expect(await screen.findByText('Use 60 characters or fewer.')).toBeInTheDocument()
    expect(db.writes).toHaveLength(0)
  })

  it('favicon: previews, uploads into favicon/, and points favicon_path at it', async () => {
    renderWithAuth(<SettingsPage />, admin())
    await userEvent.upload(await screen.findByLabelText('Choose an icon image'), PNG)
    expect(await screen.findByAltText('Preview of the new icon')).toHaveAttribute('src', 'blob:preview')
    await userEvent.click(screen.getByRole('button', { name: 'Upload icon' }))
    await waitFor(() => expect(db.uploads).toEqual([{ path: 'favicon/11111111-2222-3333-4444-555555555555.png', type: 'image/png' }]))
    await waitFor(() => expect(db.writes.at(-1)).toEqual({ favicon_path: 'favicon/11111111-2222-3333-4444-555555555555.png' }))
  })

  it('favicon: an SVG is refused before anything is uploaded', async () => {
    renderWithAuth(<SettingsPage />, admin())
    const user = userEvent.setup({ applyAccept: false })
    await user.upload(await screen.findByLabelText('Choose an icon image'), new File(['<svg/>'], 'i.svg', { type: 'image/svg+xml' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('not accepted')
    expect(db.uploads).toHaveLength(0)
  })

  it('shows an error with retry when settings cannot be loaded', async () => {
    db.loadError = true
    renderWithAuth(<SettingsPage />, admin())
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load settings')
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument()
  })

  it('validates, keeps what was typed, and writes nothing while invalid', async () => {
    renderWithAuth(<SettingsPage />, admin())
    await userEvent.clear(await screen.findByLabelText('Global margin (%)'))
    await userEvent.type(screen.getByLabelText('Global margin (%)'), '-3')
    await userEvent.clear(screen.getByLabelText('Business name'))
    await userEvent.clear(screen.getByLabelText('Currency code'))
    await userEvent.type(screen.getByLabelText('Currency code'), 'lk')
    await userEvent.click(screen.getByRole('button', { name: 'Save settings' }))
    expect(await screen.findByText('Enter a name.')).toBeInTheDocument()
    expect(screen.getByText(/0 to 1000/)).toBeInTheDocument()
    expect(screen.getByText(/3-letter currency code/)).toBeInTheDocument()
    expect(screen.getByLabelText('Global margin (%)')).toHaveValue('-3')
    expect(db.writes).toHaveLength(0)
  })

  it('saves valid changes in one update and confirms', async () => {
    renderWithAuth(<SettingsPage />, admin())
    await userEvent.clear(await screen.findByLabelText('Global margin (%)'))
    await userEvent.type(screen.getByLabelText('Global margin (%)'), '32.5')
    await userEvent.clear(screen.getByLabelText('Business name'))
    await userEvent.type(screen.getByLabelText('Business name'), 'New Name')
    await userEvent.selectOptions(screen.getByLabelText('Date style'), 'ymd')
    await userEvent.click(screen.getByRole('button', { name: 'Save settings' }))
    await waitFor(() => expect(db.writes.at(-1)).toEqual({ business_name: 'New Name', currency_code: 'LKR', timezone: 'Asia/Colombo', margin_percent: 32.5, margin_type: 'percent', date_format: 'ymd', tab_title: null }))
    expect(await screen.findByText('Saved.')).toBeInTheDocument()
  })

  it('the global margin can be a fixed amount instead of a percentage', async () => {
    renderWithAuth(<SettingsPage />, admin())
    await userEvent.selectOptions(await screen.findByDisplayValue(/percent/i), 'amount')
    await userEvent.clear(screen.getByLabelText('Global margin (LKR)'))
    await userEvent.type(screen.getByLabelText('Global margin (LKR)'), '250')
    await userEvent.click(screen.getByRole('button', { name: 'Save settings' }))
    await waitFor(() => expect(db.writes.at(-1)).toMatchObject({ margin_type: 'amount', margin_amount_minor: 25000 }))
  })

  it('a refused write (not an admin / RLS) is reported and the typed values stay', async () => {
    db.updateResult = 'rls'
    renderWithAuth(<SettingsPage />, admin())
    await userEvent.clear(await screen.findByLabelText('Business name'))
    await userEvent.type(screen.getByLabelText('Business name'), 'Typed');
    await userEvent.click(screen.getByRole('button', { name: 'Save settings' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Only an administrator can change settings')
    expect(screen.getByLabelText('Business name')).toHaveValue('Typed')
    expect(screen.queryByText('Saved.')).not.toBeInTheDocument()
  })

  it('logo: a wrong type is refused with a message before anything is uploaded', async () => {
    const user = userEvent.setup({ applyAccept: false })
    renderWithAuth(<SettingsPage />, admin())
    await user.upload(await screen.findByLabelText('Choose a logo image'), new File(['<svg/>'], 'logo.svg', { type: 'image/svg+xml' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('not accepted')
    expect(screen.getByRole('button', { name: 'Upload logo' })).toBeDisabled()
    expect(db.uploads).toHaveLength(0)
  })

  it('logo: shows a preview, uploads, points the setting at the file, and the new logo is shown', async () => {
    renderWithAuth(<SettingsPage />, admin())
    await userEvent.upload(await screen.findByLabelText('Choose a logo image'), PNG)
    expect(await screen.findByAltText('Preview of the new logo')).toHaveAttribute('src', 'blob:preview')
    await userEvent.click(screen.getByRole('button', { name: 'Upload logo' }))
    await waitFor(() => expect(db.uploads).toEqual([{ path: 'logo/11111111-2222-3333-4444-555555555555.png', type: 'image/png' }]))
    await waitFor(() => expect(db.writes.at(-1)).toEqual({ logo_path: 'logo/11111111-2222-3333-4444-555555555555.png' }))
    expect(await screen.findByAltText('Current logo of Test Shop')).toHaveAttribute('src', 'https://files.test/branding/logo/11111111-2222-3333-4444-555555555555.png')
    expect(screen.getByRole('status')).toHaveTextContent('Logo saved')
  })

  it('logo: replacing removes the old file; removing resets to the default mark', async () => {
    db.settings = { ...db.settings, logo_path: 'logo/old.png' }
    renderWithAuth(<SettingsPage />, admin())
    await userEvent.upload(await screen.findByLabelText('Choose a logo image'), PNG)
    await userEvent.click(await screen.findByRole('button', { name: 'Replace logo' }))
    await waitFor(() => expect(db.removed).toContainEqual(['logo/old.png']))
    db.removed = []
    await userEvent.click(await screen.findByRole('button', { name: 'Remove logo' }))
    await waitFor(() => expect(db.writes.at(-1)).toEqual({ logo_path: null }))
    expect(db.removed).toContainEqual(['logo/11111111-2222-3333-4444-555555555555.png'])
    expect(await screen.findByText('No logo uploaded')).toBeInTheDocument()
  })

  it('logo: if pointing the setting at the new file fails, the uploaded file is cleaned up and the old logo stays', async () => {
    db.settings = { ...db.settings, logo_path: 'logo/old.png' }
    db.updateResult = 'error'
    renderWithAuth(<SettingsPage />, admin())
    await userEvent.upload(await screen.findByLabelText('Choose a logo image'), PNG)
    await userEvent.click(await screen.findByRole('button', { name: 'Replace logo' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not save')
    expect(db.removed).toEqual([['logo/11111111-2222-3333-4444-555555555555.png']])   // only the new file; the old one is untouched
    expect(db.settings.logo_path).toBe('logo/old.png')
  })
})
