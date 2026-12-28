export interface NavItem {
  to: string
  label: string
  /** Build phase (see docs/PLAN.md §9) in which the real screen lands. */
  phase: number
  adminOnly?: boolean
  /** Sidebar section heading. */
  group: 'Overview' | 'Products' | 'Purchasing' | 'Stock' | 'Orders' | 'Settings'
  /** Key into the icon map in AppShell. */
  icon: 'dashboard' | 'products' | 'artworks' | 'customers' | 'orders' | 'inventory' | 'purchasing' | 'cod' | 'returns' | 'reference' | 'users' | 'settings' | 'finance'
}

/** Order here is the order in the sidebar; groups appear in order of first use. */
export const NAV_ITEMS: NavItem[] = [
  { to: '/', label: 'Dashboard', phase: 5, group: 'Overview', icon: 'dashboard' },
  { to: '/finance', label: 'Finance', phase: 5, adminOnly: true, group: 'Overview', icon: 'finance' },
  { to: '/catalog', label: 'Products', phase: 3, group: 'Products', icon: 'products' },
  { to: '/products', label: 'Artworks', phase: 1, group: 'Products', icon: 'artworks' },
  { to: '/purchasing', label: 'Purchasing', phase: 3, group: 'Purchasing', icon: 'purchasing' },
  { to: '/inventory', label: 'Inventory', phase: 3, group: 'Stock', icon: 'inventory' },
  { to: '/orders', label: 'Orders', phase: 4, group: 'Orders', icon: 'orders' },
  { to: '/import', label: 'Import orders', phase: 4, adminOnly: true, group: 'Orders', icon: 'orders' },
  { to: '/returns', label: 'Returns', phase: 4, group: 'Orders', icon: 'returns' },
  { to: '/cod', label: 'COD cash', phase: 4, group: 'Orders', icon: 'cod' },
  { to: '/customers', label: 'Customers', phase: 1, group: 'Orders', icon: 'customers' },
  { to: '/reference', label: 'Reference data', phase: 3, group: 'Settings', icon: 'reference' },
  { to: '/users', label: 'Users', phase: 1, adminOnly: true, group: 'Settings', icon: 'users' },
  { to: '/settings', label: 'Settings', phase: 5, adminOnly: true, group: 'Settings', icon: 'settings' },
]
