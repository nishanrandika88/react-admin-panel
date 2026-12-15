import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'

interface InfoTipProps {
  /** Short name of what the tip explains; used for the button's accessible name. */
  label?: string
  children: ReactNode
  /** Id for the popover content, so a field can reference it with aria-describedby. */
  id?: string
}

/**
 * Small "i" button that toggles a popover with help text, so screens stay clean.
 * The content is always in the DOM (hidden while closed) so it can describe a field to screen readers.
 */
export function InfoTip({ label = 'More information', children, id }: InfoTipProps) {
  const autoId = useId()
  const popId = id ?? `${autoId}-tip`
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLSpanElement>(null)
  const pop = useRef<HTMLSpanElement>(null)

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent | TouchEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('touchstart', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('touchstart', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  // keep the popover inside the viewport
  useLayoutEffect(() => {
    const el = pop.current
    if (!open || !el) return
    el.style.setProperty('--shift', '0px')
    const r = el.getBoundingClientRect()
    const margin = 8
    let shift = 0
    if (r.right > window.innerWidth - margin) shift = window.innerWidth - margin - r.right
    if (r.left + shift < margin) shift = margin - r.left
    el.style.setProperty('--shift', `${shift}px`)
  }, [open])

  return (
    <span className="info" ref={root}>
      <button
        type="button"
        className="info__btn"
        aria-label={label}
        aria-expanded={open}
        aria-controls={popId}
        onClick={() => setOpen((o) => !o)}
      >
        <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false">
          <circle cx="8" cy="8" r="6.75" fill="none" stroke="currentColor" strokeWidth="1.3" />
          <circle cx="8" cy="4.9" r="0.9" fill="currentColor" />
          <path d="M8 7.3v4.2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
        </svg>
      </button>
      <span id={popId} ref={pop} role="note" className="info__pop" hidden={!open}>
        {children}
      </span>
    </span>
  )
}
