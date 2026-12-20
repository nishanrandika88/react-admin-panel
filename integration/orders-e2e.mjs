// Orders check against the REAL local Supabase stack (PostgREST + Auth + Postgres 17).
// Run: supabase start && supabase db reset && node integration/orders-e2e.mjs
// Keys come from `supabase status` and are never printed. Users/passwords are throwaway local values.
import { execSync } from 'node:child_process'
import { createClient } from '@supabase/supabase-js'

const env = Object.fromEntries(execSync('supabase status -o env', { encoding: 'utf8' }).split('\n').map((l) => /^([A-Z_0-9]+)="?(.*?)"?$/.exec(l)).filter(Boolean).map((m) => [m[1], m[2]]))
const opts = { auth: { persistSession: false } }
const svc = createClient(env.API_URL, env.SERVICE_ROLE_KEY, opts)
let failed = 0
const check = (n, ok, d = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${ok ? '' : '  -> ' + d}`); if (!ok) failed++ }
const PW = 'local-test-pass-1', tag = Date.now().toString(36)

async function user(role) {
  const { data, error } = await svc.auth.admin.createUser({ email: `${role}-${tag}@example.test`, password: PW, email_confirm: true })
  if (error) throw error
  const { error: e2 } = await svc.from('profiles').insert({ id: data.user.id, username: `${role}${tag}`, display_name: role, role })
  if (e2) throw e2
  const c = createClient(env.API_URL, env.ANON_KEY, opts)
  const { error: e3 } = await c.auth.signInWithPassword({ email: `${role}-${tag}@example.test`, password: PW })
  if (e3) throw e3
  return c
}
const admin = await user('admin'), staff = await user('staff')
const anon = createClient(env.API_URL, env.ANON_KEY, opts)

// reference set-up an admin would do in the app (/reference): prices for one t-shirt combination, one print, one packing item
const one = async (q) => { const r = await q; if (r.error || !r.data) throw new Error(JSON.stringify(r.error)); return r.data }
const product = await one(staff.from('products').select('id').eq('name', 't-shirt').single())
const variant = await one(admin.from('product_variants').insert({ product_id: product.id, name: `E2E ${tag}` }).select('id').single())
const sizeM = await one(admin.from('sizes').insert({ product_id: product.id, variant_id: variant.id, label: 'M' }).select('id').single())
const sizeL = await one(admin.from('sizes').insert({ product_id: product.id, variant_id: variant.id, label: 'L' }).select('id').single())
const white = await one(staff.from('colors').select('id').eq('name', 'White').single())
const gsm = await one(staff.from('gsm_options').select('id').eq('label', '190').single())
const fabric = await one(staff.from('fabrics').select('id').eq('name', 'cotton').single())
const dtf = await one(staff.from('print_types').select('id').eq('name', 'DTF').single())
const noPrint = await one(staff.from('print_types').select('id').eq('is_none', true).single())
const a4 = await one(staff.from('print_sizes').select('id').eq('print_type_id', dtf.id).eq('name', 'A4').single())
const a3 = await one(staff.from('print_sizes').select('id').eq('print_type_id', dtf.id).eq('name', 'A3').single())
const front = await one(staff.from('print_locations').select('id').eq('print_size_id', a4.id).eq('name', 'front').single())
const design = (await admin.from('designs').insert({ name: `E2E artwork ${tag}`, print_type_id: dtf.id }).select('id').single()).data
const bag = await one(staff.from('packing_items').select('id').eq('name', 'ziplock bag').single())
const clothTag = await one(staff.from('packing_items').select('id').eq('name', 'cloth tag').single())
const partner = await one(staff.from('courier_partners').select('id').eq('name', 'FADAR').single())
const lane = await one(staff.from('courier_lanes').select('id').eq('name', 'domestic').single())
const cat = await one(staff.from('courier_categories').select('id').eq('name', 'Colombo 1-15').single())
const air = await one(staff.from('courier_lanes').select('id').eq('name', 'air').single())
const must = async (q, what) => { const r = await q; if (r.error) throw new Error(`${what}: ${JSON.stringify(r.error)}`) }
await must(admin.from('tshirt_prices').insert({ product_id: product.id, variant_id: variant.id, color_id: white.id, gsm_id: gsm.id, fabric_id: fabric.id, size_id: sizeM.id, price_minor: 200000 }), 'tshirt price')
const havePrint = (await admin.from('print_prices').select('id').eq('print_type_id', dtf.id).eq('print_size_id', a4.id).is('archived_at', null)).data
if (!havePrint.length) await must(admin.from('print_prices').insert({ print_type_id: dtf.id, print_size_id: a4.id, price_minor: 50000 }), 'print price')
await must(admin.from('print_prices').update({ price_minor: 50000 }).eq('print_type_id', dtf.id).eq('print_size_id', a4.id).is('archived_at', null), 'print price update')
await must(admin.from('packing_items').update({ unit_price_minor: 1000 }).eq('id', bag.id), 'packing price')
await must(admin.from('app_settings').update({ margin_percent: 30 }).eq('id', true), 'margin')

const item = (o = {}) => ({
  product_id: product.id, variant_id: variant.id, color_id: white.id, gsm_id: gsm.id, fabric_id: fabric.id, size_id: sizeM.id,
  prints: [{ design_id: design.id, print_size_id: a4.id, print_location_id: front.id }], packing: [{ packing_item_id: bag.id, quantity: 2 }], design_source: 'custom', ...o,
})
const order = (o = {}) => ({ customer_name: `E2E ${tag} O'Brien, Jr.`, address: '1 Placeholder Rd', contact_number: '+94 71 234 5678', payment_type: 'cod',
  courier_partner_id: partner.id, courier_lane_id: lane.id, courier_category_id: cat.id, weight_kg: 1.5, ...o })

const made = await staff.rpc('save_order', { p_order_id: null, p_order: order(), p_items: [item(), item({ prints: [], packing: [] })] })
check('staff creates an order with 2 items via save_order', !made.error && made.data, JSON.stringify(made.error))
const id = made.data
const o = (await staff.from('orders').select('*').eq('id', id).single()).data
const oi = (await staff.from('order_items').select('*').eq('order_id', id).order('line_no')).data
check('human-readable ID', /^ORD-\d{6}$/.test(o.display_id), o.display_id)
check('item 1 priced by the server: 2000 + 500 + 2x10 = 2520.00', oi[0].tshirt_price_minor === 200000 && oi[0].print_price_minor === 50000 && oi[0].packaging_price_minor === 2000 && Number(oi[0].price_minor) === 252000, JSON.stringify(oi[0]))
check('item 2 "no print", no packing: 2000.00', oi[1].print_price_minor === 0 && oi[1].packaging_price_minor === 0 && Number(oi[1].price_minor) === 200000)
check('packing line snapshots name and unit price', oi[0].packing[0].name === 'ziplock bag' && oi[0].packing[0].unit_price_minor === 1000, JSON.stringify(oi[0].packing))
check('courier from the rate table: 400 + 1 extra kg x 100 = 500.00', o.courier_charge_minor === 50000 && o.courier_source === 'rate' && Number(o.courier_extra_kg) === 1, JSON.stringify(o))
check('subtotal 4520.00, margin 30% = 1356.00, total = 4520 + 1356 + 500 = 6376.00', o.items_total_minor === 452000 && o.margin_minor === 135600 && o.order_total_minor === 637600 && Number(o.margin_percent) === 30, JSON.stringify(o))
check('currency snapshot and status', o.currency_code === 'LKR' && o.status === 'new' && o.pricing_mode === 'catalog')

// snapshots: later price / margin / rate changes must not touch the saved order
await must(admin.from('tshirt_prices').update({ price_minor: 999999 }).eq('variant_id', variant.id), 'reprice')
await must(admin.from('app_settings').update({ margin_percent: 50 }).eq('id', true), 'margin change')
await must(admin.from('courier_rates').update({ first_kg_minor: 1 }).eq('partner_id', partner.id).eq('lane_id', lane.id), 'rate change')
const o1b = (await staff.from('orders').select('order_total_minor,margin_percent,courier_charge_minor').eq('id', id).single()).data
check('existing order unchanged after price, margin and courier-rate changes', o1b.order_total_minor === 637600 && Number(o1b.margin_percent) === 30 && o1b.courier_charge_minor === 50000, JSON.stringify(o1b))
const fresh = await staff.rpc('save_order', { p_order_id: null, p_order: order(), p_items: [item()] })
const of = (await staff.from('orders').select('margin_percent,items_total_minor,courier_charge_minor').eq('id', fresh.data).single()).data
check('a NEW order uses the new prices, margin and rate', Number(of.margin_percent) === 50 && of.items_total_minor === 999999 + 50000 + 2000 && of.courier_charge_minor === 1 + 10000, JSON.stringify(of))
await must(admin.from('tshirt_prices').update({ price_minor: 200000 }).eq('variant_id', variant.id), 'restore price')
await must(admin.from('app_settings').update({ margin_percent: 30 }).eq('id', true), 'restore margin')
await must(admin.from('courier_rates').update({ first_kg_minor: 40000 }).eq('partner_id', partner.id).eq('lane_id', lane.id), 'restore rate')

// missing prices: never guessed
const missing = await staff.rpc('save_order', { p_order_id: null, p_order: order(), p_items: [item({ size_id: sizeL.id })] })
check('missing t-shirt price is refused with a readable message', missing.error?.hint === 'user' && /No t-shirt price/.test(missing.error.message), JSON.stringify(missing.error))
const noReason = await staff.rpc('save_order', { p_order_id: null, p_order: order(), p_items: [item({ size_id: sizeL.id, tshirt_manual_minor: 150000 })] })
check('manual price without a reason is refused', !!noReason.error, JSON.stringify(noReason.error))
const manual = await staff.rpc('save_order', { p_order_id: null, p_order: order(), p_items: [item({ size_id: sizeL.id, tshirt_manual_minor: 150000, manual_reason: 'e2e quote' })] })
check('manual price with a reason is accepted and flagged', !manual.error && (await staff.from('order_items').select('tshirt_manual_minor,price_minor').eq('order_id', manual.data).single()).data.tshirt_manual_minor === 150000, JSON.stringify(manual.error))
check('manual price is refused where a catalog price exists', !!(await staff.rpc('save_order', { p_order_id: null, p_order: order(), p_items: [item({ tshirt_manual_minor: 1, manual_reason: 'x' })] })).error)
const noPrintPrice = await staff.rpc('save_order', { p_order_id: null, p_order: order(), p_items: [item({ prints: [{ design_id: design.id, print_size_id: a3.id }] })] })
check('missing print price (and location) is refused', !!noPrintPrice.error, JSON.stringify(noPrintPrice.error))
const unpricedPack = await staff.rpc('save_order', { p_order_id: null, p_order: order(), p_items: [item({ packing: [{ packing_item_id: clothTag.id, quantity: 1 }] })] })
check('packing item with no unit price is refused', !!unpricedPack.error && /price/i.test(unpricedPack.error.message), JSON.stringify(unpricedPack.error))
const wrongSize = await staff.rpc('save_order', { p_order_id: null, p_order: order(), p_items: [item({ size_id: '00000000-0000-0000-0000-000000000000' })] })
check('unknown size is rejected', !!wrongSize.error)

// courier
const noRate = await staff.rpc('save_order', { p_order_id: null, p_order: order({ courier_lane_id: air.id }), p_items: [item()] })
check('no courier rate for the lane is refused, not zero', !!noRate.error && /rate/i.test(noRate.error.message), JSON.stringify(noRate.error))
const ovNoReason = await staff.rpc('save_order', { p_order_id: null, p_order: order({ courier_override_minor: 12300 }), p_items: [item()] })
check('courier override without a reason is refused', !!ovNoReason.error)
const ov = await staff.rpc('save_order', { p_order_id: null, p_order: order({ courier_lane_id: air.id, courier_override_minor: 12300, courier_reason: 'e2e hand delivery' }), p_items: [item()] })
const ovo = ov.error ? null : (await staff.from('orders').select('courier_charge_minor,courier_source').eq('id', ov.data).single()).data
check('courier override with a reason is used and flagged', ovo?.courier_charge_minor === 12300 && ovo?.courier_source === 'override', JSON.stringify(ov.error ?? ovo))
const badPhone = await staff.rpc('save_order', { p_order_id: null, p_order: order({ contact_number: 'call me' }), p_items: [item()] })
check('bad phone rejected', !!badPhone.error)

check('anon cannot read orders', (await anon.from('orders').select('id')).error !== null)
check('client cannot write derived columns', !!(await staff.from('orders').update({ order_total_minor: 1 }).eq('id', id)).error && !!(await staff.from('order_items').update({ price_minor: 1 }).eq('order_id', id)).error && !!(await staff.from('orders').update({ courier_charge_minor: 1 }).eq('id', id)).error)
check('client cannot insert as completed', !!(await staff.from('orders').insert({ ...order(), status: 'completed' })).error)
await staff.from('app_settings').update({ margin_percent: 1 }).eq('id', true)
check('staff cannot change the margin', Number((await staff.from('app_settings').select('margin_percent').single()).data.margin_percent) === 50 || Number((await staff.from('app_settings').select('margin_percent').single()).data.margin_percent) === 30)
check('nobody can delete', !!(await admin.from('orders').delete().eq('id', id)).error)

const skip = await staff.from('orders').update({ status: 'ready' }).eq('id', id).select('id')
check('new -> ready rejected', !!skip.error && /cannot move/.test(skip.error.message), JSON.stringify(skip.error))
await staff.from('orders').update({ status: 'in_progress' }).eq('id', id)
const notDone = await staff.from('orders').update({ status: 'ready' }).eq('id', id)
check('ready blocked while items are To Do', /still To Do/.test(notDone.error?.message ?? ''))
await staff.from('order_items').update({ status: 'done' }).eq('order_id', id)
check('ready allowed once items are Done', !(await staff.from('orders').update({ status: 'ready' }).eq('id', id)).error)
check('dispatch blocked without tracking number', /tracking/.test((await staff.from('orders').update({ status: 'dispatched' }).eq('id', id)).error?.message ?? ''))
check('dispatch with tracking number', !(await staff.from('orders').update({ status: 'dispatched', tracking_number: 'CN-E2E-1' }).eq('id', id)).error)
check('COD completion blocked until cash collected', /COD cash/.test((await staff.from('orders').update({ status: 'completed' }).eq('id', id)).error?.message ?? ''))
await staff.from('orders').update({ cod_collected_at: new Date().toISOString() }).eq('id', id)
check('completion allowed; completed_at stamped by the server', !(await staff.from('orders').update({ status: 'completed' }).eq('id', id)).error && (await staff.from('orders').select('completed_at').eq('id', id).single()).data.completed_at !== null)
check('completed order is read-only', !!(await staff.from('orders').update({ note: 'late edit' }).eq('id', id)).error)

// cancel flow on a second order
const two = (await staff.rpc('save_order', { p_order_id: null, p_order: order({ payment_type: 'paid' }), p_items: [item(), item({ packing: [] })] })).data
check('cancel needs a reason', !!(await staff.from('orders').update({ status: 'cancelled' }).eq('id', two)).error)
check('cancel with a reason', !(await staff.from('orders').update({ status: 'cancelled', cancel_reason: 'e2e test' }).eq('id', two)).error)
const items2 = (await staff.from('order_items').select('status').eq('order_id', two)).data
check('items cancelled, rows kept', items2.length === 2 && items2.every((i) => i.status === 'cancelled'))
const o2 = (await staff.from('orders').select('order_total_minor,cancelled_at').eq('id', two).single()).data
check('cancelled order keeps its totals (5020.00 + 30% + 500.00)', o2.order_total_minor === 502000 + 150600 + 50000 && o2.cancelled_at, JSON.stringify(o2))

// list queries exactly as the app builds them (filters, search with awkward characters, sort, pagination)
const q = (f) => f(staff.from('orders').select('id,display_id,customer_name', { count: 'exact' }))
const bySearch = await q((b) => b.or(`display_id.ilike."*${o.display_id}*",customer_name.ilike."*${o.display_id}*",contact_number.ilike."*${o.display_id}*",tracking_number.ilike."*${o.display_id}*"`))
check('search by order ID', !bySearch.error && bySearch.data.length === 1, JSON.stringify(bySearch.error))
const byTrack = await q((b) => b.or('display_id.ilike."*CN-E2E*",tracking_number.ilike."*CN-E2E*"'))
check('search by tracking number', !byTrack.error && byTrack.data.some((r) => r.id === id))
const byCust = await q((b) => b.ilike('customer_name', `%e2e ${tag} o'brien%`))
check('customer name filter (case-insensitive, apostrophe)', !byCust.error && byCust.data.some((r) => r.id === id), JSON.stringify(byCust.error))
const byStatus = await q((b) => b.eq('status', 'cancelled').eq('payment_type', 'paid').gte('ordered_date', '2000-01-01').lte('ordered_date', '2999-01-01').order('order_total_minor', { ascending: true }).order('created_at', { ascending: false }).range(0, 19))
check('status + payment + date range + sort + page', !byStatus.error && byStatus.data.some((r) => r.id === two), JSON.stringify(byStatus.error))
const page = await q((b) => b.order('ordered_date', { ascending: false }).range(1, 1))
check('pagination returns one row and a total count', !page.error && page.data.length === 1 && page.count >= 2)

// edit + audit + stale form
const three = (await staff.rpc('save_order', { p_order_id: null, p_order: order(), p_items: [item(), item({ packing: [] })] })).data
const cur = (await staff.from('orders').select('updated_at').eq('id', three).single()).data.updated_at
const its = (await staff.from('order_items').select('id,line_no').eq('order_id', three).order('line_no')).data
const edit = await staff.rpc('save_order', { p_order_id: three, p_order: order({ customer_name: 'Renamed', weight_kg: 3 }), p_items: [{ ...item(), id: its[0].id }, { id: its[1].id, cancel: true }], p_expected_updated_at: cur })
check('edit order, keep one item, cancel the other, change the weight', !edit.error, JSON.stringify(edit.error))
check('edited total = 2520.00 + 30% + (400 + 2 extra kg x 100 = 600.00) = 3876.00', (await staff.from('orders').select('order_total_minor').eq('id', three).single()).data.order_total_minor === 252000 + 75600 + 60000)
const stale = await staff.rpc('save_order', { p_order_id: three, p_order: order(), p_items: [], p_expected_updated_at: cur })
check('stale form rejected (microsecond timestamp round-trips)', stale.error?.hint === 'user' && /someone else/.test(stale.error.message), JSON.stringify(stale.error))
const aud = await admin.from('audit_log').select('action,actor_id').eq('table_name', 'orders').eq('row_id', two)
check('audit has insert + cancel with an actor', aud.data.some((a) => a.action === 'cancel' && a.actor_id) && aud.data.some((a) => a.action === 'insert'))
check('staff cannot read the audit log', (await staff.from('audit_log').select('id')).data?.length === 0)

// ---- stock ledger and extra packing (real Auth + PostgREST + RLS)
const cbag = await one(staff.from('packing_items').select('id').eq('name', 'courier bag').single())
await must(admin.from('packing_items').update({ unit_price_minor: 3000 }).eq('id', cbag.id), 'courier bag price')
const onHand = async (itemId) => Number((await staff.from('stock_levels').select('on_hand').eq('packing_item_id', itemId).maybeSingle()).data?.on_hand ?? 0)
const bag0 = await onHand(bag.id), cbag0 = await onHand(cbag.id)
check('staff can receive stock (with supplier and cost)', !(await staff.from('stock_movements').insert({ kind: 'packing', movement_type: 'receipt', quantity: 100, packing_item_id: bag.id, unit_cost_minor: 120, note: 'e2e' })).error)
check('on hand rises by the receipt', (await onHand(bag.id)) === bag0 + 100)
check('staff cannot adjust stock', !!(await staff.from('stock_movements').insert({ kind: 'packing', movement_type: 'adjustment', quantity: -1, reason: 'x', packing_item_id: bag.id })).error)
check('admin can adjust stock, reason required', !!(await admin.from('stock_movements').insert({ kind: 'packing', movement_type: 'adjustment', quantity: -1, packing_item_id: bag.id })).error
  && !(await admin.from('stock_movements').insert({ kind: 'packing', movement_type: 'adjustment', quantity: -5, reason: 'e2e damaged', packing_item_id: bag.id })).error)
check('the ledger is append-only (no update, no delete)', (await admin.from('stock_movements').update({ quantity: 1 }).eq('packing_item_id', bag.id).select('id')).data?.length !== 1
  && (await admin.from('stock_movements').delete().eq('packing_item_id', bag.id).select('id')).data?.length !== 1 && (await onHand(bag.id)) === bag0 + 95)
check('a receipt cannot be negative', !!(await staff.from('stock_movements').insert({ kind: 'packing', movement_type: 'receipt', quantity: -3, packing_item_id: bag.id })).error)
check('anon cannot read stock', (await anon.from('stock_levels').select('*')).data?.length === 0 || !!(await anon.from('stock_levels').select('*')).error)

const bagBefore = await onHand(bag.id)
const withExtras = await staff.rpc('save_order', { p_order_id: null, p_order: order({ extra_packing: [{ packing_item_id: cbag.id, quantity: 2 }] }),
  p_items: [item({ packing: [{ packing_item_id: bag.id, quantity: 3 }] })] })
check('order with extra packing saves', !withExtras.error && withExtras.data, JSON.stringify(withExtras.error))
const oe = (await staff.from('orders').select('*').eq('id', withExtras.data).single()).data
check('extra packing priced (2 x 30.00 = 60.00) and snapshotted',
  oe.extra_packing_minor === 6000 && oe.extra_packing[0].name === 'courier bag' && oe.extra_packing[0].unit_price_minor === 3000, JSON.stringify(oe.extra_packing))
check('items 2530.00; margin 30% of items only = 759.00; extra packing 60.00; courier 500.00; total 3849.00',
  oe.items_total_minor === 253000 && oe.margin_minor === 75900 && oe.order_total_minor === 253000 + 75900 + 6000 + 50000, JSON.stringify(oe))
check('packing scope: the courier bag is refused on an item, ziplock bag refused as order extra',
  !!(await staff.rpc('save_order', { p_order_id: null, p_order: order(), p_items: [item({ packing: [{ packing_item_id: cbag.id, quantity: 1 }] })] })).error
  && !!(await staff.rpc('save_order', { p_order_id: null, p_order: order({ extra_packing: [{ packing_item_id: bag.id, quantity: 1 }] }), p_items: [item()] })).error)
check('the order used stock: 3 item packing + 2 extra', (await onHand(bag.id)) === bagBefore - 3 && (await onHand(cbag.id)) === cbag0 - 2)
await must(admin.from('packing_items').update({ unit_price_minor: 9999 }).eq('id', cbag.id), 'courier bag reprice')
check('later price change does not change the saved extra packing', (await staff.from('orders').select('extra_packing_minor').eq('id', withExtras.data).single()).data.extra_packing_minor === 6000)
check('an unpriced packing item is refused (never guessed)', !!(await staff.rpc('save_order', { p_order_id: null, p_order: order({ extra_packing: [{ packing_item_id: clothTag.id, quantity: 1 }] }), p_items: [item()] })).error)
await must(staff.from('orders').update({ status: 'cancelled', cancel_reason: 'e2e stock' }).eq('id', withExtras.data), 'cancel')
check('cancelling the order puts the stock back', (await onHand(bag.id)) === bagBefore && (await onHand(cbag.id)) === cbag0)

console.log(failed ? `${failed} FAILED` : 'ALL PASSED')
process.exit(failed ? 1 : 0)
