export interface PrintLine { key: string; label: string; onHand: number; reserved: number; alertAt: number | null }
export interface LowPrint extends PrintLine { available: number; level: 'low' | 'short' }

/**
 * Print transfers that need ordering: short when orders hold more than you have, low when what is left (on hand minus held)
 * is at or below the alert, or zero when no alert is set. A line that never had any stock and is not held is not a warning.
 */
export function lowPrints(lines: PrintLine[]): LowPrint[] {
  const out: LowPrint[] = []
  for (const l of lines) {
    const available = l.onHand - l.reserved
    if (available < 0) out.push({ ...l, available, level: 'short' })
    else if (l.alertAt !== null && l.alertAt > 0 ? available <= l.alertAt : available === 0 && (l.onHand > 0 || l.reserved > 0)) out.push({ ...l, available, level: 'low' })
  }
  return out.sort((a, b) => a.available - b.available || a.label.localeCompare(b.label))
}
