import { ChevronDown, TriangleAlert } from 'lucide-react'
import type { ReactNode } from 'react'

/** A coloured warning that can be folded away. It never blocks anything. */
export function WarningNotice({ title, children }: { title: ReactNode; children: ReactNode }) {
  return (
    <details className="callout" open>
      <summary className="callout__head">
        <TriangleAlert size={16} aria-hidden="true" />
        <span className="callout__title">{title}</span>
        <ChevronDown className="callout__chev" size={16} aria-hidden="true" />
      </summary>
      <div role="status" className="callout__body">{children}</div>
    </details>
  )
}
