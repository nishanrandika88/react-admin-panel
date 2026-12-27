import type { Row, RefData } from './api'

export type Tables = RefData['tables']

export interface Col {
  key: string
  label: string
  kind: 'text' | 'bool' | 'int' | 'money' | 'inches' | 'ref' | 'many'
  /** a tick box that starts ticked on a new row */
  checked?: boolean
  /** shown for a 'many' column with nothing ticked */
  none?: string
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
  /** the full name of a row when it is built from several columns (used for sorting, search and button labels) */
  rowLabel?: (r: Row) => string
}

const by = (t: Tables, table: string, id: unknown) => t[table]?.find((r) => r.id === id)
const nm = (r: Row | undefined, key = 'name') => (r ? String(r[key]) : '—')

export const variantLabel = (v: Row, t: Tables) => `${nm(by(t, 'products', v.product_id))} › ${nm(v)}`

const name: Col = { key: 'name', label: 'Name', kind: 'text' }
const order: Col = { key: 'sort_order', label: 'Order', kind: 'int', optional: true, hint: 'Lower numbers show first' }
const simple = (id: string, group: string, title: string, addLabel: string, help?: string, extra: Col[] = []): TableConfig =>
  ({ id, table: id, group, title, addLabel, help, columns: [name, ...extra, order] })

const RAW_TABLES: TableConfig[] = [
  simple('products', 'Catalogue', 'Categories', 'category', 'What the item is, for example t-shirt, frock, shorts, denim. Start here. Each category chooses its sizes and whether it has a GSM and a fabric.', [
    { key: 'size_ids', label: 'Sizes used', kind: 'many', none: 'All sizes', hint: 'Tick the sizes this category comes in. Leave all unticked to offer every size. Add new sizes on the Sizes tab first.', ref: { table: 'sizes', label: (r) => String(r.label) } },
    { key: 'needs_gsm', label: 'Needs GSM', kind: 'bool', checked: true },
    { key: 'needs_fabric', label: 'Needs fabric', kind: 'bool', checked: true },
  ]),
  { id: 'product_variants', table: 'product_variants', group: 'Catalogue', title: 'Types', addLabel: 'type', help: 'The type within a category, e.g. oversize, regular, raglan.',
    columns: [{ key: 'product_id', label: 'Category', kind: 'ref', ref: { table: 'products', label: (r) => nm(r) } }, name, order] },
  simple('categories', 'Catalogue', 'Audiences', 'audience', 'Who the garment is for, for example unisex, men, women, kids. A label only: it does not change sizes or prices.'),
  { id: 'sizes', table: 'sizes', group: 'Catalogue', title: 'Sizes', addLabel: 'size', help: 'One list of all sizes, e.g. S, M, L, XL or 28, 30, 32. Each category ticks the ones it uses, on the Categories tab.',
    columns: [{ key: 'label', label: 'Size', kind: 'text' }, order] },
  { id: 'colors', table: 'colors', group: 'Catalogue', title: 'Colours', addLabel: 'colour', help: 'The colours a garment can come in. Drag to arrange them; this is the order they are offered in.', columns: [name, order] },
  simple('measurement_types', 'Catalogue', 'Measurement types', 'measurement type', 'For example chest width. Values are entered in inches on the Measurements tab.'),
  simple('materials', 'Fabric', 'Fibres', 'fibre', 'The raw fibres fabrics are made from, e.g. cotton, polyester. Add these first.'),
  simple('fabrics', 'Fabric', 'Fabrics', 'fabric', 'The fabrics you buy, e.g. cotton, poly cotton, single jersey. Set what each is made of on the Composition tab.'),
  { id: 'gsm_options', table: 'gsm_options', group: 'Fabric', title: 'GSM (weight)', addLabel: 'GSM', help: 'Fabric weight in grams per square metre, e.g. 190, 220, or "mix".', columns: [{ key: 'label', label: 'GSM', kind: 'text' }, order] },
  simple('importers', 'Fabric', 'Importers', 'importer', 'Who the fabric comes from, e.g. local or imported. Optional on an order.'),
  { id: 'print_types', table: 'print_types', group: 'Printing', title: 'Print types', addLabel: 'print type', help: 'The printing technique of an artwork, for example DTF.',
    columns: [name, { key: 'is_none', label: 'Means "no print"', kind: 'bool', createOnly: true }, order] },
  { id: 'print_sizes', table: 'print_sizes', group: 'Printing', title: 'Print sizes', addLabel: 'print size', help: 'Paper sizes of a print, for example A4. Used with any print type.', columns: [name, order] },
  simple('print_locations', 'Printing', 'Print locations', 'print location', 'Where a print can go, for example front or back. Used with any print size. It does not change the price.'),
  { id: 'suppliers', table: 'suppliers', group: 'Suppliers', title: 'Suppliers', addLabel: 'supplier', help: 'Tick what each supplier can supply: blank garments, prints or packing. Inventory uses this to suggest suppliers when you receive stock.',
    columns: [name, { key: 'supplies_products', label: 'Blank garments', kind: 'bool' }, { key: 'supplies_prints', label: 'Prints', kind: 'bool' }, { key: 'supplies_packing', label: 'Packing', kind: 'bool' },
      { key: 'notes', label: 'Notes', kind: 'text', optional: true }, order] },
  { id: 'packing_items', table: 'packing_items', group: 'Packing', title: 'Packing items', addLabel: 'packing item', sortable: true,
    help: 'List each packing item once. Items that come in sizes (zip lock bags, courier bags) are one item per size: put the item in "Item" and the size in "Size / variation", for example Zip lock bag and 10 x 14. Each size has its own price, stock and low-stock alert. Add stock under Inventory (Receive stock); the cost paid there is what orders are charged. Tick "Once per order" for things used once per parcel, like the courier bag; everything else is added to each item.',
    rowLabel: (r) => String(r.name ?? ''),
    columns: [{ key: 'group_name', label: 'Item', kind: 'text', hint: 'For example Zip lock bag' }, { key: 'variant', label: 'Size / variation', kind: 'text', optional: true, hint: 'For example 10 x 14. Leave blank if there is only one size.' },
      { key: 'per_order', label: 'Once per order (not per item)', kind: 'bool' }, { key: 'add_by_default', label: 'Add automatically to new items / orders', kind: 'bool' }, order] },
  simple('courier_partners', 'Courier', 'Courier partners', 'courier partner', 'The courier companies you ship with. Add these first, then the shipping methods and delivery areas, then the rates.'),
  simple('courier_lanes', 'Courier', 'Shipping methods', 'shipping method', 'How the parcel travels, for example domestic, air.'),
  simple('courier_categories', 'Courier', 'Delivery areas', 'delivery area', 'Where the parcel goes, for example Colombo 1-15, suburbs, outstation.'),
  { id: 'courier_rates', table: 'courier_rates', group: 'Courier', title: 'Courier rates', addLabel: 'rate', help: 'One rate per courier partner, shipping method and delivery area. A charge is the first-kg price plus the additional-kg price for each extra kg, rounded up. Leave blank where no rate is known.',
    columns: [{ key: 'partner_id', label: 'Courier partner', kind: 'ref', createOnly: true, ref: { table: 'courier_partners', label: (r) => nm(r) } },
      { key: 'lane_id', label: 'Shipping method', kind: 'ref', createOnly: true, ref: { table: 'courier_lanes', label: (r) => nm(r) } },
      { key: 'category_id', label: 'Delivery area', kind: 'ref', createOnly: true, ref: { table: 'courier_categories', label: (r) => nm(r) } },
      { key: 'first_kg_minor', label: 'First kg', kind: 'money', optional: true }, { key: 'additional_kg_minor', label: 'Each extra kg', kind: 'money', optional: true },
      { key: 'note', label: 'Note', kind: 'text', optional: true }] },
]

/** The sort_order column is not an editable field: lists are arranged by dragging rows. */
export const TABLES: TableConfig[] = RAW_TABLES.map((t) => (t.columns.includes(order) ? { ...t, columns: t.columns.filter((c) => c !== order), sortable: true } : t))

export const GROUPS = ['Catalogue', 'Fabric', 'Printing', 'Packing', 'Courier', 'Suppliers'] as const
