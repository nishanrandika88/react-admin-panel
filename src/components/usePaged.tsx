import { useState, type ReactNode } from 'react'
import { Pager } from './TableCard'

/** Rows per page in every long list. */
export const LIST_PAGE_SIZE = 20

/**
 * Client-side paging for a list that is already loaded. `rows` is the page to show; `footer` is the
 * "Showing 20 of 85 · Previous / 2 / 5 / Next" strip, empty until the list is longer than one page.
 * Changing a filter that shortens the list never leaves you on a page that no longer exists.
 */
export function usePaged<T>(all: T[], size: number = LIST_PAGE_SIZE): { rows: T[]; footer: ReactNode; page: number; reset: () => void } {
  const [want, setPage] = useState(1)
  const pages = Math.max(1, Math.ceil(all.length / size))
  const page = Math.min(want, pages)
  const rows = all.slice((page - 1) * size, page * size)
  const footer = all.length > size ? <Pager shown={rows.length} total={all.length} page={page} pages={pages} onPage={setPage} /> : null
  return { rows, footer, page, reset: () => setPage(1) }
}

/** Same paging as a component, for lists drawn after the page's early returns (hooks cannot go there). */
export function Paged<T>({ rows, size, children }: { rows: T[]; size?: number; children: (page: T[], footer: ReactNode) => ReactNode }) {
  const p = usePaged(rows, size)
  return <>{children(p.rows, p.footer)}</>
}
