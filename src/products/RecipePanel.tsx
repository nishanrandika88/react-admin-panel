import { Plus, X } from 'lucide-react'
import { useState } from 'react'
import { InfoTip } from '../components/InfoTip'
import type { Row } from '../reference/api'
import { useRecipeWrite, type SellableProduct } from './api'
import { BASIS_LABEL, KIND_LABEL, type Basis, type InputKind, type Recipe, type RecipeLine } from './resolve'

interface Lk { gsm_options: Row[]; fabrics: Row[]; print_sizes: Row[]; print_types: Row[]; packing_items: Row[] }
interface Draft { input_kind: InputKind; gsm_id: string; fabric_id: string; print_size_id: string; packing_item_id: string; quantity: string; basis: Basis }
const nm = (r: Row | undefined) => String(r?.name ?? r?.label ?? '—')
const toDraft = (l: RecipeLine): Draft => ({ input_kind: l.input_kind, gsm_id: l.gsm_id ?? '', fabric_id: l.fabric_id ?? '', print_size_id: l.print_size_id ?? '', packing_item_id: l.packing_item_id ?? '', quantity: String(l.quantity), basis: l.basis })
const blank = (k: InputKind): Draft => ({ input_kind: k, gsm_id: '', fabric_id: '', print_size_id: '', packing_item_id: '', quantity: '1', basis: 'per_item' })

function describe(l: RecipeLine, lk: Lk): string {
  if (l.input_kind === 'blank') return `${nm(lk.gsm_options.find((x) => x.id === l.gsm_id))} GSM, ${nm(lk.fabrics.find((x) => x.id === l.fabric_id))} (colour and size come from the variant ordered)`
  if (l.input_kind === 'transfer') return `${nm(lk.print_sizes.find((x) => x.id === l.print_size_id))} transfer of this design`
  return nm(lk.packing_items.find((x) => x.id === l.packing_item_id))
}

/** What one finished item is made of. Staff can read it; admins add new versions. Published versions never change. */
export function RecipePanel({ product, designPrintTypeId, recipes, lines, lk, isAdmin }: { product: SellableProduct; designPrintTypeId: string | null; recipes: Recipe[]; lines: RecipeLine[]; lk: Lk; isAdmin: boolean }) {
  const write = useRecipeWrite()
  const mine = recipes.filter((r) => r.sellable_product_id === product.id)
  const active = mine.find((r) => r.status === 'active')
  const draft = mine.find((r) => r.status === 'draft')
  const [rows, setRows] = useState<Draft[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)
  const editing = draft ? (rows ?? lines.filter((l) => l.recipe_id === draft.id).map(toDraft)) : null
  const set = (i: number, patch: Partial<Draft>) => setRows((editing ?? []).map((r, j) => (j === i ? { ...r, ...patch } : r)))
  const run = async (fn: () => Promise<unknown>, ok: string) => { setError(null); setDone(null); try { await fn(); setDone(ok) } catch (e) { setError((e as Error).message) } }
  const payload = (r: Draft[]) => r.map((x) => ({ input_kind: x.input_kind, gsm_id: x.gsm_id || null, fabric_id: x.fabric_id || null, print_size_id: x.print_size_id || null, packing_item_id: x.packing_item_id || null, quantity: Number(x.quantity), basis: x.basis }))
  const start = () => run(async () => {
    await write.mutateAsync({ op: 'draft', productId: product.id })
  }, 'New version started. Fill it in, then publish it.')
  const startRows = () => setRows(active ? lines.filter((l) => l.recipe_id === active.id).map(toDraft) : [blank('blank')])

  const activeLines = active ? lines.filter((l) => l.recipe_id === active.id).sort((a, b) => a.sort_order - b.sort_order) : []
  return (
    <section className="recipe stack" aria-label={`Recipe for ${product.name}`}>
      <h4>Recipe <InfoTip label="About recipes">What one finished item is made of: the blank garment (GSM and fabric; colour and size come from the variant), the print transfer of this design, and packing. Each input says whether it is used per item, once per order or once per shipment. Published versions never change; orders keep the version they were saved with.</InfoTip>
        {active && <span className="badge badge--item-done">Version {active.version} published</span>}</h4>
      {error && <p role="alert" className="form-error">{error}</p>}
      {done && <p role="status">{done}</p>}
      {!active && !draft && <p className="muted">No recipe yet, so this product cannot be ordered. {isAdmin ? 'Start one below.' : 'An administrator adds it.'}</p>}
      {active && (
        <ul>{activeLines.map((l) => <li key={l.id}><strong>{KIND_LABEL[l.input_kind]}</strong>: {describe(l, lk)} × {l.quantity} · {BASIS_LABEL[l.basis]}</li>)}</ul>
      )}
      {isAdmin && !draft && <div><button type="button" className="btn" disabled={write.isPending} onClick={() => { startRows(); void start() }}>{active ? 'Start a new version' : 'Start a recipe'}</button></div>}
      {isAdmin && draft && editing && (
        <div className="card stack" role="group" aria-label={`Draft version ${draft.version}`}>
          <h5>Draft version {draft.version} <span className="muted">(not in use until you publish it)</span></h5>
          {!designPrintTypeId && editing.some((r) => r.input_kind === 'transfer') && <p className="muted">Choose this design's print technique first so print sizes can be chosen.</p>}
          {editing.map((r, i) => (
            <div key={i} className="line-row">
              <strong>{KIND_LABEL[r.input_kind]}</strong>
              {r.input_kind === 'blank' && <>
                <label>GSM<select value={r.gsm_id} onChange={(e) => set(i, { gsm_id: e.target.value })}><option value="">Choose…</option>{lk.gsm_options.filter((x) => !x.archived_at).map((x) => <option key={x.id} value={x.id}>{nm(x)}</option>)}</select></label>
                <label>Fabric<select value={r.fabric_id} onChange={(e) => set(i, { fabric_id: e.target.value })}><option value="">Choose…</option>{lk.fabrics.filter((x) => !x.archived_at).map((x) => <option key={x.id} value={x.id}>{nm(x)}</option>)}</select></label>
              </>}
              {r.input_kind === 'transfer' && <label>Print size<select value={r.print_size_id} onChange={(e) => set(i, { print_size_id: e.target.value })}><option value="">Choose…</option>{lk.print_sizes.filter((x) => !x.archived_at && x.print_type_id === designPrintTypeId).map((x) => <option key={x.id} value={x.id}>{nm(x)}</option>)}</select></label>}
              {r.input_kind === 'packing' && <>
                <label>Packing item<select value={r.packing_item_id} onChange={(e) => { const it = lk.packing_items.find((x) => x.id === e.target.value); set(i, { packing_item_id: e.target.value, basis: it?.per_order ? 'per_order' : 'per_item' }) }}><option value="">Choose…</option>{lk.packing_items.filter((x) => !x.archived_at).map((x) => <option key={x.id} value={x.id}>{nm(x)}</option>)}</select></label>
                <label>Used<select value={r.basis} onChange={(e) => set(i, { basis: e.target.value as Basis })}>{(Object.keys(BASIS_LABEL) as Basis[]).map((b) => <option key={b} value={b}>{BASIS_LABEL[b]}</option>)}</select></label>
              </>}
              <label>Quantity<input inputMode="numeric" value={r.quantity} onChange={(e) => set(i, { quantity: e.target.value })} /></label>
              {r.input_kind !== 'blank' && <button type="button" className="btn btn--icon btn--soft-danger" aria-label={`Remove ${KIND_LABEL[r.input_kind]} line ${i + 1}`} onClick={() => setRows(editing.filter((_, j) => j !== i))}><X size={16} aria-hidden="true" /></button>}
            </div>
          ))}
          <div className="row-actions">
            {!editing.some((r) => r.input_kind === 'transfer') && <button type="button" className="btn btn--small" onClick={() => setRows([...editing, blank('transfer')])}><Plus size={14} aria-hidden="true" />Add print transfer</button>}
            <button type="button" className="btn btn--small" onClick={() => setRows([...editing, blank('packing')])}><Plus size={14} aria-hidden="true" />Add packing</button>
          </div>
          <div className="row-actions">
            <button type="button" className="btn" disabled={write.isPending} onClick={() => void run(async () => { await write.mutateAsync({ op: 'lines', recipeId: draft.id, lines: payload(editing) }); setRows(null) }, 'Draft saved.')}>Save draft</button>
            <button type="button" className="btn btn--primary" disabled={write.isPending} onClick={() => void run(async () => { await write.mutateAsync({ op: 'lines', recipeId: draft.id, lines: payload(editing) }); await write.mutateAsync({ op: 'publish', recipeId: draft.id }); setRows(null) }, 'Published. New orders use this version from now on; existing orders keep theirs.')}>Publish this version</button>
          </div>
        </div>
      )}
    </section>
  )
}
