import { useId, useState } from 'react'
import type { Row } from '../reference/api'
import type { PackingLine } from './validation'

const nm = (r: Row) => String(r.name ?? '')
const order = (a: Row, b: Row) => Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0) || nm(a).localeCompare(nm(b))

/** Packing items grouped by item: a group with several sizes is a choice (one size or none); a single item is a tick box. */
export function packingGroups(rows: Row[], perOrder: boolean, selected: Set<string>): { key: string; title: string; items: Row[] }[] {
  const groups = new Map<string, Row[]>()
  for (const r of [...rows].sort(order)) {
    if ((r.per_order === true) !== perOrder) continue
    if (r.archived_at && !selected.has(r.id)) continue
    const key = String(r.group_name ?? r.name ?? r.id)
    groups.set(key, [...(groups.get(key) ?? []), r])
  }
  return [...groups].map(([key, items]) => ({ key, title: key, items }))
}

/**
 * Ticking an item puts one on the order. Sizes of the same item are radio buttons (with "None").
 * A saved line with a quantity other than 1 keeps a small quantity box so nothing changes silently.
 */
export function PackingPicker({ rows, perOrder, lines, onChange, label, errorAt }: {
  rows: Row[]; perOrder: boolean; lines: PackingLine[]; onChange: (next: PackingLine[]) => void; label: string; errorAt?: (index: number) => string | undefined
}) {
  const uid = useId()
  const selected = new Set(lines.map((l) => l.packing_item_id))
  const groups = packingGroups(rows, perOrder, selected)
  const has = (id: string) => selected.has(id)
  const add = (id: string, without: string[] = []) => [...lines.filter((l) => l.packing_item_id && !without.includes(l.packing_item_id)), { packing_item_id: id, quantity: '1' }]
  const drop = (ids: string[]) => lines.filter((l) => l.packing_item_id && !ids.includes(l.packing_item_id))

  const qty = (id: string) => {
    const i = lines.findIndex((l) => l.packing_item_id === id)
    const l = lines[i]
    if (!l || l.quantity === '1') return null
    const row = rows.find((r) => r.id === id)
    return (
      <span className="pack-qty">× <input inputMode="numeric" autoComplete="off" aria-label={`Quantity of ${row ? nm(row) : 'packing'}`} aria-invalid={errorAt?.(i) ? true : undefined} value={l.quantity}
        onChange={(e) => onChange(lines.map((x, j) => (j === i ? { ...x, quantity: e.target.value } : x)))} />
        {errorAt?.(i) && <span className="field__error">{errorAt(i)}</span>}</span>
    )
  }

  return (
    <div className="pack-pick" role="group" aria-label={label}>
      {groups.map((g, gi) => {
        if (g.items.length === 1) {
          const r = g.items[0]!
          return (
            <div key={g.key} className={`pack-card${has(r.id) ? ' pack-card--on' : ''}`}>
              <label className="check"><input type="checkbox" checked={has(r.id)} onChange={(e) => onChange(e.target.checked ? add(r.id) : drop([r.id]))} /> <span className="pack-card__name">{nm(r)}</span></label>
              {qty(r.id)}
            </div>
          )
        }
        return <SizedGroup key={g.key} title={g.title} items={g.items} name={`${uid}-${gi}`} chosen={g.items.find((r) => has(r.id))}
          onTick={(id) => onChange(add(id, g.items.map((r) => r.id)))} onUntick={() => onChange(drop(g.items.map((r) => r.id)))} qty={qty} />
      })}
    </div>
  )
}

/** An item that comes in sizes: tick it to include one, then choose the size. The first size is offered until another is picked. */
function SizedGroup({ title, items, name, chosen, onTick, onUntick, qty }: {
  title: string; items: Row[]; name: string; chosen: Row | undefined; onTick: (id: string) => void; onUntick: () => void; qty: (id: string) => React.ReactNode
}) {
  const [last, setLast] = useState(items[0]!.id)
  const size = chosen?.id ?? last
  const on = !!chosen
  return (
    <div className={`pack-card pack-card--sized${on ? ' pack-card--on' : ''}`} role="group" aria-label={title}>
      <label className="check"><input type="checkbox" checked={on} onChange={(e) => (e.target.checked ? onTick(size) : onUntick())} /> <span className="pack-card__name">{title}</span></label>
      <span className="pack-card__sizes" role="radiogroup" aria-label={`${title} size`}>
        {items.map((r) => (
          <label key={r.id} className="check"><input type="radio" name={name} disabled={!on} checked={size === r.id} onChange={() => { setLast(r.id); onTick(r.id) }} /> {String(r.variant ?? nm(r))}</label>
        ))}
      </span>
      {chosen && qty(chosen.id)}
    </div>
  )
}
