import { InfoTip } from './InfoTip'
import { useId, type InputHTMLAttributes, type ReactNode, type Ref } from 'react'

interface FieldProps extends InputHTMLAttributes<HTMLInputElement> {
  label: string
  error?: string
  hint?: ReactNode
  inputRef?: Ref<HTMLInputElement>
}

/** Labelled input with hint and error wired up via aria-describedby. Spread react-hook-form's register() into it. */
export function Field({ label, error, hint, inputRef, ...rest }: FieldProps) {
  const id = useId()
  const describedBy = [hint ? `${id}-hint` : '', error ? `${id}-err` : ''].filter(Boolean).join(' ') || undefined
  return (
    <div className="field">
      <div className="field__label">
        <label htmlFor={id}>{label}</label>
        {hint && <InfoTip id={`${id}-hint`} label="More information">{hint}</InfoTip>}
      </div>
      <input id={id} ref={inputRef} aria-invalid={error ? true : undefined} aria-describedby={describedBy} {...rest} />
      {error && <div id={`${id}-err`} className="field__error">{error}</div>}
    </div>
  )
}
