import { Route, Routes } from 'react-router-dom'
import { RequireAdmin, RequireAuth } from './auth/guards'
import { AppShell } from './components/AppShell'
import { NAV_ITEMS } from './nav'
import { ComingSoon } from './pages/ComingSoon'
import { CustomersPage } from './pages/CustomersPage'
import { ProductionPage } from './pages/ProductionPage'
import { ReturnsPage } from './pages/ReturnsPage'
import { CodPage } from './pages/CodPage'
import { PurchasingPage } from './pages/PurchasingPage'
import { ProductsPage } from './pages/ProductsPage'
import { DashboardPage } from './pages/DashboardPage'
import { SettingsPage } from './pages/SettingsPage'
import { ForgotPasswordPage } from './pages/ForgotPasswordPage'
import { InventoryPage } from './pages/InventoryPage'
import { LoginPage } from './pages/LoginPage'
import { NotFound } from './pages/NotFound'
import { OrderDetailPage } from './pages/OrderDetailPage'
import { OrderFormPage } from './pages/OrderFormPage'
import { OrdersPage } from './pages/OrdersPage'
import { PriceListPage } from './pages/PriceListPage'
import { ReferenceDataPage } from './pages/ReferenceDataPage'
import { ResetPasswordPage } from './pages/ResetPasswordPage'
import { UsersPage } from './pages/UsersPage'

const REAL_PAGES = new Set(['/', '/settings', '/users', '/orders', '/reference', '/prices', '/inventory', '/products', '/customers', '/purchasing', '/cod', '/returns', '/production'])

export function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/forgot-password" element={<ForgotPasswordPage />} />
      <Route path="/reset-password" element={<ResetPasswordPage />} />
      <Route element={<RequireAuth />}>
        <Route element={<AppShell />}>
          {NAV_ITEMS.filter((i) => !REAL_PAGES.has(i.to)).map((item) => (
            <Route key={item.to} path={item.to} element={<ComingSoon title={item.label} phase={item.phase} />} />
          ))}
          <Route path="/" element={<DashboardPage />} />
          <Route path="/orders" element={<OrdersPage />} />
          <Route path="/orders/new" element={<OrderFormPage mode="create" />} />
          <Route path="/orders/:id" element={<OrderDetailPage />} />
          <Route path="/orders/:id/edit" element={<OrderFormPage mode="edit" />} />
          <Route path="/products" element={<ProductsPage />} />
          <Route path="/customers" element={<CustomersPage />} />
          <Route path="/production" element={<ProductionPage />} />
          <Route path="/returns" element={<ReturnsPage />} />
          <Route path="/cod" element={<CodPage />} />
          <Route path="/purchasing" element={<PurchasingPage />} />
          <Route path="/inventory" element={<InventoryPage />} />
          <Route path="/prices" element={<PriceListPage />} />
          <Route path="/reference" element={<ReferenceDataPage />} />
          <Route element={<RequireAdmin />}>
            <Route path="/users" element={<UsersPage />} />
            <Route path="/settings" element={<SettingsPage />} />
          </Route>
          <Route path="*" element={<NotFound />} />
        </Route>
      </Route>
    </Routes>
  )
}
