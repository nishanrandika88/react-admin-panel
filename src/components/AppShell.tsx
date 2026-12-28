import { Banknote, Undo2, Boxes, Truck, ClipboardList, Contact, Shirt, Database, LayoutDashboard, Palette, LogOut, Menu, PanelLeft, Settings, Users, type LucideIcon, Wallet } from 'lucide-react'
import { Fragment, useEffect, useRef, useState } from 'react'
import { NavLink, Outlet, useLocation } from 'react-router-dom'
import { useAuth } from '../auth/AuthContext'
import { NAV_ITEMS, type NavItem } from '../nav'
import { logoUrl, useBranding } from '../settings/api'

const ICONS: Record<NavItem['icon'], LucideIcon> = {
  dashboard: LayoutDashboard, products: Shirt, artworks: Palette, customers: Contact, orders: ClipboardList, inventory: Boxes, purchasing: Truck, cod: Banknote, returns: Undo2, reference: Database, users: Users, settings: Settings, finance: Wallet,
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  return ((parts[0]?.[0] ?? '?') + (parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? '') : '')).toUpperCase()
}

const wide = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(min-width: 64rem)').matches

export function AppShell() {
  // Desktop: the sidebar is always there and collapses to an icon rail. Phones: it is a drawer opened from the header.
  const [collapsed, setCollapsed] = useState(false)
  const [drawer, setDrawer] = useState(false)
  const navRef = useRef<HTMLElement>(null)
  const menuRef = useRef<HTMLButtonElement>(null)
  const restoreFocus = useRef(false)
  // Phone drawer: focus moves into it when it opens, Escape closes it, and focus returns to the Menu button.
  const closeDrawer = (restore: boolean) => { restoreFocus.current = restore; setDrawer(false) }
  useEffect(() => {
    if (drawer) { navRef.current?.querySelector('a')?.focus(); return }
    if (restoreFocus.current) { restoreFocus.current = false; menuRef.current?.focus() }
  }, [drawer])
  useEffect(() => {
    if (!drawer) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') closeDrawer(true) }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [drawer])
  const { state, signOut } = useAuth()
  const branding = useBranding()
  const brandName = branding.data?.business_name ?? 'Shop Admin'
  const logo = logoUrl(branding.data?.logo_path ?? null)
  const { pathname } = useLocation()
  const profile = state.status === 'signedIn' ? state.profile : null
  const items = NAV_ITEMS.filter((i) => !i.adminOnly || profile?.role === 'admin')
  const current = NAV_ITEMS.find((i) => (i.to === '/' ? pathname === '/' : pathname === i.to || pathname.startsWith(`${i.to}/`)))
  const groups = [...new Set(items.map((i) => i.group))]
  const toggle = () => { if (wide()) setCollapsed((c) => !c); else closeDrawer(true) }
  const expanded = wide() ? !collapsed : drawer

  return (
    <div className={`shell${collapsed ? ' shell--collapsed' : ''}${drawer ? ' shell--drawer' : ''}`}>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <div className="nav-backdrop" aria-hidden="true" onClick={() => closeDrawer(true)} />
      <nav id="primary-nav" ref={navRef} className="nav" aria-label="Primary">
        <div className="nav__brand">
          {logo ? <img className="nav__logo nav__logo--img" src={logo} alt="" /> : <span className="nav__logo" aria-hidden="true">{(brandName.trim()[0] ?? 'S').toUpperCase()}</span>}
          <span className="nav__title">{brandName}</span>
          <button type="button" className="btn btn--icon btn--small nav__toggle" aria-label="Menu" aria-expanded={expanded} aria-controls="primary-nav" onClick={toggle}>
            <PanelLeft size={16} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>
        {groups.map((g) => (
          <Fragment key={g}>
            <p className="nav__label">{g}</p>
            <ul>
              {items.filter((i) => i.group === g).map((item) => {
                const Icon = ICONS[item.icon]
                return (
                  <li key={item.to}>
                    <NavLink to={item.to} end={item.to === '/'} title={item.label} onClick={() => setDrawer(false)}>
                      <Icon size={18} strokeWidth={1.75} aria-hidden="true" />
                      <span className="nav__text">{item.label}</span>
                    </NavLink>
                  </li>
                )
              })}
            </ul>
          </Fragment>
        ))}
        {profile && (
          <div className="nav__account">
            <span className="avatar" aria-hidden="true">{initials(profile.display_name)}</span>
            <span className="nav__who">
              <span className="nav__name">{profile.display_name}</span>
              <span className="nav__role muted">{profile.role === 'admin' ? 'Admin' : 'Staff'}</span>
            </span>
          </div>
        )}
      </nav>
      <div className="shell__panel" inert={drawer && !wide()}>
        <header className="shell__header">
          <button type="button" ref={menuRef} className="btn btn--icon header-menu" aria-label="Open menu" aria-expanded={drawer} aria-controls="primary-nav" onClick={() => setDrawer(true)}>
            <Menu size={18} strokeWidth={1.75} aria-hidden="true" />
          </button>
          <p className="crumbs" aria-label="Current page">
            <span className="muted">{current?.group ?? "Workspace"}</span>
            {current && <><span className="crumbs__sep" aria-hidden="true">/</span><span className="crumbs__here">{current.label}</span></>}
          </p>
          <button type="button" className="btn shell__signout" onClick={() => void signOut()}>
            <LogOut size={16} strokeWidth={1.75} aria-hidden="true" />
            <span className="shell__signout-text">Sign out</span>
          </button>
        </header>
        <main id="main" className="shell__main" tabIndex={-1}>
          <div key={pathname} className="page-enter">
            <Outlet />
          </div>
        </main>
      </div>
    </div>
  )
}
