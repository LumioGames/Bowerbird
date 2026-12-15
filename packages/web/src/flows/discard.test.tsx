import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { QueryClient } from '@tanstack/react-query'
import { fakeApi, detail, relation, resetFakeApi, summary, libraryInfo } from '../pages/shared/test/fake'
import { renderRoutes } from '../pages/shared/test/harness'
import { setRuntime } from '../shell/runtime'
import { Sidebar } from '../shell/Sidebar'
import { toast } from '../overlays/toast'
import { DiscardBanner } from '../detail/DiscardBanner'
import { cleanDiscarded } from './clean-discarded'
import { discardActions, setDiscarded } from './discard'
import { findSummary, toSummary } from './cache'

vi.mock('../lib/api', async () => ({ api: (await import('../pages/shared/test/fake')).fakeApi }))
vi.mock('../overlays/toast', () => ({ toast: vi.fn(), toastError: vi.fn() }))

const go = vi.fn()
const a = summary({ id: 'a', name: 'a.png' })
const b = summary({ id: 'b', name: 'b.png', discarded: true })
const stamp = { by: 'user:lin', at: a.created }
const qc = new QueryClient()
beforeEach(() => {
  setRuntime({ lib: 'lib1', qc, go, info: undefined, navigate: vi.fn(), currentFolder: () => null })
  fakeApi.assets.apply.mockImplementation(async (_lib, { items }) => ({
    results: items.map(({ id }: { id: string }) => ({ id, changed: true, changes: [] }))
  }))
})
afterEach(() => { cleanup(); qc.clear(); resetFakeApi(); vi.clearAllMocks(); setRuntime(null) })

it('keeps the stamp in detail and exposes only a boolean in the summary', () => {
  const d = detail({ id: 'a', name: 'a.png', discarded: stamp })
  qc.setQueryData(['lib', 'lib1', 'asset', 'a'], d)
  expect(findSummary(qc, 'lib1', 'a')?.discarded).toBe(true)
  expect(d.discarded).toEqual(stamp)
  expect(toSummary({ ...d, discarded: null }).discarded).toBe(false)
})

it('splits mixed selections, counts distinct live users and undoes only successful changes', async () => {
  expect(discardActions([a, b]).map(x => x.ids)).toEqual([['a'], ['b']])
  const user = summary({ id: 'u', name: 'u.glb' })
  const incoming = ['uses', 'belongs', 'source', 'reference'].map((type, i) =>
    relation({ type, from: 'u', to: 'a', target: i < 2 ? user : { ...user, id: type } }))
  incoming.push(relation({ type: 'uses', from: 'b', to: 'a', target: b }))
  fakeApi.assets.get.mockResolvedValue({ relations: { incoming } })
  fakeApi.assets.apply.mockResolvedValueOnce({ results: [{ id: 'a', changed: true, changes: [] }, { id: 'x', changed: false }] })
  await setDiscarded(['a', 'x'], true)
  expect(vi.mocked(toast).mock.calls[0][0]).toMatchObject({ title: '已标为废弃 1 个', description: '仍被 1 个资产使用' })
  await vi.mocked(toast).mock.calls[0][0].undo!()
  expect(fakeApi.assets.apply).toHaveBeenLastCalledWith('lib1', { items: [{ id: 'a', discarded: false }] })
})

it('counts active users across a batch without fetching every detail', async () => {
  fakeApi.discarded.clean.mockResolvedValue({ reasons: [
    { reason: 'in_use', usedBy: [{ id: 'x' }, { id: 'x' }, { id: 'y' }] },
    { reason: 'cycle', usedBy: [{ id: 'z' }] }
  ] })
  fakeApi.search.mockResolvedValue({ total: 1 })
  await setDiscarded(['a', 'b'], true)
  expect(fakeApi.search).toHaveBeenCalledWith('lib1', { filter: { ids: ['x', 'y'], discarded: 'exclude', includeAuxiliary: true }, limit: 1 })
  expect(vi.mocked(toast).mock.calls[0][0].description).toBe('仍被 1 个资产使用')
})

it.each(['', '旧稿'])('displays and edits the discard note "%s" and restores the asset', async note => {
  renderRoutes([{ path: '/', element: <DiscardBanner id="a" lib="lib1" stamp={{ ...stamp, note }} /> }], ['/'])
  expect(screen.getByText(/已废弃 · user:lin/)).toBeTruthy()
  if (note) expect(screen.getByText(note)).toBeTruthy()
  fireEvent.click(screen.getByText(note ? '编辑备注' : '添加备注'))
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '新备注' } })
  fireEvent.click(screen.getByText('保存备注'))
  await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull())
  expect(fakeApi.assets.apply).toHaveBeenCalledWith('lib1', { items: [{ id: 'a', discarded: { note: '新备注' } }] })
  fireEvent.click(screen.getByText('取消废弃'))
  await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: '已取消废弃 1 个' })))
  expect(fakeApi.assets.apply).toHaveBeenLastCalledWith('lib1', { items: [{ id: 'a', discarded: false }] })
})

it('shows the discarded count above Trash and navigates to the built-in view', async () => {
  const info = libraryInfo()
  info.counts.discarded = 12
  fakeApi.views.list.mockResolvedValue({ views: [] })
  fakeApi.canvases.list.mockResolvedValue({ canvases: [] })
  fakeApi.folders.tree.mockResolvedValue({ root: { children: [] } })
  fakeApi.jobs.overview.mockResolvedValue({ busy: 0, failed: [] })
  const { container } = renderRoutes([{ path: '/libraries/:lib', element: <Sidebar lib="lib1" info={info} onFolderInfo={vi.fn()} /> }], ['/libraries/lib1'])
  const row = container.querySelector('[data-view="discarded"]')!
  expect(row.textContent).toContain('12')
  expect(row.nextElementSibling?.getAttribute('data-view')).toBe('trash')
  fireEvent.click(row)
  await waitFor(() => expect(screen.getByTestId('loc').textContent).toBe('/libraries/lib1?view=discarded'))
})

it('previews the selection again with force before executing and offers Trash', async () => {
  const reasons = ['in_use', 'cycle', 'parked', 'future'].map((reason, i) => ({
    id: String(i), path: i + '.png', reason, usedBy: [{ id: 'u', path: i + '.glb' }]
  }))
  fakeApi.discarded.clean.mockImplementation(async (_lib, { force }) => force
    ? { trashed: 5, rewired: 2, skipped: 0, reasons: [] }
    : { trashed: 1, rewired: 1, skipped: 4, reasons })
  renderRoutes([{ path: '/', element: <div /> }], ['/'])
  act(() => { void cleanDiscarded(['a', 'b', 'c', 'd', 'e']) })
  await screen.findByText('移入回收站 1 个 · 改接 1 条来源线 · 跳过 4 个')
  expect(screen.getByRole('link', { name: '0.glb' }).getAttribute('href')).toBe('/libraries/lib1/asset/u')
  for (const text of [/仍在使用$/, /改接来源会成环/, /下游已停放/, /无法安全清理/]) expect(screen.getByText(text)).toBeTruthy()
  fireEvent.click(screen.getByRole('checkbox'))
  await screen.findByText('移入回收站 5 个 · 改接 2 条来源线 · 跳过 0 个')
  fireEvent.click(screen.getByRole('button', { name: '移入回收站' }))
  await waitFor(() => expect(toast).toHaveBeenCalled())
  expect(fakeApi.discarded.clean.mock.calls.map(([, body]) => [body.dryRun, body.force])).toEqual([[true, false], [true, true], [false, true]])
  expect(fakeApi.discarded.clean.mock.calls[2][1].ids).toEqual(['a', 'b', 'c', 'd', 'e'])
  const result = vi.mocked(toast).mock.calls[0][0]
  expect(result.title).toContain('改接 2 条来源线')
  expect(result.action?.label).toBe('打开回收站')
  result.action!.onClick()
  expect(go).toHaveBeenCalledWith('/libraries/lib1/trash')
})

it('omits ids when previewing the full view and never writes on cancel', async () => {
  fakeApi.discarded.clean.mockResolvedValue({ trashed: 3, rewired: 0, skipped: 0, reasons: [] })
  renderRoutes([{ path: '/', element: <div /> }], ['/'])
  act(() => { void cleanDiscarded([]) })
  await screen.findByText(/移入回收站 3 个/)
  expect(fakeApi.discarded.clean.mock.calls[0][1]).not.toHaveProperty('ids')
  fireEvent.click(screen.getByRole('button', { name: '取消' }))
  expect(fakeApi.discarded.clean).toHaveBeenCalledTimes(1)
})
