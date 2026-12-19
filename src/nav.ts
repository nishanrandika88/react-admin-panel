export interface NavItem {
  to: string
  label: string
  /** Build phase (see docs/PLAN.md §9) in which the real screen lands. */
  phase: number
  adminOnly?: boolean
  /** Sidebar section heading. */
  group: 'Workspace' | 'Setup' | 'Admin'
  /** Key into the icon map in AppShell. */
  icon: 'dashboard' | 'products' | 'customers' | 'orders' | 'inventory' | 'purchasing' | 'cod' | 'returns' | 'production' | 'prices' | 'reference' | 'users' | 'settings'
}

export const NAV_ITEMS: NavItem[] = [
  { to: '/', label: 'Dashboard', phase: 5, group: 'Workspace', icon: 'dashboard' },
  { to: '/products', label: 'Products', phase: 1, group: 'Workspace', icon: 'products' },
  { to: '/orders', label: 'Orders', phase: 4, group: 'Workspace', icon: 'orders' },
  { to: '/production', label: 'Production', phase: 5, group: 'Workspace', icon: 'production' },
  { to: '/returns', label: 'Returns', phase: 4, group: 'Workspace', icon: 'returns' },
  { to: '/cod', label: 'COD cash', phase: 4, group: 'Workspace', icon: 'cod' },
  { to: '/customers', label: 'Customers', phase: 1, group: 'Workspace', icon: 'customers' },
  { to: '/purchasing', label: 'Purchasing', phase: 3, group: 'Workspace', icon: 'purchasing' },
  { to: '/inventory', label: 'Inventory', phase: 3, group: 'Workspace', icon: 'inventory' },
  { to: '/prices', label: 'Price list', phase: 3, group: 'Setup', icon: 'prices' },
  { to: '/reference', label: 'Reference data', phase: 3, group: 'Setup', icon: 'reference' },
  { to: '/users', label: 'Users', phase: 1, adminOnly: true, group: 'Admin', icon: 'users' },
  { to: '/settings', label: 'Settings', phase: 5, adminOnly: true, group: 'Admin', icon: 'settings' },
]
