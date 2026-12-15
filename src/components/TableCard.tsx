import { ChevronLeft, ChevronRight, Search } from 'lucide-react'
import type { ReactNode } from 'react'

/** Card around a table: header strip (count, search, actions), the table, and an optional footer. */
export function TableCard({ title, subtitle, tools, footer, children }: { title?: ReactNode; subtitle?: ReactNode; tools?: ReactNode; footer?: ReactNode; children: ReactNode }) {
  return (
    <div className="tcard">
      {(title || subtitle || tools) && (
        <div className="tcard__head">
          <div className="tcard__titles">
            {title && <h3>{title}</h3>}
            {subtitle && <p className="muted">{subtitle}</p>}
          </div>
          {tools && <div className="tcard__tools">{tools}</div>}
        </div>
      )}
      <div className="table-wrap">{children}</div>
      {footer}
    </div>
  )
}

export function SearchBox({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) {
  return (
    <div className="searchbox">
      <Search size={15} aria-hidden="true" />
      <input type="search" value={value} onChange={(e) => onChange(e.target.value)} aria-label={label} placeholder="Search…" autoComplete="off" />
    </div>
  )
}

/** "Showing 8 of 11" with Previous / 1 / 2 / Next, like the reference tables. */
export function Pager({ shown, total, page, pages, onPage }: { shown: number; total: number; page: number; pages: number; onPage: (p: number) => void }) {
  return (
    <div className="tcard__foot">
      <span>Showing {shown} of {total}</span>
      {pages > 1 && (
        <div className="tcard__pager">
          <button type="button" className="btn btn--small" disabled={page <= 1} onClick={() => onPage(page - 1)}><ChevronLeft size={14} aria-hidden="true" />Previous</button>
          <span className="tabular" aria-live="polite">{page} / {pages}</span>
          <button type="button" className="btn btn--small" disabled={page >= pages} onClick={() => onPage(page + 1)}>Next<ChevronRight size={14} aria-hidden="true" /></button>
        </div>
      )}
    </div>
  )
}
