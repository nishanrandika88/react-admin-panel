import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { Paged } from './usePaged'

const list = (n: number) => Array.from({ length: n }, (_, i) => `row ${i + 1}`)
const show = (rows: string[], size?: number) => render(<Paged rows={rows} size={size}>{(page, footer) => <><ul>{page.map((r) => <li key={r}>{r}</li>)}</ul>{footer}</>}</Paged>)

describe('Paged', () => {
  it('shows everything and no pager while the list fits one page', () => {
    show(list(5), 10)
    expect(screen.getAllByRole('listitem')).toHaveLength(5)
    expect(screen.queryByRole('button', { name: /Next/ })).not.toBeInTheDocument()
  })
  it('splits a long list into pages and moves between them', async () => {
    show(list(25), 10)
    expect(screen.getAllByRole('listitem')).toHaveLength(10)
    expect(screen.getByText('Showing 10 of 25')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: /Next/ }))
    expect(screen.getByText('row 11')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: /Next/ }))
    expect(screen.getAllByRole('listitem')).toHaveLength(5)
    expect(screen.getByRole('button', { name: /Next/ })).toBeDisabled()
    await userEvent.click(screen.getByRole('button', { name: /Previous/ }))
    expect(screen.getByText('2 / 3')).toBeInTheDocument()
  })
  it('never stays on a page that no longer exists when the list gets shorter', async () => {
    const view = show(list(25), 10)
    await userEvent.click(screen.getByRole('button', { name: /Next/ }))
    await userEvent.click(screen.getByRole('button', { name: /Next/ }))
    view.rerender(<Paged rows={list(12)} size={10}>{(page, footer) => <><ul>{page.map((r) => <li key={r}>{r}</li>)}</ul>{footer}</>}</Paged>)
    expect(screen.getByText('row 11')).toBeInTheDocument()
    expect(screen.getByText('2 / 2')).toBeInTheDocument()
  })
})
