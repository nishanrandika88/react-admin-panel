import { Route, Routes } from 'react-router-dom'
import { RequireAdmin, RequireAuth } from './auth/guards'
import { AppShell } from './components/AppShell'
import { BrandingHead } from './settings/BrandingHead'
import { NAV_ITEMS } from './nav'
import { FinancePage } from './pages/FinancePage'
import { ComingSoon } from './pages/ComingSoon'
import { CustomersPage } from './pages/CustomersPage'
import { ReturnsPage } from './pages/ReturnsPage'
import { CodPage } from './pages/CodPage'
import { PurchasingPage } from './pages/PurchasingPage'
import { ProductsPage } from './pages/ProductsPage'
import { CatalogPage } from './pages/CatalogPage'
import { DashboardPage } from './pages/DashboardPage'
import { SettingsPage } from './pages/SettingsPage'
import { ForgotPasswordPage } from './pages/ForgotPasswordPage'
import { ImportPage } from './pages/ImportPage'
import { InventoryPage } from './pages/InventoryPage'
import { LoginPage } from './pages/LoginPage'
import { NotFound } from './pages/NotFound'
import { OrderDetailPage } from './pages/OrderDetailPage'
import { OrderFormPage } from './pages/OrderFormPage'
import { OrdersPage } from './pages/OrdersPage'
import { ReferenceDataPage } from './pages/ReferenceDataPage'
import { ResetPasswordPage } from './pages/ResetPasswordPage'
import { UsersPage } from './pages/UsersPage'

const REAL_PAGES = new Set(['/', '/settings', '/users', '/orders', '/reference', '/inventory', '/products', '/catalog', '/customers', '/purchasing', '/cod', '/returns', '/import', '/finance'])

export function App() {
  return (
    <>
    <BrandingHead />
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
          <Route path="/catalog" element={<CatalogPage />} />
          <Route path="/customers" element={<CustomersPage />} />
          <Route path="/returns" element={<ReturnsPage />} />
          <Route path="/cod" element={<CodPage />} />
          <Route path="/purchasing" element={<PurchasingPage />} />
          <Route path="/inventory" element={<InventoryPage />} />
          <Route path="/reference" element={<ReferenceDataPage />} />
          <Route element={<RequireAdmin />}>
            <Route path="/finance" element={<FinancePage />} />
            <Route path="/import" element={<ImportPage />} />
            <Route path="/users" element={<UsersPage />} />
            <Route path="/settings" element={<SettingsPage />} />
          </Route>
          <Route path="*" element={<NotFound />} />
        </Route>
      </Route>
    </Routes>
    </>
  )
}
