import { useNavigate, useParams } from 'react-router-dom'
import { useReference, type Row } from '../reference/api'
import { EmptyState, ErrorState, LoadingState } from '../components/StateViews'
import { OrderError, todayIn, useOrder, useSaveOrder, useShopSettings } from '../orders/api'
import { blankOrder, OrderForm } from '../orders/OrderForm'
import { useAvailability, useCatalog } from '../products/api'
import { useMemo } from 'react'
import { minorToInput } from '../orders/totals'
import { itemsEditable } from '../orders/transitions'
import { extraKey } from '../orders/quote'
import { courierKey, priceKey, toSavePayload, type ItemFormValues, type OrderFormValues } from '../orders/validation'
import type { OrderItem } from '../orders/types'
import { Link } from 'react-router-dom'

/** Serves both /orders/new and /orders/:id/edit. */
export function OrderFormPage({ mode }: { mode: 'create' | 'edit' }) {
  const { id } = useParams()
  const nav = useNavigate()
  const ref = useReference()
  const settings = useShopSettings()
  const detail = useOrder(mode === 'edit' ? id : undefined)
  const save = useSaveOrder()
  const catalogQ = useCatalog()
  const availQ = useAvailability()
  const availability = useMemo(() => (availQ.data ? new Map(availQ.data.map((a) => [a.stock_key, a.available])) : undefined), [availQ.data])

  const loading = ref.isPending || settings.isPending || catalogQ.isPending || (mode === 'edit' && detail.isPending)
  const failed = ref.isError || settings.isError || (mode === 'edit' && detail.isError)
  const title = mode === 'edit' ? 'Edit order' : 'New order'
  if (loading) return <><h1>{title}</h1><LoadingState label="Loading…" /></>
  if (failed || !ref.data || !settings.data) {
    return <><h1>{title}</h1><ErrorState message="Could not load what the form needs. Check your connection and try again." onRetry={() => { void ref.refetch(); void settings.refetch(); void detail.refetch() }} /></>
  }
  const { currency_code: code, currency_minor_digits: digits, timezone } = settings.data
  const today = todayIn(timezone)
  // artworks are offered next to the reference lists so the form can find each one's print technique
  const tables = { ...ref.data.tables, designs: (catalogQ.data?.designs ?? []) as unknown as Row[] }
  const mm = (n: number | null) => (n === null ? '' : minorToInput(n, digits))
  let legacy = false
  let marginPercent = ref.data.settings.margin_percent
  let courierSaved: { key: string; charge: number } | undefined
  let extrasSaved: { key: string; total: number } | undefined

  let defaults: OrderFormValues
  let expected: string | null = null
  let locked = false
  if (mode === 'edit') {
    const d = detail.data
    if (!d) return <><h1>{title}</h1><EmptyState title="Order not found">It may have been removed or you may not have access.</EmptyState></>
    const o = d.order
    if (o.status === 'completed' || o.status === 'cancelled') {
      return <><h1>{title} {o.display_id}</h1><EmptyState title={`This order is ${o.status}`}>It is read-only. <Link to={`/orders/${o.id}`}>Back to the order</Link></EmptyState></>
    }
    expected = o.updated_at
    locked = !itemsEditable(o.status)
    legacy = o.pricing_mode === 'legacy'
    marginPercent = o.margin_percent
    const toItem = (i: OrderItem): ItemFormValues => {
      const base: ItemFormValues = {
        id: i.id, category_id: i.category_id ?? '', product_id: i.product_id ?? '', variant_id: i.variant_id ?? '', color_id: i.color_id,
        gsm_id: i.gsm_id ?? '', fabric_id: i.fabric_id ?? '', importer_id: i.importer_id ?? '', size_id: i.size_id ?? '',
        prints: (i.prints ?? []).map((p) => ({ design_id: p.design_id, print_size_id: p.print_size_id, print_location_id: p.print_location_id })),
        use_ready_made: !!i.use_ready_made,
        packing: i.packing.map((p) => ({ packing_item_id: p.packing_item_id, quantity: String(p.quantity) })),
        tshirt_manual: mm(i.tshirt_manual_minor), print_manual: mm(i.print_manual_minor), packaging_manual: mm(i.packaging_manual_minor),
        manual_reason: i.manual_reason ?? '', design_option: i.design_option ?? '', design_id: i.design_id ?? '', design_source: i.design_source
      }
      return { ...base, snapshot: { key: priceKey(base), tshirt: i.tshirt_price_minor ?? 0, print: i.print_price_minor ?? 0, packaging: i.packaging_price_minor ?? 0 } }
    }
    defaults = {
      ordered_date: o.ordered_date, customer_name: o.customer_name, contact_number: o.contact_number, extra_contacts: (o.extra_contact_numbers ?? []).map((x) => ({ phone: x.phone, label: x.label ?? '' })), address: o.address,
      payment_type: o.payment_type, tracking_number: o.tracking_number ?? '', note: o.note ?? '',
      courier_partner_id: o.courier_partner_id ?? '', courier_lane_id: o.courier_lane_id ?? '', courier_category_id: o.courier_category_id ?? '',
      weight_kg: o.weight_kg === null ? '' : String(o.weight_kg), courier_override: mm(o.courier_override_minor), courier_reason: o.courier_reason ?? '',
      extra_packing: o.extra_packing.map((p) => ({ packing_item_id: p.packing_item_id, quantity: String(p.quantity) })),
      extra_packing_manual: mm(o.extra_packing_manual_minor), extra_packing_reason: o.extra_packing_reason ?? '',
      items: legacy ? [] : d.items.filter((i) => i.status !== 'cancelled').map(toItem),
    }
    extrasSaved = { key: extraKey(defaults.extra_packing, defaults.extra_packing_manual), total: o.extra_packing_minor }
    courierSaved = {
      key: courierKey({ partner: defaults.courier_partner_id, lane: defaults.courier_lane_id, category: defaults.courier_category_id, weight: defaults.weight_kg, override: defaults.courier_override, reason: defaults.courier_reason }),
      charge: o.courier_charge_minor,
    }
  } else {
    defaults = blankOrder(today, tables)
  }

  return (
    <>
      <h1>{mode === 'edit' ? `Edit ${detail.data?.order.display_id}` : title}</h1>
      <OrderForm recognizeCustomers
        mode={mode}
        defaults={defaults}
        tables={tables}
        marginPercent={marginPercent}
        legacy={legacy}
        courierSaved={courierSaved}
        extrasSaved={extrasSaved}
        stock={availability}
        today={today}
        currency={{ code, digits }}
        itemsLocked={locked}
        onCancel={() => nav(mode === 'edit' ? `/orders/${id}` : '/orders')}
        onSubmit={async (v) => {
          const { order, items } = toSavePayload(v, digits, tables, { editing: mode === 'edit', legacy })
          try {
            const savedId = await save.mutateAsync({ orderId: mode === 'edit' ? id! : null, order, items, expectedUpdatedAt: expected })
            nav(`/orders/${savedId}`)
          } catch (e) {
            throw e instanceof OrderError ? e : new Error('Could not save. Nothing you typed has been lost.')
          }
        }}
      />
    </>
  )
}
