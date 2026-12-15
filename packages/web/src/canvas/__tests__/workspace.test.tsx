import * as React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { useQueryClient } from '@tanstack/react-query'
import { useLocation, useNavigate } from 'react-router'
import { BowerbirdApiError, type CreatorInfo } from '@bowerbird/schema'
import { detail, fakeApi, gid, libraryInfo, lineage, resetFakeApi } from '../../pages/shared/test/fake'
import { renderRoutes } from '../../pages/shared/test/harness'
import { CanvasPage } from '../CanvasPage'
import { DetailPage } from '../../detail/DetailPage'
import { buildBlankBoard, buildBoardFromLineage } from '../types'
import { seedBoard } from '../entry'
import { Sidebar } from '../../shell/Sidebar'
import { setRuntime } from '../../shell/runtime'
import { NewButton } from '../../browse/BrowseToolbar'
import { runAssetAction } from '../../overlays/asset-actions'
import { toast, toastError } from '../../overlays/toast'
import { emitLibraryEvent } from '../../lib/events'
import { qk } from '../../lib/keys'
import { useCreatorMenu, useDialogCreatorResults } from '../../flows/creators'

vi.mock('../../lib/api', async () => ({ api: (await import('../../pages/shared/test/fake')).fakeApi }))
vi.mock('../../overlays/toast', () => ({ toast: vi.fn(), toastError: vi.fn() }))

const source = detail({ id: gid(1), name: 'Forest.png', format: 'image' })
const upstream = detail({ id: gid(2), name: 'Drawing.png' })
const workspaceId = `asset-${source.id}`
const path = `/libraries/lib1/canvas/${workspaceId}`
const browse = '/libraries/lib1?folder=props'
const model: CreatorInfo = {
  id: 'p:model', pluginId: 'p', pluginName: 'Tools', displayName: '生成模型', params: {},
  inputs: [{ role: 'picture', formats: ['image'], required: true }],
  ioRoutes: [{ id: 'image', accepts: [{ kind: 'image' }], produces: 'model', modeLabel: 'Model' }]
}
const image: CreatorInfo = { ...model, id: 'p:image', displayName: '生成图片', ioRoutes: [{ id: 'image', accepts: [{ kind: 'image' }], produces: 'image', modeLabel: 'Image' }] }
const block: CreatorInfo = { ...model, id: 'p:block', displayName: '起粗模', inputs: [], ioRoutes: [] }
const creators = [image, model, block]
const info = libraryInfo({ hasCreators: true })
const loc = () => screen.getByTestId('loc').textContent

function Shell() {
  const navigate = useNavigate()
  const location = useLocation()
  const qc = useQueryClient()
  const trackCreator = useDialogCreatorResults('lib1')
  const menu = useCreatorMenu('lib1', info.hasCreators)
  setRuntime({ lib: 'lib1', info, qc, navigate, go: navigate, currentFolder: () => 'props', trackCreator })
  return <>
    <Sidebar lib="lib1" info={info} onFolderInfo={() => {}} />
    {location.pathname.includes('/canvas/') ? <CanvasPage /> : <>
      <NewButton lib="lib1" {...menu} folder="props" folded={false} />
      <button onClick={() => runAssetAction('creator:p:image', [source], creators)}>derive image</button>
      <button onClick={() => runAssetAction('creator:p:model', [source], creators)}>derive</button>
      <button onClick={() => navigate('/libraries/lib1?folder=elsewhere')}>leave</button>
      <button onClick={() => navigate(-1)}>return</button>
    </>}
  </>
}
const mount = (url = browse) => renderRoutes([{ path: '/libraries/:lib/canvas/:workspaceId', element: <Shell /> }, { path: '/libraries/:lib', element: <Shell /> }], [url])

beforeEach(() => {
  resetFakeApi()
  vi.clearAllMocks()
  fakeApi.views.list.mockResolvedValue({ views: [] })
  fakeApi.folders.tree.mockResolvedValue({ root: { children: [] } })
  fakeApi.jobs.overview.mockResolvedValue({ busy: 0, failed: [] })
  fakeApi.creators.list.mockResolvedValue({ creators })
  fakeApi.creators.schema.mockResolvedValue({ schema: {} })
  fakeApi.assets.get.mockResolvedValue(source)
  fakeApi.assets.lineage.mockResolvedValue(lineage(source.id, [upstream], [{ type: 'source', from: source.id, to: upstream.id, broken: false, stale: false }]))
  fakeApi.canvases.get.mockResolvedValue({ workspace: null })
  fakeApi.canvases.list.mockResolvedValue({ canvases: [] })
  fakeApi.canvases.put.mockImplementation(async (_lib, _id, workspace) => ({ workspace: { ...workspace, updatedAt: new Date().toISOString() } }))
})
afterEach(() => { cleanup(); setRuntime(null) })

describe('canvas workspace (ADR-133)', () => {
  it('hides the canvas section and its hint anchor when the library only has unrouted creators', async () => {
    fakeApi.creators.list.mockResolvedValue({ creators: [block] })
    const { qc } = mount()
    await waitFor(() => expect(qc.isFetching()).toBe(0))
    expect(screen.queryByRole('tree', { name: '画布' })).toBeNull()
    expect(document.querySelector('[data-onboard="side.canvases"]')).toBeNull()
    fireEvent.keyDown(await screen.findByRole('button', { name: '新建' }), { key: 'Enter' })
    await screen.findByRole('menuitem', { name: '起粗模…' })
    expect(screen.queryByRole('menuitem', { name: '新建画布' })).toBeNull()
  })

  it('offers retry without creators and shows recovered drafts', async () => {
    fakeApi.canvases.list.mockRejectedValueOnce(new Error('500')).mockResolvedValue({
      canvases: [{ id: 'ws-old', title: 'Saved', updatedAt: '2026-10-01T00:00:00Z' }]
    })
    renderRoutes([{ path: '/libraries/:lib', element: <Sidebar lib="lib1" info={libraryInfo()} onFolderInfo={() => {}} /> }], [browse])
    const tree = within(await screen.findByRole('tree', { name: '画布' }))
    expect(tree.queryByRole('treeitem', { name: '新建画布' })).toBeNull()
    fireEvent.click(tree.getByRole('treeitem', { name: '重试' }))
    await tree.findByRole('treeitem', { name: /Saved/ })
    expect(tree.queryByRole('treeitem', { name: '重试' })).toBeNull()
  })

  it('keeps saved drafts accessible without creators and links from the inspector to plugin settings', async () => {
    const draft = { id: workspaceId, ...buildBlankBoard(), title: 'Saved', updatedAt: '2026-10-01T00:00:00Z' }
    fakeApi.creators.list.mockResolvedValue({ creators: [] })
    fakeApi.canvases.list.mockResolvedValue({ canvases: [draft] })
    fakeApi.canvases.get.mockResolvedValue({ workspace: draft })
    const view = renderRoutes([{ path: '/libraries/:lib', element: <Sidebar lib="lib1" info={libraryInfo()} onFolderInfo={() => {}} /> }], [browse])
    // A just-disabled plugin can still be in the query cache.
    view.qc.setQueryData(qk.creators('lib1'), { creators })
    await screen.findByRole('treeitem', { name: /Saved/ })
    expect(fakeApi.creators.list).not.toHaveBeenCalled()
    expect(screen.queryByRole('treeitem', { name: '新建画布' })).toBeNull()
    expect(document.querySelector('[data-onboard="side.canvases"]')).toBeNull()
    view.unmount()
    mount(path)
    expect((await screen.findByLabelText('画布名称') as HTMLInputElement).value).toBe('Saved')
    const panel = within(await screen.findByTestId('canvas-inspector'))
    await panel.findByText('这个资产库没有可用的生成方式。')
    fireEvent.click(panel.getByRole('link', { name: '去设置启用插件' }))
    expect(loc()).toBe('/libraries/lib1/settings/plugins')
  })

  it('keeps a draft after a server error, then hides the section if its last row was already deleted', async () => {
    const draft = { id: workspaceId, title: 'Saved', updatedAt: '2026-10-01T00:00:00Z' }
    const failed = new BowerbirdApiError(500, 'internal', 'Failed')
    fakeApi.creators.list.mockResolvedValue({ creators: [block] })
    fakeApi.canvases.list.mockResolvedValueOnce({ canvases: [draft] })
    fakeApi.canvases.remove.mockRejectedValueOnce(failed).mockRejectedValueOnce(new BowerbirdApiError(404, 'not_found', 'Gone'))
    mount()
    const remove = async () => {
      fireEvent.keyDown(await screen.findByRole('treeitem', { name: /Saved/ }), { key: 'Delete' })
      fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '删除画布' }))
    }
    await remove()
    await waitFor(() => expect(toastError).toHaveBeenCalledWith(failed))
    await remove()
    await waitFor(() => expect(screen.queryByRole('tree', { name: '画布' })).toBeNull())
    expect(toastError).toHaveBeenCalledTimes(1)
    expect(fakeApi.canvases.list).toHaveBeenCalledTimes(2)
  })

  it.each(['back', 'escape', 'crumb'])('returns from a node via %s to the canvas, then to the original Relations tab', async via => {
    const origin = `/libraries/lib1/asset/${source.id}?tab=rel`
    fakeApi.libraries.get.mockResolvedValue(info)
    fakeApi.plugins.list.mockResolvedValue({ plugins: [] })
    fakeApi.assets.get.mockImplementation(async (_lib, id) => id === upstream.id ? upstream : source)
    renderRoutes([
      { path: '/libraries/:lib/asset/:id', element: <DetailPage /> },
      { path: '/libraries/:lib/canvas/:workspaceId', element: <CanvasPage /> }
    ], [origin])
    fireEvent.click(await screen.findByRole('button', { name: '在画布里创作' }))
    fireEvent.click(await screen.findByTitle('进入该资产详情'))
    expect(loc()).toBe(`/libraries/lib1/asset/${upstream.id}`)
    const crumb = await screen.findByRole('button', { name: '画布' })
    expect(crumb.title).toBe('返回 画布')
    if (via === 'crumb') fireEvent.click(crumb)
    else if (via === 'escape') fireEvent.keyDown(window, { key: 'Escape' })
    else fireEvent.click(screen.getByRole('button', { name: '返回' }))
    const canvas = await screen.findByTestId('creation-canvas')
    expect(loc()).toBe(path)
    fireEvent.click(within(canvas).getByRole('button', { name: '返回' }))
    expect(loc()).toBe(origin)
    expect((await screen.findByRole('tab', { name: /^关系/ })).getAttribute('aria-selected')).toBe('true')
  })

  it('builds the first asset canvas from both directions of lineage and does not save it on visit', async () => {
    const view = mount(path)
    await screen.findByTestId('creation-canvas')
    expect(fakeApi.assets.lineage).toHaveBeenCalledWith('lib1', source.id, { depth: 3, direction: 'both' })
    expect(document.querySelectorAll('[data-node-id]')).toHaveLength(2)
    expect(screen.getByRole('button', { name: 'Drawing.png 输出端口' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: '删除画布' })).toBeNull()
    view.unmount()
    expect(fakeApi.canvases.put).not.toHaveBeenCalled()
  })

  it('renames a closed draft through its menu without opening it or replacing the contents', async () => {
    const workspace = { id: workspaceId, ...buildBlankBoard(), title: 'Saved', folder: 'props' }
    fakeApi.canvases.list.mockResolvedValue({ canvases: [{ id: workspaceId, title: 'Saved', updatedAt: '2026-10-01T00:00:00Z' }] })
    fakeApi.canvases.get.mockResolvedValue({ workspace })
    mount()
    fireEvent.contextMenu(await screen.findByRole('treeitem', { name: /Saved/ }))
    fireEvent.click(await screen.findByRole('menuitem', { name: '重命名' }))
    const dialog = within(await screen.findByRole('dialog'))
    fireEvent.change(dialog.getByRole('textbox'), { target: { value: 'New name' } })
    fireEvent.click(dialog.getByRole('button', { name: '重命名' }))
    await waitFor(() => expect(fakeApi.canvases.put).toHaveBeenCalledWith('lib1', workspaceId, { ...workspace, title: 'New name' }))
    expect(loc()).toBe(browse)
  })

  it.each(['keyboard', 'toolbar', 'menu', 'already deleted'])('keeps an open draft in sync through rename and delete via %s', async via => {
    const draft = { id: workspaceId, ...buildBlankBoard('concept-to-3d'), title: 'Saved', updatedAt: '2026-10-01T00:00:00Z' }
    let saved = true
    fakeApi.canvases.get.mockResolvedValue({ workspace: draft })
    fakeApi.canvases.list.mockImplementation(async () => ({ canvases: saved ? [{ id: draft.id, title: draft.title, updatedAt: draft.updatedAt }] : [] }))
    fakeApi.canvases.put.mockImplementation(async (_lib, _id, ws) => { draft.title = ws.title; return { workspace: ws } })
    fakeApi.canvases.remove.mockImplementation(async () => {
      saved = false
      if (via === 'already deleted') throw new BowerbirdApiError(404, 'not_found', 'Gone')
    })
    mount()
    fireEvent.click(await screen.findByRole('treeitem', { name: /Saved/ }))
    const title = await screen.findByLabelText('画布名称') as HTMLInputElement
    expect(loc()).toBe(path)
    expect(title.value).toBe('Saved')
    expect(document.querySelectorAll('[data-node-id]')).toHaveLength(4)
    expect(fakeApi.canvases.get).toHaveBeenCalledWith('lib1', workspaceId)
    fireEvent.change(title, { target: { value: 'Renamed' } })
    await screen.findByRole('treeitem', { name: /Renamed/ }, { timeout: 2000 })
    expect(screen.queryByRole('treeitem', { name: /Saved/ })).toBeNull()
    fireEvent.change(title, { target: { value: 'Pending' } })
    const row = screen.getByRole('treeitem', { name: /Renamed/ })
    if (via === 'keyboard') fireEvent.keyDown(row, { key: 'Delete' })
    else if (via === 'toolbar') fireEvent.click(screen.getByRole('button', { name: '删除画布' }))
    else {
      fireEvent.contextMenu(row)
      fireEvent.click(await screen.findByRole('menuitem', { name: '删除' }))
    }
    expect(document.querySelectorAll('[data-node-id]')).toHaveLength(4)
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '删除画布' }))
    await waitFor(() => expect(loc()).toBe(browse))
    expect(fakeApi.canvases.remove).toHaveBeenCalledWith('lib1', workspaceId)
    expect(toastError).not.toHaveBeenCalled()
    expect(fakeApi.canvases.put).toHaveBeenCalledTimes(1)
    const tree = screen.getByRole('tree', { name: '画布' })
    await waitFor(() => expect(within(tree).getAllByRole('treeitem').map(x => x.textContent)).toEqual(['新建画布']))
  })

  it('New opens one empty node with the chosen creator, the inspector and the original folder', async () => {
    mount()
    fireEvent.keyDown(await screen.findByRole('button', { name: '新建' }), { key: 'Enter' })
    fireEvent.click(await screen.findByRole('menuitem', { name: '生成模型…' }))
    await screen.findByTestId('canvas-inspector')
    expect(loc()).toMatch(/^\/libraries\/lib1\/canvas\/ws-.*\?folder=props$/)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.querySelectorAll('[data-node-id]')).toHaveLength(1)
    expect((screen.getByLabelText('生成引擎') as HTMLSelectElement).value).toBe(model.id)
    expect(screen.getByRole('button', { name: '空 3D 模型 输出端口' })).toBeTruthy()
    expect(fakeApi.creators.run).not.toHaveBeenCalled()
    expect(fakeApi.assets.lineage).not.toHaveBeenCalled()
    expect(document.querySelector('[data-onboard="canvas.newNode"]')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '返回' }))
    expect(loc()).toBe(browse)
    expect(fakeApi.canvases.put).not.toHaveBeenCalled()
  })

  it('lists the first edit immediately and restores the original folder when reopened from the sidebar', async () => {
    mount()
    const create = await screen.findByRole('treeitem', { name: '新建画布' })
    expect(create.getAttribute('data-onboard')).toBe('side.canvases')
    fireEvent.click(create)
    const title = await screen.findByLabelText('画布名称')
    fireEvent.change(title, { target: { value: 'Prop concepts' } })
    fireEvent.click(screen.getByRole('button', { name: '返回' }))
    const row = await screen.findByRole('treeitem', { name: /Prop concepts/ })
    const saved = fakeApi.canvases.put.mock.calls[0]![2]
    expect(saved.folder).toBe('props')
    fakeApi.canvases.get.mockResolvedValue({ workspace: saved })
    fireEvent.click(row)
    fireEvent.change(await screen.findByLabelText('画布名称'), { target: { value: 'New concepts' } })
    fireEvent.click(screen.getByRole('button', { name: '返回' }))
    await screen.findByRole('treeitem', { name: /New concepts/ })
    expect(fakeApi.canvases.put.mock.calls[1]![2].folder).toBe('props')
  })

  it('leaves a finalized branch unchanged and connects the asset itself even when its node previews a candidate', () => {
    const draft = buildBoardFromLineage('lib1', source)
    const original = draft.versions[0]!
    original.finalized = true
    original.nodes[0]!.rounds = [{ id: 'round', label: 'Round', createdAt: '2026-10-01T00:00:00Z', candidates: [
      { id: 'preview', jobId: 'job', name: 'Preview', mime: 'image/png', url: '/preview' }
    ] }]
    const before = structuredClone(original)
    const next = seedBoard('lib1', draft, { nodeId: 'new', creatorId: model.id, output: 'model', role: 'picture' }, source)
    expect(next.versions[0]).toEqual(before)
    const active = next.versions.find(v => v.id === next.activeVersionId)!
    expect(active.finalized).toBeFalsy()
    const edge = active.edges.find(e => e.to === 'new')!
    expect(edge.from).not.toBe(original.nodes[0]!.id)
    expect(active.nodes.find(n => n.id === edge.from)?.assetId).toBe(source.id)
  })

  it.each(['derive image', 'direct'])('centers the full graph at the largest fitting scale on %s entry', async via => {
    let width = via === 'direct' ? 866 : 546
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => new DOMRect(278, 44, width, 800))
    let resize = () => {}
    vi.stubGlobal('ResizeObserver', class {
      constructor(private callback: () => void) {}
      observe(el: Element) {
        if (el.classList.contains('bb-cv-stage')) resize = this.callback
      }
      disconnect() {}
    })
    try {
      mount(via === 'direct' ? path : browse)
      if (via !== 'direct') fireEvent.click(screen.getByText(via))
      await screen.findByTestId('canvas-inspector')
      const cards = Array.from(document.querySelectorAll<HTMLElement>('[data-node-id]'), n => n.style)
      expect(cards).toHaveLength(via === 'direct' ? 2 : 3)
      // The browse inspector collapses after the first layout.
      width = 866
      act(() => resize())
      const world = document.querySelector<HTMLElement>('.bb-cv-world')!
      const [, x, y, scale] = world.style.transform.match(/translate\((.+)px, (.+)px\) scale\((.+)\)/)!.map(Number)
      const left = Math.min(...cards.map(c => parseFloat(c.left)))
      const right = Math.max(...cards.map(c => parseFloat(c.left) + parseFloat(c.width)))
      const top = Math.min(...cards.map(c => parseFloat(c.top)))
      const bottom = Math.max(...cards.map(c => parseFloat(c.top) + parseFloat(c.height)))
      expect(Math.abs(2 * x! + (left + right) * scale! - width)).toBeLessThan(3)
      expect(Math.abs(2 * y! + (top + bottom) * scale! - 800)).toBeLessThan(3)
      expect(scale).toBeCloseTo(Math.min(1, (width - 128) / (right - left), (800 - 128) / (bottom - top)), 6)
    } finally {
      rect.mockRestore()
      vi.unstubAllGlobals()
    }
  })

  it('derives from the selected asset, preserving the saved nodes and wiring the compatible input role', async () => {
    fakeApi.canvases.get.mockResolvedValue({ workspace: { id: workspaceId, ...buildBlankBoard(), title: 'Existing' } })
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(46, 44, 620, 480))
    mount()
    fireEvent.click(screen.getByText('derive'))
    const inspector = await screen.findByTestId('canvas-inspector')
    expect(loc()).toBe(path)
    expect((screen.getByLabelText('生成引擎') as HTMLSelectElement).value).toBe(model.id)
    expect(inspector.textContent).toContain(source.name)
    rect.mockRestore()
    expect(document.querySelectorAll('[data-node-id]')).toHaveLength(3)
    const world = document.querySelector<HTMLElement>('.bb-cv-world')!
    const [, x, y, scale] = world.style.transform.match(/translate\((.+)px, (.+)px\) scale\((.+)\)/)!.map(Number)
    for (const node of document.querySelectorAll<HTMLElement>('[data-node-id]')) {
      const left = x! + parseFloat(node.style.left) * scale!
      const top = y! + parseFloat(node.style.top) * scale!
      expect(left).toBeGreaterThanOrEqual(0)
      expect(top).toBeGreaterThanOrEqual(0)
      expect(left + parseFloat(node.style.width) * scale!).toBeLessThanOrEqual(620)
      expect(top + parseFloat(node.style.height) * scale!).toBeLessThanOrEqual(480)
    }
    const fitted = world.style.transform
    fireEvent.wheel(world, { deltaY: -100, clientX: 200, clientY: 200 })
    const zoomed = world.style.transform
    expect(zoomed).not.toBe(fitted)
    fireEvent.change(screen.getByLabelText('画布名称'), { target: { value: 'Changed' } })
    expect(world.style.transform).toBe(zoomed)
    fireEvent.click(screen.getByRole('button', { name: '返回' }))
    await waitFor(() => expect(fakeApi.canvases.put).toHaveBeenCalled())
    const branch = fakeApi.canvases.put.mock.calls[0]![2].versions[0]
    expect(branch.nodes[0].id).toBe('n-start')
    expect(branch.edges).toMatchObject([{ from: branch.nodes[1].id, to: branch.nodes[2].id, role: 'picture' }])
    expect(branch.nodes[1].assetId).toBe(source.id)
    expect(branch.nodes[2].creatorId).toBe(model.id)
  })
})

describe('unrouted dialog job results', () => {
  async function start(outputs?: string[]) {
    fakeApi.creators.run.mockResolvedValue({ id: 'job', status: 'queued', outputs: [] })
    fakeApi.jobs.get.mockResolvedValue({ id: 'job', status: outputs ? 'done' : 'running', outputs: outputs ?? [] })
    mount()
    fireEvent.keyDown(await screen.findByRole('button', { name: '新建' }), { key: 'Enter' })
    fireEvent.click(await screen.findByRole('menuitem', { name: '起粗模…' }))
    const form = await screen.findByRole('dialog', { name: '起粗模' })
    fireEvent.click(within(form).getByRole('button', { name: '开始' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  }
  const done = (outputs: string[], id = 'job') => act(() => emitLibraryEvent('job.updated', { id, kind: 'create', status: 'done', outputs }))
  it('opens the only output on the initiating page, once and only for this dialog job', async () => {
    await start()
    done(['other'], 'other')
    expect(loc()).toBe(browse)
    done([source.id])
    done([source.id])
    expect(loc()).toBe(`/libraries/lib1/asset/${source.id}`)
    expect(vi.mocked(toast).mock.calls.filter(([o]) => o.action?.label === '打开')).toHaveLength(0)
  })
  it('recovers completion before the job response and does not open results with no registered assets', async () => {
    await start([])
    await waitFor(() => expect(fakeApi.jobs.get).toHaveBeenCalledWith('lib1', 'job'))
    expect(loc()).toBe(browse)
    expect(vi.mocked(toast).mock.calls.some(([o]) => o.action?.label === '打开')).toBe(false)
  })
  it('opens a fast job completed before its response even without another event', async () => {
    await start([source.id])
    await waitFor(() => expect(loc()).toBe(`/libraries/lib1/asset/${source.id}`))
  })
  it('does not steal focus after leaving and returning through browser history', async () => {
    await start()
    fireEvent.click(screen.getByText('leave'))
    fireEvent.click(screen.getByText('return'))
    expect(loc()).toBe(browse)
    done([source.id])
    expect(loc()).toBe(browse)
    expect(vi.mocked(toast).mock.calls.at(-1)![0].action?.label).toBe('打开')
  })
  it.each([true, false])('offers Open without navigating if the user left or there are several outputs (left=%s)', async left => {
    await start()
    if (left) fireEvent.click(screen.getByText('leave'))
    const before = loc()
    done(left ? [source.id] : [source.id, upstream.id])
    expect(loc()).toBe(before)
    const open = vi.mocked(toast).mock.calls.at(-1)![0].action!
    expect(open.label).toBe('打开')
    act(() => { open.onClick() })
    expect(loc()).toBe(`/libraries/lib1/asset/${source.id}`)
  })
})
