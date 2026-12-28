/** Blank-garment stock laid out for buying: per type, colours down and sizes across. */
import type { Availability } from '../products/api'
import type { Row } from '../reference/api'
import { levelOf } from './stock'

type Tables = Record<string, Row[]>

export interface Cell { available: number; reserved: number; inbound: number; low: boolean }
export interface GridRow { id: string; name: string; hex: string | null; cells: Cell[]; total: number }
export interface Grid { id: string; name: string; rows: GridRow[]; sizeTotals: number[]; total: number }
export interface Overview {
  sizes: { id: string; label: string }[]
  grids: Grid[]
  /** all types added together, only when there is more than one */
  all: Grid | null
  totals: { available: number; reserved: number; inbound: number; short: number }
}
export interface Filter { category: string; gsm: string; fabric: string; everything: boolean }

interface Line extends Omit<Cell, 'low'> { variant: string; color: string; gsm: string; fabric: string; size: string; low: boolean }

/** Every blank-garment stock line, taken apart from its key (blank:type:colour:gsm:fabric:size:::). */
export function blankLines(availability: Availability[], alerts: Map<string, number>): Line[] {
  return availability.filter((a) => a.kind === 'blank').map((a) => {
    const [, variant = '', color = '', gsm = '', fabric = '', size = ''] = a.stock_key.split(':')
    return { variant, color, gsm, fabric, size, available: a.available, reserved: a.reserved, inbound: a.inbound, low: levelOf(a.on_hand, alerts.get(a.stock_key) ?? null) === 'low' }
  })
}

export const categoryOfLine = (t: Tables, variant: string) => String(t.product_variants?.find((v) => v.id === variant)?.product_id ?? '')

const ordered = (rows: Row[] | undefined, key: 'name' | 'label') =>
  [...(rows ?? [])].sort((a, b) => Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0) || String(a[key]).localeCompare(String(b[key])))

/** Totals count only what is really there; a shortage in one size never cancels stock in another. */
const plus = (n: number, c: Cell) => n + Math.max(0, c.available)

export function buildOverview(availability: Availability[], alerts: Map<string, number>, t: Tables, f: Filter): Overview {
  const inCategory = blankLines(availability, alerts).filter((l) => categoryOfLine(t, l.variant) === f.category)
  const lines = inCategory.filter((l) => (!f.gsm || l.gsm === f.gsm) && (!f.fabric || l.fabric === f.fabric))

  // Columns and colours come from the whole category, so a colour or size a type has run out of (or never had) still shows as 0.
  const own = (t.products?.find((p) => p.id === f.category)?.size_ids as string[] | undefined) ?? []
  const stocked = new Set(inCategory.map((l) => l.size)), colored = new Set(inCategory.map((l) => l.color))
  const sizes = ordered(t.sizes, 'label').filter((s) => stocked.has(s.id) || (own.length
    ? own.includes(s.id) && !s.archived_at
    : f.everything && !s.archived_at))
  const colors = ordered(t.colors, 'name').filter((c) => colored.has(c.id) || (f.everything && !c.archived_at))
  const stockedTypes = new Set(inCategory.map((l) => l.variant))
  const types = ordered(t.product_variants, 'name').filter((v) => String(v.product_id) === f.category && (stockedTypes.has(v.id) || (f.everything && !v.archived_at)))

  const grid = (id: string, name: string, of: Line[]): Grid => {
    const rows = colors.map((c): GridRow => {
      const cells = sizes.map((s): Cell => of.filter((l) => l.color === c.id && l.size === s.id).reduce<Cell>(
        (a, l) => ({ available: a.available + l.available, reserved: a.reserved + l.reserved, inbound: a.inbound + l.inbound, low: a.low || l.low }),
        { available: 0, reserved: 0, inbound: 0, low: false }))
      return { id: c.id, name: String(c.name), hex: (c.hex as string | null) ?? null, cells, total: cells.reduce(plus, 0) }
    })
    const sizeTotals = sizes.map((_, i) => rows.reduce((n, r) => plus(n, r.cells[i]!), 0))
    return { id, name, rows, sizeTotals, total: sizeTotals.reduce((a, b) => a + b, 0) }
  }

  const grids = types.map((v) => grid(v.id, String(v.name), lines.filter((l) => l.variant === v.id)))
  const cells = grids.flatMap((g) => g.rows.flatMap((r) => r.cells))
  return {
    sizes: sizes.map((s) => ({ id: s.id, label: String(s.label) })),
    grids,
    all: grids.length > 1 ? grid('all', 'All types together', lines) : null,
    totals: {
      available: cells.reduce(plus, 0),
      reserved: cells.reduce((n, c) => n + c.reserved, 0),
      inbound: cells.reduce((n, c) => n + c.inbound, 0),
      short: cells.reduce((n, c) => n + Math.max(0, -c.available), 0),
    },
  }
}

export interface ReadyPiece { key: string; print: string; type: string; color: string; hex: string | null; size: string; available: number; reserved: number }

/** Printed pieces kept from returns (finished:type:colour:gsm:fabric:size:artwork.printSize.place,...) that are on the shelf. */
export function readyPieces(availability: Availability[], t: Tables, f: Omit<Filter, 'everything'>, designName: (id: string) => string): ReadyPiece[] {
  const find = (table: string, id: string) => t[table]?.find((r) => r.id === id)
  const sizeOrder = (id: string) => Number(find('sizes', id)?.sort_order ?? 0)
  return availability.filter((a) => a.kind === 'finished' && a.on_hand > 0).map((a) => {
    const [, variant = '', color = '', gsm = '', fabric = '', size = '', prints = ''] = a.stock_key.split(':')
    const print = prints.split(',').filter(Boolean).map((p) => {
      const [design = '', printSize = '', place = ''] = p.split('.')
      return `${designName(design)} (${String(find('print_sizes', printSize)?.name ?? '?')}, ${String(find('print_locations', place)?.name ?? '?')})`
    }).join(' + ')
    return { variant, gsm, fabric, order: sizeOrder(size), piece: { key: a.stock_key, print, type: String(find('product_variants', variant)?.name ?? '?'),
      color: String(find('colors', color)?.name ?? '?'), hex: (find('colors', color)?.hex as string | null | undefined) ?? null,
      size: String(find('sizes', size)?.label ?? '?'), available: a.available, reserved: a.reserved } }
  })
    .filter((x) => categoryOfLine(t, x.variant) === f.category && (!f.gsm || x.gsm === f.gsm) && (!f.fabric || x.fabric === f.fabric))
    .sort((a, b) => a.piece.print.localeCompare(b.piece.print) || a.order - b.order || a.piece.color.localeCompare(b.piece.color))
    .map((x) => x.piece)
}
