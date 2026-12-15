import { ChevronDown } from 'lucide-react'
import { useState, type ReactNode } from 'react'

interface PanelProps {
  /** Base for element ids: `${id}-title`, `${id}-body`. */
  id: string
  title: ReactNode
  /** Shown beside the title (e.g. an InfoTip); stays outside the toggle button. */
  aside?: ReactNode
  /** One line shown in the header while the panel is closed, so nothing is out of sight without a hint. */
  summary?: ReactNode
  defaultOpen?: boolean
  /** Change this value to force the panel open (e.g. the form's submit count when this section has errors). */
  reveal?: number
  className?: string
  children: ReactNode
}

/**
 * A card whose body can be collapsed. The body stays mounted while closed (hidden, not removed),
 * so typed form values are never lost and form validation still sees every field.
 */
export function Panel({ id, title, aside, summary, defaultOpen = true, reveal = 0, className, children }: PanelProps) {
  const [open, setOpen] = useState(defaultOpen)
  const [seenReveal, setSeenReveal] = useState(reveal)
  if (reveal !== seenReveal) {           // adjust state during render (no effect): reopen when asked to
    setSeenReveal(reveal)
    if (reveal) setOpen(true)
  }
  return (
    <section className={`card panel${open ? '' : ' panel--closed'}${className ? ` ${className}` : ''}`} aria-labelledby={`${id}-title`}>
      <div className="panel__head">
        <h2 id={`${id}-title`} className="panel__title">
          <button type="button" className="panel__toggle" aria-expanded={open} aria-controls={`${id}-body`} onClick={() => setOpen((o) => !o)}>
            <ChevronDown className="panel__chev" size={16} strokeWidth={2} aria-hidden="true" />
            {title}
          </button>
        </h2>
        {aside}
        {!open && summary && <span className="panel__summary muted">{summary}</span>}
      </div>
      <div id={`${id}-body`} className="panel__body" hidden={!open}>{children}</div>
    </section>
  )
}
