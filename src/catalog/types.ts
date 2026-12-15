export type Audience = 'adult' | 'kids'
export const AUDIENCES: Audience[] = ['adult', 'kids']
export const AUDIENCE_LABEL: Record<Audience, string> = { adult: 'Adult', kids: 'Kids' }

export interface ProductType { id: string; name: string; archived_at: string | null }
export interface Style { id: string; type_id: string; name: string; description: string | null; sort_order: number; archived_at: string | null }
export interface Color { id: string; name: string; hex: string | null; archived_at: string | null }
export interface StyleColor { id: string; style_id: string; color_id: string; is_available: boolean }
export interface Chart { id: string; type_id: string; name: string; audience: Audience; unit: 'cm' | 'in'; notes: string | null; archived_at: string | null }
export interface ChartSize { id: string; chart_id: string; size_label: string; size_rank: number; is_available: boolean }
export interface ChartPoint { id: string; chart_id: string; name: string; point_rank: number; archived_at: string | null }
export interface Measurement { id: string; chart_id: string; size_id: string; point_id: string; value: number | null; is_placeholder: boolean }
export interface StyleChartLink { id: string; style_id: string; type_id: string; audience: Audience; chart_id: string }

export interface Catalog {
  types: ProductType[]
  styles: Style[]
  colors: Color[]
  styleColors: StyleColor[]
  charts: Chart[]
  sizes: ChartSize[]
  points: ChartPoint[]
  measurements: Measurement[]
  links: StyleChartLink[]
}
