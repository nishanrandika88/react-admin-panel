import { useId, useMemo, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react'
import { formatMinor } from '../lib/money'
import { minorToInput, parseMoney } from '../orders/totals'
import { useRefMutation, type RefData, type RefOp, type Row } from './api'
import type { Col, TableConfig, Tables } from './config'
import { formatInches, parseInches } from './fractions'
import { InfoTip } from '../components/InfoTip'
import { closestCenter, DndContext, KeyboardSensor, PointerSensor, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core'
import { restrictToVerticalAxis } from '@dnd-kit/modifiers'
import { arrayMove, SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { Ban, GripVertical, Pencil, RotateCcw } from 'lucide-react'
import { Pager, SearchBox, TableCard } from '../components/TableCard'

type Values = Record<string, string | boolean | string[]>

function initial(cols: Col[], row: Row | null, settings: RefData['settings']): Values {
  const v: Values = {}
  for (const c of cols) {
    const raw = row?.[c.key]
    if (c.kind === 'bool') v[c.key] = row ? raw === true : c.checked === true
    else if (c.kind === 'many') v[c.key] = Array.isArray(raw) ? raw.map(String) : []
    else if (raw === null || raw === undefined) v[c.key] = ''
    else if (c.kind === 'money') v[c.key] = minorToInput(Number(raw), settings.currency_minor_digits)
    else if (c.kind === 'inches') v[c.key] = formatInches(Number(raw))
    else v[c.key] = String(raw)
  }
  return v
}

/** Form values -> database values, or per-field error text. Nothing is changed on screen either way. */
function convert(cols: Col[], v: Values, settings: RefData['settings']): { ok: true; values: Record<string, unknown> } | { ok: false; errors: Record<string, string> } {
  const errors: Record<string, string> = {}
  const values: Record<string, unknown> = {}
  for (const c of cols) {
    const raw = v[c.key]
    if (c.kind === 'bool') { values[c.key] = raw === true; continue }
    if (c.kind === 'many') { values[c.key] = Array.isArray(raw) ? raw : []; continue }
    const s = String(raw ?? '').trim()
    if (s === '') {
      if (c.kind === 'int' && c.key === 'sort_order') { values[c.key] = 0; continue }
      if (c.optional) { values[c.key] = null; continue }
      errors[c.key] = c.kind === 'ref' ? `Choose a ${c.label.toLowerCase()}.` : `Enter ${c.label.toLowerCase()}.`
      continue
    }
    if (c.kind === 'text') { if (s.length > 200) errors[c.key] = 'Use 200 characters or fewer.'; else values[c.key] = s }
    else if (c.kind === 'ref') values[c.key] = s
    else if (c.kind === 'int') { if (/^\d{1,9}$/.test(s)) values[c.key] = Number(s); else errors[c.key] = 'Enter a whole number, 0 or more.' }
    else if (c.kind === 'money') { const m = parseMoney(s, settings.currency_minor_digits); if (m === null) errors[c.key] = 'Enter an amount of 0 or more, e.g. 400.00.'; else values[c.key] = m }
    else if (c.kind === 'inches') { const n = parseInches(s); if (n === null) errors[c.key] = 'Enter inches like 19 3/4, 9 3/8 or 20.5.'; else values[c.key] = n }
  }
  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, values }
}

export function display(c: Col, row: Row, t: Tables, settings: RefData['settings']): ReactNode {
  const raw = row[c.key]
  if (c.kind === 'bool') return raw === true ? 'Yes' : 'No'
  if (c.kind === 'many') {
    const ids = Array.isArray(raw) ? raw : []
    const names = [...(t[c.ref!.table] ?? [])].sort((a, b) => Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0)).filter((r) => ids.includes(r.id)).map((r) => c.ref!.label(r, t))
    return names.join(', ') || <span className="muted">{c.none ?? '—'}</span>
  }
  if (raw === null || raw === undefined || raw === '') return <span className="muted">{c.kind === 'money' ? 'Not set' : '—'}</span>
  if (c.kind === 'money') return formatMinor(Number(raw), settings.currency_code, settings.currency_minor_digits)
  if (c.kind === 'inches') return formatInches(Number(raw))
  if (c.kind === 'ref') { const r = t[c.ref!.table]?.find((x) => x.id === raw); return r ? c.ref!.label(r, t) : '—' }
  return String(raw)
}

function Input({ col, value, error, onChange, data, options }: {
  col: Col; value: string | boolean | string[]; error?: string; onChange: (v: string | boolean | string[]) => void; data: RefData; options: Row[]
}) {
  const id = useId()
  const desc = [col.hint ? `${id}-h` : '', error ? `${id}-e` : ''].filter(Boolean).join(' ') || undefined
  if (col.kind === 'bool') {
    return <label className="check"><input type="checkbox" checked={value === true} onChange={(e) => onChange(e.target.checked)} />{col.label}</label>
  }
  if (col.kind === 'many') {
    const ticked = Array.isArray(value) ? value : []
    return (
      <fieldset className="ticks span-all">
        <legend>{col.label}{col.hint && <InfoTip label={`About ${col.label}`}>{col.hint}</InfoTip>}</legend>
        {options.map((o) => (
          <label key={o.id} className="ticks__item">
            <input type="checkbox" checked={ticked.includes(o.id)} onChange={(e) => onChange(e.target.checked ? [...ticked, o.id] : ticked.filter((x) => x !== o.id))} />
            <span>{col.ref!.label(o, data.tables)}</span>
          </label>
        ))}
      </fieldset>
    )
  }
  return (
    <div className="field">
      <div className="field__label">
        <label htmlFor={id}>{col.label}{col.kind === 'money' ? ` (${data.settings.currency_code})` : col.kind === 'inches' ? ' (inches)' : ''}</label>
        {col.hint && <InfoTip id={`${id}-h`} label="More information">{col.hint}</InfoTip>}
      </div>
      {col.kind === 'ref' ? (
        <select id={id} value={String(value)} aria-invalid={error ? true : undefined} aria-describedby={desc} onChange={(e) => onChange(e.target.value)}>
          <option value="">{options.length ? 'Choose…' : 'Nothing to choose yet'}</option>
          {options.map((o) => <option key={o.id} value={o.id}>{col.ref!.label(o, data.tables)}{o.archived_at ? ' (deactivated)' : ''}</option>)}
        </select>
      ) : (
        <input id={id} value={String(value)} inputMode={col.kind === 'int' ? 'numeric' : col.kind === 'money' ? 'decimal' : undefined} autoComplete="off"
          aria-invalid={error ? true : undefined} aria-describedby={desc} onChange={(e) => onChange(e.target.value)} />
      )}
      {error && <div id={`${id}-e`} className="field__error">{error}</div>}
    </div>
  )
}

function SortableRow({ id, className, draggable, label, children }: { id: string; className?: string; draggable: boolean; label: string; children: ReactNode }) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id, disabled: !draggable })
  const style: CSSProperties = { transform: CSS.Translate.toString(transform), transition, position: isDragging ? 'relative' : undefined, zIndex: isDragging ? 5 : undefined }
  return (
    <tr ref={setNodeRef} style={style} className={`${className ?? ''}${isDragging ? ' row--dragging' : ''}`.trim() || undefined}>
      {draggable && (
        <td className="col-handle">
          <button type="button" ref={setActivatorNodeRef} className="drag-handle" aria-label={`Reorder ${label}`} {...attributes} {...listeners}><GripVertical size={16} aria-hidden="true" /></button>
        </td>
      )}
      {children}
    </tr>
  )
}

/** Generic list + add/edit/deactivate for one admin-managed table. Staff see the list only. */
export function ResourceEditor({ cfg, data, isAdmin, extra }: { cfg: TableConfig; data: RefData; isAdmin: boolean; extra?: (row: Row) => ReactNode }) {
  const m = useRefMutation()
  const nameCol = cfg.columns.find((c) => c.key === 'name' || c.key === 'label') ?? cfg.columns[0]!
  const [editing, setEditing] = useState<Row | null>(null)
  const [values, setValues] = useState<Values>(() => initial(cfg.columns, null, data.settings))
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [serverError, setServerError] = useState<string | null>(null)
  const [showOff, setShowOff] = useState(false)
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(1)
  const [pendingOrder, setPendingOrder] = useState<string[] | null>(null)
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }))
  const rows = useMemo(() => {
    const all = (data.tables[cfg.table] ?? []).filter((r) => !((cfg.table === 'gsm_options' || cfg.table === 'fabrics') && r.is_none))      // the built-in "N/A" entry
    const key = nameCol.key
    const sorted = [...all].filter((r) => showOff || !r.archived_at).sort((a, b) =>
      Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0) || (cfg.rowLabel ? cfg.rowLabel(a) : String(a[key])).localeCompare(cfg.rowLabel ? cfg.rowLabel(b) : String(b[key])))
    if (!pendingOrder) return sorted
    const pos = new Map(pendingOrder.map((id, i) => [id, i]))
    return sorted.sort((a, b) => (pos.get(a.id) ?? 1e9) - (pos.get(b.id) ?? 1e9))
  }, [data, cfg, showOff, nameCol, pendingOrder])
  const rowName = (r: Row): string => {
    if (cfg.rowLabel) return cfg.rowLabel(r)
    if (nameCol.kind !== 'ref') return String(r[nameCol.key] ?? '')
    return cfg.columns.filter((c) => c.kind === 'ref' && !c.optional).map((c) => String(display(c, r, data.tables, data.settings))).join(' ')
  }
  const deactivated = (data.tables[cfg.table] ?? []).filter((r) => r.archived_at).length
  const needle = query.trim().toLowerCase()
  const matches = needle ? rows.filter((r) => `${rowName(r)} ${cfg.columns.map((c) => String(display(c, r, data.tables, data.settings) ?? '')).join(' ')}`.toLowerCase().includes(needle)) : rows
  const PAGE = 50
  const pages = Math.max(1, Math.ceil(matches.length / PAGE))
  const safePage = Math.min(page, pages)
  const pageRows = matches.slice((safePage - 1) * PAGE, safePage * PAGE)
  const canDrag = !!cfg.sortable && isAdmin && !needle
  const onDragEnd = async (e: DragEndEvent) => {
    const { active, over } = e
    if (!over || active.id === over.id) return
    const from = pageRows.findIndex((r) => r.id === active.id), to = pageRows.findIndex((r) => r.id === over.id)
    if (from < 0 || to < 0) return
    const moved = arrayMove(pageRows, from, to)
    const full = [...rows.slice(0, (safePage - 1) * PAGE), ...moved, ...rows.slice(safePage * PAGE)]
    const ops: RefOp[] = full.flatMap((r, i) => (Number(r.sort_order) === i + 1 ? [] : [{ op: 'update', table: cfg.table, id: r.id, values: { sort_order: i + 1 } } as RefOp]))
    setPendingOrder(full.map((r) => r.id))
    setServerError(null)
    try { if (ops.length) await m.mutateAsync({ op: 'batch', ops }) } catch (err) { setServerError((err as Error).message) } finally { setPendingOrder(null) }
  }

  const reset = () => { setEditing(null); setValues(initial(cfg.columns, null, data.settings)); setErrors({}); setServerError(null) }
  const startEdit = (r: Row) => { setEditing(r); setValues(initial(cfg.columns, r, data.settings)); setErrors({}); setServerError(null) }
  const optionsFor = (c: Col) => (data.tables[c.ref!.table] ?? []).filter((o) =>
    (!o.archived_at || [values[c.key]].flat().includes(o.id)) && (c.ref!.filter ? c.ref!.filter(o, Object.fromEntries(Object.entries(values).map(([k, v]) => [k, String(v)])), data.tables) : true))
    .sort((a, b) => Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0))
  const editable = (c: Col) => !(editing && c.createOnly)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setServerError(null)
    const cols = cfg.columns.filter(editable)
    const r = convert(cols, values, data.settings)
    if (!r.ok) return setErrors(r.errors)
    setErrors({})
    let out = r.values
    if (!editing && cfg.derive) out = cfg.derive(out, data.tables)
    if (!editing && cfg.sortable) out = { ...out, sort_order: Math.max(0, ...(data.tables[cfg.table] ?? []).map((x) => Number(x.sort_order ?? 0))) + 1 }
    try {
      await m.mutateAsync(editing ? { op: 'update', table: cfg.table, id: editing.id, values: out } : { op: 'insert', table: cfg.table, values: out })
      reset()                                       // only after the save succeeded: a failed save keeps everything typed
    } catch (err) { setServerError((err as Error).message) }
  }
  const toggle = async (r: Row) => {
    setServerError(null)
    try { await m.mutateAsync({ op: 'update', table: cfg.table, id: r.id, values: { archived_at: r.archived_at ? null : new Date().toISOString() } }) }
    catch (err) { setServerError((err as Error).message) }
  }

  const renderCol = (c: Col) => (
    <Input key={c.key} col={c} data={data} value={values[c.key] ?? ''} error={errors[c.key]} options={c.kind === 'ref' || c.kind === 'many' ? optionsFor(c) : []}
                onChange={(v) => setValues((s) => {
                  const next = { ...s, [c.key]: v }
                  // a changed parent choice clears dependent choices that no longer fit
                  for (const d of cfg.columns) if (d.kind === 'ref' && d.ref?.filter && d.key !== c.key && next[d.key]) {
                    const o = (data.tables[d.ref.table] ?? []).find((x) => x.id === next[d.key])
                    if (!o || !d.ref.filter(o, Object.fromEntries(Object.entries(next).map(([k, x]) => [k, String(x)])), data.tables)) next[d.key] = ''
                  }
                  return next
                })} />
  )

  return (
    <section aria-labelledby={`t-${cfg.id}`} className="stack">
      <h2 id={`t-${cfg.id}`}>{cfg.title}{cfg.help && <InfoTip label={`About ${cfg.title}`}>{cfg.help}</InfoTip>}</h2>
      {serverError && <p role="alert" className="form-error">{serverError}</p>}

      {isAdmin && (
        <form className="card" noValidate onSubmit={(e) => void submit(e)} aria-label={editing ? `Edit ${cfg.addLabel}` : `Add ${cfg.addLabel}`}>
          <h3>{editing ? `Edit ${cfg.addLabel}` : `Add ${cfg.addLabel}`}</h3>
          <div className="form-grid form-grid--3">
            {cfg.columns.filter((c) => c.kind !== 'bool' && c.kind !== 'many').map(renderCol)}
            {cfg.columns.filter((c) => c.kind === 'many').map(renderCol)}
            {cfg.columns.some((c) => c.kind === 'bool') && <div className="span-all check-group">{cfg.columns.filter((c) => c.kind === 'bool').map(renderCol)}</div>}
          </div>
          <div className="row-actions">
            <button type="submit" className="btn btn--primary" disabled={m.isPending}>{m.isPending ? 'Saving…' : editing ? 'Save changes' : `Add ${cfg.addLabel}`}</button>
            {editing && <button type="button" className="btn" onClick={reset}>Cancel edit</button>}
          </div>
        </form>
      )}

      {rows.length === 0 && !query ? (
        <div className="card state"><p className="muted">{isAdmin ? `No ${cfg.title.toLowerCase()} yet. Add the first one above.` : `No ${cfg.title.toLowerCase()} yet. An admin can add them.`}</p></div>
      ) : (
        <TableCard
          subtitle={`${rows.length} ${rows.length === 1 ? 'entry' : 'entries'}${deactivated > 0 && !showOff ? ` · ${deactivated} deactivated hidden` : ''}`}
          tools={<>
            {deactivated > 0 && <label className="check check--inline"><input type="checkbox" checked={showOff} onChange={(e) => setShowOff(e.target.checked)} />Show {deactivated} deactivated<InfoTip label="About deactivated entries">Deactivated entries disappear from pickers but stay valid on past orders and prices.</InfoTip></label>}
            <SearchBox value={query} onChange={(v) => { setQuery(v); setPage(1) }} label={`Search ${cfg.title.toLowerCase()}`} />
          </>}
          footer={<Pager shown={pageRows.length} total={matches.length} page={safePage} pages={pages} onPage={setPage} />}
        >
          <DndContext sensors={sensors} collisionDetection={closestCenter} modifiers={[restrictToVerticalAxis]} onDragEnd={(e) => void onDragEnd(e)}>
            <table className="cards-on-phone">
              <caption className="sr-only">{cfg.title}</caption>
              <thead><tr>
                {canDrag && <th scope="col" className="col-handle"><span className="sr-only">Reorder</span></th>}
                {cfg.columns.map((c) => <th key={c.key} scope="col">{c.label}</th>)}<th scope="col">Status</th>{isAdmin && <th scope="col" className="col-actions"><span className="sr-only">Actions</span></th>}
              </tr></thead>
              <SortableContext items={pageRows.map((r) => r.id)} strategy={verticalListSortingStrategy}>
                <tbody>
                  {pageRows.length === 0 && <tr><td colSpan={cfg.columns.length + 3} className="empty-cell">Nothing matches “{query}”.</td></tr>}
                  {pageRows.map((r) => (
                    <SortableRow key={r.id} id={r.id} className={r.archived_at ? 'row--off' : undefined} draggable={canDrag} label={rowName(r)}>
                      {cfg.columns.map((c) => <td key={c.key} data-label={c.label}>{display(c, r, data.tables, data.settings)}</td>)}
                      <td data-label="Status">{r.archived_at ? <span className="badge">Deactivated</span> : <span className="badge badge--ok">Active</span>}</td>
                      {isAdmin && (
                        <td data-label="Actions" className="col-actions">
                          <span className="row-actions">
                            <button type="button" className="btn btn--small btn--soft-info" onClick={() => startEdit(r)} disabled={!!r.archived_at}><Pencil size={14} aria-hidden="true" />Edit <span className="sr-only">{rowName(r)}</span></button>
                            <button type="button" className={`btn btn--small ${r.archived_at ? 'btn--soft-success' : 'btn--soft-danger'}`} onClick={() => void toggle(r)} disabled={m.isPending}>
                              {r.archived_at ? <RotateCcw size={14} aria-hidden="true" /> : <Ban size={14} aria-hidden="true" />}{r.archived_at ? 'Reactivate' : 'Deactivate'} <span className="sr-only">{rowName(r)}</span>
                            </button>
                          </span>
                          {extra?.(r)}
                        </td>
                      )}
                    </SortableRow>
                  ))}
                </tbody>
              </SortableContext>
            </table>
          </DndContext>
        </TableCard>
      )}
    </section>
  )
}
