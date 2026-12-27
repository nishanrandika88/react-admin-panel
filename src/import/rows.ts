/** The one-sheet order import: its columns, reading the sheet's cells, and checking the rows. */
import { parseMoney } from '../orders/totals'
import { isValidPhone, MAX_EXTRA_CONTACTS } from '../orders/validation'

export const ORDER_COLUMNS = ['Order ref', 'Order date', 'Customer name', 'Contact number', 'Address', 'Status', 'Payment type', 'COD cash', 'Tracking number', 'Courier partner', 'Shipping method', 'Delivery area', 'Courier charge', 'Order packing', 'Discount type', 'Discount', 'Note'] as const
export const ITEM_COLUMNS = ['Quantity', 'Product name', 'Type', 'Colour', 'Size', 'GSM', 'Fabric', 'Print 1 artwork', 'Print 1 size', 'Print 1 location', 'Print 2 artwork', 'Print 2 size', 'Print 2 location', 'Item packing', 'Selling price each', 'Plain item cost each', 'Print 1 cost each', 'Print 2 cost each', 'Artwork source', 'Print 1 type', 'Print 2 type', 'Print 1 image', 'Print 2 image', 'Product picture', 'Returned', 'Return reason', 'Returned item', 'Refund amount'] as const
export const COLUMNS = [...ORDER_COLUMNS, ...ITEM_COLUMNS] as const
export type Column = (typeof COLUMNS)[number]
export type ImportRow = { /** row number in the sheet */ no: number; cells: Record<Column, string> }

const cellText = (v: unknown): string =>
  v === null || v === undefined ? '' : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).trim()

/** Headings of earlier templates, still accepted. The single "Print type" applied to both prints. */
const OLD_NAMES: Partial<Record<Column, string>> = { 'Plain item cost each': 'Shirt cost each', 'Returned item': 'Returned shirt', 'Print 1 type': 'Print type', 'Print 2 type': 'Print type' }

/** Turns the sheet (first row = headers) into rows. Empty rows are skipped; a missing column is an error. */
export function readRows(sheet: unknown[][]): ImportRow[] {
  const head = (sheet[0] ?? []).map((h) => cellText(h).toLowerCase())
  const find = (name: string) => head.indexOf(name.toLowerCase())
  const at = COLUMNS.map((c) => (find(c) >= 0 ? find(c) : find(OLD_NAMES[c] ?? '\n')))
  const missing = COLUMNS.filter((_, i) => at[i]! < 0)
  if (missing.length) throw new Error(`This file is not the order sheet. Missing column${missing.length > 1 ? 's' : ''}: ${missing.join(', ')}.`)
  return sheet.slice(1).flatMap((r, n) => {
    const cells = Object.fromEntries(COLUMNS.map((c, i) => [c, cellText(r[at[i]!])])) as Record<Column, string>
    return Object.values(cells).some(Boolean) ? [{ no: n + 2, cells }] : []
  })
}

/** "Cloth Tag=8; Tag Code": each packing item, with what one cost when it is written there. */
export const packingLines = (cell: string) => cell.split(';').map((x) => x.trim()).filter(Boolean).map((x) => {
  const at = x.lastIndexOf('=')
  return at < 0 ? { name: x, cost: '' } : { name: x.slice(0, at).trim(), cost: x.slice(at + 1).trim() }
})
export const names = (cell: string) => packingLines(cell).map((l) => l.name)
const low = (x: string) => x.trim().toLowerCase()
export const printSlots = (c: Record<Column, string>) => ([1, 2] as const)
  .map((n) => ({ artwork: c[`Print ${n} artwork`], size: c[`Print ${n} size`], location: c[`Print ${n} location`], image: c[`Print ${n} image`], cost: c[`Print ${n} cost each`] }))

/** "0771234567; 0711234567 (WhatsApp)": the first number is the main one, the rest go on the order as other numbers. */
export const contacts = (cell: string) => cell.split(/[;,/\n]+/).map((x) => x.trim()).filter(Boolean).map((x) => {
  const m = /^(.*?)\s*\(([^()]*[^\d\s()+-][^()]*)\)$/.exec(x)          // a label has something other than digits in its brackets
  return m ? { phone: m[1]!.trim(), label: m[2]!.trim() } : { phone: x, label: null }
})

/** What one packing item cost, for those the sheet gives no cost. Keys are lower-case names. */
export type Costs = Record<string, string>

export interface ImportPrint { artwork: string; source: 'in_house' | 'custom'; print_type: string; size: string; location: string; cost_minor: number }
export interface ImportItem {
  quantity: number; product_name: string; product: string; variant: string; color: string; size: string; gsm: string; fabric: string
  prints: ImportPrint[]; packing: { name: string; cost_minor: number }[]; price_minor: number; cost_minor: number; blank_minor: number
  disposition: 'restock' | 'resell' | 'scrap' | 'hold' | null; return_reason: string | null
}
export interface ImportOrder {
  ref: string; date: string; customer_name: string; contact_number: string; extra_contacts: { phone: string; label: string | null }[]; address: string
  status: 'new' | 'in_progress' | 'ready' | 'dispatched' | 'completed'; payment_type: 'paid' | 'cod'; cod: 'none' | 'courier' | 'received'
  tracking: string; partner: string; lane: string; category: string; courier_minor: number
  order_packing: { name: string; cost_minor: number }[]; discount_type: 'percent' | 'amount' | null; discount_value: number | null; note: string
  return: { kind: 'customer_return' | 'failed_delivery'; reason: string; refund_minor: number } | null
  items: ImportItem[]
}

const STATUS: Record<string, ImportOrder['status']> = { new: 'new', 'in progress': 'in_progress', ready: 'ready', dispatched: 'dispatched', completed: 'completed', done: 'completed' }
const DISPOSITION: Record<string, ImportItem['disposition']> = { restock: 'restock', 'keep as ready-made': 'resell', scrap: 'scrap', hold: 'hold' }

export interface Checked {
  /** problems per sheet row number; an order with any is not uploaded */
  errors: Map<number, string[]>
  /** per row number: what one item cost altogether (plain item, prints, packing) */
  itemCost: Map<number, number>
  /** orders without problems, ready to send */
  orders: ImportOrder[]
  /** every order reference in sheet order, with its row numbers */
  refs: { ref: string; rows: number[] }[]
}

export function checkRows(rows: ImportRow[], costs: Costs, ctx: {
  digits: number; today: string
  /** categories (lower case) that have no GSM / no fabric */
  noGsm?: Set<string>; noFabric?: Set<string>
}): Checked {
  const errors = new Map<number, string[]>()
  const bad = (no: number, message: string) => { const list = errors.get(no) ?? []; if (!list.includes(message)) errors.set(no, [...list, message]) }
  const groups = new Map<string, ImportRow[]>()
  for (const r of rows) {
    const ref = r.cells['Order ref']
    if (!ref) bad(r.no, 'Enter the Order ref.')
    const key = ref || `row ${r.no}`
    groups.set(key, [...(groups.get(key) ?? []), r])
  }
  const money = (x: string) => parseMoney(x, ctx.digits)
  const itemCost = new Map<number, number>()
  /** an exact cost must be given, on the row or once on the screen; 0 is a cost, blank is not */
  const packCost = (no: number, line: { name: string; cost: string }) => {
    const typed = line.cost || costs[low(line.name)]?.trim() || ''
    const value = money(typed)
    if (value === null) bad(no, typed ? `The cost of ${line.name} is not an amount.` : `Enter what one ${line.name} cost.`)
    return value ?? 0
  }
  /** product name -> its design, and design -> product name */
  const designOfName = new Map<string, string>(), nameOfDesign = new Map<string, string>()
  const orders: ImportOrder[] = []

  for (const [ref, group] of groups) {
    const first = group[0]!, o = first.cells
    for (const r of group.slice(1))
      for (const col of ORDER_COLUMNS.slice(1))
        if (r.cells[col] && low(r.cells[col]) !== low(o[col])) bad(r.no, `${col} differs from the first row of order ${ref}. Fill order details on the first row only.`)
    const need = (col: Column) => { if (!o[col]) bad(first.no, `Enter the ${col}.`) }
    need('Order date'); need('Customer name'); need('Contact number'); need('Address'); need('Status'); need('Payment type')

    const date = o['Order date']
    if (date && !(/^\d{4}-\d{2}-\d{2}$/.test(date) && !Number.isNaN(Date.parse(date)) && date <= ctx.today)) bad(first.no, 'Order date must be YYYY-MM-DD and not in the future.')
    const [phone, ...others] = contacts(o['Contact number'])
    const numbers = phone ? [phone, ...others] : []
    for (const n of numbers) if (!isValidPhone(n.phone)) bad(first.no, `Contact number "${n.phone}" must have 7 to 15 digits.`)
    if (others.length > MAX_EXTRA_CONTACTS) bad(first.no, `Up to ${MAX_EXTRA_CONTACTS + 1} contact numbers on one order.`)
    if (new Set(numbers.map((n) => n.phone.replace(/\D/g, '').slice(-9))).size !== numbers.length) bad(first.no, 'A contact number is listed twice.')
    if (others.some((n) => (n.label?.length ?? 0) > 30)) bad(first.no, 'A number label can be up to 30 characters.')
    const status = STATUS[low(o.Status)]
    if (o.Status && !status) bad(first.no, low(o.Status).startsWith('cancel') ? 'Leave cancelled orders out: delete these rows.' : `Status "${o.Status}" is not one of New, In progress, Ready, Dispatched, Completed.`)
    const payment = low(o['Payment type']) === 'cod' ? 'cod' : low(o['Payment type']) === 'paid' ? 'paid' : null
    if (o['Payment type'] && !payment) bad(first.no, 'Payment type must be Paid or COD.')
    const sent = status === 'dispatched' || status === 'completed'
    let cod: ImportOrder['cod'] = 'none'
    if (payment === 'cod') {
      const c = low(o['COD cash'])
      if (c === 'courier has the cash') cod = 'courier'
      else if (c === 'received by us') cod = 'received'
      else if (c && c !== 'not collected') bad(first.no, 'COD cash must be Not collected, Courier has the cash or Received by us.')
      if (status === 'completed' && cod === 'none') bad(first.no, 'A completed COD order needs COD cash: Courier has the cash or Received by us.')
      if (!sent && cod !== 'none') bad(first.no, 'COD cash can only be collected on a Dispatched or Completed order.')
    }
    if (sent && !o['Tracking number']) bad(first.no, 'Dispatched and Completed orders need a Tracking number.')
    const courier = money(o['Courier charge'] || '0')
    if (courier === null) bad(first.no, 'Courier charge must be an amount, e.g. 400.')

    let discountType: ImportOrder['discount_type'] = null, discountValue: number | null = null
    if (o.Discount) {
      const t = low(o['Discount type']) || 'amount'
      if (t === 'percent') { discountType = 'percent'; discountValue = Number(o.Discount); if (!(discountValue >= 0 && discountValue <= 100)) bad(first.no, 'A percent discount is from 0 to 100.') }
      else if (t === 'amount') { discountType = 'amount'; discountValue = money(o.Discount); if (discountValue === null) bad(first.no, 'Discount must be an amount.') }
      else bad(first.no, 'Discount type must be Amount or Percent.')
    }

    const orderPack = packingLines(o['Order packing']).map((l) => ({ name: l.name, cost_minor: packCost(first.no, l) }))
    if (new Set(orderPack.map((p) => low(p.name))).size !== orderPack.length) bad(first.no, 'An order packing item is listed twice.')
    const quantityOf = (r: ImportRow) => (/^\d{1,3}$/.test(r.cells.Quantity) ? Number(r.cells.Quantity) : 0)
    const pieces = group.reduce((n, r) => n + quantityOf(r), 0)
    const orderPackCost = orderPack.reduce((n, p) => n + p.cost_minor, 0)
    const share = pieces ? Math.round(orderPackCost / pieces) : 0

    const items: ImportItem[] = []
    let kind: ImportOrder['return'] = null
    const reasons: string[] = []
    let refund = 0
    for (const r of group) {
      const c = r.cells
      const rowNeed = (col: Column) => { if (!c[col]) bad(r.no, `Enter the ${col}.`) }
      rowNeed('Quantity'); rowNeed('Type'); rowNeed('Colour'); rowNeed('Size'); rowNeed('Selling price each'); rowNeed('Plain item cost each')
      const quantity = quantityOf(r)
      if (c.Quantity && quantity < 1) bad(r.no, 'Quantity must be a whole number from 1 to 999.')
      const [product = '', variant = ''] = c.Type.split('>').map((x) => x.trim())
      if (c.Type && (!product || !variant)) bad(r.no, 'Type must look like T-shirt > Oversize.')
      // a category without a GSM or fabric leaves the cell blank; "N/A" is the system's entry for that
      const gsm = c.GSM || (ctx.noGsm?.has(low(product)) ? 'N/A' : ''), fabric = c.Fabric || (ctx.noFabric?.has(low(product)) ? 'N/A' : '')
      const untick = (what: string) => `Enter the ${what}. If this category has none, untick Needs ${what} for it under Reference data > Categories (add the category first if it is new).`
      if (!gsm) bad(r.no, untick('GSM'))
      if (!fabric) bad(r.no, untick('fabric').replace('Enter the fabric', 'Enter the Fabric'))
      const price = money(c['Selling price each']), plain = money(c['Plain item cost each'])
      if (c['Selling price each'] && price === null) bad(r.no, 'Selling price each must be an amount.')
      if (c['Plain item cost each'] && plain === null) bad(r.no, 'Plain item cost each must be an amount.')

      const source = low(c['Artwork source']) === 'custom' ? 'custom' : 'in_house'
      if (c['Artwork source'] && !['custom', 'in-house'].includes(low(c['Artwork source']))) bad(r.no, 'Artwork source must be In-house or Custom.')
      const prints: ImportPrint[] = []
      for (const [i, p] of printSlots(c).entries()) {
        if (!p.artwork) { if (p.size || p.location || p.image || p.cost) bad(r.no, `Print ${i + 1} has details but no artwork.`); continue }
        if (!p.size) bad(r.no, `Enter the Print ${i + 1} size.`)
        if (!p.location) bad(r.no, `Enter the Print ${i + 1} location.`)
        const each = money(p.cost)
        if (each === null) bad(r.no, p.cost ? `Print ${i + 1} cost each must be an amount.` : `Enter the Print ${i + 1} cost each.`)
        prints.push({ artwork: p.artwork, source, print_type: c[i === 0 ? 'Print 1 type' : 'Print 2 type'], size: p.size, location: p.location, cost_minor: each ?? 0 })
      }
      if (prints.length === 2 && low(prints[0]!.location) === low(prints[1]!.location)) bad(r.no, 'Two prints cannot go in the same place.')

      const packing = packingLines(c['Item packing']).map((l) => ({ name: l.name, cost_minor: packCost(r.no, l) }))
      if (new Set(packing.map((p) => low(p.name))).size !== packing.length) bad(r.no, 'A packing item is listed twice.')
      // what one item cost altogether: exactly the parts, plus its share of the order's packing
      const cost = (plain ?? 0) + prints.reduce((n, p) => n + p.cost_minor, 0) + packing.reduce((n, p) => n + p.cost_minor, 0) + share
      if (plain !== null) itemCost.set(r.no, cost)
      if (price !== null && plain !== null && price < cost) bad(r.no, 'Selling price is below the cost. The system does not accept a loss on an item.')

      let disposition: ImportItem['disposition'] = null
      if (c.Returned) {
        const k = low(c.Returned) === 'customer return' ? 'customer_return' : low(c.Returned) === 'failed delivery' ? 'failed_delivery' : null
        if (!k) bad(r.no, 'Returned must be Customer return or Failed delivery.')
        disposition = DISPOSITION[low(c['Returned item'])] ?? null
        if (!disposition) bad(r.no, 'Returned item must be Restock, Keep as ready-made, Scrap or Hold.')
        if (disposition === 'restock' && prints.length) bad(r.no, 'A printed item cannot be restocked. Use Keep as ready-made.')
        if (disposition === 'resell' && !prints.length) bad(r.no, 'A plain item cannot be kept as ready-made. Use Restock.')
        if (!sent) bad(r.no, 'Only Dispatched or Completed orders can have a return.')
        if (k === 'failed_delivery' && status === 'completed') bad(r.no, 'A failed delivery cannot be Completed. Use Dispatched.')
        if (k && kind && kind.kind !== k) bad(r.no, 'One order can have only one kind of return.')
        if (k) kind = { kind: k, reason: '', refund_minor: 0 }
        if (c['Return reason'] && !reasons.includes(c['Return reason'])) reasons.push(c['Return reason'])
        if (c['Refund amount']) {
          const amount = money(c['Refund amount'])
          if (amount === null) bad(r.no, 'Refund amount must be an amount.')
          else refund += amount
          if (amount && payment === 'cod' && cod === 'none') bad(r.no, 'No money was collected for this order, so nothing can be refunded.')
        }
      } else if (c['Returned item'] || c['Refund amount']) bad(r.no, 'Choose what kind of return in the Returned column.')

      const productName = c['Product name']
      if (productName && product && variant) {
        const design = [low(product), low(variant), ...prints.map((p) => `${low(p.location)}@${low(p.size)}=${low(p.artwork)}`).sort()].join('|')
        const had = designOfName.get(low(productName))
        if (had && had !== design) bad(r.no, `Product "${productName}" is used for a different type or prints on another row. Give it another name.`)
        const other = nameOfDesign.get(design)
        if (other && other !== low(productName)) bad(r.no, `This type and prints already belong to the product "${other}". Use the same Product name.`)
        designOfName.set(low(productName), design); nameOfDesign.set(design, low(productName))
      }
      items.push({ quantity, product_name: productName, product, variant, color: c.Colour, size: c.Size, gsm, fabric, prints, packing,
        price_minor: price ?? 0, cost_minor: cost, blank_minor: plain ?? 0, disposition, return_reason: c['Return reason'] || null })
    }

    if (status && payment && phone && !group.some((r) => errors.has(r.no))) {
      orders.push({
        ref, date, customer_name: o['Customer name'], contact_number: phone!.phone, extra_contacts: others, address: o.Address, status, payment_type: payment, cod,
        tracking: o['Tracking number'], partner: o['Courier partner'], lane: o['Shipping method'], category: o['Delivery area'], courier_minor: courier!,
        order_packing: orderPack, discount_type: discountType, discount_value: discountValue, note: o.Note,
        return: kind ? { kind: kind.kind, reason: reasons.join('; ') || 'Imported', refund_minor: refund } : null, items,
      })
    }
  }
  return { errors, itemCost, orders, refs: [...groups].map(([ref, g]) => ({ ref, rows: g.map((r) => r.no) })) }
}

/** The rows with what happened to each, as CSV. A leading = + - @ is quoted so a spreadsheet never runs it. */
export function resultCsv(rows: ImportRow[], outcome: (r: ImportRow) => [result: string, problem: string]): string {
  const cell = (v: string) => `"${(/^[=+\-@]/.test(v) ? `'${v}` : v).replace(/"/g, '""')}"`
  return [['Row', 'Result', 'Problem', ...COLUMNS], ...rows.map((r) => [String(r.no), ...outcome(r), ...COLUMNS.map((c) => r.cells[c])])]
    .map((line) => line.map(cell).join(',')).join('\r\n')
}
