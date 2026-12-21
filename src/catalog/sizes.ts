import type { Audience, Catalog, Chart, ChartSize, Color } from './types'

/**
 * The size constraint. Mirrors the SQL function public.offered_sizes(style, audience):
 * a style + adult/kids choice offers exactly the available sizes of the chart the admin linked to that
 * pair, ordered small to large. Nothing is inferred from names or hard-coded categories.
 */
export type OfferedSizes =
  | { status: 'ok'; chart: Chart; sizes: ChartSize[] }
  | { status: 'unknown-style' | 'style-archived' | 'no-chart' | 'chart-archived' | 'no-sizes' }

type SizeData = Pick<Catalog, 'styles' | 'charts' | 'links' | 'sizes'>

export function offeredSizes(styleId: string | null | undefined, audience: Audience | null | undefined, data: SizeData): OfferedSizes {
  const style = data.styles.find((s) => s.id === styleId)
  if (!style) return { status: 'unknown-style' }
  if (style.archived_at) return { status: 'style-archived' }
  const link = data.links.find((l) => l.style_id === style.id && l.audience === audience)
  const chart = link && data.charts.find((c) => c.id === link.chart_id)
  if (!chart) return { status: 'no-chart' }
  if (chart.archived_at) return { status: 'chart-archived' }
  const sizes = data.sizes
    .filter((z) => z.chart_id === chart.id && z.is_available)
    .sort((a, b) => a.size_rank - b.size_rank || a.size_label.localeCompare(b.size_label))
  return sizes.length ? { status: 'ok', chart, sizes } : { status: 'no-sizes' }
}

export function isSizeOffered(styleId: string, audience: Audience, sizeLabel: string, data: SizeData): boolean {
  const r = offeredSizes(styleId, audience, data)
  return r.status === 'ok' && r.sizes.some((z) => z.size_label.toLowerCase() === sizeLabel.toLowerCase())
}

/** Colours an order may use for a style: marked available for it and not archived. Empty for an archived style. */
export function offeredColors(styleId: string, data: Pick<Catalog, 'styles' | 'colors' | 'styleColors'>): Color[] {
  const style = data.styles.find((s) => s.id === styleId)
  if (!style || style.archived_at) return []
  const ok = new Set(data.styleColors.filter((x) => x.style_id === styleId && x.is_available).map((x) => x.color_id))
  return data.colors.filter((c) => ok.has(c.id) && !c.archived_at)   // already in the order set in Reference data
}

export const NO_SIZES_MESSAGE: Record<Exclude<OfferedSizes['status'], 'ok'>, string> = {
  'unknown-style': 'Choose a style.',
  'style-archived': 'This style is archived, so no sizes are offered.',
  'no-chart': 'No size chart is linked to this style for this group. An admin can link one on the Catalog page.',
  'chart-archived': 'The linked size chart is archived, so no sizes are offered.',
  'no-sizes': 'The linked size chart has no available sizes.',
}

/** Next display rank for a new size/point (appends at the end). */
export const nextRank = (ranks: number[]): number => (ranks.length ? Math.max(...ranks) + 1 : 1)

/** Parses a measurement input: '' → null (placeholder); otherwise a positive number with at most 1 decimal. */
export function parseMeasurement(raw: string): { ok: true; value: number | null } | { ok: false } {
  const t = raw.trim()
  if (t === '') return { ok: true, value: null }
  if (!/^\d{1,5}(\.\d)?$/.test(t)) return { ok: false }
  const n = Number(t)
  return n > 0 ? { ok: true, value: n } : { ok: false }
}
