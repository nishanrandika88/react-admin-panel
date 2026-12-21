import { render, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { BrandingHead, tabTitleFor } from './BrandingHead'

const branding = vi.hoisted(() => ({ row: { business_name: 'Test Shop', logo_path: null, favicon_path: null, tab_title: null } as Record<string, unknown> }))
vi.mock('../lib/supabase', () => ({
  getSupabase: () => ({
    rpc: async () => ({ data: [branding.row], error: null }),
    storage: { from: () => ({ getPublicUrl: (p: string) => ({ data: { publicUrl: `https://files.test/branding/${p}` } }) }) },
  }),
}))

const show = () => render(<QueryClientProvider client={new QueryClient()}><BrandingHead /></QueryClientProvider>)

beforeEach(() => { document.title = 'Shop Admin'; document.head.querySelectorAll('link[rel="icon"]').forEach((l) => l.remove()) })

describe('tabTitleFor', () => {
  it('uses the chosen title, else the business name', () => {
    expect(tabTitleFor({ tab_title: ' Orders ', business_name: 'Shop' })).toBe('Orders')
    expect(tabTitleFor({ tab_title: null, business_name: 'Shop' })).toBe('Shop')
    expect(tabTitleFor({ tab_title: '  ', business_name: 'Shop' })).toBe('Shop')
  })
})

describe('BrandingHead', () => {
  it('falls back to the business name and the default icon', async () => {
    branding.row = { business_name: 'Test Shop', logo_path: null, favicon_path: null, tab_title: null }
    show()
    await waitFor(() => expect(document.title).toBe('Test Shop'))
    expect(document.querySelector('link[rel="icon"]')).toHaveAttribute('href', '/favicon.svg')
  })
  it('uses the saved tab title and the uploaded icon', async () => {
    branding.row = { business_name: 'Test Shop', logo_path: null, favicon_path: 'favicon/a.png', tab_title: 'Orders desk' }
    show()
    await waitFor(() => expect(document.title).toBe('Orders desk'))
    expect(document.querySelector('link[rel="icon"]')).toHaveAttribute('href', 'https://files.test/branding/favicon/a.png')
  })
})
