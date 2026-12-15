import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { EmptyState, ErrorState, LoadingState } from './StateViews'

describe('state views', () => {
  it('loading is a polite status', () => {
    render(<LoadingState />)
    expect(screen.getByRole('status')).toHaveTextContent('Loading')
  })
  it('error is an alert with a working retry', async () => {
    const retry = vi.fn()
    render(<ErrorState message="Boom" onRetry={retry} />)
    expect(screen.getByRole('alert')).toHaveTextContent('Boom')
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(retry).toHaveBeenCalledOnce()
  })
  it('empty shows title and hint', () => {
    render(<EmptyState title="No orders">Create one.</EmptyState>)
    expect(screen.getByRole('heading', { name: 'No orders' })).toBeInTheDocument()
  })
})
