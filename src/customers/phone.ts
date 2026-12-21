/**
 * Matching key for a phone number: the last 9 digits (all digits when shorter). Must stay identical to the
 * database function public.phone_key(), which is what actually decides who a returning customer is.
 */
export function phoneKey(phone: string): string {
  const d = phone.replace(/\D/g, '')
  return d.length >= 9 ? d.slice(-9) : d
}
/** Enough digits to look someone up without matching half-typed numbers. */
export const canLookUp = (phone: string): boolean => phone.replace(/\D/g, '').length >= 9

/**
 * What to look for when someone types a number into a search box. Numbers are stored in different shapes
 * (0771234567, +94 77 123 4567), so the typed digits are matched against the normalised key (the last 9 digits) instead of the raw text:
 * a leading 0 or the 94 country code is dropped, and a full number is cut to its last 9 digits. Returns [] when the text is not number-like
 * (letters in it, or fewer than 3 digits), so a name search never turns into a number search.
 */
export function numberSearchTerms(raw: string): string[] {
  const t = raw.trim()
  if (!/^\+?[0-9 ()-]+$/.test(t)) return []
  const digits = t.replace(/\D/g, '')
  if (digits.length < 3) return []
  const out = new Set<string>()
  const add = (d: string) => { const k = d.length > 9 ? d.slice(-9) : d; if (k.length >= 3) out.add(k) }
  add(digits)
  add(digits.replace(/^0+/, ''))
  if (digits.startsWith('94')) add(digits.slice(2).replace(/^0+/, ''))
  return [...out]
}
