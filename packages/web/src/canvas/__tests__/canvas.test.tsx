import { versionStoreApi } from '../../lib/version-store'
import * as picker from '../../shell/picker'
import * as dialogs from '../../overlays/dialogs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router'
import type { CreatorInfo, DiagnosticReport, DynamicParamSchema, PluginInfo } from '@bowerbird/schema'

vi.mock('../../lib/api', async () => ({
  errorText: (e: Error) => e.message,
  api: (await import('../../pages/shared/test/fake')).fakeApi,
  apiFetch: vi.fn(async () => new Response(JSON.stringify({ ok: true, message: '连通正常（18 ms）', servers: [] }), { status: 200, headers: { 'content-type': 'application/json' } }))
}))
vi.mock('../../overlays/toast', () => ({ toast: vi.fn(), toastError: vi.fn() }))
vi.mock('../../components/PageFrame', async () => await import('../../pages/shared/test/components'))
vi.mock('../../components/Banner', async () => await import('../../pages/shared/test/components'))

import * as React from 'react'
import { detail, fakeApi, libraryInfo, relation, resetFakeApi, summary } from '../../pages/shared/test/fake'
import { mergeRegistry, PluginRegistryContext } from '../../plugins/registry'
import { usesFullWorkspace } from '../../shell/ShellLayout'
import { toast } from '../../overlays/toast'
import { apiFetch } from '../../lib/api'
import { setLocale } from '../../lib/i18n'
import { pluginText, setPluginTexts } from '../../plugins/text'
import imageManifest from '../../../../../plugins/gen-image/package.json'
import modelManifest from '../../../../../plugins/gen-model/package.json'
import { CreationCanvas } from '../CreationCanvas'
import { fallbackSchemaFor } from '../DynamicInspector'
import { buildBlankBoard, buildBoardFromLineage, formParams, validateCustomSize } from '../types'
import { SettingsPage } from '../../pages/SettingsPage'
import { openQuickLook, QuickLookHost } from '../../overlays/quicklook'

const GEN_IMAGE_CREATOR: CreatorInfo = {
  id: 'bowerbird.gen-image:generate',
  pluginId: 'bowerbird.gen-image',
  pluginName: '生图与贴图',
  displayName: '生成图片',
  params: {},
  inputs: [{ role: 'input', displayName: '输入图', formats: ['image'], required: false },
    { role: 'reference', displayName: '参考图', formats: ['image'], required: false }],
  ioRoutes: [{ id: 'image', accepts: [{ kind: 'image' }], produces: 'image', modeLabel: '多图参考 / 编辑' }]
}

const NB3 = 'gemini-nano-banana-3'
const GPT26 = 'gpt-image-2.6-sunburst'
const FLUX = 'flux-1.1-pro'
/** A cut-down stand-in for what `GET /creators/{id}/schema` answers per model; the keys are the plugin's real ones. */
function serverForm(model = GPT26): DynamicParamSchema {
  const shared = {
    model: { type: 'string', title: '模型', enum: [GPT26, NB3, FLUX, 'gpt-image-1.5'], default: model },
    prompt: { type: 'string', title: '提示词', 'x-widget': 'textarea' },
    kind: { type: 'string', title: '美术类型', enum: ['concept', 'turnaround'], default: 'concept' },
    n: { type: 'integer', title: '数量 (n)', enum: [1, 2, 4], 'x-widget': 'segmented', default: 1 },
    complexity: { type: 'string', title: '复杂度 (complexity)', enum: ['low', 'medium', 'high'], 'x-widget': 'segmented', default: 'high' },
    background: { type: 'string', title: '背景 (background)', enum: ['auto', 'opaque', 'transparent'], enumNames: ['auto', '不透明', '透明'], 'x-widget': 'segmented', default: 'auto' }
  }
  // Diffusion: a size of its own with no 「custom」 and no custom-size field, and no output format at all
  if (model === FLUX) return {
    endpointLabel: 'Diffusion', refControlMode: 'adapter-weight', editMaskMode: 'mask-denoise',
    schema: { type: 'object', properties: {
      model: shared.model, prompt: shared.prompt, kind: shared.kind, n: shared.n,
      size: { type: 'string', title: '尺寸', enum: ['1024x1024', '1536x1024', '1024x1536', '2048x1536'], default: '1536x1024' },
      negativePrompt: { type: 'string', title: '负向提示词' },
      seed: { type: 'integer', title: 'Seed' },
      cfg: { type: 'number', title: 'CFG', minimum: 1, maximum: 15, default: 7 }
    } }
  }
  if (model === 'gpt-image-1.5') return {
    endpointLabel: 'images.generate', refControlMode: 'prompt-ref', editMaskMode: 'alpha-mask',
    schema: { type: 'object', properties: {
      model: shared.model, prompt: shared.prompt, kind: shared.kind, n: shared.n,
      quality: { type: 'string', title: '质量 (quality)', enum: ['auto', 'low', 'medium', 'high'], default: 'auto' }
    } }
  }
  if (model === NB3) return {
    endpointLabel: 'Interactions', refControlMode: 'prompt-ref', editMaskMode: 'alpha-mask',
    schema: { type: 'object', properties: {
      ...shared,
      aspect: { type: 'string', title: '画幅 (aspect_ratio)', enum: ['auto', '1:1', '16:9', '21:9'], default: 'auto' },
      res: { type: 'string', title: '清晰度 (image_size)', enum: ['1k', '2k', '4k', '8k'], enumNames: ['1K', '2K', '4K', '8K'], 'x-widget': 'segmented', default: '1k' }
    } }
  }
  return {
    endpointLabel: 'images.generate', refControlMode: 'prompt-ref', editMaskMode: 'markup-png',
    schema: { type: 'object', properties: {
      ...shared,
      size: { type: 'string', title: '尺寸 (size)', enum: ['auto', '1024x1024', '1536x1024', '1024x1536', 'custom'], default: 'auto' },
      customSize: { type: 'string', title: '自定义尺寸' },
      quality: { type: 'string', title: '质量 (quality)', enum: ['auto', 'low', 'medium', 'high', 'xhigh', 'max'], default: 'auto' },
      outputFormat: { type: 'string', title: '格式 (output_format)', enum: ['png', 'jpeg', 'webp', 'gif'], default: 'png' },
      outputCompression: { type: 'integer', title: '压缩 (compression)' },
      frameCount: { type: 'integer', title: 'GIF 帧数' },
      frameDurationMs: { type: 'integer', title: 'GIF 帧间隔 (ms)' }
    } }
  }
}
const answerServerForms = () => fakeApi.creators.schema.mockImplementation(async (_lib: string, _id: string, q: { model?: string }) => serverForm(q.model || GPT26))
const sentParams = () => (fakeApi.creators.run.mock.calls.at(-1)![2] as { params: Record<string, unknown> }).params

function translatedPlugin(id: string, en: Record<string, string>): PluginInfo {
  return {
    id, packageName: id, version: '1.0.0', displayName: id, builtin: false, status: 'enabled', contributes: [], formats: [],
    hasWeb: false, settings: null, missingTools: [], consecutiveFailures: null, update: null, source: 'npm', l10n: { en }
  }
}

function wrap(ui: React.ReactElement, initialPath = '/libraries/lib1/canvas/ws-test') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[initialPath]}>
        <Routes>
          <Route path="/libraries/:lib/canvas/:workspaceId" element={ui} />
          <Route path="/libraries/:lib/settings/:section" element={ui} />
          <Route path="*" element={ui} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  )
}

beforeEach(() => {
  resetFakeApi()
  vi.spyOn(versionStoreApi, 'get').mockResolvedValue({ status: { protectsOverwrite: true } } as never)
  fakeApi.jobs.pick.mockResolvedValue({ assets: [summary({ id: 'picked', name: 'image.png' })] })
  fakeApi.assets.versions.mockResolvedValue({ versions: [{}, {}] })
  fakeApi.libraries.get.mockResolvedValue(libraryInfo({ hasCreators: true }))
  fakeApi.creators.list.mockResolvedValue({ creators: [GEN_IMAGE_CREATOR] })
  fakeApi.canvases.get.mockResolvedValue({ workspace: null })
  fakeApi.canvases.put.mockResolvedValue({ workspace: { id: 'ws-test', versions: [] } })
  fakeApi.jobs.overview.mockResolvedValue({ stages: [], waitingRender: 0, busy: 0, scan: { running: false, phase: 'idle', done: 0, total: 0 }, failed: [], creates: [], processing: [] })
  // Let DynamicInspector exercise fallbackSchemaFor unless a specific test mocks server schema
  fakeApi.creators.schema.mockRejectedValue(new Error('use-fallback'))
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
  setPluginTexts([])
  setLocale('zh-CN')
})

describe('validateCustomSize (OpenAI gpt-image-2.6 rules)', () => {
  it('accepts valid 16-multiple sizes within 4K and rejects non-16 / over-4K / extreme ratios', () => {
    expect(validateCustomSize('1536x1024')).toBeNull()
    expect(validateCustomSize('1920x1088')).toBeNull()
    expect(validateCustomSize('1000x1000')).toMatch(/16 的倍数/)
    expect(validateCustomSize('4096x1024')).toMatch(/3840/)
    expect(validateCustomSize('3072x3072')).toMatch(/8,294,400/)
    expect(validateCustomSize('2048x512')).toMatch(/1:3/)
    // GIF frame size only needs multiples of 16
    expect(validateCustomSize('256x256', 'gif')).toBeNull()
  })
})

describe('CreationCanvas & DynamicInspector', () => {
  it.each(['lineage', 'draft', 'blank'])('does not write an untouched %s canvas on timeout, pagehide or unmount', async source => {
    const asset = source === 'lineage' ? detail({ id: 'chest', name: 'chest.glb', format: 'model' }) : undefined
    if (source === 'draft') fakeApi.canvases.get.mockResolvedValue({ workspace: { id: 'ws-test', ...buildBlankBoard('concept-to-3d') } })
    vi.useFakeTimers()
    const view = wrap(<CreationCanvas lib="lib1" workspaceId="ws-test" asset={asset} />)
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(screen.getByTestId('creation-canvas')).toBeTruthy()
    fireEvent.click(screen.getByTitle('切换右侧参数栏 (I)'))
    fireEvent.click(screen.getByRole('button', { name: '缩小' }))
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    expect(fakeApi.canvases.put).not.toHaveBeenCalled()
    window.dispatchEvent(new Event('pagehide'))
    view.unmount()
    await vi.advanceTimersByTimeAsync(0)
    expect(fakeApi.canvases.put).not.toHaveBeenCalled()
  })

  it('only saves changed content and uses the last successful save as the next baseline', async () => {
    vi.useFakeTimers()
    const view = wrap(<CreationCanvas lib="lib1" workspaceId="ws-test" />)
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    const title = screen.getByLabelText('画布名称') as HTMLInputElement
    const initial = title.value
    const change = (value: string) => fireEvent.change(title, { target: { value } })
    const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(650) })
    change('Temporary')
    change(initial)
    await settle()
    expect(fakeApi.canvases.put).not.toHaveBeenCalled()
    change('New title')
    await settle()
    expect(fakeApi.canvases.put).toHaveBeenCalledExactlyOnceWith('lib1', 'ws-test', expect.objectContaining({ title: 'New title' }))
    change(initial)
    view.unmount()
    await vi.advanceTimersByTimeAsync(0)
    expect(fakeApi.canvases.put).toHaveBeenCalledTimes(2)
    expect(fakeApi.canvases.put).toHaveBeenLastCalledWith('lib1', 'ws-test', expect.objectContaining({ title: initial }))
  })

  it.each([true, false])('pans only the clipped axes of a derived node with the inspector open=%s', async open => {
    const board = buildBlankBoard()
    Object.assign(board.nodes[0]!, { title: 'Concept', x: 620, y: 640 })
    fakeApi.canvases.get.mockResolvedValue({ workspace: { id: 'ws-test', ...board } })
    wrap(<CreationCanvas lib="lib1" workspaceId="ws-test" />)
    await screen.findByTestId('creation-canvas')
    if (!open) fireEvent.click(screen.getByTitle('切换右侧参数栏 (I)'))
    const stage = document.querySelector<HTMLElement>('.bb-cv-stage')!
    const width = 1440 - 46 - (open ? 296 : 0)
    vi.spyOn(stage, 'getBoundingClientRect').mockReturnValue(new DOMRect(46, 44, width, 856))
    fireEvent.click(screen.getByRole('button', { name: 'Concept 输出端口' }))
    fireEvent.click(screen.getByRole('button', { name: '衍生图片（参考编辑）' }))
    const node = stage.querySelector<HTMLElement>('.bb-cv-node--selected')!
    expect([node.style.left, node.style.top]).toEqual(['946px', '640px'])
    const world = stage.querySelector<HTMLElement>('.bb-cv-world')!
    expect(world.style.transform).toBe(`translate(${open ? -84 : 32}px, -28px) scale(1)`)
  })

  it.each([
    ['zh-CN', ['来源', '参考', '引用', '归属', '变体']],
    ['en', ['Source', 'Reference', 'Uses', 'Belongs to', 'Variation']]
  ] as const)('names built-in and plugin lineage edges in %s, including image members', async (locale, labels) => {
    setLocale(locale)
    setPluginTexts([translatedPlugin('test.design', { 变体: 'Variation' })])
    fakeApi.libraries.vocabulary.mockResolvedValue({ relationTypes: [{ id: 'variant', plugin: 'test.design', name: '变体' }] })
    const types = ['source', 'reference', 'uses', 'belongs', 'variant']
    const asset = detail({ id: 'chest', name: 'chest.md', format: 'doc', relations: {
      outgoing: [], incoming: types.map(type => relation({
        type, from: type, to: 'chest', target: summary({ id: type, name: type + '.png' })
      }))
    } })
    wrap(<CreationCanvas lib="lib1" workspaceId="asset-chest" asset={asset} />)
    await waitFor(() => expect(Array.from(document.querySelectorAll('[data-edge-id]'), e => e.textContent)).toEqual(labels))
  })

  it.each(['formats', 'ioRoutes'] as const)('keeps unsupported upstream files out of the inspector, schema and run via %s', async declaration => {
    const creator: CreatorInfo = {
      id: 'bowerbird.gen-model:generate', pluginName: 'Tripo3D', pluginId: 'bowerbird.gen-model', displayName: 'Tripo3D', params: {},
      inputs: declaration === 'formats' ? [{ role: 'image', formats: ['image'], required: false }] : [],
      ioRoutes: [{ id: 'image-to-3d', accepts: declaration === 'ioRoutes' ? [{ kind: 'image' }] : [], produces: 'model', modeLabel: 'Image to 3D' }]
    }
    const sources = [
      summary({ id: 'blend', name: 'chest_high.blend', format: 'unknown' }),
      summary({ id: 'doc', name: 'chest.md', format: 'doc' }),
      summary({ id: 'script', name: 'chest.model.ts', format: 'model-source' }),
      summary({ id: 'image', name: 'concept.png', format: 'image' })
    ]
    const asset = detail({ id: 'chest', name: 'chest.glb', format: 'model', relations: {
      outgoing: sources.map(target => relation({ from: 'chest', to: target.id, type: 'source', target })), incoming: []
    } })
    fakeApi.creators.list.mockResolvedValue({ creators: [creator] })
    fakeApi.creators.run.mockResolvedValue({ id: 'job', kind: 'create', status: 'done' })
    wrap(<CreationCanvas lib="lib1" workspaceId="asset-chest" asset={asset} />)
    const refs = await screen.findByTestId('inspector-refs')
    expect(refs.textContent).toContain('已连接参考图（1）')
    expect(refs.textContent).toContain('concept.png')
    expect(refs.textContent).not.toContain('chest')
    expect(document.querySelectorAll('[data-edge-id]')).toHaveLength(4)
    fireEvent.click(screen.getByRole('button', { name: '生成' }))
    await waitFor(() => expect(fakeApi.creators.run).toHaveBeenCalledWith('lib1', creator.id,
      expect.objectContaining({ inputs: [{ role: declaration === 'formats' ? 'image' : 'reference', id: 'image' }] })))
    expect(fakeApi.creators.schema).toHaveBeenLastCalledWith('lib1', creator.id, expect.objectContaining({ inputKinds: ['image'], inputCount: 1 }))
  })

  it('recovers old draft metadata without saving it or submitting a .blend file as a reference', async () => {
    const target = summary({ id: 'blend', name: 'chest_high.blend', format: 'unknown' })
    const asset = detail({ id: 'chest', name: 'chest.glb', format: 'model', relations: {
      outgoing: [relation({ from: 'chest', to: 'blend', type: 'variant', target })], incoming: []
    } })
    const board = buildBoardFromLineage('lib1', asset)
    const source = board.nodes.find(n => n.assetId === 'blend')!
    delete source.format
    source.imageUrl = fakeApi.assets.fileUrl('lib1', 'blend')
    board.edges[0]!.relType = 'source'
    board.nodes.find(n => n.isCenter)!.prompt = 'Make a chest'
    fakeApi.canvases.get.mockResolvedValue({ workspace: { id: 'asset-chest', ...board } })
    fakeApi.libraries.vocabulary.mockResolvedValue({ relationTypes: [{ id: 'variant', plugin: 'test.design', name: '变体' }] })
    fakeApi.creators.list.mockResolvedValue({ creators: [{
      id: 'bowerbird.gen-model:generate', pluginId: 'bowerbird.gen-model',
      inputs: [{ role: 'image', formats: ['image'] }, { role: 'model', formats: ['model'] }],
      ioRoutes: [{ accepts: [{ kind: 'text' }], produces: 'model' }]
    }] })
    fakeApi.creators.run.mockResolvedValue({ id: 'job', kind: 'create', status: 'done' })
    wrap(<CreationCanvas lib="lib1" workspaceId="asset-chest" asset={asset} />)
    await screen.findByText('变体')
    expect(screen.getByAltText(target.name).getAttribute('src')).toBe(fakeApi.assets.thumbnailUrl('lib1', target.id))
    expect(screen.queryByTestId('inspector-refs')).toBeNull()
    await act(async () => { window.dispatchEvent(new Event('pagehide')) })
    expect(fakeApi.canvases.put).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '生成' }))
    await waitFor(() => expect(fakeApi.creators.run).toHaveBeenCalledWith('lib1', 'bowerbird.gen-model:generate',
      expect.objectContaining({ inputs: [], params: expect.objectContaining({ prompt: 'Make a chest' }) })))
  })

  it('uses thumbnails for assets and replaces missing or failed previews with a format icon and filename', async () => {
    const sources = [
      summary({ id: 'blend', name: 'chest_high.blend', format: 'unknown' }),
      summary({ id: 'doc', name: 'chest.md', format: 'doc', thumbState: 'none' }),
      summary({ id: 'script', name: 'chest.model.ts', format: 'model-source', thumbState: 'failed' }),
      summary({ id: 'image', name: 'concept.png' })
    ]
    const asset = detail({ id: 'chest', name: 'chest.glb', format: 'model', relations: {
      outgoing: sources.map(target => relation({ from: 'chest', to: target.id, type: 'source', target })), incoming: []
    } })
    wrap(<CreationCanvas lib="lib1" workspaceId="asset-chest" asset={asset} />)
    await screen.findByTestId('creation-canvas')
    const tile = (id: string) => document.querySelector(`[data-node-id="asset:${id}"] .bb-cv-node-body`)!
    for (const id of ['chest', 'blend', 'image']) {
      expect(tile(id).querySelector('img')?.getAttribute('src')).toBe(fakeApi.assets.thumbnailUrl('lib1', id))
    }
    fireEvent.pointerDown(document.querySelector('[data-node-id="asset:blend"]')!)
    expect(screen.getByText('无法识别这个文件的格式，不能生成')).toBeTruthy()
    expect((screen.getByRole('button', { name: '生成' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.error(tile('blend').querySelector('img')!)
    for (const s of sources.slice(0, 3)) {
      expect(tile(s.id).querySelector('img')).toBeNull()
      expect(tile(s.id).querySelector('svg')).toBeTruthy()
      expect(tile(s.id).textContent).toBe(s.name)
    }
  })

  it('gets numbered candidates and job messages from the manifests, regardless of plugin id', () => {
    setLocale('en')
    setPluginTexts([translatedPlugin('test.art', imageManifest.bowerbird.l10n.en), translatedPlugin('test.mesh', modelManifest.bowerbird.l10n.en)])
    expect(pluginText('test.art', '概念原画 #3')).toBe('Concept art #3')
    expect(pluginText('test.art', '方案 #1')).toBe('Option #1')
    expect(pluginText('test.art', '正在调用 Model X（Example）…')).toBe('Calling Model X (Example)…')
    expect(pluginText('test.mesh', '模型 #2')).toBe('Model #2')
    expect(pluginText('test.mesh', 'Tripo 建模中 (1/2)…')).toBe('Generating Tripo model (1/2)…')
    expect(pluginText('third.party', '模型 #2')).toBe('模型 #2')
  })

  it.each(['prompt-ref', 'adapter-weight'] as const)('uses localized input names for %s connections and ports while submitting roles', async refControlMode => {
    setLocale('en')
    const creator = { ...GEN_IMAGE_CREATOR, pluginId: 'test.art', id: 'test.art:draw' }
    setPluginTexts([translatedPlugin(creator.pluginId, { 输入图: 'Base picture', 参考图: 'Guide picture' })])
    fakeApi.creators.list.mockResolvedValue({ creators: [creator] })
    fakeApi.creators.schema.mockResolvedValue({ schema: {}, refControlMode })
    fakeApi.creators.run.mockResolvedValue({ id: 'job', status: 'done' })
    const board = buildBlankBoard()
    board.nodes.push({ ...board.nodes[0]!, id: 'source', assetId: 'asset', format: 'image', title: 'Forest' })
    board.edges.push({ id: 'wire', from: 'source', to: 'n-start', relType: 'source' })
    fakeApi.canvases.get.mockResolvedValue({ workspace: { id: 'ws-test', ...board } })
    wrap(<CreationCanvas lib="lib1" workspaceId="ws-test" />)
    const refs = await screen.findByTestId('inspector-refs')
    if (refControlMode === 'adapter-weight') await within(refs).findByRole('slider')
    expect(refs.textContent).toContain('Guide picture')
    expect(refs.textContent).toContain('Forest')
    const port = screen.getByRole('button', { name: /Blank image .*input port/ })
    expect(port.title).toContain('Base picture')
    expect(port.title).toContain('Guide picture')
    expect(port.title).not.toMatch(/\b(input|reference)\b/)
    fireEvent.click(screen.getByRole('button', { name: 'Generate' }))
    await waitFor(() => expect(fakeApi.creators.run).toHaveBeenCalledWith('lib1', creator.id,
      expect.objectContaining({ inputs: [{ role: 'reference', id: 'asset' }] })))
  })

  it('shows the recorded input name when several roles accept the same file type', async () => {
    setLocale('en')
    setPluginTexts([translatedPlugin(GEN_IMAGE_CREATOR.pluginId, imageManifest.bowerbird.l10n.en)])
    const source = summary({ id: 'source', name: 'Forest.png', format: 'image' })
    const asset = detail({ id: 'target', name: 'Edited.png', format: 'image', relations: {
      outgoing: [relation({ from: 'target', to: 'source', type: 'source', role: 'input', target: source })], incoming: []
    } })
    fakeApi.creators.run.mockResolvedValue({ id: 'job', status: 'done' })
    wrap(<CreationCanvas lib="lib1" workspaceId="ws-test" asset={asset} />)
    const refs = await screen.findByTestId('inspector-refs')
    expect(within(refs).getByText('Input image')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Generate' }))
    await waitFor(() => expect(fakeApi.creators.run).toHaveBeenCalledWith('lib1', GEN_IMAGE_CREATOR.id,
      expect.objectContaining({ inputs: [{ role: 'input', id: source.id }] })))
  })

  it('keeps candidates and warnings in the generating plugin’s language after switching creators', async () => {
    setLocale('en')
    const other = { ...GEN_IMAGE_CREATOR, pluginId: 'test.other', id: 'test.other:generate', inputs: [], displayName: 'Other' }
    setPluginTexts([translatedPlugin(GEN_IMAGE_CREATOR.pluginId, imageManifest.bowerbird.l10n.en),
      translatedPlugin(other.pluginId, { '方案 #{n}': 'Different #{n}' })])
    fakeApi.creators.list.mockResolvedValue({ creators: [GEN_IMAGE_CREATOR, other] })
    fakeApi.creators.run.mockResolvedValue({ id: 'job', pluginId: GEN_IMAGE_CREATOR.pluginId, status: 'waiting-pick' })
    fakeApi.jobs.candidates.mockResolvedValue({ candidates: [{
      cid: 'one', label: '方案 #1', kind: 'image', mime: 'image/png', meta: { warnings: ['请求尺寸 1024x1024，网关返回 512x512'] }
    }] })
    wrap(<><CreationCanvas lib="lib1" workspaceId="ws-test" /><QuickLookHost /></>)
    fireEvent.change(await screen.findByLabelText('Generation prompt'), { target: { value: 'Forest' } })
    fireEvent.click(screen.getByRole('button', { name: 'Generate' }))
    await screen.findByText('Option #1')
    fireEvent.change(screen.getByLabelText('Generator'), { target: { value: other.id } })
    expect(screen.getByText('Option #1')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }))
    expect(await screen.findByText('Requested 1024x1024. The gateway returned 512x512.')).toBeTruthy()
  })

  it('localizes the declared static form when the dynamic form is unavailable', async () => {
    setLocale('en')
    const creator = { ...GEN_IMAGE_CREATOR, params: { properties: {
      surface: { type: 'string', title: '表面', enum: ['rough'], enumNames: ['粗糙'] }
    } } }
    setPluginTexts([translatedPlugin(creator.pluginId, { 表面: 'Surface', 粗糙: 'Rough' })])
    fakeApi.creators.list.mockResolvedValue({ creators: [creator] })
    wrap(<CreationCanvas lib="lib1" workspaceId="ws-test" />)
    const surface = await screen.findByLabelText('Surface')
    expect(within(surface).getByRole('option', { name: 'Rough' }).getAttribute('value')).toBe('rough')
  })

  it.each([['ja', 'キャンバス名', '生成'], ['ko', '캔버스 이름', '생성']] as const)('renders the canvas in %s', async (locale, title, generate) => {
    setLocale(locale)
    wrap(<CreationCanvas lib="lib1" workspaceId="ws-test" />)
    expect(await screen.findByLabelText(title)).toBeTruthy()
    expect(screen.getByRole('button', { name: generate })).toBeTruthy()
  })

  it('localizes the canvas, creator and server form without translating option values', async () => {
    setLocale('en')
    setPluginTexts([translatedPlugin(GEN_IMAGE_CREATOR.pluginId, {
      ...imageManifest.bowerbird.l10n.en, 生图与贴图: 'Image tools', 生成图片: 'Generate image', 画风: 'Style', 手绘: 'Hand-painted'
    })])
    fakeApi.creators.list.mockResolvedValue({ creators: [GEN_IMAGE_CREATOR, { ...GEN_IMAGE_CREATOR, id: 'other' }] })
    fakeApi.creators.schema.mockResolvedValue({ schema: { properties: {
      style: { type: 'string', title: '画风', enum: ['paint'], 'x-enumNames': ['手绘'] },
      kind: { type: 'string', title: '美术类型', enum: ['concept', 'sketch'], enumNames: ['概念原画', '结构线稿'] },
      background: { type: 'string', title: '背景 (background)', enum: ['opaque', 'transparent'], enumNames: ['不透明', '透明'], 'x-widget': 'segmented' }
    } } })
    wrap(<CreationCanvas lib="lib1" workspaceId="ws-test" />)
    const style = await screen.findByLabelText('Style')
    expect(within(style).getByRole('option', { name: 'Hand-painted' }).getAttribute('value')).toBe('paint')
    expect(within(screen.getByLabelText('Art type')).getByRole('option', { name: 'Construction sketch' }).getAttribute('value')).toBe('sketch')
    expect(screen.getByRole('radio', { name: 'Transparent' })).toBeTruthy()
    expect(screen.getByLabelText('Generator').textContent).toContain('Image tools · Generate image')
    expect(screen.getByRole('button', { name: 'Generate' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Templates' }))
    const canvas = screen.getByTestId('creation-canvas')
    expect(canvas.textContent).not.toMatch(/\p{Script=Han}/u)
    for (const el of canvas.querySelectorAll('input, textarea, [aria-label], [title]')) {
      expect(el.outerHTML).not.toMatch(/\p{Script=Han}/u)
    }
    expect(validateCustomSize('1000x1000')).toContain('multiples of 16')
  })

  it('gives only the canvas its own inspector and keeps the shell inspector for detail and browse', () => {
    expect(usesFullWorkspace('/canvas/ws-test')).toBe(true)
    expect(usesFullWorkspace('/asset/123')).toBe(false)
    expect(usesFullWorkspace('')).toBe(false)
  })

  it('starts from a Day-0 empty image node, switches real model schemas (2.6 / 1.5 / Diffusion), validates custom size, and supports delete + ⌘Z undo', async () => {
    answerServerForms()
    wrap(<CreationCanvas lib="lib1" workspaceId="ws-test" />)
    await screen.findByTestId('creation-canvas')

    // Default gpt-image-2.6-sunburst shows complexity + xhigh/max, NO input_fidelity, NO CFG/Seed
    expect(await screen.findByRole('radiogroup', { name: '复杂度 (complexity)' })).toBeTruthy()
    const qualitySelect = screen.getByLabelText('质量 (quality)') as HTMLSelectElement
    expect([...qualitySelect.options].map(o => o.value)).toEqual(['auto', 'low', 'medium', 'high', 'xhigh', 'max'])
    expect(screen.queryByRole('radiogroup', { name: /input_fidelity/ })).toBeNull()
    expect(screen.queryByLabelText('CFG')).toBeNull()

    // Custom size validation blocks generation on invalid dimensions (not multiple of 16)
    fireEvent.change(screen.getByLabelText('尺寸 (size)'), { target: { value: 'custom' } })
    const customInput = await screen.findByLabelText('自定义尺寸')
    fireEvent.change(customInput, { target: { value: '1000x1000' } })
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect((screen.getByRole('button', { name: '生成' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(customInput, { target: { value: '1536x1024' } })
    expect(screen.queryByRole('alert')).toBeNull()

    // Switch to Diffusion (flux-1.1-pro): CFG Scale, Seed, and Negative prompt appear; complexity disappears
    fireEvent.change(screen.getByLabelText('模型'), { target: { value: 'flux-1.1-pro' } })
    expect(await screen.findByLabelText('CFG')).toBeTruthy()
    expect(screen.getByLabelText('Seed')).toBeTruthy()
    expect(screen.getByLabelText('负向提示词')).toBeTruthy()
    expect(screen.queryByRole('radiogroup', { name: '复杂度 (complexity)' })).toBeNull()

    // Switch to gpt-image-1.5: quality has only auto/low/medium/high and NO complexity
    fireEvent.change(screen.getByLabelText('模型'), { target: { value: 'gpt-image-1.5' } })
    const q15 = await screen.findByLabelText('质量 (quality)') as HTMLSelectElement
    expect([...q15.options].map(o => o.value)).toEqual(['auto', 'low', 'medium', 'high'])
    expect(screen.queryByRole('radiogroup', { name: '复杂度 (complexity)' })).toBeNull()

    // Delete node and undo with Ctrl+Z / Cmd+Z
    expect(document.querySelectorAll('[data-node-id]').length).toBe(1)
    fireEvent.click(screen.getByRole('button', { name: '删除节点' }))
    expect(document.querySelectorAll('[data-node-id]').length).toBe(0)
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, metaKey: true })) })
    expect(document.querySelectorAll('[data-node-id]').length).toBe(1)

    expect(screen.queryByRole('button', { name: '新增分支' })).toBeNull()
  })

  it('loads only the active legacy graph and saves a single graph', async () => {
    const graph = buildBlankBoard()
    graph.nodes[0]!.title = 'Active graph'
    fakeApi.canvases.get.mockResolvedValue({ workspace: { activeVersionId: 'v2', versions: [
      { id: 'v1', ...buildBlankBoard() }, { id: 'v2', ...graph, finalized: true }
    ] } })
    const view = wrap(<CreationCanvas lib="lib1" workspaceId="ws-test" />)
    await screen.findByRole('button', { name: 'Active graph 输出端口' })
    fireEvent.change(screen.getByLabelText('画布名称'), { target: { value: 'Edited' } })
    view.unmount()
    await waitFor(() => expect(fakeApi.canvases.put).toHaveBeenCalled())
    const saved = fakeApi.canvases.put.mock.calls[0]![2]
    expect(saved.nodes).toMatchObject([{ title: 'Active graph' }])
    expect(saved).not.toHaveProperty('versions')
  })

  function restoreStagedBoard(leftovers: Record<string, unknown> = {}) {
    const board = buildBlankBoard()
    const node = board.nodes[0]!
    node.params = { ...node.params, ...leftovers }
    node.title = 'Concept'
    node.prompt = 'Polish the lock'
    node.jobStatus = 'waiting-pick'
    node.rounds = [{
      id: 'round-one', label: 'R1', jobId: 'parent', createdAt: '2026-01-01T00:00:00Z',
      candidates: ['one', 'two'].map(id => ({ id, jobId: 'parent', name: id, mime: 'image/png', url: '/candidate/' + id }))
    }]
    fakeApi.canvases.get.mockResolvedValue({ workspace: { id: 'ws-test', ...board } })
    fakeApi.creators.run.mockResolvedValue({ id: 'child', kind: 'create', status: 'done' })
    wrap(<><CreationCanvas lib="lib1" workspaceId="ws-test" /><QuickLookHost /></>)
  }

  it('opening Quick Look alone does not authorize picking the first slide', async () => {
    restoreStagedBoard()
    await screen.findByTestId('creation-canvas')
    fireEvent.keyDown(window, { key: ' ' })
    await screen.findByText('Concept · R1 #1')
    fireEvent.keyDown(document.body, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    fireEvent.click(screen.getByRole('button', { name: 'Concept 输出端口' }))
    fireEvent.click(screen.getByRole('button', { name: '衍生图片（参考编辑）' }))
    fireEvent.click(screen.getByRole('button', { name: '生成' }))
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: '先在「Concept」上选一张定稿' })))
    expect(fakeApi.jobs.pick).not.toHaveBeenCalled()
    expect(fakeApi.creators.run).not.toHaveBeenCalled()
  })

  it('picks the active candidate from the card after switching the preview to the second image', async () => {
    fakeApi.jobs.pick.mockResolvedValue({ assets: [summary({ id: 'picked', name: 'picked.png' })] })
    restoreStagedBoard()
    fireEvent.click(await screen.findByRole('button', { name: '预览候选 #2' }))
    await screen.findByText('Concept · R1 #2')
    fireEvent.keyDown(document.body, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    const card = within(document.querySelector<HTMLElement>('[data-node-id="n-start"]')!)
    fireEvent.click(card.getByRole('button', { name: '定稿' }))
    await waitFor(() => expect(fakeApi.jobs.pick).toHaveBeenCalledWith('lib1', 'parent', { cids: ['two'], discardOthers: false }))
    expect(card.queryByRole('button', { name: '定稿' })).toBeNull()
  })

  it.each([true, false])('replaces a non-center asset and confirms only without overwrite protection (%s)', async protectsOverwrite => {
    vi.mocked(versionStoreApi.get).mockResolvedValue({ status: { protectsOverwrite } } as never)
    const ask = vi.spyOn(dialogs, 'confirm').mockResolvedValue(true)
    const board = buildBlankBoard()
    const node = board.nodes[0]!
    node.isCenter = false
    node.finalizedHere = true
    node.format = 'image'
    node.assetId = 'center'
    node.rounds = [{ id: 'r1', jobId: 'job', label: 'R1', createdAt: '2026-01-01T00:00:00Z', candidates: [
      { id: 'one', jobId: 'job', name: 'Concept', mime: 'image/png', url: '/candidate/one' },
      { id: 'two', jobId: 'job', name: 'Variant', mime: 'image/png', url: '/candidate/two' }
    ] }]
    fakeApi.canvases.get.mockResolvedValue({ workspace: { id: 'ws-test', ...board } })
    fakeApi.jobs.pick.mockResolvedValue({ assets: [summary({ id: 'center', name: 'concept.png' })] })
    wrap(<CreationCanvas lib="lib1" workspaceId="ws-test" />)
    await screen.findByTestId('creation-canvas')
    const pick = within(document.querySelector<HTMLElement>('[data-node-id]')!).getByRole('button', { name: '定稿' })
    fireEvent.click(pick)
    await waitFor(() => expect(fakeApi.jobs.pick).toHaveBeenCalledWith('lib1', 'job', {
      cids: ['one'], replaceAssetId: 'center', discardOthers: false
    }))
    expect(ask).toHaveBeenCalledTimes(protectsOverwrite ? 0 : 1)
    expect((await screen.findAllByText('当前 v2')).length).toBeGreaterThan(0)
    fakeApi.assets.versions.mockResolvedValue({ versions: [{}, { hash: 'abc', hasContent: true }, {}] })
    fireEvent.click(screen.getByRole('button', { name: '定稿候选 #2' }))
    await screen.findAllByText('当前 v3')
    expect(ask).toHaveBeenCalledTimes(protectsOverwrite ? 0 : 2)
    expect(screen.getAllByText('曾是 v2').length).toBeGreaterThan(0)
  })

  it('offers a separate registration when the center extension differs', async () => {
    const board = buildBlankBoard()
    Object.assign(board.nodes[0]!, { assetId: 'photo', format: 'image', isCenter: true,
      rounds: [{ id: 'r', jobId: 'job', label: 'R1', candidates: [{ id: 'one', jobId: 'job', kind: 'image', name: 'one', url: '/one' }] }] })
    fakeApi.canvases.get.mockResolvedValue({ workspace: board })
    fakeApi.jobs.pick.mockRejectedValueOnce(Object.assign(new Error('PNG / JPG'), { details: { reason: 'candidate-format' } }))
    fakeApi.relations.add.mockResolvedValue({})
    wrap(<CreationCanvas lib="lib1" workspaceId="ws-test" />)
    fireEvent.click(await within(await screen.findByTestId('canvas-inspector')).findByRole('button', { name: '定稿' }))
    fireEvent.click(await screen.findByRole('button', { name: '改为登记新资产' }))
    await waitFor(() => expect(fakeApi.relations.add).toHaveBeenCalledWith('lib1', 'picked', { type: 'source', to: 'photo' }))
    expect(fakeApi.jobs.pick).toHaveBeenLastCalledWith('lib1', 'job', { cids: ['one'], discardOthers: false })
    expect(document.querySelectorAll('[data-node-id]')).toHaveLength(2)
  })

  it('shows the exact overwrite refusal once and keeps the candidate available', async () => {
    const board = buildBlankBoard()
    const node = board.nodes[0]!
    node.assetId = 'imported'
    node.format = 'image'
    node.isCenter = true
    node.rounds = [{ id: 'r1', jobId: 'job', label: 'R1', createdAt: '2026-01-01T00:00:00Z', candidates: [
      { id: 'one', jobId: 'job', name: 'Concept', mime: 'image/png', url: '/candidate/one' }
    ] }]
    fakeApi.canvases.get.mockResolvedValue({ workspace: board })
    fakeApi.jobs.pick.mockRejectedValue(new Error('Cannot save the current file'))
    wrap(<CreationCanvas lib="lib1" workspaceId="ws-test" />)
    await screen.findByTestId('creation-canvas')
    const card = within(document.querySelector<HTMLElement>('[data-node-id]')!)
    fireEvent.click(card.getByRole('button', { name: '定稿' }))
    await waitFor(() => expect(toast).toHaveBeenCalledWith({ kind: 'error', title: 'Cannot save the current file' }))
    expect(fakeApi.jobs.pick).toHaveBeenCalledTimes(1)
    expect(card.getByRole('button', { name: '定稿' })).toBeTruthy()
  })

  it('edits the exact unpicked filmstrip candidate after finalizing it', async () => {
    restoreStagedBoard()
    fireEvent.click(await screen.findByRole('button', { name: '预览候选 #1' }))
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    expect(await screen.findByText('Concept · R1 #2')).toBeTruthy()
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '局部编辑' }))
    const modal = within(await screen.findByTestId('local-edit-modal'))
    const img = modal.getByRole('img') as HTMLImageElement
    expect(img.getAttribute('src')).toBe('/candidate/two')
    Object.defineProperty(img, 'naturalWidth', { value: 32 })
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValueOnce(null)
    fireEvent.load(img)
    fireEvent.click(modal.getByRole('button', { name: '应用标记并生成' }))
    await waitFor(() => expect(fakeApi.creators.run).toHaveBeenCalledWith('lib1', GEN_IMAGE_CREATOR.id,
      expect.objectContaining({ inputs: [{ role: 'base', id: 'picked' }] })))
    expect(fakeApi.jobs.pick).toHaveBeenCalledWith('lib1', 'parent', { cids: ['two'], discardOthers: false })
    expect(fakeApi.jobs.pick.mock.invocationCallOrder[0]).toBeLessThan(fakeApi.creators.run.mock.invocationCallOrder[0]!)
  })

  it('generates from the active upstream candidate inside the prompt, arranges the graph and explicitly disconnects the selected edge', async () => {
    restoreStagedBoard()
    fireEvent.click(await screen.findByRole('button', { name: '预览候选 #2' }))
    expect(await screen.findByText('Concept · R1 #2')).toBeTruthy()
    fireEvent.keyDown(document.body, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    fireEvent.click(screen.getByRole('button', { name: 'Concept 输出端口' }))
    fireEvent.click(screen.getByRole('button', { name: '衍生图片（参考编辑）' }))
    fakeApi.creators.run.mockResolvedValueOnce({ id: 'child', kind: 'create', status: 'waiting-pick' })
    fakeApi.jobs.candidates.mockResolvedValue({ candidates: [{ cid: 'derived', label: 'Derived', kind: 'image', mime: 'image/png' }] })
    const prompt = screen.getByLabelText('生成提示词')
    prompt.focus()
    fireEvent.keyDown(prompt, { key: 'Enter', metaKey: true })
    await waitFor(() => expect(fakeApi.creators.run).toHaveBeenCalledWith('lib1', GEN_IMAGE_CREATOR.id,
      expect.objectContaining({ inputs: [{ role: 'reference', id: 'picked' }] })))
    expect(fakeApi.jobs.pick).toHaveBeenCalledWith('lib1', 'parent', { cids: ['two'], discardOthers: false })
    expect(fakeApi.jobs.pick.mock.invocationCallOrder[0]).toBeLessThan(fakeApi.creators.run.mock.invocationCallOrder[0]!)
    const minimap = within(screen.getByRole('group', { name: '画布缩略图' }))
    fireEvent.click(screen.getByRole('button', { name: '整理布局' }))
    const x = (name: string) => Number(minimap.getByRole('button', { name }).getAttribute('x'))
    expect(x('衍生概念图')).toBeGreaterThan(x('Concept'))
    const edge = document.querySelector('[data-edge-id]')!
    fireEvent.click(edge)
    expect(edge.getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('button', { name: '断开连线' })).toBeTruthy()
    fireEvent.keyDown(window, { key: 'Delete' })
    expect(document.querySelector('[data-edge-id]')).toBeNull()
    expect(document.querySelectorAll('[data-node-id]')).toHaveLength(2)
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
    expect(document.querySelector('[data-edge-id]')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '预览候选 #1' }))
    fireEvent.keyDown(document.body, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    const changedNode = document.querySelector('[data-node-id][data-outdated]')!
    expect(changedNode).toBeTruthy()
    fireEvent.pointerDown(changedNode)
    fireEvent.click(within(changedNode as HTMLElement).getByRole('button', { name: '同步重出' }))
    await waitFor(() => expect(fakeApi.creators.run).toHaveBeenLastCalledWith('lib1', GEN_IMAGE_CREATOR.id,
      expect.objectContaining({ inputs: [{ role: 'reference', id: 'picked' }] })))
  })

  describe('a request carries only what the current model\'s form declares (ADR-112)', () => {
    const generate = async (calls: number) => {
      fireEvent.click(screen.getByRole('button', { name: '生成' }))
      await waitFor(() => expect(fakeApi.creators.run).toHaveBeenCalledTimes(calls))
      await waitFor(() => expect((screen.getByRole('button', { name: '生成' }) as HTMLButtonElement).disabled).toBe(false))
    }
    const pick = (group: string, option: string) => within(screen.getByRole('radiogroup', { name: group })).getByRole('radio', { name: option })

    it('leaves the previous model\'s settings out after a switch and brings them back with their model', async () => {
      answerServerForms()
      fakeApi.creators.run.mockResolvedValue({ id: 'job', kind: 'create', status: 'done' })
      wrap(<CreationCanvas lib="lib1" workspaceId="ws-test" />)
      await screen.findByTestId('creation-canvas')
      fireEvent.change(screen.getByLabelText('生成提示词'), { target: { value: 'a wide banner' } })

      // Nano Banana 3 has a picture ratio and a size tier of its own
      fireEvent.change(await screen.findByLabelText('模型'), { target: { value: NB3 } })
      fireEvent.change(await screen.findByLabelText('画幅 (aspect_ratio)'), { target: { value: '21:9' } })
      fireEvent.click(pick('清晰度 (image_size)', '2K'))
      await generate(1)
      expect(sentParams()).toMatchObject({ model: NB3, prompt: 'a wide banner', aspect: '21:9', res: '2k' })
      expect(sentParams()).not.toHaveProperty('background')
      // this model's form omits the GPT-specific fields
      for (const key of ['size', 'quality', 'outputFormat']) expect(sentParams()).not.toHaveProperty(key)

      // switched to GPT: the size the form shows is the size asked for, the ratio and tier stay behind
      fireEvent.change(screen.getByLabelText('模型'), { target: { value: GPT26 } })
      fireEvent.change(await screen.findByLabelText('尺寸 (size)'), { target: { value: '1536x1024' } })
      await generate(2)
      expect(sentParams()).toMatchObject({ model: GPT26, size: '1536x1024' })
      for (const key of ['quality', 'outputFormat', 'n']) expect(sentParams()).not.toHaveProperty(key)
      for (const key of ['res', 'aspect']) expect(sentParams()).not.toHaveProperty(key)

      // switched back: the node kept them, the form shows them again and they go out again
      fireEvent.change(screen.getByLabelText('模型'), { target: { value: NB3 } })
      expect((await screen.findByLabelText('画幅 (aspect_ratio)') as HTMLSelectElement).value).toBe('21:9')
      expect(pick('清晰度 (image_size)', '2K').getAttribute('aria-checked')).toBe('true')
      await generate(3)
      expect(sentParams()).toMatchObject({ model: NB3, aspect: '21:9', res: '2k' })
      expect(sentParams()).not.toHaveProperty('size')
    })

    it('does not show or block on a setting that only the previous model\'s form had', async () => {
      answerServerForms()
      fakeApi.creators.run.mockResolvedValue({ id: 'job', kind: 'create', status: 'done' })
      wrap(<CreationCanvas lib="lib1" workspaceId="ws-test" />)
      await screen.findByTestId('creation-canvas')
      fireEvent.change(screen.getByLabelText('生成提示词'), { target: { value: 'a sticker' } })
      // GIF on the GPT form brings its frame fields, and rules out a transparent background there
      fireEvent.change(await screen.findByLabelText('格式 (output_format)'), { target: { value: 'gif' } })
      expect(screen.getByText('GIF 帧数')).toBeTruthy()
      fireEvent.click(pick('背景 (background)', '透明'))
      expect(screen.getByText('透明背景需要输出格式为 PNG 或 WebP。')).toBeTruthy()
      expect((screen.getByRole('button', { name: '生成' }) as HTMLButtonElement).disabled).toBe(true)

      // Nano Banana 3 has no output format to change: nothing of it is shown, and nothing of it stops the run
      fireEvent.change(screen.getByLabelText('模型'), { target: { value: NB3 } })
      await screen.findByLabelText('画幅 (aspect_ratio)')
      expect(screen.queryByText('GIF 帧数')).toBeNull()
      expect(screen.queryByText('透明背景需要输出格式为 PNG 或 WebP。')).toBeNull()
      await generate(1)
      expect(sentParams()).toMatchObject({ model: NB3, background: 'transparent' })
      expect(sentParams()).not.toHaveProperty('outputFormat')
    })

    it('hides a follow-up control whose field the new form does not declare', async () => {
      answerServerForms()
      fakeApi.creators.run.mockResolvedValue({ id: 'job', kind: 'create', status: 'done' })
      wrap(<CreationCanvas lib="lib1" workspaceId="ws-test" />)
      await screen.findByTestId('creation-canvas')
      fireEvent.change(screen.getByLabelText('生成提示词'), { target: { value: 'a castle' } })
      fireEvent.change(await screen.findByLabelText('尺寸 (size)'), { target: { value: 'custom' } })
      fireEvent.change(await screen.findByLabelText('自定义尺寸'), { target: { value: '1000x1000' } })
      expect(await screen.findByRole('alert')).toBeTruthy()

      // the Diffusion form has a size but no custom size: the field, its value and its check are not this form's
      fireEvent.change(screen.getByLabelText('模型'), { target: { value: FLUX } })
      await screen.findByLabelText('CFG')
      expect(screen.queryByLabelText('自定义尺寸')).toBeNull()
      expect(screen.queryByRole('alert')).toBeNull()
      await generate(1)
      expect(sentParams()).toMatchObject({ model: FLUX, size: 'custom' })
      expect(sentParams()).not.toHaveProperty('customSize')
    })

    it('still cuts by the form it already has when asking for it again fails', async () => {
      answerServerForms()
      fakeApi.creators.run.mockResolvedValue({ id: 'job', kind: 'create', status: 'done' })
      wrap(<CreationCanvas lib="lib1" workspaceId="ws-test" />)
      await screen.findByTestId('creation-canvas')
      fireEvent.change(screen.getByLabelText('生成提示词'), { target: { value: 'a wide banner' } })
      fireEvent.change(await screen.findByLabelText('模型'), { target: { value: NB3 } })
      await screen.findByLabelText('画幅 (aspect_ratio)')
      // the form is in the cache but stale (tests keep nothing fresh), and the server stops answering
      fakeApi.creators.schema.mockRejectedValue(new Error('server down'))
      await generate(1)
      expect(fakeApi.creators.schema).toHaveBeenLastCalledWith('lib1', GEN_IMAGE_CREATOR.id, { model: NB3, inputKinds: [], inputCount: 0 })
      expect(sentParams()).toMatchObject({ model: NB3, prompt: 'a wide banner' })
      for (const key of ['size', 'quality', 'outputFormat']) expect(sentParams()).not.toHaveProperty(key)
    })

    it('cuts a local edit down to the form of the edit it sends, and keeps the canvas\'s own keys', async () => {
      answerServerForms()
      restoreStagedBoard({ model: GPT26, size: '1024x1024', res: '8k', aspect: '21:9', kind: 'turnaround', grid: '2x2' })
      fireEvent.click(await screen.findByRole('button', { name: '预览候选 #1' }))
      fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '局部编辑' }))
      const modal = within(await screen.findByTestId('local-edit-modal'))
      const img = modal.getByRole('img') as HTMLImageElement
      Object.defineProperty(img, 'naturalWidth', { value: 32 })
      vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValueOnce(null)
      fireEvent.load(img)
      fireEvent.click(modal.getByRole('button', { name: '应用标记并生成' }))
      await waitFor(() => expect(fakeApi.creators.run).toHaveBeenCalledWith('lib1', GEN_IMAGE_CREATOR.id,
        expect.objectContaining({ inputs: [{ role: 'base', id: 'picked' }] })))
      // asked as the edit it is: one picture in, whatever is wired to the node
      expect(fakeApi.creators.schema).toHaveBeenCalledWith('lib1', GEN_IMAGE_CREATOR.id, { model: GPT26, inputKinds: ['image'], inputCount: 1 })
      expect(sentParams()).toMatchObject({ model: GPT26, prompt: 'Polish the lock', size: '1024x1024', kind: 'turnaround', grid: '2x2' })
      for (const key of ['res', 'aspect']) expect(sentParams()).not.toHaveProperty(key)
    })

    it('sends the node as it is when the server cannot say what the form is', async () => {
      // beforeEach leaves the schema request failing: the inspector shows its local stand-in form
      restoreStagedBoard({ model: GPT26, size: '1024x1024', res: '2k', aspect: '21:9' })
      await screen.findByRole('button', { name: '预览候选 #1' })
      fireEvent.click(screen.getByRole('button', { name: '再出一轮' }))
      await waitFor(() => expect(fakeApi.creators.run).toHaveBeenCalledTimes(1))
      expect(sentParams()).toMatchObject({ model: GPT26, res: '2k', aspect: '21:9', size: '1024x1024' })
    })
  })

  it.each(['neighbor', 'library'])('derives from a %s on a separate connected node', async origin => {
    const input = summary({ id: 'ref', name: 'manual.jpg', format: 'image' })
    const asset = detail({ id: 'main', name: 'main.png', relations: { incoming: [],
      outgoing: [relation({ type: 'source', from: 'main', to: input.id, target: input })] } })
    fakeApi.creators.run.mockResolvedValue({ id: 'newJob', status: 'waiting-pick' })
    fakeApi.jobs.candidates.mockResolvedValue({ candidates: [{ cid: 'one', kind: 'image', label: 'one' }] })
    wrap(<CreationCanvas lib="lib1" workspaceId="ws-test" asset={origin === 'neighbor' ? asset : undefined} />)
    await screen.findByTestId('creation-canvas')
    if (origin === 'library') {
      vi.spyOn(picker, 'pickAsset').mockResolvedValue(input)
      fireEvent.click(screen.getByRole('button', { name: '从资产库添加' }))
      await screen.findByRole('button', { name: 'manual.jpg 输出端口' })
    } else fireEvent.pointerDown(document.querySelector('[data-node-id="asset:ref"]')!)
    fireEvent.change(screen.getByLabelText('生成提示词'), { target: { value: 'ink' } })
    fireEvent.click(screen.getByRole('button', { name: '生成' }))
    await waitFor(() => expect(fakeApi.creators.run).toHaveBeenCalledWith('lib1', GEN_IMAGE_CREATOR.id,
      expect.objectContaining({ inputs: [{ role: 'reference', id: 'ref' }] })))
    fireEvent.click(await within(screen.getByTestId('canvas-inspector')).findByRole('button', { name: '定稿' }))
    await waitFor(() => expect(fakeApi.jobs.pick).toHaveBeenCalledWith('lib1', 'newJob', { cids: ['one'], discardOthers: false }))
    expect(document.querySelectorAll('[data-node-id]')).toHaveLength(3)
  })

  it('keeps a discarded center and filters discarded neighbors', () => {
    const discarded = { by: 'user:test', at: new Date().toISOString() }
    const asset = detail({ id: 'main', name: 'main.png', discarded, relations: { incoming: [], outgoing: [
      relation({ from: 'main', to: 'discarded', type: 'source', target: summary({ id: 'discarded', name: 'old.png', discarded: true }) })
    ] } })
    expect(buildBoardFromLineage('lib1', asset).nodes).toMatchObject([{ isCenter: true, discarded: true }])
  })

  it('copies parameters and connects the original asset without sharing its identity', async () => {
    const asset = detail({ id: 'original', name: 'original.png', format: 'image' })
    const view = wrap(<CreationCanvas lib="lib1" workspaceId="asset-original" asset={asset} />)
    await screen.findByTestId('creation-canvas')
    fireEvent.keyDown(window, { key: 'd', ctrlKey: true })
    await waitFor(() => expect(document.querySelectorAll('[data-node-id]')).toHaveLength(2))
    view.unmount()
    await waitFor(() => expect(fakeApi.canvases.put).toHaveBeenCalled())
    const board = fakeApi.canvases.put.mock.calls.at(-1)![2]
    expect(board.nodes[1].assetId).toBeUndefined()
    expect(board.edges[0]).toMatchObject({ from: 'asset:original', to: board.nodes[1].id })
  })

  it.each([true, false])('never picks a default downstream input (existing asset %s)', async existing => {
    const board = buildBlankBoard()
    const target = board.nodes[0]!
    board.nodes.push({ ...target, id: 'up', title: 'A', assetId: existing ? 'current' : undefined, format: 'image',
      rounds: [{ id: 'r', jobId: 'parent', label: 'R1', createdAt: '', activeCandidateId: existing ? 'one' : undefined,
        candidates: [{ id: 'one', name: 'one', jobId: 'parent', url: '/one', mime: 'image/png' }] }] })
    board.edges.push({ id: 'e', from: 'up', to: target.id, relType: 'source' })
    fakeApi.canvases.get.mockResolvedValue({ workspace: board })
    fakeApi.creators.run.mockResolvedValue({ id: 'job', status: 'done' })
    wrap(<CreationCanvas lib="lib1" workspaceId="ws-test" />)
    fireEvent.click(await screen.findByRole('button', { name: '生成' }))
    if (existing) {
      await waitFor(() => expect(fakeApi.creators.run).toHaveBeenCalledWith('lib1', GEN_IMAGE_CREATOR.id,
        expect.objectContaining({ inputs: [{ role: 'reference', id: 'current' }] })))
      expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: expect.stringContaining('现在的内容（v2）') }))
    } else {
      await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: '先在「A」上选一张定稿' })))
      expect(fakeApi.creators.run).not.toHaveBeenCalled()
    }
    expect(fakeApi.jobs.pick).not.toHaveBeenCalled()
  })

  it('keeps a historical choice as a candidate reference, without overwriting the source', async () => {
    const board = buildBlankBoard()
    const target = board.nodes[0]!
    board.nodes.push({ ...target, id: 'up', title: 'A', assetId: 'current', format: 'image',
      rounds: [{ id: 'r', jobId: 'parent', label: 'R1', createdAt: '', activeCandidateId: 'one',
        candidates: [{ id: 'one', name: 'one', jobId: 'parent', url: '/one', mime: 'image/png',
          pickedAssetId: 'current', pickedVersion: 1, picked: false }] }] })
    board.edges.push({ id: 'e', from: 'up', to: target.id, relType: 'source' })
    fakeApi.canvases.get.mockResolvedValue({ workspace: board })
    fakeApi.creators.run.mockResolvedValue({ id: 'job', status: 'done' })
    wrap(<CreationCanvas lib="lib1" workspaceId="ws-test" />)
    fireEvent.click(await screen.findByRole('button', { name: '生成' }))
    await waitFor(() => expect(fakeApi.creators.run).toHaveBeenCalledWith('lib1', GEN_IMAGE_CREATOR.id,
      expect.objectContaining({ inputs: [{ role: 'reference', candidateRef: { jobId: 'parent', cid: 'one' } }] })))
    expect(fakeApi.jobs.pick).not.toHaveBeenCalled()
  })

  it('reconciles another tab’s pick and offers recovery for its trashed asset', async () => {
    restoreStagedBoard()
    await screen.findByTestId('creation-canvas')
    fakeApi.jobs.candidates.mockResolvedValue({ candidates: [{ cid: 'one', pickedAssetId: 'other-tab', current: true }] })
    fakeApi.jobs.pick.mockRejectedValue(Object.assign(new Error('gone'), { status: 404 }))
    fakeApi.trash.list.mockResolvedValue({ items: [{ id: 'trash', assetId: 'other-tab' }] })
    fakeApi.trash.restore.mockResolvedValue({})
    fireEvent.click(screen.getByRole('button', { name: '定稿候选 #2' }))
    await screen.findByText('这个节点的资产在回收站里')
    expect(fakeApi.jobs.pick).toHaveBeenCalledWith('lib1', 'parent', expect.objectContaining({ replaceAssetId: 'other-tab' }))
    expect(screen.getByRole('button', { name: '改为登记新资产' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '恢复' }))
    await waitFor(() => expect(fakeApi.trash.restore).toHaveBeenCalledWith('lib1', 'trash', false))
  })

  it('uploads a dropped file in the active library folder and persists its world position on navigation', async () => {
    fakeApi.assets.register.mockResolvedValue({ asset: { id: 'upload', name: 'concept.png', format: 'image' } })
    fakeApi.creators.run.mockResolvedValue({ id: 'derived', status: 'done' })
    const view = wrap(<CreationCanvas lib="lib1" workspaceId="ws-test" folder="props" />)
    await screen.findByTestId('creation-canvas')
    const stage = document.querySelector('.bb-cv-stage')!
    const event = new Event('drop', { bubbles: true })
    const file = new File(['image'], 'concept.png', { type: 'image/png' })
    Object.defineProperties(event, { dataTransfer: { value: { files: [file] } }, clientX: { value: 240 }, clientY: { value: 180 } })
    fireEvent(stage, event)
    await screen.findByRole('button', { name: 'concept.png 输出端口' })
    fireEvent.click(screen.getByRole('button', { name: '生成' }))
    await waitFor(() => expect(fakeApi.creators.run).toHaveBeenCalledWith('lib1', GEN_IMAGE_CREATOR.id,
      expect.objectContaining({ inputs: [{ role: 'reference', id: 'upload' }] })))
    expect(fakeApi.assets.register).toHaveBeenCalledWith('lib1', { folder: 'props', name: 'concept.png', onConflict: 'keep-both' }, file)
    view.unmount()
    await waitFor(() => expect(fakeApi.canvases.put).toHaveBeenCalledWith('lib1', 'ws-test', expect.objectContaining({
      nodes: expect.arrayContaining([expect.objectContaining({ assetId: 'upload', x: 208, y: 152 })])
    })))
  })

  it('runs a real generation job (delivery: pick), hydrates waiting-pick candidates, and picks into library', async () => {
    fakeApi.creators.run.mockResolvedValue({ id: 'job-1', kind: 'create', status: 'waiting-pick', progress: 1, message: '已生成 2 张候选' })
    fakeApi.jobs.candidates.mockResolvedValue({
      candidates: [
        { cid: 'c1', label: '候选 1', mime: 'image/png', kind: 'image', meta: { width: 1024, height: 1024 } },
        { cid: 'c2', label: '候选 2', mime: 'image/png', kind: 'image', meta: { width: 1024, height: 1024 } }
      ]
    })
    fakeApi.jobs.pick.mockResolvedValue({
      job: { id: 'job-1', kind: 'create', status: 'done' },
      assets: [{ id: 'asset-new-1', name: 'concept.png' }]
    })

    wrap(<CreationCanvas lib="lib1" workspaceId="ws-test" />)
    await screen.findByTestId('creation-canvas')

    const scroll = screen.getByTestId('canvas-inspector').querySelector('.bb-cv-inspector-scroll')!
    scroll.scrollTop = 300
    fireEvent.change(screen.getByLabelText('生成提示词'), { target: { value: '一只赛博朋克机械猫头鹰，概念设定图' } })
    fireEvent.click(screen.getByRole('button', { name: '生成' }))

    await waitFor(() => expect(fakeApi.creators.run).toHaveBeenCalledWith(
      'lib1',
      'bowerbird.gen-image:generate',
      expect.objectContaining({ delivery: 'pick', params: expect.objectContaining({ prompt: '一只赛博朋克机械猫头鹰，概念设定图' }) })
    ))

    await screen.findByText('候选 #1')
    const pickButtons = within(scroll as HTMLElement).getAllByRole('button', { name: '定稿' })
    expect(scroll.scrollTop).toBe(0)
    expect(scroll.firstElementChild?.contains(pickButtons[0]!)).toBe(true)
    fireEvent.click(pickButtons[0]!)

    await waitFor(() => expect(fakeApi.jobs.pick).toHaveBeenCalledWith(
      'lib1',
      'job-1',
      expect.objectContaining({ cids: ['c1'], discardOthers: false })
    ))
  })
})

describe('Settings · optionalBuiltin plugins & 4-step diagnostics', () => {
  const genModelPlugin: PluginInfo = {
    id: 'bowerbird.gen-model',
    packageName: '@bowerbird/plugin-gen-model',
    version: '0.1.0',
    displayName: 'Tripo3D MCP',
    builtin: true,
    optionalBuiltin: true,
    hasDiagnose: true,
    status: 'enabled',
    contributes: ['creators'],
    formats: [],
    hasWeb: false,
    settings: {
      type: 'object',
      properties: {
        transport: { type: 'string', title: '连接方式', enum: ['mcp-stdio', 'mcp-http'], scope: 'machine', default: 'mcp-stdio' },
        apiKey: { type: 'string', title: 'Tripo API Key', writeOnly: true, scope: 'machine' }
      }
    },
    missingTools: [],
    consecutiveFailures: null,
    update: null,
    source: 'builtin'
  }

  it('shows toggle switch for optionalBuiltin plugins and renders 4-step diagnostics with remediationCmd', async () => {
    const report: DiagnosticReport = {
      state: 'missing-dependency',
      summary: '缺少 uvx 运行器',
      steps: [
        { id: 'config', label: '1. 配置完整性', status: 'pass', detail: '本机 MCP 命令：uvx tripo-mcp' },
        { id: 'runtime', label: '2. 本机运行环境', status: 'fail', detail: '未找到 uvx', remediationCmd: 'brew install uv' },
        { id: 'handshake', label: '3. MCP 握手与工具列表', status: 'skipped', detail: '等待运行环境就绪' },
        { id: 'auth', label: '4. 凭据检查', status: 'pass', detail: '已配置本机 Tripo API Key' }
      ],
      discoveredTools: [{ name: 'multiview_to_model', role: '四视图生 3D' }]
    }
    fakeApi.plugins.list.mockResolvedValue({ plugins: [genModelPlugin] })
    fakeApi.plugins.machineSettings.mockResolvedValue({ values: { transport: 'mcp-stdio', apiKey: { set: true } }, schema: null })
    fakeApi.plugins.librarySettings.mockResolvedValue({ values: {}, schema: null })
    fakeApi.plugins.diagnose.mockResolvedValue(report)

    wrap(<SettingsPage />, '/libraries/lib1/settings/plugins')
    expect(await screen.findByText('可选内置')).toBeTruthy()
    expect(screen.getByRole('switch', { name: '启用 Tripo3D MCP' })).toBeTruthy()

    cleanup()
    wrap(<SettingsPage />, '/libraries/lib1/settings/bowerbird.gen-model')
    const diagBtn = await screen.findByRole('button', { name: '立即检测' })
    fireEvent.click(diagBtn)

    await screen.findByText('brew install uv')
    expect(screen.getByText('1. 配置完整性')).toBeTruthy()
    expect(screen.getByText(/multiview_to_model/)).toBeTruthy()
  })
})

describe('Settings · model list pulled from the gateway (ADR-111)', () => {
  const genImagePlugin: PluginInfo = {
    id: 'bowerbird.gen-image',
    packageName: '@bowerbird/plugin-gen-image',
    version: '0.2.0',
    displayName: '生图与贴图',
    builtin: true,
    optionalBuiltin: true,
    hasDiagnose: false,
    status: 'enabled',
    contributes: ['creators'],
    formats: [],
    hasWeb: false,
    settings: {
      type: 'object',
      properties: {
        profiles: {
          type: 'array', title: '生图网关配置', scope: 'machine',
          items: { type: 'object', properties: { id: { type: 'string' }, apiKey: { type: 'string', writeOnly: true, scope: 'machine' } } }
        }
      }
    },
    missingTools: [],
    consecutiveFailures: null,
    update: null,
    source: 'builtin'
  }
  const profile = { id: 'google', name: 'Google', protocol: 'google-gemini', baseUrl: 'https://generativelanguage.example/v1beta', apiKey: { set: true }, models: ['gemini-2.5-flash-image'] }
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
  const modelsInput = () => screen.getByLabelText(/可用模型/) as HTMLInputElement

  beforeEach(() => {
    vi.mocked(apiFetch).mockClear()
    fakeApi.plugins.list.mockResolvedValue({ plugins: [genImagePlugin] })
    fakeApi.plugins.machineSettings.mockResolvedValue({ values: { profiles: [profile] }, schema: null })
    fakeApi.plugins.librarySettings.mockResolvedValue({ values: {}, schema: null })
    fakeApi.plugins.putMachineSettings.mockResolvedValue({ values: {} })
  })

  it('asks the plugin for the list, lets models be picked by clicking, and saves them with the gateway', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce(json({
      ok: true, message: '拉到 2 个出图模型（后端共列出 3 个模型）',
      models: ['gemini-2.5-flash-image', 'gemini-nano-banana-3'], others: ['gemini-2.5-pro']
    }))
    wrap(<SettingsPage />, '/libraries/lib1/settings/bowerbird.gen-image')
    fireEvent.click(await screen.findByRole('button', { name: '拉取模型清单' }))

    const list = await screen.findByTestId('fetched-models')
    expect(apiFetch).toHaveBeenCalledTimes(1)
    expect(apiFetch).toHaveBeenCalledWith('/api/v1/plugins/bowerbird.gen-image/list-models', expect.objectContaining({ method: 'POST', body: JSON.stringify({ profileId: 'google' }) }))
    expect(screen.getByText('✓ 拉到 2 个出图模型（后端共列出 3 个模型）')).toBeTruthy()
    // nothing is written by pulling: the gateway keeps the models it had until one is clicked
    expect(fakeApi.plugins.putMachineSettings).not.toHaveBeenCalled()
    expect(modelsInput().value).toBe('gemini-2.5-flash-image')
    expect(within(list).getByRole('button', { name: 'gemini-2.5-flash-image' }).getAttribute('aria-pressed')).toBe('true')
    const nanoBanana = within(list).getByRole('button', { name: 'gemini-nano-banana-3' })
    expect(nanoBanana.getAttribute('aria-pressed')).toBe('false')

    fireEvent.click(nanoBanana)
    expect(modelsInput().value).toBe('gemini-2.5-flash-image, gemini-nano-banana-3')
    expect(within(list).getByRole('button', { name: 'gemini-nano-banana-3' }).getAttribute('aria-pressed')).toBe('true')
    // clicking again takes it out
    fireEvent.click(within(list).getByRole('button', { name: 'gemini-2.5-flash-image' }))
    expect(modelsInput().value).toBe('gemini-nano-banana-3')

    // models whose names do not look like image models stay folded away, but can still be picked
    expect(within(list).queryByRole('button', { name: 'gemini-2.5-pro' })).toBeNull()
    fireEvent.click(within(list).getByRole('button', { name: /显示其余 1 个/ }))
    fireEvent.click(within(list).getByRole('button', { name: 'gemini-2.5-pro' }))
    expect(modelsInput().value).toBe('gemini-nano-banana-3, gemini-2.5-pro')
    // 「全部加入」adds what is missing; names already there, typed or picked from the rest, stay
    fireEvent.click(within(list).getByRole('button', { name: '全部加入' }))
    expect(modelsInput().value).toBe('gemini-nano-banana-3, gemini-2.5-pro, gemini-2.5-flash-image')

    // typing by hand still works next to the list
    fireEvent.change(modelsInput(), { target: { value: 'gemini-nano-banana-3, my-own-model' } })
    fireEvent.click(screen.getByRole('button', { name: '保存网关配置' }))
    await waitFor(() => expect(fakeApi.plugins.putMachineSettings).toHaveBeenCalledTimes(1))
    expect(fakeApi.plugins.putMachineSettings).toHaveBeenCalledWith('bowerbird.gen-image', {
      profiles: [{ ...profile, models: ['gemini-nano-banana-3', 'my-own-model'] }]
    })
  })

  it('shows why pulling failed and offers no list in its place', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce(json({ ok: false, status: 400, message: '拉取模型清单失败：HTTP 400，INVALID_ARGUMENT 400: API key not valid.' }))
    wrap(<SettingsPage />, '/libraries/lib1/settings/bowerbird.gen-image')
    fireEvent.click(await screen.findByRole('button', { name: '拉取模型清单' }))
    expect(await screen.findByText('✕ 拉取模型清单失败：HTTP 400，INVALID_ARGUMENT 400: API key not valid.')).toBeTruthy()
    expect(screen.queryByTestId('fetched-models')).toBeNull()
    expect(modelsInput().value).toBe('gemini-2.5-flash-image')

    // a list pulled earlier does not linger after a later failure
    vi.mocked(apiFetch).mockResolvedValueOnce(json({ ok: true, message: '拉到 1 个出图模型（后端共列出 1 个模型）', models: ['gemini-nano-banana-3'], others: [] }))
    fireEvent.click(screen.getByRole('button', { name: '拉取模型清单' }))
    await screen.findByTestId('fetched-models')
    vi.mocked(apiFetch).mockRejectedValueOnce(new Error('network down'))
    fireEvent.click(screen.getByRole('button', { name: '拉取模型清单' }))
    expect(await screen.findByText(/✕ .*network down/)).toBeTruthy()
    expect(screen.queryByTestId('fetched-models')).toBeNull()
  })
})

describe('formParams · a node seen through a model\'s form (ADR-112)', () => {
  const node = { model: NB3, grid: '2x2', kind: 'turnaround', res: '2k', aspect: '21:9', size: '1536x1024', quality: 'high' }
  it('keeps what the form declares and the canvas\'s own keys, whatever else the node holds', () => {
    expect(formParams(node, serverForm(NB3))).toEqual({ model: NB3, grid: '2x2', kind: 'turnaround', res: '2k', aspect: '21:9' })
    expect(formParams(node, serverForm(GPT26))).toEqual({ model: NB3, grid: '2x2', kind: 'turnaround', size: '1536x1024', quality: 'high' })
  })
  it('leaves everything in place when there is no form, or the form declares no fields', () => {
    expect(formParams(node, undefined)).toEqual(node)
    expect(formParams(node, null)).toEqual(node)
    expect(formParams(node, { schema: {} })).toEqual(node)
    expect(formParams(undefined, serverForm())).toEqual({})
  })
})

describe('fallbackSchemaFor · local edit mode per model', () => {
  it('gives Nano Banana 3 the mask editor and leaves the other models as they were', () => {
    const mode = (model: string) => fallbackSchemaFor({ kind: 'image', params: { model } }).editMaskMode
    expect(mode('gemini-nano-banana-3')).toBe('alpha-mask')
    expect(mode('gemini-2.5-flash-image')).toBe('none')
    expect(mode('gemini-nano-banana-2.1')).toBe('none')
    expect(mode('imagen-3.0-generate-002')).toBe('none')
    expect(mode('gpt-image-2.6-sunburst')).toBe('markup-png')
    expect(mode('gpt-image-1.5')).toBe('alpha-mask')
    expect(mode('flux-1.1-pro')).toBe('mask-denoise')
  })
})

describe('QuickLookHost · waiting-pick candidate inspection', () => {
  it('shows model geometry, download and pick actions', async () => {
    const onPick = vi.fn()
    const registry = mergeRegistry([{ info: { id: 'bowerbird.model' } as PluginInfo, module: { formats: { model: {
      Viewer: () => null, CandidateViewer: ({ url, name }) => <canvas aria-label={name} data-source={url} />
    } } } }])
    render(<PluginRegistryContext.Provider value={registry}><QuickLookHost /></PluginRegistryContext.Provider>)
    act(() => openQuickLook({ ids: [], index: 0, candidates: [{ id: 'mesh', title: 'Chest', kind: 'model', fileName: 'chest.fbx',
      url: '/candidates/mesh', meta: { triangles: 4200, materials: 3, topology: 'quad', size: 8192 }, onPick }] }))
    const dialog = within(await screen.findByRole('dialog'))
    expect(dialog.getByLabelText('chest.fbx').getAttribute('data-source')).toBe('/candidates/mesh')
    expect(dialog.getByText((4200).toLocaleString())).toBeTruthy()
    expect(dialog.getByText('3')).toBeTruthy()
    expect(dialog.getByText('QUAD')).toBeTruthy()
    expect(dialog.getByRole('link').getAttribute('href')).toContain('/candidates/mesh')
    fireEvent.keyDown(document.body, { key: 'Enter' })
    expect(onPick).toHaveBeenCalledOnce()
  })

  it('opens candidate filmstrip with channel toggles, 3x3 tiling, 4-view split, and pick action', async () => {
    const onPick = vi.fn()
    render(<QuickLookHost />)
    act(() => {
      openQuickLook({
        ids: [],
        index: 0,
        candidates: [
          { id: 'c1', title: '概念图 #1', url: 'data:image/png;base64,iVBORw0KGgo=', kind: 'image', meta: { width: 1024, height: 1024, alphaStats: { clear: 0.25 }, seamScore: { x: 0.51, y: 0.82 }, warnings: ['Unexpected output size'] }, onPick },
          { id: 'c2', title: '概念图 #2', url: 'data:image/png;base64,iVBORw0KGgo=', kind: 'image', meta: { width: 1024, height: 1024 }, onPick }
        ]
      })
    })

    expect(await screen.findByText('概念图 #1')).toBeTruthy()
    expect(screen.getByTestId('ql-filmstrip')).toBeTruthy()
    expect(screen.getByText('1024×1024')).toBeTruthy()
    expect(screen.getByText('25.0%')).toBeTruthy()
    expect(screen.getByText('0.51 / 0.82')).toBeTruthy()
    expect(screen.getByText('Unexpected output size')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '3×3 平铺' }))
    expect(screen.getByTestId('ql-tiling-grid')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '四格拆解' }))
    expect(screen.getByTestId('ql-turnaround-split')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '定稿' }))
    expect(onPick).toHaveBeenCalledOnce()
  })
})
