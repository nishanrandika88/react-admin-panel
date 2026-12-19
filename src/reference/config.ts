import type { Row, RefData } from './api'

export type Tables = RefData['tables']

export interface Col {
  key: string
  label: string
  kind: 'text' | 'bool' | 'int' | 'money' | 'inches' | 'ref'
  /** blank allowed (stored as null) */
  optional?: boolean
  hint?: string
  /** only chosen when adding; shown but not editable afterwards */
  createOnly?: boolean
  ref?: { table: string; label: (r: Row, t: Tables) => string; filter?: (opt: Row, values: Record<string, string>, t: Tables) => boolean }
}

export interface TableConfig {
  id: string
  table: string
  title: string
  group: string
  help?: string
  columns: Col[]
  /** fills columns that follow from a choice, e.g. product_id from the product type */
  derive?: (values: Record<string, unknown>, t: Tables) => Record<string, unknown>
  /** text shown for the row in the "name" column of messages */
  addLabel: string
  /** rows have a sort_order and are arranged by dragging; the number itself is never shown */
  sortable?: boolean
}

const by = (t: Tables, table: string, id: unknown) => t[table]?.find((r) => r.id === id)
const nm = (r: Row | undefined, key = 'name') => (r ? String(r[key]) : '—')

export const variantLabel = (v: Row, t: Tables) => `${nm(by(t, 'products', v.product_id))} › ${nm(v)}`
const sizeLabel = (s: Row, t: Tables) => `${variantLabel(by(t, 'product_variants', s.variant_id) ?? ({ id: '' } as Row), t)} › ${String(s.label)}`
const printSizeLabel = (s: Row, t: Tables) => `${nm(by(t, 'print_types', s.print_type_id))} › ${nm(s)}`

const name: Col = { key: 'name', label: 'Name', kind: 'text' }
const order: Col = { key: 'sort_order', label: 'Order', kind: 'int', optional: true, hint: 'Lower numbers show first' }
const simple = (id: string, group: string, title: string, addLabel: string, help?: string, extra: Col[] = []): TableConfig =>
  ({ id, table: id, group, title, addLabel, help, columns: [name, ...extra, order] })

const RAW_TABLES: TableConfig[] = [
  simple('products', 'Catalogue', 'Categories', 'category', 'What the garment is, for example t-shirt, polo, shorts. Start here.'),
  { id: 'product_variants', table: 'product_variants', group: 'Catalogue', title: 'Types', addLabel: 'type', help: 'The type within a category, e.g. oversize, regular, raglan.',
    columns: [{ key: 'product_id', label: 'Category', kind: 'ref', ref: { table: 'products', label: (r) => nm(r) } }, name, order] },
  simple('categories', 'Catalogue', 'Audiences', 'audience', 'Who the garment is for, for example unisex, men, women, kids. A label only: it does not change sizes or prices.'),
  { id: 'sizes', table: 'sizes', group: 'Catalogue', title: 'Sizes', addLabel: 'size', help: 'Sizes belong to one type, e.g. t-shirt › oversize.',
    columns: [{ key: 'variant_id', label: 'Type', kind: 'ref', createOnly: true, ref: { table: 'product_variants', label: variantLabel } }, { key: 'label', label: 'Size', kind: 'text' }, order],
    derive: (v, t) => ({ ...v, product_id: by(t, 'product_variants', v.variant_id)?.product_id }) },
  simple('colors', 'Catalogue', 'Colours', 'colour', 'The colours a garment can come in.'),
  simple('measurement_types', 'Catalogue', 'Measurement types', 'measurement type', 'For example chest width. Values are entered in inches on the Measurements tab.'),
  { id: 'gsm_options', table: 'gsm_options', group: 'Fabric', title: 'GSM', addLabel: 'GSM option', help: 'Fabric weight, or "mix".', columns: [{ key: 'label', label: 'GSM', kind: 'text' }, order] },
  simple('materials', 'Fabric', 'Materials', 'material', 'The fibres used in compositions, e.g. polyester, cotton.'),
  simple('fabrics', 'Fabric', 'Fabrics', 'fabric', 'Add the fabric here, then set its composition below. Percentages must total 100.'),
  simple('importers', 'Fabric', 'Fabric importers', 'importer'),
  { id: 'print_types', table: 'print_types', group: 'Printing', title: 'Print types', addLabel: 'print type', help: '"No print" is a type with no sizes; it always costs 0.',
    columns: [name, { key: 'is_none', label: 'Means "no print"', kind: 'bool', createOnly: true }, order] },
  { id: 'print_sizes', table: 'print_sizes', group: 'Printing', title: 'Print sizes', addLabel: 'print size', help: 'Each print size belongs to one print type.',
    columns: [{ key: 'print_type_id', label: 'Print type', kind: 'ref', createOnly: true, ref: { table: 'print_types', label: (r) => nm(r), filter: (o) => !o.is_none } }, name, order] },
  { id: 'print_locations', table: 'print_locations', group: 'Printing', title: 'Print locations', addLabel: 'print location', help: 'Each location belongs to one print size. Location does not change the price.',
    columns: [{ key: 'print_size_id', label: 'Print size', kind: 'ref', createOnly: true, ref: { table: 'print_sizes', label: printSizeLabel } }, name, order] },
  { id: 'suppliers', table: 'suppliers', group: 'Suppliers', title: 'Suppliers', addLabel: 'supplier', help: 'Tick what each supplier can supply.',
    columns: [name, { key: 'supplies_products', label: 'Products', kind: 'bool' }, { key: 'supplies_prints', label: 'Prints', kind: 'bool' }, { key: 'supplies_packing', label: 'Packing', kind: 'bool' },
      { key: 'notes', label: 'Notes', kind: 'text', optional: true }] },
  simple('packing_items', 'Packing', 'Packing items', 'packing item',
    'Each packing item is listed once. Buy more of it under Inventory (Receive stock); set the price charged to customers on the Price list. Tick "Once per order" for things used once for the whole parcel, like the courier bag; those go in the order\'s Extra packing, everything else goes on each item.',
    [{ key: 'per_order', label: 'Once per order (not per item)', kind: 'bool' }, { key: 'add_by_default', label: 'Add automatically to new items / orders', kind: 'bool' }]),
  simple('courier_partners', 'Courier', 'Courier partners', 'courier partner'),
  simple('courier_lanes', 'Courier', 'Lanes', 'lane', 'For example domestic, air.'),
  simple('courier_categories', 'Courier', 'Delivery categories', 'delivery category', 'For example Colombo 1-15, suburbs, outstation.'),
  { id: 'courier_rates', table: 'courier_rates', group: 'Courier', title: 'Courier rates', addLabel: 'rate', help: 'One rate per partner, lane and category. A charge is the first-kg price plus the additional-kg price for each extra kg, rounded up. Leave blank where no rate is known.',
    columns: [{ key: 'partner_id', label: 'Partner', kind: 'ref', createOnly: true, ref: { table: 'courier_partners', label: (r) => nm(r) } },
      { key: 'lane_id', label: 'Lane', kind: 'ref', createOnly: true, ref: { table: 'courier_lanes', label: (r) => nm(r) } },
      { key: 'category_id', label: 'Category', kind: 'ref', createOnly: true, ref: { table: 'courier_categories', label: (r) => nm(r) } },
      { key: 'first_kg_minor', label: 'First kg', kind: 'money', optional: true }, { key: 'additional_kg_minor', label: 'Each extra kg', kind: 'money', optional: true },
      { key: 'note', label: 'Note', kind: 'text', optional: true }] },
]

/** The sort_order column is not an editable field: lists are arranged by dragging rows. */
export const TABLES: TableConfig[] = RAW_TABLES.map((t) => (t.columns.includes(order) ? { ...t, columns: t.columns.filter((c) => c !== order), sortable: true } : t))

export const GROUPS = ['Catalogue', 'Fabric', 'Printing', 'Suppliers', 'Packing', 'Courier'] as const
export { sizeLabel }
