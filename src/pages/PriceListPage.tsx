import { useState } from 'react'
import { useIsAdmin } from '../catalog/api'
import { ErrorState, LoadingState } from '../components/StateViews'
import { PriceHistory } from '../prices/PriceHistory'
import { PriceSheet, type Change } from '../prices/PriceSheet'
import { useRefMutation, useReference, type RefData, type RefOp, type Row } from '../reference/api'
import { variantLabel } from '../reference/config'
import { InfoTip } from '../components/InfoTip'

const active = (rows: Row[] | undefined) => (rows ?? []).filter((r) => !r.archived_at)
const bySort = (rows: Row[]) => [...rows].sort((a, b) => Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0) || String(a.name ?? a.label).localeCompare(String(b.name ?? b.label)))
const lbl = (r: Row) => String(r.name ?? r.label)

function Pick({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: { id: string; label: string }[] }) {
  return (
    <div className="field">
      <label>{label}
        <select value={value} onChange={(e) => onChange(e.target.value)}>{options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}</select>
      </label>
    </div>
  )
}

function TshirtPrices({ data, isAdmin }: { data: RefData; isAdmin: boolean }) {
  const t = data.tables
  const m = useRefMutation()
  const variants = bySort(active(t.product_variants)).map((v) => ({ id: v.id, label: variantLabel(v, t) }))
  const gsms = bySort(active(t.gsm_options)).map((g) => ({ id: g.id, label: lbl(g) }))
  const fabrics = bySort(active(t.fabrics)).map((f) => ({ id: f.id, label: lbl(f) }))
  const [variant, setVariant] = useState(variants[0]?.id ?? '')
  const [gsm, setGsm] = useState(gsms[0]?.id ?? '')
  const [fabric, setFabric] = useState(fabrics[0]?.id ?? '')
  if (!variants.length || !gsms.length || !fabrics.length) return <p className="muted">Add at least one product type, GSM and fabric under Reference data first.</p>

  const sizes = bySort(active(t.sizes).filter((s) => s.variant_id === variant))
  const colors = bySort(active(t.colors))
  const existing = active(t.tshirt_prices).filter((p) => p.variant_id === variant && p.gsm_id === gsm && p.fabric_id === fabric)
  const rowId = new Map(existing.map((p) => [`${p.color_id}|${p.size_id}`, p.id]))
  const prices = Object.fromEntries(existing.map((p) => [`${p.color_id}|${p.size_id}`, Number(p.price_minor)]))
  const product_id = t.product_variants?.find((v) => v.id === variant)?.product_id

  const save = async (changes: Change[], digits: number) => {
    const ops: RefOp[] = changes.map((c) => {
      const id = rowId.get(`${c.row}|${c.col}`)
      if (id) return c.value === null ? { op: 'update', table: 'tshirt_prices', id, values: { archived_at: new Date().toISOString() } } : { op: 'update', table: 'tshirt_prices', id, values: { price_minor: toMinor(c.value, digits) } }
      return { op: 'insert', table: 'tshirt_prices', values: { product_id, variant_id: variant, color_id: c.row, gsm_id: gsm, fabric_id: fabric, size_id: c.col, price_minor: toMinor(c.value!, digits) } }
    })
    await m.mutateAsync({ op: 'batch', ops })
  }
  return (
    <section className="stack" aria-labelledby="ts-title">
      <h2 id="ts-title">T-shirt prices <InfoTip label="About t-shirt prices">Pick a product type, GSM and fabric, then type the price for each colour and size. Leave a cell blank if there is no price. Use "Fill" to copy a column's first price into its empty cells.</InfoTip></h2>
      <div className="form-grid form-grid--3">
        <Pick label="Product type" value={variant} onChange={setVariant} options={variants} />
        <Pick label="GSM" value={gsm} onChange={setGsm} options={gsms} />
        <Pick label="Fabric" value={fabric} onChange={setFabric} options={fabrics} />
      </div>
      <PriceSheet key={`${variant}|${gsm}|${fabric}`} caption="T-shirt prices by colour and size" fill readOnly={!isAdmin}
        rows={colors.map((c) => ({ id: c.id, label: lbl(c) }))} cols={sizes.map((s) => ({ id: s.id, label: lbl(s) }))}
        prices={prices} digits={data.settings.currency_minor_digits} currency={data.settings.currency_code} onSave={(c) => save(c, data.settings.currency_minor_digits)} />
    </section>
  )
}

function PrintPrices({ data, isAdmin }: { data: RefData; isAdmin: boolean }) {
  const t = data.tables
  const m = useRefMutation()
  const types = bySort(active(t.print_types).filter((p) => !p.is_none))
  const digits = data.settings.currency_minor_digits
  return (
    <section className="stack" aria-labelledby="pp-title">
      <h2 id="pp-title">Print prices <InfoTip label="About print prices">One price per print type and print size. Where the print goes (location) does not change the price. "No print" is always 0.</InfoTip></h2>
      {types.length === 0 && <p className="muted">No print types yet. Add them under Reference data.</p>}
      {types.map((pt) => {
        const sizes = bySort(active(t.print_sizes).filter((s) => s.print_type_id === pt.id))
        const existing = active(t.print_prices).filter((p) => p.print_type_id === pt.id)
        const rowId = new Map(existing.map((p) => [String(p.print_size_id), p.id]))
        return (
          <div key={pt.id} className="stack">
            <h3>{lbl(pt)}</h3>
            <PriceSheet key={pt.id} caption={`${lbl(pt)} prices by print size`} readOnly={!isAdmin}
              rows={[{ id: 'p', label: 'Price' }]} cols={sizes.map((s) => ({ id: s.id, label: lbl(s) }))}
              prices={Object.fromEntries(existing.map((p) => [`p|${p.print_size_id}`, Number(p.price_minor)]))}
              digits={digits} currency={data.settings.currency_code}
              onSave={(changes) => m.mutateAsync({ op: 'batch', ops: changes.map((c): RefOp => {
                const id = rowId.get(c.col)
                if (id) return c.value === null ? { op: 'update', table: 'print_prices', id, values: { archived_at: new Date().toISOString() } } : { op: 'update', table: 'print_prices', id, values: { price_minor: toMinor(c.value, digits) } }
                return { op: 'insert', table: 'print_prices', values: { print_type_id: pt.id, print_size_id: c.col, price_minor: toMinor(c.value!, digits) } }
              }) })} />
          </div>
        )
      })}
    </section>
  )
}

function PackingPrices({ data, isAdmin }: { data: RefData; isAdmin: boolean }) {
  const m = useRefMutation()
  const items = bySort(active(data.tables.packing_items))
  const digits = data.settings.currency_minor_digits
  return (
    <section className="stack" aria-labelledby="pk-title">
      <h2 id="pk-title">Packing prices <InfoTip label="About packing prices">The price charged to the customer for one unit of each packing item. What you paid for stock is recorded when you receive it under Inventory.</InfoTip></h2>
      <PriceSheet key="pk" caption="Price charged per packing item" readOnly={!isAdmin}
        rows={items.map((i) => ({ id: i.id, label: lbl(i) }))} cols={[{ id: 'price', label: 'Price charged per unit' }]}
        prices={Object.fromEntries(items.filter((i) => i.unit_price_minor !== null && i.unit_price_minor !== undefined).map((i) => [`${i.id}|price`, Number(i.unit_price_minor)]))}
        digits={digits} currency={data.settings.currency_code}
        onSave={(changes) => m.mutateAsync({ op: 'batch', ops: changes.map((c): RefOp => ({ op: 'update', table: 'packing_items', id: c.row, values: { unit_price_minor: c.value === null ? null : toMinor(c.value, digits) } })) })} />
    </section>
  )
}

function toMinor(v: string, digits: number): number {
  const [w = '0', f = ''] = v.replace(/,/g, '').trim().split('.')
  return Number(w + f.padEnd(digits, '0').slice(0, digits)) || 0
}

const TABS = ['T-shirts', 'Prints', 'Packing', 'History'] as const
export function PriceListPage() {
  const q = useReference()
  const isAdmin = useIsAdmin()
  const [tab, setTab] = useState<(typeof TABS)[number]>('T-shirts')
  return (
    <>
      <div className="page-head"><h1>Price list <InfoTip label="About the price list">The prices orders use. {isAdmin ? 'Changing a price affects new orders only; saved orders keep the price they were made at.' : 'You can view prices; only an admin can change them.'} The global margin is under Reference data → Margin.</InfoTip></h1></div>
      {q.isPending ? <LoadingState label="Loading prices…" />
        : q.isError ? <ErrorState message={(q.error as Error).message} onRetry={() => void q.refetch()} />
        : (
          <>
            <nav aria-label="Price lists"><ul className="tabs">
              {TABS.filter((x) => x !== 'History' || isAdmin).map((x) => <li key={x}><button type="button" className="btn" aria-pressed={tab === x} onClick={() => setTab(x)}>{x}</button></li>)}
            </ul></nav>
            {tab === 'T-shirts' && <TshirtPrices data={q.data} isAdmin={isAdmin} />}
            {tab === 'Prints' && <PrintPrices data={q.data} isAdmin={isAdmin} />}
            {tab === 'History' && isAdmin && <PriceHistory data={q.data} />}
            {tab === 'Packing' && <PackingPrices data={q.data} isAdmin={isAdmin} />}
          </>
        )}
    </>
  )
}
