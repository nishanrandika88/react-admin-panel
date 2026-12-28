export type Preset = 'this_month' | 'last_month' | 'last_30' | 'this_year' | 'last_12'
export const PRESETS: { id: Preset; label: string }[] = [
  { id: 'this_month', label: 'This month' },
  { id: 'last_month', label: 'Last month' },
  { id: 'last_30', label: 'Last 30 days' },
  { id: 'this_year', label: 'This year' },
  { id: 'last_12', label: 'Last 12 months' },
]

const iso = (d: Date) => d.toISOString().slice(0, 10)
const utc = (s: string) => new Date(`${s}T00:00:00Z`)

/** The first and last day (YYYY-MM-DD, inclusive) of a preset, counted from today's date in the shop's time zone. */
export function rangeFor(preset: Preset, today: string): { from: string; to: string } {
  const t = utc(today)
  const y = t.getUTCFullYear(), m = t.getUTCMonth()
  switch (preset) {
    case 'this_month': return { from: iso(new Date(Date.UTC(y, m, 1))), to: today }
    case 'last_month': return { from: iso(new Date(Date.UTC(y, m - 1, 1))), to: iso(new Date(Date.UTC(y, m, 0))) }
    case 'last_30': return { from: iso(new Date(t.getTime() - 29 * 86_400_000)), to: today }
    case 'this_year': return { from: iso(new Date(Date.UTC(y, 0, 1))), to: today }
    case 'last_12': return { from: iso(new Date(Date.UTC(y, m - 11, 1))), to: today }
  }
}

/** Percent change from `prev` to `cur`, rounded; null when there is nothing to compare with. */
export function pctChange(cur: number, prev: number): number | null {
  if (!Number.isFinite(cur) || !Number.isFinite(prev) || prev <= 0) return null
  return Math.round(((cur - prev) / prev) * 100)
}

/** Whole days from an order date to today (never negative). */
export function daysBetween(from: string, today: string): number {
  return Math.max(0, Math.round((utc(today).getTime() - utc(from).getTime()) / 86_400_000))
}

/** "Dec 26" for a month's first day. */
export function monthLabel(firstDay: string): string {
  return new Intl.DateTimeFormat('en-GB', { month: 'short', year: '2-digit', timeZone: 'UTC' }).format(utc(firstDay))
}
