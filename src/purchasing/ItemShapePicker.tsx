import { StockItemPicker } from '../inventory/StockItemPicker'
import { blankKey, type StockKey } from '../inventory/stock'
import type { Design } from '../products/api'
import type { Row } from '../reference/api'
import { emptyShape, type ItemShape, type PurchaseKind, PURCHASE_KIND_LABEL } from './items'

/** Picks one purchasable item: blank garment, print transfer (design + size) or packing. Blank/packing reuse the stock picker. */
export function ItemShapePicker({ value, onChange, tables, designs }: { value: ItemShape; onChange: (s: ItemShape) => void; tables: Record<string, Row[]>; designs: Design[] }) {
  const asKey = (): StockKey => ({ ...blankKey(value.kind === 'blank' ? 'blank' : 'packing'), variant_id: value.variant_id, color_id: value.color_id, gsm_id: value.gsm_id, fabric_id: value.fabric_id, size_id: value.size_id, packing_item_id: value.packing_item_id })
  const kinds = Object.keys(PURCHASE_KIND_LABEL) as PurchaseKind[]
  return (
    <div className="stack">
      <div className="form-grid form-grid--3">
        <div className="field">
          <label htmlFor="pk-kind">Item type</label>
          <select id="pk-kind" value={value.kind} onChange={(e) => onChange(emptyShape(e.target.value as PurchaseKind))}>
            {kinds.map((k) => <option key={k} value={k}>{PURCHASE_KIND_LABEL[k]}</option>)}
          </select>
        </div>
        {value.kind === 'transfer' && <>
          <div className="field">
            <label htmlFor="pk-design">Design</label>
            <select id="pk-design" value={value.design_id} onChange={(e) => onChange({ ...value, design_id: e.target.value })}>
              <option value="">Choose…</option>
              {designs.filter((d) => !d.archived_at || d.id === value.design_id).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor="pk-psize">Print size</label>
            <select id="pk-psize" value={value.print_size_id} onChange={(e) => onChange({ ...value, print_size_id: e.target.value })}>
              <option value="">Choose…</option>
              {(tables.print_sizes ?? []).filter((r) => !r.archived_at || r.id === value.print_size_id).map((r) => <option key={String(r.id)} value={String(r.id)}>{String(r.name)}</option>)}
            </select>
          </div>
        </>}
      </div>
      {value.kind !== 'transfer' && (
        <StockItemPicker tables={tables} value={asKey()} hideKind
          onChange={(k) => onChange({ ...value, variant_id: k.variant_id, color_id: k.color_id, gsm_id: k.gsm_id, fabric_id: k.fabric_id, size_id: k.size_id, packing_item_id: k.packing_item_id })} />
      )}
    </div>
  )
}
