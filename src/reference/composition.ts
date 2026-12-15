export interface CompositionLine { material_id: string; percent: string | number }

export type CompositionCheck = { ok: true; sum: number } | { ok: false; sum: number; error: string }

/** Percent in hundredths (so 33.33 + 66.67 is exactly 100, no float drift). null if not a number with at most 2 decimals. */
function hundredths(p: string | number): number | null {
  const s = String(p).trim()
  const m = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(s)
  if (!m) return null
  return Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'))
}

/** Mirrors save_fabric_composition(): at least one material, each used once, each >0 and <=100, total exactly 100. */
export function validateComposition(lines: CompositionLine[]): CompositionCheck {
  if (lines.length === 0) return { ok: false, sum: 0, error: 'Add at least one material.' }
  let sum = 0
  const seen = new Set<string>()
  for (const l of lines) {
    if (!l.material_id) return { ok: false, sum, error: 'Choose a material for every line.' }
    if (seen.has(l.material_id)) return { ok: false, sum, error: 'Each material can appear only once.' }
    seen.add(l.material_id)
    const h = hundredths(l.percent)
    if (h === null || h <= 0 || h > 10000) return { ok: false, sum, error: 'Each percentage must be more than 0 and at most 100 (up to 2 decimals).' }
    sum += h
  }
  const total = sum / 100
  return sum === 10000 ? { ok: true, sum: total } : { ok: false, sum: total, error: `Percentages add up to ${total}%, not 100%.` }
}
