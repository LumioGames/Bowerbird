import { toSummary } from '../flows/cache'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'

vi.mock('../lib/api', async original => ({ ...await original<typeof import('../lib/api')>(), api: (await import('../pages/shared/test/fake')).fakeApi }))
vi.mock('../overlays/toast', () => ({ toast: vi.fn() }))
vi.mock('../components/Banner', async () => await import('../pages/shared/test/components'))
vi.mock('../components/EmptyState', async () => await import('../pages/shared/test/components'))
vi.mock('../components/marks', async () => await import('../pages/shared/test/components'))
vi.mock('../components/AssetThumb', async () => await import('../pages/shared/test/components'))

import * as React from 'react'
import { DetailPage } from './DetailPage'
import { mergeRegistry, PluginRegistryContext, type PluginRegistry } from '../plugins/registry'
import { renderRoutes } from '../pages/shared/test/harness'
import { detail, fakeApi, gid, libraryInfo, lineage, relation, resetFakeApi, version } from '../pages/shared/test/fake'
import { setDetailList } from './nav'
import { ShellContext, type ShellApi } from '@bowerbird/plugin-sdk/web'
import { createShellApi } from '../plugins/shell-api'
import { setLocale } from '../lib/i18n'
import { resetGraphTypes } from '../graph/RelationGraph'
import { setPickAssetImpl } from '../shell/picker'

const A = detail({ id: gid(1), name: 'chest.glb', format: 'model' })
const B = detail({ id: gid(2), name: 'chest_basecolor.png' })
const C = detail({ id: gid(3), name: 'chest_icon.png' })
const routes = [{ path: '/libraries/:lib/asset/:id', element: <DetailPage /> }]
const loc = () => screen.getByTestId('loc').textContent
const from = '/libraries/lib1'

beforeEach(() => {
  fakeApi.libraries.get.mockResolvedValue(libraryInfo())
  fakeApi.plugins.list.mockResolvedValue({ plugins: [] })
  fakeApi.assets.get.mockImplementation(async (_l: string, id: string) => [A, B, C].find(x => x.id === id))
  fakeApi.assets.versions.mockResolvedValue({ versions: [], store: null })
  fakeApi.assets.lineage.mockImplementation(async (_l: string, id: string) => lineage(id, [], []))
})
afterEach(() => { cleanup(); resetFakeApi(); setDetailList([]); resetGraphTypes(); setLocale('zh-CN'); vi.restoreAllMocks() })

it('updates the failed stage reason in the viewer without loading the asset again', async () => {
  const failure = { stage: 'thumbnail', status: 'failed', error: '无法解码', errorI18n: { source: '无法解码', translations: { en: 'Could not decode' } } }
  fakeApi.assets.get.mockResolvedValue({ ...A, flags: ['failed'], stages: [failure] })
  const element = <PluginRegistryContext.Provider value={mergeRegistry([])}><DetailPage /></PluginRegistryContext.Provider>
  renderRoutes([{ path: routes[0]!.path, element }], [`${from}/asset/${A.id}?tab=view`])
  await screen.findByText('无法解码')
  act(() => setLocale('en'))
  expect(screen.getByText('Could not decode')).toBeTruthy()
  expect(fakeApi.assets.get).toHaveBeenCalledOnce()
})

describe('detail page: the way back (浏览路径)', () => {
  const entries = [
    from,
    { pathname: `/libraries/lib1/asset/${A.id}`, search: '?tab=rev', state: { from, trail: [] } },
    { pathname: `/libraries/lib1/asset/${B.id}`, search: '?tab=view', state: { from, trail: [{ id: A.id, tab: 'rev', name: A.name }] } }
  ]

  it('the back button returns to the previous asset, on the tab it was left on', async () => {
    renderRoutes(routes, entries)
    await screen.findByText('chest_basecolor.png', { selector: 'b' })
    fireEvent.click(screen.getAllByRole('button', { name: '返回' })[0]!)
    await waitFor(() => expect(loc()).toBe(`/libraries/lib1/asset/${A.id}?tab=rev`))
    expect(screen.getByRole('tab', { name: '校验' }).getAttribute('aria-selected')).toBe('true')
  })

  it('Ctrl+[ (⌘[ on a Mac) goes back too; Esc closes the detail page to the browse page', async () => {
    renderRoutes(routes, entries)
    await screen.findByText('chest_basecolor.png', { selector: 'b' })
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: '[', ctrlKey: true, metaKey: true })) })
    await waitFor(() => expect(loc()).toBe(`/libraries/lib1/asset/${A.id}?tab=rev`))
    await screen.findByText('chest.glb', { selector: 'b' })
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })) })
    await waitFor(() => expect(loc()).toBe('/libraries/lib1'))
  })

  it('clicking a crumb goes back to that step; more than two steps fold into「…」', async () => {
    const trail = [{ id: A.id, tab: 'rev', name: A.name }, { id: B.id, tab: 'view', name: B.name }, { id: C.id, tab: 'rel', name: C.name }]
    renderRoutes(routes, [from, { pathname: `/libraries/lib1/asset/${A.id}`, state: { from, trail: [] } }, { pathname: `/libraries/lib1/asset/${B.id}`, state: { from, trail: trail.slice(0, 1) } },
      { pathname: `/libraries/lib1/asset/${C.id}`, state: { from, trail: trail.slice(0, 2) } }, { pathname: `/libraries/lib1/asset/${A.id}`, state: { from, trail } }])
    await screen.findByRole('button', { name: '更早的路径' })
    fireEvent.click(await screen.findByRole('button', { name: 'chest_icon.png' }))
    await waitFor(() => expect(loc()).toBe(`/libraries/lib1/asset/${C.id}`))
  })

  it('switching tabs replaces the entry and keeps the way here', async () => {
    renderRoutes(routes, entries)
    fireEvent.click(await screen.findByRole('tab', { name: /关系/ }))
    await waitFor(() => expect(loc()).toBe(`/libraries/lib1/asset/${B.id}?tab=rel`))
    expect(JSON.parse(screen.getByTestId('loc').dataset.state!).trail).toHaveLength(1)
  })

  it('shows 总览 first and 文档 instead of 查看 for a design object', async () => {
    const doc = detail({ id: gid(9), name: 'chest.md', format: 'doc', memberCount: 3, relations: { outgoing: [], incoming: [relation({ type: 'belongs', from: A.id, to: gid(9), target: toSummary(A) })] } })
    fakeApi.assets.get.mockResolvedValue(doc)
    fakeApi.search.mockResolvedValue({ items: [A], total: 1, cursor: null })
    renderRoutes(routes, [{ pathname: `/libraries/lib1/asset/${doc.id}`, state: { from, trail: [] } }])
    const tabs = await screen.findAllByRole('tab')
    expect(tabs[0]!.getAttribute('aria-selected')).toBe('true')
    expect(tabs.map(x => x.textContent)).toEqual(['总览3', '文档', '关系1', '版本1', '校验'])
  })

  it('previous / next step through the browse list without adding to the way back', async () => {
    setDetailList([A.id, B.id, C.id])
    renderRoutes(routes, entries)
    await screen.findByText('2 / 3')
    fireEvent.click(screen.getByRole('button', { name: '下一个' }))
    await waitFor(() => expect(loc()).toBe(`/libraries/lib1/asset/${C.id}?tab=view`))
    expect(JSON.parse(screen.getByTestId('loc').dataset.state!).trail).toHaveLength(1)
  })
})

describe('keyboard and roles (a11y)', () => {
  it('tabs are a tablist with one tab in the tab order and a labelled tabpanel; ← → (and Home / End) switch tabs', async () => {
    renderRoutes(routes, [{ pathname: `/libraries/lib1/asset/${A.id}`, search: '?tab=view', state: { from, trail: [] } }])
    await screen.findByText('chest.glb', { selector: 'b' })
    const tabs = screen.getAllByRole('tab')
    expect(tabs.map(x => x.getAttribute('tabindex'))).toEqual(['0', '-1', '-1', '-1'])
    const panel = screen.getByRole('tabpanel')
    expect(panel.getAttribute('aria-labelledby')).toBe(tabs[0]!.id)
    fireEvent.keyDown(tabs[0]!, { key: 'ArrowRight' })
    await waitFor(() => expect(loc()).toBe(`/libraries/lib1/asset/${A.id}?tab=rel`))
    fireEvent.keyDown(screen.getAllByRole('tab')[1]!, { key: 'End' })
    await waitFor(() => expect(loc()).toBe(`/libraries/lib1/asset/${A.id}?tab=rev`))
    fireEvent.keyDown(screen.getAllByRole('tab')[3]!, { key: 'ArrowRight' })
    await waitFor(() => expect(loc()).toBe(`/libraries/lib1/asset/${A.id}?tab=view`))
  })

  it('relation graph nodes can be reached and opened from the keyboard', async () => {
    const withUse = detail({ ...A, relations: { outgoing: [relation({ type: 'uses', from: A.id, to: B.id, target: toSummary(B), slot: 'chest_basecolor.png' })], incoming: [] } })
    fakeApi.assets.get.mockImplementation(async (_l: string, id: string) => [withUse, B, C].find(x => x.id === id))
    renderRoutes(routes, [{ pathname: `/libraries/lib1/asset/${A.id}`, search: '?tab=rel', state: { from, trail: [] } }])
    const node = await screen.findByRole('button', { name: /^chest_basecolor\.png/ })
    expect(node.getAttribute('tabindex')).toBe('0')
    fireEvent.keyDown(node, { key: 'Enter' })
    await waitFor(() => expect(loc()).toBe(`/libraries/lib1/asset/${B.id}?tab=rel`))
  })
})

describe('detail tabs and canvas entry (ADR-133)', () => {
  const routed = { id: 'bowerbird.gen-image:generate', pluginId: 'bowerbird.gen-image', pluginName: '生图与贴图', displayName: '生成图片', params: {}, inputs: [],
    ioRoutes: [{ id: 'text-to-image', accepts: [], produces: 'image', modeLabel: '文生图' }] }
  const acceptsModel = { ...routed, inputs: [{ role: 'model', formats: ['model'], required: false }],
    ioRoutes: [{ id: 'edit', accepts: [{ kind: 'model' }], produces: 'model', modeLabel: '编辑' }] }
  const unrouted = { id: 'bowerbird.modeling:blockout', pluginId: 'bowerbird.modeling', pluginName: '建模', displayName: '起粗模', params: {}, inputs: [] }
  const open = (search: string) => renderRoutes(routes, [{ pathname: `/libraries/lib1/asset/${A.id}`, search, state: { from, trail: [] } }])

  // jsdom has no layout. At 1440 × 900 the graph loses the sidebar, its margins, and finally the inspector.
  const graphWidth = 1440 - 232 - 2 * 16 - 320
  const graphHeight = 900 - 48 - 44 - 16
  function openGraph(upstream: number) {
    let width = graphWidth + 320
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockImplementation(function (this: Element) {
      if (!this.classList.contains('w2-rg__view')) return 0
      const measured = width
      width = graphWidth
      return measured
    })
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(graphHeight)
    const nodes = Array.from({ length: upstream }, (_, i) => detail({ id: gid(i + 2), name: 'up-' + i }))
    const links = nodes.map((a, i) => ({ type: 'source', from: gid(i + 1), to: a.id, stale: false, broken: false }))
    fakeApi.assets.lineage.mockImplementation(async (_l: string, id: string, q: { direction: string; types: string[] }) =>
      q.direction === 'up' && q.types.includes('source') ? lineage(id, nodes.map(a => toSummary(a)), links) : lineage(id, [], []))
    const { container } = open('?tab=rel')
    return () => {
      const transform = container.querySelector<HTMLElement>('.w2-rg__world')!.style.transform
      const match = /translate\((.+)px, (.+)px\) scale\((.+)\)/.exec(transform)!
      const x = Number(match[1]), y = Number(match[2]), z = Number(match[3])
      const boxes = [...container.querySelectorAll<HTMLElement>('.w2-gn')].map(n => {
        const left = x + parseFloat(n.style.left) * z
        return { left, right: left + parseFloat(n.style.width) * z }
      })
      return { x, y, z, left: Math.min(...boxes.map(b => b.left)), right: Math.max(...boxes.map(b => b.right)) }
    }
  }

  it('first reveals the graph with the settled fit already applied', async () => {
    const view = openGraph(2)
    let first: ReturnType<typeof view> | undefined
    const observer = new MutationObserver(() => {
      const world = document.querySelector<HTMLElement>('.w2-rg__world')
      if (world && getComputedStyle(world).opacity !== '0') first ??= view()
    })
    observer.observe(document.body, { childList: true, attributes: true, subtree: true })
    try {
      await waitFor(() => expect(first).toBeDefined())
      expect(first!.y).toBeCloseTo(graphHeight / 2)
      expect((first!.left + first!.right) / 2).toBeCloseTo(graphWidth / 2)
    } finally { observer.disconnect() }
  })

  it('centres a small graph in the settled area clear of the inspector', async () => {
    const view = openGraph(2)
    await waitFor(() => expect(view().y).toBeCloseTo(graphHeight / 2))
    const { z, left, right } = view()
    expect(z).toBe(1)
    expect((left + right) / 2).toBeCloseTo(graphWidth / 2)
    expect(left).toBeGreaterThanOrEqual(0)
    expect(right).toBeLessThanOrEqual(graphWidth)
  })

  it('opens a large graph at 55 % with the centre in view, then fits the whole graph on request', async () => {
    const view = openGraph(7)
    await waitFor(() => expect(view().z).toBe(0.55))
    expect(view().x).toBeCloseTo(graphWidth * 0.62)
    expect(view().y).toBeCloseTo(graphHeight / 2)
    fireEvent.click(screen.getByRole('button', { name: '适应' }))
    expect(view().z).toBeLessThan(0.55)
    expect(view().left).toBeGreaterThanOrEqual(0)
    expect(view().right).toBeLessThanOrEqual(graphWidth)
  })

  it('refits on node changes until the user zooms', async () => {
    const view = openGraph(7)
    await waitFor(() => expect(view().z).toBe(0.55))
    const sources = screen.getByRole('button', { name: '来源' })
    fireEvent.click(sources)
    await waitFor(() => expect(view().x).toBeCloseTo(graphWidth / 2))
    expect(view().z).toBe(1)
    fireEvent.click(screen.getByRole('button', { name: '放大' }))
    const manual = view()
    expect(manual.z).toBeGreaterThan(1)
    fireEvent.click(sources)
    await screen.findByText('up-6')
    await act(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    expect(view()).toMatchObject({ x: manual.x, y: manual.y, z: manual.z })
  })

  it('uses localized creator names and the shell actor label, preserving unknown provenance methods', async () => {
    setLocale('en')
    const creator = { ...routed, ioRoutes: [] }
    fakeApi.libraries.get.mockResolvedValue(libraryInfo({ hasCreators: true }))
    fakeApi.creators.list.mockResolvedValue({ creators: [creator] })
    let resolveManifests!: (value: unknown) => void
    fakeApi.plugins.list.mockReturnValue(new Promise(resolve => { resolveManifests = resolve }))
    const provenance = { method: 'bowerbird.gen-image/generate', by: 'user:unnamed', at: A.created }
    fakeApi.assets.get.mockResolvedValue({ ...A, provenance })
    fakeApi.assets.lineage.mockImplementation(async (_l: string, id: string, q: { direction: string }) =>
      q.direction === 'down' ? lineage(id, [toSummary(B), toSummary(C)], [B, C].map(a => ({ type: 'source', from: a.id, to: id, stale: false, broken: false })),
        { provenance: { [B.id]: provenance, [C.id]: { ...provenance, method: 'unknown/run' } } }) : lineage(id, [], []))
    open('?tab=rel')
    await screen.findByText('生成图片', { selector: '.w2-gn--rec b' })
    resolveManifests({ plugins: [{ id: creator.pluginId, l10n: { en: { 生成图片: 'Generate Image' } } }] })
    await screen.findByText('Generate Image', { selector: '.w2-gn--rec b' })
    expect(screen.getByText('Generate Image · Unnamed')).toBeTruthy()
    expect(screen.getByText('unknown/run · Unnamed')).toBeTruthy()
    expect(document.body.textContent).not.toContain('user:unnamed')
  })

  it('reveals a linked missing design object even if the legend was hiding that type', async () => {
    const outgoing = [relation({ type: 'belongs', from: A.id, to: B.id, broken: true, targetName: B.name })]
    fakeApi.assets.get.mockResolvedValue({ ...A, relations: { outgoing, incoming: [] } })
    const first = open('?tab=rel')
    fireEvent.click(await screen.findByRole('button', { name: '归属' }))
    first.unmount()
    const linked = open(`?relType=belongs&relTo=${B.id}`)
    await screen.findByRole('complementary', { name: '关系详情' })
    expect(screen.getByRole('button', { name: '归属' }).getAttribute('aria-pressed')).toBe('true')
    linked.unmount()
    open('?tab=rel')
    expect((await screen.findByRole('button', { name: '归属' })).getAttribute('aria-pressed')).toBe('false')
  })

  it('opens a specific relation and slot with a routed creator, and keeps the graph focused', async () => {
    fakeApi.libraries.get.mockResolvedValue(libraryInfo({ hasCreators: true }))
    fakeApi.creators.list.mockResolvedValue({ creators: [routed] })
    const outgoing = ['first.png', 'second.png'].map(slot => relation({ type: 'uses', from: A.id, to: B.id, slot, broken: true }))
    fakeApi.assets.get.mockResolvedValue({ ...A, relations: { outgoing, incoming: [] } })
    open(`?tab=rel&relType=uses&relTo=${B.id}&relSlot=second.png`)
    const panel = await screen.findByRole('complementary', { name: '关系详情' })
    expect(panel.textContent).toContain('second.png')
    expect(panel.textContent).not.toContain('first.png')
    expect(screen.queryByTestId('creation-canvas')).toBeNull()
    expect(fakeApi.assets.lineage).not.toHaveBeenCalledWith('lib1', A.id, expect.objectContaining({ direction: 'both' }))
    expect(screen.queryByRole('button', { name: '在画布里创作' })).toBeNull()
    expect(loc()).toContain('relSlot=second.png')
  })

  it('creators without I/O routes only: the second tab is「关系」, the relation graph shows, no「在画布里创作」, no lineage fetched', async () => {
    fakeApi.libraries.get.mockResolvedValue(libraryInfo({ hasCreators: true }))
    fakeApi.creators.list.mockResolvedValue({ creators: [unrouted] })
    open('?tab=rel')
    await screen.findByRole('button', { name: '建立关系…' })
    await waitFor(() => expect(fakeApi.creators.list).toHaveBeenCalled())
    expect(screen.getAllByRole('tab')[1]!.textContent).toMatch(/^关系/)
    expect(screen.queryByTestId('creation-canvas')).toBeNull()
    expect(screen.queryByRole('button', { name: '在画布里创作' })).toBeNull()
    // the relation graph asks for its own lineage; the canvas's (depth 3, both ways) is not asked for
    expect(fakeApi.assets.lineage).not.toHaveBeenCalledWith('lib1', A.id, expect.objectContaining({ depth: 3, direction: 'both' }))
  })

  it('defaults to View with routed creators, and opens the asset canvas from the header on both tabs', async () => {
    fakeApi.libraries.get.mockResolvedValue(libraryInfo({ hasCreators: true }))
    fakeApi.creators.list.mockResolvedValue({ creators: [unrouted, acceptsModel] })
    const first = open('')
    const launch = await screen.findByRole('button', { name: '在画布里创作' })
    const tabs = screen.getAllByRole('tab')
    expect(tabs.map(x => x.textContent)).toEqual(['查看', '关系', '版本1', '校验'])
    expect(tabs[0]!.getAttribute('aria-selected')).toBe('true')
    expect(fakeApi.assets.lineage).not.toHaveBeenCalled()
    fireEvent.click(launch)
    expect(loc()).toBe(`/libraries/lib1/canvas/asset-${A.id}`)
    first.unmount()
    open('?tab=rel')
    await screen.findByRole('button', { name: '建立关系…' })
    expect(screen.getByRole('tab', { name: '关系' }).getAttribute('aria-selected')).toBe('true')
    const buttons = await screen.findAllByRole('button', { name: '在画布里创作' })
    expect(buttons).toHaveLength(1)
    fireEvent.click(buttons[0]!)
    expect(loc()).toBe(`/libraries/lib1/canvas/asset-${A.id}`)
  })

  it('hides the header entry for a routed creator that only accepts images', async () => {
    fakeApi.libraries.get.mockResolvedValue(libraryInfo({ hasCreators: true }))
    fakeApi.creators.list.mockResolvedValue({ creators: [{ ...routed, inputs: [{ role: 'image', formats: ['image'] }] }] })
    open('?tab=rel')
    await screen.findByRole('button', { name: '建立关系…' })
    expect(screen.queryByRole('button', { name: '在画布里创作' })).toBeNull()
  })
})

describe('relation panel: 更换对方…', () => {
  afterEach(() => { setPickAssetImpl(async () => null) })

  it('after the swap the open panel shows the relation with its new counterpart instead of going blank', async () => {
    const was = relation({ type: 'uses', from: A.id, to: B.id, slot: 'chest_basecolor.png', note: '基础色', target: toSummary(B) })
    let model = { ...A, relations: { outgoing: [was], incoming: [] } }
    fakeApi.assets.get.mockImplementation(async (_l: string, id: string) => (id === A.id ? model : [B, C].find(x => x.id === id)))
    fakeApi.relations.replace.mockImplementation(async () => {
      model = { ...A, relations: { outgoing: [{ ...was, to: C.id, target: toSummary(C) }], incoming: [] } }
      return {}
    })
    setPickAssetImpl(async () => toSummary(C))
    renderRoutes(routes, [{ pathname: `/libraries/lib1/asset/${A.id}`, search: `?tab=rel&relType=uses&relTo=${B.id}&relSlot=chest_basecolor.png`, state: { from, trail: [] } }])
    const panel = await screen.findByRole('complementary', { name: '关系详情' })
    expect(panel.textContent).toContain('chest_basecolor.png')

    fireEvent.click(within(panel).getByRole('button', { name: '更换对方…' }))
    fireEvent.click(await screen.findByRole('button', { name: '更换' }))
    await waitFor(() => expect(fakeApi.relations.replace).toHaveBeenCalledOnce())
    await waitFor(() => expect(screen.getByRole('complementary', { name: '关系详情' }).textContent).toContain('chest_icon.png'))
    expect(screen.getByRole('complementary', { name: '关系详情' }).textContent).toContain('基础色')
  })
})

describe('no made-up history (P1-6)', () => {
  const store = { id: 'bowerbird.version-lore', displayName: 'Lore' }
  const two = detail({ id: gid(1), name: 'chest.glb', format: 'model', versions: [version(1), version(2, { current: true })] as never })

  it('localizes stored version notes in both the list and preview, leaving a plain note alone', async () => {
    const versions = [version(1, { note: '自定义' }), version(2, { current: true, note: '外部改动', noteI18n: { source: '外部改动', translations: { en: 'Changed externally' } } })]
    fakeApi.assets.get.mockResolvedValue({ ...two, versions })
    fakeApi.assets.versions.mockResolvedValue({ versions, store: { ...store, displayNameI18n: { source: 'Lore', translations: { en: 'History' } } } })
    renderRoutes(routes, [`/libraries/lib1/asset/${two.id}?tab=ver`])
    await screen.findByText('Lore')
    act(() => setLocale('en'))
    expect(screen.getByText('History')).toBeTruthy()
    expect(document.querySelector('.w2-vt__list')?.textContent).toContain('自定义')
    expect(document.querySelector('.w2-vt__list')?.textContent).toContain('Changed externally')
    expect(document.querySelector('.w2-vt__ph')?.textContent).toContain('Changed externally')
  })

  it('the relation graph shows no version timeline and no「v1 时的关系」even with a version plugin (the lineage has no versions)', async () => {
    fakeApi.libraries.get.mockResolvedValue(libraryInfo({ versionStore: store as never }))
    fakeApi.assets.get.mockImplementation(async () => two)
    renderRoutes(routes, [{ pathname: `/libraries/lib1/asset/${two.id}`, search: '?tab=rel', state: { from, trail: [] } }])
    await screen.findByText('chest.glb', { selector: 'b' })
    await screen.findByRole('button', { name: '建立关系…' })
    expect(screen.queryByRole('group', { name: '版本' })).toBeNull()
    expect(document.body.textContent).not.toMatch(/时的关系/)
  })

  it('offers plugin settings to turn snapshots back on', async () => {
    fakeApi.assets.versions.mockResolvedValue({ versions: [], store: null, defaultStore: { id: 'test.default', displayName: '本地历史' } })
    fakeApi.assets.get.mockImplementation(async () => two)
    renderRoutes(routes, [{ pathname: `/libraries/lib1/asset/${two.id}`, search: '?tab=ver', state: { from, trail: [] } }])
    expect(await screen.findByRole('button', { name: '前往插件设置' })).toBeDefined()
    expect(screen.getByText(/重新开启本地历史/)).toBeDefined()
  })

  it('the versions tab with a version plugin has no「全部 / 内容 / 标签与关系」filter (nothing records that history)', async () => {
    fakeApi.libraries.get.mockResolvedValue(libraryInfo({ versionStore: store as never }))
    fakeApi.assets.get.mockImplementation(async () => two)
    fakeApi.assets.versions.mockResolvedValue({ versions: [version(1), version(2, { current: true })], store })
    renderRoutes(routes, [{ pathname: `/libraries/lib1/asset/${two.id}`, search: '?tab=ver', state: { from, trail: [] } }])
    await screen.findByText('Lore')
    expect(screen.queryByRole('radiogroup', { name: '显示' })).toBeNull()
    expect(screen.queryByText('标签与关系')).toBeNull()
  })
})

describe('detail page: plugin tabs run in their own slot (P1-1)', () => {
  const Boom = (): React.ReactElement => { throw new Error('渲染崩了') }
  const reg = (tabs: Array<{ id: string; title: string; appliesTo?(a: unknown): boolean; Component: React.ComponentType<{ asset: never }> }>): PluginRegistry => ({
    plugins: [], ready: true, formatView: () => null,
    ui: { inspectorSections: [], detailTabs: tabs.map(x => ({ pluginId: 'community.forge', ...x })) as never, toolbarItems: [], sidebarSections: [], pages: [], settingsPages: [] }
  })
  const withReg = (r: PluginRegistry) => [{ path: '/libraries/:lib/asset/:id', element: <PluginRegistryContext.Provider value={r}><DetailPage /></PluginRegistryContext.Provider> }]

  it('a plugin tab that throws shows the plugin, the reason,「下载原文件」and「重试」; the page bar and other tabs stay', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    renderRoutes(withReg(reg([{ id: 'forge', title: 'Forge', Component: Boom }])), [{ pathname: `/libraries/lib1/asset/${A.id}`, search: '?tab=plug:community.forge:forge', state: { from, trail: [] } }])
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('查看器出错了')
    expect(alert.textContent).toContain('community.forge · 渲染崩了')
    expect(screen.getByRole('button', { name: '下载原文件' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '重试' })).toBeTruthy()
    // the shell is still there: the tab bar works
    fireEvent.click(screen.getByRole('tab', { name: '校验' }))
    await waitFor(() => expect(loc()).toBe(`/libraries/lib1/asset/${A.id}?tab=rev`))
    quiet.mockRestore()
  })

  it('a tab whose appliesTo throws is left out instead of taking the page down', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    const Ok = () => <p>ok</p>
    renderRoutes(withReg(reg([{ id: 'bad', title: '坏的', appliesTo: () => { throw new Error('x') }, Component: Ok }, { id: 'good', title: '好的', Component: Ok }])), [{ pathname: `/libraries/lib1/asset/${A.id}`, state: { from, trail: [] } }])
    await screen.findByText('chest.glb', { selector: 'b' })
    expect(screen.queryByRole('tab', { name: '坏的' })).toBeNull()
    expect(screen.getByRole('tab', { name: '好的' })).toBeTruthy()
    quiet.mockRestore()
  })
})

describe('detail page: viewParams (the viewer state in the address)', () => {
  let mounts = 0
  let seen: ShellApi['viewParams']
  const Viewer = () => {
    const shell = React.useContext(ShellContext)
    seen = shell?.viewParams
    React.useEffect(() => { mounts++ }, [])
    return <p>viewer</p>
  }
  const model: PluginRegistry = {
    plugins: [], ready: true,
    formatView: () => ({ pluginId: 'bb.model', view: { Viewer } as never }),
    ui: { inspectorSections: [], detailTabs: [], toolbarItems: [], sidebarSections: [], pages: [], settingsPages: [] }
  }
  const shell = createShellApi({ lib: 'lib1', info: undefined, theme: 'dark', go: () => {}, registry: () => ({}) })
  const page = [{ path: '/libraries/:lib/asset/:id', element: <ShellContext.Provider value={shell}><PluginRegistryContext.Provider value={model}><DetailPage /></PluginRegistryContext.Provider></ShellContext.Provider> }]
  const open = (search = '') => renderRoutes(page, [{ pathname: `/libraries/lib1/asset/${A.id}`, search, state: { from, trail: [] } }])
  beforeEach(() => { mounts = 0; seen = undefined })

  it('is non-null in the detail page and null in a plain shell', async () => {
    expect(shell.viewParams).toBeNull()
    open()
    await screen.findByText('viewer')
    expect(seen).not.toBeNull()
  })

  it('set replaces the address without a new history entry, keeps the tab, null removes a key, and the viewer is not remounted nor the asset refetched', async () => {
    open('?tab=view')
    await screen.findByText('viewer')
    const gets = fakeApi.assets.get.mock.calls.length
    act(() => { seen!.set({ t: '3.2', look: 'a b' }) })
    await waitFor(() => expect(loc()).toBe(`/libraries/lib1/asset/${A.id}?tab=view&t=3.2&look=a+b`))
    expect(seen!.get('t')).toBe('3.2')
    expect(seen!.get('look')).toBe('a b')
    act(() => { seen!.set({ t: null }); seen!.set({ camera: '1,2' }) })
    await waitFor(() => expect(loc()).toBe(`/libraries/lib1/asset/${A.id}?tab=view&look=a+b&camera=1%2C2`))
    expect(seen!.get('t')).toBeNull()
    expect(mounts).toBe(1)
    expect(fakeApi.assets.get.mock.calls.length).toBe(gets)
    // no history entry: back leaves the page for the browse route
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: '[', ctrlKey: true, metaKey: true })) })
    await waitFor(() => expect(loc()).toBe('/libraries/lib1'))
  })

  it('reads what is in the address on arrival (refresh) and refuses the shell\'s own keys', async () => {
    open('?t=1.5&shot=s2')
    await screen.findByText('viewer')
    expect(seen!.get('t')).toBe('1.5')
    expect(seen!.get('shot')).toBe('s2')
    expect(() => seen!.set({ tab: 'rev' })).toThrow(/"tab"/)
    expect(loc()).toBe(`/libraries/lib1/asset/${A.id}?t=1.5&shot=s2`)
  })
})

it('expands a discarded path and a terminal stack in place, and toggles the legend', async () => {
  const draft = { ...toSummary(B), discarded: true }
  const end = { ...draft, id: gid(99), name: 'end.png' }
  const edge = (from: string, to: string) => ({ type: 'source', from, to, broken: false, stale: false })
  fakeApi.assets.lineage.mockImplementation(async (_lib, id, q) => q.direction === 'down' && q.types.includes('source')
    ? lineage(id, [draft, C, end], [edge(draft.id, id), edge(C.id, draft.id), edge(end.id, id)]) : lineage(id, [], []))
  renderRoutes(routes, ['/libraries/lib1/asset/' + A.id + '?tab=rel'])
  const via = await screen.findByRole('button', { name: '经 1 张废弃稿' })
  expect(via.tabIndex).toBe(0)
  fireEvent.click(via)
  expect(screen.getByRole('button', { name: /chest_basecolor.png.*废弃/ })).toBeTruthy()
  fireEvent.keyDown(screen.getByRole('button', { name: /1 张废弃 ·/ }), { key: 'Enter' })
  expect(screen.getByRole('button', { name: /end.png.*废弃/ })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: /废弃 折叠/ }))
  fireEvent.click(screen.getByRole('button', { name: /废弃 全部显示/ }))
  expect(screen.getByRole('button', { name: '经 1 张废弃稿' })).toBeTruthy()
})
