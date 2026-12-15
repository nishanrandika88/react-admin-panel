import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { describe, expect, it } from 'vitest'
import { Panel } from './Panel'

function Host() {
  const [n, setN] = useState(0)
  return (
    <>
      <Panel id="p" title="Courier" summary="LKR 450.00" reveal={n} aside={<button type="button">About</button>}>
        <label>Weight <input defaultValue="" /></label>
      </Panel>
      <button type="button" onClick={() => setN((x) => x + 1)}>Submit</button>
    </>
  )
}

describe('Panel', () => {
  it('collapses and expands without losing what was typed', async () => {
    render(<Host />)
    const toggle = screen.getByRole('button', { name: 'Courier' })
    expect(screen.getByRole('heading', { name: 'Courier' })).toContainElement(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    await userEvent.type(screen.getByLabelText('Weight'), '1.5')
    await userEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getByLabelText('Weight')).not.toBeVisible()               // hidden, still mounted
    expect(screen.getByText('LKR 450.00')).toBeInTheDocument()             // summary shown while closed
    expect(screen.getByRole('button', { name: 'About' })).toBeInTheDocument() // the info button stays reachable
    await userEvent.click(toggle)
    expect(screen.getByLabelText('Weight')).toHaveValue('1.5')
    expect(screen.queryByText('LKR 450.00')).not.toBeInTheDocument()
  })

  it('reopens when reveal changes', async () => {
    render(<Host />)
    const toggle = screen.getByRole('button', { name: 'Courier' })
    await userEvent.click(toggle)
    await userEvent.click(screen.getByRole('button', { name: 'Submit' }))
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
  })
})
