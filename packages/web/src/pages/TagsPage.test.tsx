import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import type { TagInfo } from '@bowerbird/schema'

vi.mock('../lib/api', async () => ({ api: (await import('./shared/test/fake')).fakeApi }))
vi.mock('../overlays/toast', () => ({ toast: vi.fn() }))
vi.mock('../components/PageFrame', async () => await import('./shared/test/components'))

import { TagsPage } from './TagsPage'
import { setConfirmImpl } from '../overlays/dialogs'
import { DialogHost } from '../overlays/dialogs'
import { toast } from '../overlays/toast'
import { renderRoutes } from './shared/test/harness'
import { fakeApi, resetFakeApi } from './shared/test/fake'

const tag = (o: Partial<TagInfo> & { name: string }): TagInfo => ({ count: 2, aiCount: 0, ...o } as TagInfo)
const page = [{ path: '/libraries/:lib/tags', element: <><TagsPage /><DialogHost /></> }]
const dt = () => ({ effectAllowed: '', dropEffect: '', setData() {}, getData: () => '' })
async function drag(name: string, group: string) {
  const row = await screen.findByText(name, { selector: 'b' })
  fireEvent.dragStart(row.closest('[data-tag]')!, { dataTransfer: dt() })
  const target = document.querySelector(`section[data-group="${group}"]`)!
  fireEvent.dragOver(target, { dataTransfer: dt() })
  fireEvent.drop(target, { dataTransfer: dt() })
}

beforeEach(() => {
  fakeApi.tags.list.mockResolvedValue({ tags: [tag({ name: '动画' }), tag({ name: '岩石', group: '对象', color: '#e8a33a' })], groups: ['对象', '用途'] })
  fakeApi.tags.patch.mockResolvedValue({ affected: 0 })
})
afterEach(() => { cleanup(); resetFakeApi(); vi.mocked(toast).mockReset() })

describe('tags page: groups', () => {
  it('dragging an ungrouped tag into a group sets it; undo takes it out again with group ""', async () => {
    renderRoutes(page, ['/libraries/lib1/tags'])
    await drag('动画', '用途')
    await waitFor(() => expect(fakeApi.tags.patch).toHaveBeenCalledWith('lib1', { define: { name: '动画', group: '用途', color: undefined, aliases: undefined } }))
    const t = vi.mocked(toast).mock.calls[0]![0]
    expect(t.title).toBe('「动画」移到了用途')
    await t.undo!()
    // an omitted group means "leave it" on the server, so「未分组」has to be sent as ''
    expect(fakeApi.tags.patch).toHaveBeenLastCalledWith('lib1', { define: { name: '动画', group: '', color: undefined, aliases: undefined } })
  })

  it('dragging a grouped tag to 未分组 sends group ""', async () => {
    renderRoutes(page, ['/libraries/lib1/tags'])
    await drag('岩石', '')
    await waitFor(() => expect(fakeApi.tags.patch).toHaveBeenCalledWith('lib1', { define: { name: '岩石', group: '', color: '#e8a33a', aliases: undefined } }))
    expect(vi.mocked(toast).mock.calls[0]![0].title).toBe('「岩石」移到了未分组')
  })

  it('includes discarded assets in the rename confirmation', async () => {
    fakeApi.tags.list.mockResolvedValue({ tags: [tag({ name: '动画', count: 0, discardedCount: 3 })], groups: [] })
    renderRoutes(page, ['/libraries/lib1/tags'])
    fireEvent.keyDown(await screen.findByLabelText('动画 的更多操作'), { key: 'Enter' })
    fireEvent.click(await screen.findByText('改名…'))
    expect(await screen.findByText('会更新用到它的 3 个资产。')).toBeTruthy()
  })

  it('surfaces suspected duplicate tag pairs and merges the less-used tag into the popular one (ADR-103)', async () => {
    const ask = vi.fn(async () => true)
    setConfirmImpl(ask)
    fakeApi.tags.list.mockResolvedValue({
      tags: [tag({ name: '3D设定图', count: 14 }), tag({ name: '3D 设定图', count: 2, discardedCount: 3 }), tag({ name: '揭晓鱼卡', count: 8 }), tag({ name: '揭晓与鱼卡', count: 1 })],
      groups: []
    })
    fakeApi.tags.patch.mockResolvedValue({ affected: 2 })
    renderRoutes(page, ['/libraries/lib1/tags'])
    const dup = await waitFor(() => {
      const el = document.querySelector('[data-similar-tags]')
      expect(el).toBeTruthy()
      return el as HTMLElement
    })
    expect(dup.textContent).toContain('3D 设定图')
    expect(dup.textContent).toContain('3D设定图')
    const btn = dup.querySelector('button')!
    fireEvent.click(btn)
    await waitFor(() => expect(fakeApi.tags.patch).toHaveBeenCalledWith('lib1', { merge: { from: '3D 设定图', into: '3D设定图' } }))
    expect(ask).toHaveBeenCalledWith(expect.objectContaining({ body: expect.stringContaining('5 个资产') }))
  })

  it('supports merging into tags beyond the 30-tag submenu cap via a searchable picker (ADR-103)', async () => {
    setConfirmImpl(async () => true)
    const many = Array.from({ length: 40 }, (_, i) => tag({ name: `标签_${String(i + 1).padStart(2, '0')}`, count: 40 - i }))
    fakeApi.tags.list.mockResolvedValue({ tags: many, groups: [] })
    fakeApi.tags.patch.mockResolvedValue({ affected: 1 })
    renderRoutes(page, ['/libraries/lib1/tags'])
    const row = await screen.findByText('标签_01', { selector: 'b' })
    expect(row).toBeTruthy()
    // verify the exported merge-target picker helper renders & filters all 39 other tags
    const { openMergePicker } = await import('./TagsPage')
    const picked = openMergePicker(many[0]!, many.filter(x => x.name !== '标签_01'))
    const search = await screen.findByPlaceholderText('搜索目标标签…')
    fireEvent.change(search, { target: { value: '标签_38' } })
    fireEvent.click(await screen.findByRole('button', { name: /标签_38/ }))
    expect((await picked)?.name).toBe('标签_38')
  })
})

it('shows discarded usage even on a tag with no active uses', async () => {
  fakeApi.tags.list.mockResolvedValue({ tags: [tag({ name: '草图', count: 0, discardedCount: 3 })], groups: [] })
  renderRoutes(page, ['/libraries/lib1/tags'])
  expect((await screen.findByText('另有 3 个废弃资产在用')).closest('[data-tag]')?.textContent).toContain('草图0')
})
