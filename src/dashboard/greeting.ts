import { useEffect, useState } from 'react'

/** Hour (0-23) right now in the shop's time zone; falls back to the device clock. */
export function hourIn(timezone: string, now: Date = new Date()): number {
  try {
    return Number(new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hour: '2-digit', hourCycle: 'h23' }).format(now)) % 24
  } catch { return now.getHours() }
}

export function greetingFor(hour: number): string {
  if (hour >= 5 && hour < 12) return 'Good morning'
  if (hour >= 12 && hour < 17) return 'Good afternoon'
  return 'Good evening'
}

/** "Ada Lovelace" -> "Ada". Empty names fall back to nothing (the greeting then has no name). */
export const firstName = (displayName: string): string => displayName.trim().split(/\s+/)[0] ?? ''

/** One line from stored counts only, e.g. "You have 3 orders to start, 1 to dispatch and 2 low-stock lines." */
export function attentionLine(c: { toStart: number; toDispatch: number; toComplete: number; lowStock: number | null }): string {
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`
  const parts: string[] = []
  if (c.toStart) parts.push(`${plural(c.toStart, 'order', 'orders')} to start`)
  if (c.toDispatch) parts.push(`${parts.length ? c.toDispatch : plural(c.toDispatch, 'order', 'orders')} to dispatch`)
  if (c.toComplete) parts.push(`${parts.length ? c.toComplete : plural(c.toComplete, 'order', 'orders')} with the courier`)
  if (c.lowStock) parts.push(plural(c.lowStock, 'low-stock line', 'low-stock lines'))
  if (parts.length === 0) return 'Nothing is waiting on you right now.'
  const list = parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)!}`
  return `You have ${list}.`
}

/** The hour in the shop's time zone, re-checked every 30 seconds and when the tab becomes visible again, so a page left open updates its greeting. */
export function useHour(timezone: string): number {
  const [hour, setHour] = useState(() => hourIn(timezone))
  useEffect(() => {
    const tick = () => setHour(hourIn(timezone))
    tick()
    const id = window.setInterval(tick, 30_000)
    document.addEventListener('visibilitychange', tick)
    return () => { window.clearInterval(id); document.removeEventListener('visibilitychange', tick) }
  }, [timezone])
  return hour
}
