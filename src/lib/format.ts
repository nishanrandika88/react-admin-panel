export type DateFormat = 'dmy' | 'mdy' | 'ymd'
export const DATE_FORMAT_LABEL: Record<DateFormat, string> = { dmy: '31/12/2026 (day first)', mdy: '12/31/2026 (month first)', ymd: '2026-12-31 (year first)' }
export const isDateFormat = (v: unknown): v is DateFormat => v === 'dmy' || v === 'mdy' || v === 'ymd'

const pad = (n: string) => n.padStart(2, '0')

/** A plain yyyy-mm-dd date (like orders.ordered_date) in the chosen display style. Anything else is returned unchanged. */
export function formatDateOnly(iso: string, fmt: DateFormat): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso)
  if (!m) return iso
  const [, y, mo, d] = m as unknown as [string, string, string, string]
  return fmt === 'ymd' ? `${y}-${mo}-${d}` : fmt === 'mdy' ? `${mo}/${d}/${y}` : `${d}/${mo}/${y}`
}

/** A timestamp in the shop's time zone, date in the chosen style plus 24h time. */
export function formatDateTime(ts: string, timezone: string, fmt: DateFormat): string {
  const d = new Date(ts)
  if (Number.isNaN(d.getTime())) return ts
  try {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(d).map((p) => [p.type, p.value]))
    return `${formatDateOnly(`${parts.year}-${pad(parts.month!)}-${pad(parts.day!)}`, fmt)} ${pad(parts.hour!)}:${pad(parts.minute!)}`
  } catch { return d.toLocaleString() }
}
