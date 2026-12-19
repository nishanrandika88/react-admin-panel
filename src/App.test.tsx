import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { App } from './App'
import { NAV_ITEMS } from './nav'
import { adminProfile, fakeAuth, renderWithAuth, staffProfile } from './test/utils'

const signedIn = (p: typeof staffProfile | typeof adminProfile) => fakeAuth({ status: 'signedIn', profile: p })

describe('app shell', () => {
  it('has a skip link and a main landmark', () => {
    renderWithAuth(<App />, signedIn(staffProfile))
    expect(screen.getByRole('link', { name: 'Skip to content' })).toHaveAttribute('href', '#main')
    expect(screen.getByRole('main')).toBeInTheDocument()
  })

  it('the sidebar lists the screens, hides admin-only links from staff, and its toggle collapses it to icons', async () => {
    renderWithAuth(<App />, signedIn(staffProfile))
    const nav = within(screen.getByRole('navigation', { name: 'Primary' }))
    for (const item of NAV_ITEMS.filter((i) => !i.adminOnly)) {
      expect(nav.getByRole('link', { name: item.label })).toBeInTheDocument()
    }
    expect(screen.queryByRole('link', { name: 'Users' })).not.toBeInTheDocument()
    const toggle = screen.getByRole('button', { name: 'Menu' })
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    await userEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(nav.getByRole('link', { name: 'Orders' })).toBeInTheDocument()   // still reachable: icons stay, labels are visually hidden
  })

  it('groups the sidebar by job, in working order, and every screen is in exactly one group', () => {
    renderWithAuth(<App />, signedIn(adminProfile))
    const nav = screen.getByRole('navigation', { name: 'Primary' })
    const headings = [...nav.querySelectorAll('.nav__label')].map((e) => e.textContent)
    expect(headings).toEqual(['Overview', 'Products', 'Purchasing', 'Stock', 'Production', 'Orders', 'Settings'])
    const lists = [...nav.querySelectorAll('ul')].map((ul) => [...ul.querySelectorAll('a')].map((a) => a.textContent))
    expect(lists).toEqual([['Dashboard'], ['Products', 'Price list'], ['Purchasing'], ['Inventory'], ['Production'], ['Orders', 'Returns', 'COD cash', 'Customers'], ['Reference data', 'Users', 'Settings']])
  })

  it('staff never see an empty group', () => {
    renderWithAuth(<App />, signedIn(staffProfile))
    const nav = screen.getByRole('navigation', { name: 'Primary' })
    for (const ul of nav.querySelectorAll('ul')) expect(ul.querySelectorAll('a').length).toBeGreaterThan(0)
  })

  it('the breadcrumb names the group of the current page', () => {
    renderWithAuth(<App />, signedIn(staffProfile), '/returns')
    expect(within(screen.getByLabelText('Current page')).getByText('Orders')).toBeInTheDocument()
  })

  it('admins see the Users link', () => {
    renderWithAuth(<App />, signedIn(adminProfile))
    expect(screen.getByRole('link', { name: 'Users' })).toBeInTheDocument()
  })

  it('shows the signed-in name and signs out', async () => {
    const auth = signedIn(staffProfile)
    renderWithAuth(<App />, auth)
    expect(within(screen.getByRole('navigation', { name: 'Primary' })).getByText('Sam')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    expect(auth.signOut).toHaveBeenCalled()
  })

  it('the home route is the dashboard', () => {
    renderWithAuth(<App />, signedIn(staffProfile), '/')
    expect(screen.getByRole('heading', { level: 1, name: /^Good (morning|afternoon|evening), Sam$/ })).toBeInTheDocument()
  })

  it('shows not-found for unknown routes', () => {
    renderWithAuth(<App />, signedIn(staffProfile), '/nope')
    expect(screen.getByRole('heading', { name: 'Page not found' })).toBeInTheDocument()
  })
})

describe('route guards', () => {
  it('redirects signed-out visitors to the login form', () => {
    renderWithAuth(<App />, fakeAuth({ status: 'signedOut' }), '/orders')
    expect(screen.getByRole('heading', { name: 'Sign in' })).toBeInTheDocument()
  })
  it('shows loading while the session is checked, and a retry on error', async () => {
    const { unmount } = renderWithAuth(<App />, fakeAuth({ status: 'loading' }))
    expect(screen.getByRole('status')).toHaveTextContent('Checking your session')
    unmount()
    const auth = fakeAuth({ status: 'error', message: 'Could not load your profile.' })
    renderWithAuth(<App />, auth)
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(auth.retry).toHaveBeenCalled()
  })
  it('blocks staff from /users with a clear message', () => {
    renderWithAuth(<App />, signedIn(staffProfile), '/users')
    expect(screen.getByRole('alert')).toHaveTextContent('Only administrators')
    expect(screen.queryByRole('heading', { name: 'Users' })).not.toBeInTheDocument()
  })
})

describe('settings route', () => {
  it('is hidden from staff in the menu and blocked by the route guard (no form is rendered)', () => {
    renderWithAuth(<App />, signedIn(staffProfile), '/settings')
    expect(screen.queryByRole('link', { name: 'Settings' })).not.toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('Only administrators')
    expect(screen.queryByLabelText('Global margin (%)')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Save settings' })).not.toBeInTheDocument()
  })
  it('admins get the menu link', () => {
    renderWithAuth(<App />, signedIn(adminProfile))
    expect(screen.getByRole('link', { name: 'Settings' })).toHaveAttribute('href', '/settings')
  })
})

describe('phone drawer keyboard behaviour', () => {
  const phone = () => vi.spyOn(window, 'matchMedia').mockImplementation(() => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }) as unknown as MediaQueryList)
  afterEach(() => vi.restoreAllMocks())
  it('moves focus into the drawer on open, closes on Escape and returns focus to the Open menu button', async () => {
    phone()
    renderWithAuth(<App />, signedIn(staffProfile))
    const open = screen.getByRole('button', { name: 'Open menu' })
    await userEvent.click(open)
    expect(open).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('link', { name: 'Dashboard' })).toHaveFocus()
    await userEvent.keyboard('{Escape}')
    expect(open).toHaveAttribute('aria-expanded', 'false')
    expect(open).toHaveFocus()
  })
  it('the page behind an open drawer is inert (focus cannot wander behind it)', async () => {
    phone()
    const { container } = renderWithAuth(<App />, signedIn(staffProfile))
    await userEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    expect(container.querySelector('.shell__panel')).toHaveAttribute('inert')
    await userEvent.keyboard('{Escape}')
    expect(container.querySelector('.shell__panel')).not.toHaveAttribute('inert')
  })
})
