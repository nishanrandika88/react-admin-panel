import { describe, expect, it } from 'vitest'
import { isSizeOffered, nextRank, offeredColors, offeredSizes, parseMeasurement } from './sizes'
import type { Catalog, Chart, ChartSize, Style } from './types'

// All names and labels are test fixtures, not business data.
const style = (id: string, over: Partial<Style> = {}): Style => ({ id, type_id: 't', name: id, description: null, sort_order: 0, archived_at: null, ...over })
const chart = (id: string, audience: Chart['audience'], over: Partial<Chart> = {}): Chart => ({ id, type_id: 't', name: id, audience, unit: 'cm', notes: null, archived_at: null, ...over })
const size = (chart_id: string, label: string, rank: number, is_available = true): ChartSize => ({ id: `${chart_id}-${label}`, chart_id, size_label: label, size_rank: rank, is_available })

const labels = ['XS', 'S', 'M', 'L', 'XL', '2XL', '3XL']
const data = (): Catalog => ({
  types: [],
  styles: [style('raglan'), style('crop'), style('old', { archived_at: '2026-01-01' })],
  colors: [
    { id: 'c1', name: 'Zed', hex: null, archived_at: null },
    { id: 'c2', name: 'Alpha', hex: null, archived_at: null },
    { id: 'c3', name: 'Gone', hex: null, archived_at: '2026-01-01' },
  ],
  styleColors: [
    { id: 'x1', style_id: 'raglan', color_id: 'c1', is_available: true },
    { id: 'x2', style_id: 'raglan', color_id: 'c2', is_available: true },
    { id: 'x3', style_id: 'raglan', color_id: 'c3', is_available: true },
    { id: 'x4', style_id: 'crop', color_id: 'c1', is_available: false },
  ],
  charts: [chart('adult', 'adult'), chart('kids', 'kids'), chart('adult2', 'adult')],
  sizes: [...labels.map((l, i) => size('adult', l, i + 1)).reverse(), size('kids', 'K1', 1), size('kids', 'K2', 2)],
  points: [],
  measurements: [],
  links: [
    { id: 'l1', style_id: 'raglan', type_id: 't', audience: 'adult', chart_id: 'adult' },
    { id: 'l2', style_id: 'raglan', type_id: 't', audience: 'kids', chart_id: 'kids' },
    { id: 'l3', style_id: 'crop', type_id: 't', audience: 'adult', chart_id: 'adult2' },
    { id: 'l4', style_id: 'old', type_id: 't', audience: 'adult', chart_id: 'adult' },
  ],
})
const ok = (r: ReturnType<typeof offeredSizes>) => (r.status === 'ok' ? r.sizes.map((s) => s.size_label) : r.status)

describe('offeredSizes', () => {
  it('offers the linked chart’s sizes, ordered small to large regardless of input order', () => {
    expect(ok(offeredSizes('raglan', 'adult', data()))).toEqual(labels)
  })
  it('the audience selects a different chart for the same style', () => {
    expect(ok(offeredSizes('raglan', 'kids', data()))).toEqual(['K1', 'K2'])
  })
  it('never leaks another style’s or audience’s sizes', () => {
    const d = data()
    expect(ok(offeredSizes('crop', 'kids', d))).toBe('no-chart')
    expect(ok(offeredSizes('crop', 'adult', d))).toBe('no-sizes') // adult2 is linked but has no sizes
  })
  it('excludes sizes marked unavailable (e.g. drop XS and 3XL)', () => {
    const d = data()
    d.sizes = d.sizes.map((z) => (['XS', '3XL'].includes(z.size_label) ? { ...z, is_available: false } : z))
    expect(ok(offeredSizes('raglan', 'adult', d))).toEqual(['S', 'M', 'L', 'XL', '2XL'])
  })
  it('reports why nothing is offered', () => {
    const d = data()
    expect(offeredSizes('nope', 'adult', d).status).toBe('unknown-style')
    expect(offeredSizes(null, 'adult', d).status).toBe('unknown-style')
    expect(offeredSizes('old', 'adult', d).status).toBe('style-archived')
    expect(offeredSizes('raglan', null, d).status).toBe('no-chart')
    d.charts = d.charts.map((c) => (c.id === 'adult' ? { ...c, archived_at: 'x' } : c))
    expect(offeredSizes('raglan', 'adult', d).status).toBe('chart-archived')
  })
  it('a size not in the constrained list is rejected (case-insensitive match for accepted ones)', () => {
    const d = data()
    expect(isSizeOffered('raglan', 'adult', 'xl', d)).toBe(true)
    expect(isSizeOffered('raglan', 'adult', '4XL', d)).toBe(false)
    expect(isSizeOffered('raglan', 'adult', 'K1', d)).toBe(false)
    expect(isSizeOffered('raglan', 'kids', 'K1', d)).toBe(true)
  })
})

describe('offeredColors', () => {
  it('returns available, non-archived colours in the order Reference data sets (the list arrives already arranged)', () => {
    expect(offeredColors('raglan', data()).map((c) => c.name)).toEqual(['Zed', 'Alpha'])
  })
  it('respects per-style availability and archived styles', () => {
    expect(offeredColors('crop', data())).toEqual([])
    expect(offeredColors('old', data())).toEqual([])
    expect(offeredColors('missing', data())).toEqual([])
  })
})

describe('helpers', () => {
  it('nextRank appends', () => {
    expect(nextRank([])).toBe(1)
    expect(nextRank([3, 1, 7])).toBe(8)
  })
  it('parseMeasurement: blank is a placeholder; otherwise a positive 1-decimal number', () => {
    expect(parseMeasurement('  ')).toEqual({ ok: true, value: null })
    expect(parseMeasurement('52.5')).toEqual({ ok: true, value: 52.5 })
    for (const bad of ['0', '-3', '1.25', 'abc', '1e3', '123456']) expect(parseMeasurement(bad)).toEqual({ ok: false })
  })
})
