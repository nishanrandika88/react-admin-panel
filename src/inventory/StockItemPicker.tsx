import { useId } from 'react'
import type { Row } from '../reference/api'
import { variantLabel } from '../reference/config'
import { categoryOf, showSpec, sizeFits, specFor } from '../reference/specs'
import { blankKey, KIND_LABEL, type Kind, type StockKey } from './stock'

type Tables = Record<string, Row[]>
const sorted = (rows: Row[] | undefined, keep = '') =>
  [...(rows ?? [])].filter((r) => !r.archived_at || r.id === keep).sort((a, b) => Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0) || String(a.name ?? a.label).localeCompare(String(b.name ?? b.label)))

function Sel({ label, value, onChange, children, disabled }: { label: string; value: string; onChange: (v: string) => void; children: React.ReactNode; disabled?: boolean }) {
  const id = useId()
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <select id={id} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>{children}</select>
    </div>
  )
}

/** Picks what stock line a receipt or adjustment is for. Dependent choices reset when their parent changes. */
export function StockItemPicker({ value, onChange, tables, hideKind }: { value: StockKey; onChange: (k: StockKey) => void; tables: Tables; hideKind?: boolean }) {
  const set = (patch: Partial<StockKey>) => onChange({ ...value, ...patch })
  const opt = (r: Row, f = 'name') => <option key={r.id} value={r.id}>{String(r[f])}</option>
  const category = categoryOf(tables, value.variant_id)
  const real = (table: 'gsm_options' | 'fabrics', keep: string) => sorted(tables[table], keep).filter((r) => r.is_none !== true)
  const chooseType = (v: string) => {
    const next = categoryOf(tables, v)
    set({ variant_id: v, gsm_id: specFor(tables, 'gsm_options', next, value.gsm_id), fabric_id: specFor(tables, 'fabrics', next, value.fabric_id), size_id: sizeFits(tables, next, value.size_id) ? value.size_id : '' })
  }
  return (
    <div className="form-grid form-grid--3">
      {!hideKind && (
        <Sel label="Stock type" value={value.kind} onChange={(k) => onChange(blankKey(k as Kind))}>
          {(Object.keys(KIND_LABEL) as Kind[]).map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
        </Sel>
      )}
      {value.kind === 'packing' && (
        <Sel label="Packing item" value={value.packing_item_id} onChange={(v) => set({ packing_item_id: v })}>
          <option value="">Choose…</option>{sorted(tables.packing_items, value.packing_item_id).map((r) => opt(r))}
        </Sel>
      )}
      {value.kind === 'blank' && <>
        <Sel label="Type" value={value.variant_id} onChange={chooseType}>
          <option value="">Choose…</option>{sorted(tables.product_variants, value.variant_id).map((r) => <option key={r.id} value={r.id}>{variantLabel(r, tables)}</option>)}
        </Sel>
        <Sel label="Colour" value={value.color_id} onChange={(v) => set({ color_id: v })}><option value="">Choose…</option>{sorted(tables.colors, value.color_id).map((r) => opt(r))}</Sel>
        {showSpec(tables, 'gsm_options', category, value.gsm_id) && <Sel label="GSM" value={value.gsm_id} onChange={(v) => set({ gsm_id: v })}><option value="">Choose…</option>{real('gsm_options', value.gsm_id).map((r) => opt(r, 'label'))}</Sel>}
        {showSpec(tables, 'fabrics', category, value.fabric_id) && <Sel label="Fabric" value={value.fabric_id} onChange={(v) => set({ fabric_id: v })}><option value="">Choose…</option>{real('fabrics', value.fabric_id).map((r) => opt(r))}</Sel>}
        <Sel label="Size" value={value.size_id} onChange={(v) => set({ size_id: v })}>
          <option value="">Choose…</option>
          {sorted(tables.sizes, value.size_id).filter((r) => r.id === value.size_id || sizeFits(tables, category, r.id)).map((r) => opt(r, 'label'))}
        </Sel>
      </>}
    </div>
  )
}
