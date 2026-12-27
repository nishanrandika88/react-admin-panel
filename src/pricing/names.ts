/** Name ideas for a product, built from what has been chosen. The first is used when the name is left blank. */
export interface NameParts { category: string; type: string; colour: string; size: string; gsm: string; fabric: string; places: string[]; artwork?: string }

const title = (s: string) => s.replace(/(^|[\s(])(\p{Ll})/gu, (_, a: string, b: string) => a + b.toUpperCase())
const join = (...parts: string[]) => parts.filter(Boolean).join(' - ')

export function suggestNames(p: NameParts, taken: string[] = []): string[] {
  const garment = title(`${p.colour} ${p.type} ${p.category}`.replace(/\s+/g, ' ').trim())
  const print = p.places.length === 0 ? 'Plain' : `${title(p.places.join(' & '))} Print`
  const used = new Set(taken.map((n) => n.trim().toLowerCase()))
  return [...new Set([
    ...(p.artwork ? [join(`${title(p.artwork)} ${garment}`, p.size)] : []),
    join(garment, p.size, print),
    join(garment, p.size),
    join(garment, print),
    join(garment, p.size, [p.gsm && `${p.gsm} GSM`, title(p.fabric)].filter(Boolean).join(' ')),
  ])].filter((n) => !used.has(n.toLowerCase()))
}
