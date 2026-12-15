/** Money is always an integer count of minor units (e.g. cents). No floats are stored. */

export function assertMinor(value: number): number {
  if (!Number.isSafeInteger(value)) throw new RangeError(`Not an integer minor-unit amount: ${value}`)
  return value
}

export function formatMinor(
  minor: number,
  currencyCode: string,
  minorDigits: number,
  locale?: string,
): string {
  assertMinor(minor)
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: currencyCode,
    minimumFractionDigits: minorDigits,
    maximumFractionDigits: minorDigits,
  }).format(minor / 10 ** minorDigits)
}

/** Parses user input like "1,234.5" into minor units using string math (no float rounding). Returns null if invalid. */
export function parseToMinor(input: string, minorDigits: number): number | null {
  const cleaned = input.trim().replace(/,/g, '')
  const match = /^(\d+)(?:\.(\d*))?$/.exec(cleaned)
  if (!match) return null
  const whole = match[1] ?? ''
  const frac = match[2] ?? ''
  if (frac.length > minorDigits) return null
  const minor = Number(whole + frac.padEnd(minorDigits, '0'))
  return Number.isSafeInteger(minor) ? minor : null
}
