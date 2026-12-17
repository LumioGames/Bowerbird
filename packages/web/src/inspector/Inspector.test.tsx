import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router'

vi.mock('../lib/api', async original => ({ ...await original<typeof import('../lib/api')>(), api: (await import('../pages/shared/test/fake')).fakeApi }))
vi.mock('../overlays/toast', () => ({ toast: vi.fn(), toastError: vi.fn() }))
vi.mock('../components/AssetThumb', async () => await import('../pages/shared/test/components'))

import { Inspector } from './Inspector'
import { fakeApi, resetFakeApi, summary } from '../pages/shared/test/fake'
import { setRuntime } from '../shell/runtime'
import { setInspectorTarget } from '../shell/inspector-target'
import * as A from '../flows/actions'

const a = summary({ id: 'a', name: 'a.png', tags: ['wood'], stage: 'production' })
const b = summary({ id: 'b', name: 'b.png', tags: [], stage: 'runtime' })

afterEach(() => { cleanup(); resetFakeApi(); setRuntime(null); setInspectorTarget({ kind: 'none' }) })

function show() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  qc.setQueryData(['lib', 'lib1', 'browse', {}], { pages: [{ items: [a, b], total: 2, cursor: null }], pageParams: [null] })
  setRuntime({ lib: 'lib1', qc, go: vi.fn(), info: undefined, navigate: vi.fn(), currentFolder: () => null })
  fakeApi.tags.list.mockResolvedValue({ tags: [] })
  setInspectorTarget({ kind: 'assets', ids: ['a', 'b'] })
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/libraries/lib1']}>
        <Routes><Route path="/libraries/:lib" element={<Inspector />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>
  )
  return qc
}

const stageChip = (name: string) => within(document.querySelector<HTMLElement>('[data-section="batch.stage"]')!).getByRole('button', { name })

it('batch editing several assets shows the new tags and stage at once (the inspector follows the cache)', async () => {
  show()
  expect(screen.getByText('1/2')).toBeTruthy()
  expect(stageChip('参考').getAttribute('aria-pressed')).toBe('false')

  fakeApi.assets.batch.mockResolvedValue({ updated: ['a', 'b'], failed: [] })
  await act(() => A.editTags(['a', 'b'], { add: ['wood'] }))
  expect(screen.queryByText('1/2')).toBeNull()

  await act(() => A.setStage(['a', 'b'], 'reference'))
  expect(stageChip('参考').getAttribute('aria-pressed')).toBe('true')
})
