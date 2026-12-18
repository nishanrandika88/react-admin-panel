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
