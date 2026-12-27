/** Spotting names that are, or look like, something the system already has. */
import { names, packingLines, type Column, type ImportRow } from './rows'

export type List = 'product_variants' | 'colors' | 'sizes' | 'gsm_options' | 'fabrics' | 'designs' | 'print_types' | 'print_sizes' | 'print_locations' | 'packing_items' | 'courier_partners' | 'courier_lanes' | 'courier_categories'
/** names already in the database, per list, as written there */
export type Existing = Record<List, string[]>

/** The same rule as the database: capitals, spaces, hyphens and "·" do not matter. */
export const nameKey = (v: string) => v.toLowerCase().replace(/[\s·-]+/g, '')

// looser, only for suggesting: punctuation and the "x" between measurements do not count either
const loose = (v: string) => v.toLowerCase().replace(/(\d\D{0,2}?)\s*[x×]\s*(?=\d)/g, '$1 ').replace(/[^\p{L}\p{N}]+/gu, '')

function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const next = [i]
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(next[j - 1]! + 1, row[j]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1))
    row = next
  }
  return row[b.length]!
}

/** The name `value` is probably another spelling of. Numbers must be the same, and short names are never guessed. */
export function similarName(value: string, candidates: string[]): string | null {
  const key = loose(value), digits = key.replace(/\D/g, '')
  let best: string | null = null, bestAt = 3
  for (const c of candidates) {
    if (nameKey(c) === nameKey(value)) continue
    const other = loose(c)
    if (other.replace(/\D/g, '') !== digits) continue
    const d = distance(key, other)
    const length = Math.min(key.length, other.length)
    if ((d === 0 || (d === 1 && length >= 5) || (d === 2 && length >= 9)) && d < bestAt) { best = c; bestAt = d }
  }
  return best
}

const FIELDS: { title: string; list: List; columns: Column[]; many?: boolean }[] = [
  { title: 'Types', list: 'product_variants', columns: ['Type'] },
  { title: 'Colours', list: 'colors', columns: ['Colour'] },
  { title: 'Sizes', list: 'sizes', columns: ['Size'] },
  { title: 'GSM', list: 'gsm_options', columns: ['GSM'] },
  { title: 'Fabrics', list: 'fabrics', columns: ['Fabric'] },
  { title: 'Artworks', list: 'designs', columns: ['Print 1 artwork', 'Print 2 artwork'] },
  { title: 'Print types', list: 'print_types', columns: ['Print 1 type', 'Print 2 type'] },
  { title: 'Print sizes', list: 'print_sizes', columns: ['Print 1 size', 'Print 2 size'] },
  { title: 'Print locations', list: 'print_locations', columns: ['Print 1 location', 'Print 2 location'] },
  { title: 'Packing items', list: 'packing_items', columns: ['Item packing', 'Order packing'], many: true },
  { title: 'Courier partners', list: 'courier_partners', columns: ['Courier partner'] },
  { title: 'Shipping methods', list: 'courier_lanes', columns: ['Shipping method'] },
  { title: 'Delivery areas', list: 'courier_categories', columns: ['Delivery area'] },
]
const tidy = (list: List, v: string) => (list === 'product_variants' ? v.split('>').map((x) => x.trim()).join(' > ') : v.trim())

export interface NewValue { title: string; value: string; similar: string | null }

/** What the upload would add. `similar` is an existing name, or another new one, that it looks like. */
export function newValues(rows: ImportRow[], have: Existing): NewValue[] {
  return FIELDS.flatMap(({ title, list, columns, many }) => {
    const known = new Set(have[list].map(nameKey))
    const fresh = new Map<string, string>()
    for (const r of rows) for (const c of columns) for (const raw of many ? names(r.cells[c]) : [r.cells[c]]) {
      const v = tidy(list, raw)
      if (v && !known.has(nameKey(v)) && !fresh.has(nameKey(v))) fresh.set(nameKey(v), v)
    }
    const earlier: string[] = []
    return [...fresh.values()].map((value) => {
      const similar = similarName(value, have[list]) ?? similarName(value, earlier)
      earlier.push(value)
      return { title, value, similar }
    })
  })
}

/** Every cell that says `from` now says `to`. */
export function replaceName(rows: ImportRow[], title: string, from: string, to: string): ImportRow[] {
  const { list, columns, many } = FIELDS.find((f) => f.title === title)!
  const swap = (v: string) => (nameKey(tidy(list, v)) === nameKey(from) ? to : v)
  return rows.map((r) => {
    const cells = { ...r.cells }
    for (const c of columns) cells[c] = many ? [...new Set(packingLines(cells[c]).map((l) => (l.cost ? `${swap(l.name)}=${l.cost}` : swap(l.name))))].join('; ') : swap(cells[c])
    return { ...r, cells }
  })
}
