/** Inches are stored as exact decimals (numeric(7,4)) and shown as mixed fractions, e.g. 19.75 -> "19 3/4", 9.375 -> "9 3/8". */

const MAX_DENOM = 16

/**
 * Accepts "19 3/4", "19-3/4", "3/4", "19.75", "20". Fractions must have a denominator of 2, 4, 8 or 16 and be a proper
 * fraction after a whole number. Returns null for anything else (negative, zero, text, over 999, more than 4 decimals).
 */
export function parseInches(raw: string): number | null {
  const t = raw.trim().replace(/\s+/g, ' ')
  if (!t) return null
  let value: number
  const dec = /^(\d{1,3})(?:\.(\d{1,4}))?$/.exec(t)
  if (dec) {
    value = Number(`${dec[1]}${dec[2] ? '.' + dec[2] : ''}`)
  } else {
    const m = /^(?:(\d{1,3})[ -])?(\d{1,2})\/(\d{1,2})$/.exec(t)
    if (!m) return null
    const whole = m[1] === undefined ? 0 : Number(m[1])
    const num = Number(m[2])
    const den = Number(m[3])
    if (![2, 4, 8, 16].includes(den)) return null
    if (m[1] !== undefined && num >= den) return null    // "19 7/4" is ambiguous
    value = whole + num / den
  }
  return value > 0 && value < 1000 ? value : null
}

const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b))

/** Mixed fraction to the nearest 1/16 when the value is exactly that; otherwise a plain decimal (up to 4 places). */
export function formatInches(value: number): string {
  const sixteenths = Math.round(value * MAX_DENOM)
  if (Math.abs(value * MAX_DENOM - sixteenths) > 1e-9) return String(Number(value.toFixed(4)))
  const whole = Math.floor(sixteenths / MAX_DENOM)
  const rem = sixteenths % MAX_DENOM
  if (rem === 0) return String(whole)
  const g = gcd(rem, MAX_DENOM)
  const frac = `${rem / g}/${MAX_DENOM / g}`
  return whole === 0 ? frac : `${whole} ${frac}`
}
