import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import * as React from 'react'

const healthMock = vi.fn()
vi.mock('../lib/api', () => ({ api: { health: () => healthMock() } }))

import { UpdateNotice } from './UpdateNotice'

function renderNotice() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={qc}><UpdateNotice /></QueryClientProvider>)
}

afterEach(() => { cleanup(); healthMock.mockReset() })

describe('UpdateNotice (ADR-102)', () => {
  it('renders nothing when no update is available', async () => {
    healthMock.mockResolvedValue({ status: 'ok', version: '0.1.0', libraries: [] })
    const { container } = renderNotice()
    await waitFor(() => expect(healthMock).toHaveBeenCalled())
    expect(container.querySelector('[data-update-banner]')).toBeNull()
  })

  it('shows a dismissible restart notice when a newer version is installed', async () => {
    healthMock.mockResolvedValue({ status: 'ok', version: '0.1.0', updateAvailable: true, latestVersion: '0.2.0', libraries: [] })
    renderNotice()
    const status = await screen.findByRole('status')
    expect(status.textContent).toContain('0.1.0')
    expect(status.textContent).toContain('0.2.0')
    expect(status.textContent).toContain('重启')
    fireEvent.click(screen.getByRole('button', { name: '关闭' }))
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('shows a rebuild restart notice when code changed under the same version', async () => {
    healthMock.mockResolvedValue({ status: 'ok', version: '0.1.0', updateAvailable: true, libraries: [] })
    renderNotice()
    const status = await screen.findByRole('status')
    expect(status.textContent).toContain('重启')
  })
})
