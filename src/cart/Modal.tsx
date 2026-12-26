import { X } from 'lucide-react'
import { useEffect, useRef, type ReactNode } from 'react'

/** A native modal dialog: focus stays inside, Escape and a click on the backdrop close it. */
export function Modal({ label, onClose, className = '', children }: { label: string; onClose: () => void; className?: string; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const d = ref.current!
    if (typeof d.showModal === 'function') d.showModal(); else d.setAttribute('open', '')
    return () => { if (typeof d.close === 'function') d.close() }
  }, [])
  return (
    // the keyboard equivalent of the backdrop click is Escape, handled by onCancel
    // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions
    <dialog ref={ref} className={`modal ${className}`} aria-label={label} onCancel={(e) => { e.preventDefault(); onClose() }} onClick={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="modal__body">
        <button type="button" className="btn btn--icon modal__close" aria-label="Close" onClick={onClose}><X size={16} aria-hidden="true" /></button>
        {children}
      </div>
    </dialog>
  )
}
