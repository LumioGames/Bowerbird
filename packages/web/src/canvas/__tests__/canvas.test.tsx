import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router'
import type { CreatorInfo, DiagnosticReport, PluginInfo } from '@bowerbird/schema'

vi.mock('../../lib/api', async () => ({
  api: (await import('../../pages/shared/test/fake')).fakeApi,
  apiFetch: vi.fn(async () => new Response(JSON.stringify({ ok: true, message: '连通正常（18 ms）', servers: [] }), { status: 200, headers: { 'content-type': 'application/json' } }))
}))
vi.mock('../../overlays/toast', () => ({ toast: vi.fn(), toastError: vi.fn() }))
vi.mock('../../components/PageFrame', async () => await import('../../pages/shared/test/components'))
vi.mock('../../components/Banner', async () => await import('../../pages/shared/test/components'))

import * as React from 'react'
import { fakeApi, libraryInfo, resetFakeApi } from '../../pages/shared/test/fake'
import { mergeRegistry, PluginRegistryContext } from '../../plugins/registry'
import { usesFullWorkspace } from '../../shell/ShellLayout'
import { apiFetch } from '../../lib/api'
import { CreationCanvas } from '../CreationCanvas'
import { fallbackSchemaFor } from '../DynamicInspector'
import { buildBlankBoard, validateCustomSize } from '../types'
import { SettingsPage } from '../../pages/SettingsPage'
import { openQuickLook, QuickLookHost } from '../../overlays/quicklook'

const GEN_IMAGE_CREATOR: CreatorInfo = {
  id: 'bowerbird.gen-image:generate',
  pluginId: 'bowerbird.gen-image',
  pluginName: '生图与贴图',
  displayName: '生成图片',
  params: {},
  inputs: []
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
  it('gives standalone and detail canvas routes the full workspace and restores the browse inspector for the classic graph', () => {
    expect(usesFullWorkspace('/canvas/ws-test', false)).toBe(true)
    expect(usesFullWorkspace('/asset/123', true)).toBe(true)
    expect(usesFullWorkspace('/asset/123', false)).toBe(false)
    expect(usesFullWorkspace('', false)).toBe(false)
  })

  it('starts from a Day-0 empty image node, switches real model schemas (2.6 / 1.5 / Diffusion), validates custom size, and supports delete + ⌘Z undo', async () => {
    wrap(<CreationCanvas lib="lib1" workspaceId="ws-test" standalone />)
    await screen.findByTestId('creation-canvas')

    // Default gpt-image-2.6-sunburst shows complexity + xhigh/max, NO input_fidelity, NO CFG/Seed
    expect(screen.getByRole('radiogroup', { name: '规划复杂度 (complexity)' })).toBeTruthy()
    const qualitySelect = screen.getByLabelText('画质 (quality)') as HTMLSelectElement
    expect([...qualitySelect.options].map(o => o.value)).toEqual(['auto', 'low', 'medium', 'high', 'xhigh', 'max'])
    expect(screen.queryByRole('radiogroup', { name: /input_fidelity/ })).toBeNull()
    expect(screen.queryByLabelText('CFG Scale')).toBeNull()

    // Custom size validation blocks generation on invalid dimensions (not multiple of 16)
    fireEvent.change(screen.getByLabelText('尺寸 (size)'), { target: { value: 'custom' } })
    const customInput = await screen.findByLabelText('自定义尺寸')
    fireEvent.change(customInput, { target: { value: '1000x1000' } })
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect((screen.getByRole('button', { name: '生成' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(customInput, { target: { value: '1536x1024' } })
    expect(screen.queryByRole('alert')).toBeNull()

    // Switch to Diffusion (flux-1.1-pro): CFG Scale, Seed, and Negative prompt appear; complexity disappears
    fireEvent.change(screen.getByLabelText('生成模型'), { target: { value: 'flux-1.1-pro' } })
    expect(await screen.findByLabelText('CFG Scale')).toBeTruthy()
    expect(screen.getByLabelText('随机种子 (Seed)')).toBeTruthy()
    expect(screen.getByLabelText('负向提示词 (Negative)')).toBeTruthy()
    expect(screen.queryByRole('radiogroup', { name: '规划复杂度 (complexity)' })).toBeNull()

    // Switch to gpt-image-1.5: quality has only auto/low/medium/high and NO complexity
    fireEvent.change(screen.getByLabelText('生成模型'), { target: { value: 'gpt-image-1.5' } })
    const q15 = screen.getByLabelText('画质 (quality)') as HTMLSelectElement
    expect([...q15.options].map(o => o.value)).toEqual(['auto', 'low', 'medium', 'high'])
    expect(screen.queryByRole('radiogroup', { name: '规划复杂度 (complexity)' })).toBeNull()

    // Delete node and undo with Ctrl+Z / Cmd+Z
    expect(document.querySelectorAll('[data-node-id]').length).toBe(1)
    fireEvent.click(screen.getByRole('button', { name: '删除节点' }))
    expect(document.querySelectorAll('[data-node-id]').length).toBe(0)
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, metaKey: true })) })
    expect(document.querySelectorAll('[data-node-id]').length).toBe(1)

    // Fork a v2 branch
    fireEvent.click(screen.getByRole('button', { name: '新增分支' }))
    expect(await screen.findByRole('button', { name: '定稿 v2' })).toBeTruthy()
  })

  function restoreStagedBoard() {
    const board = buildBlankBoard()
    const node = board.versions[0]!.nodes[0]!
    node.title = 'Concept'
    node.prompt = 'Polish the lock'
    node.jobStatus = 'waiting-pick'
    node.rounds = [{
      id: 'round-one', label: 'R1', jobId: 'parent', createdAt: '2026-01-01T00:00:00Z',
      candidates: ['one', 'two'].map(id => ({ id, jobId: 'parent', name: id, mime: 'image/png', url: '/candidate/' + id }))
    }]
    fakeApi.canvases.get.mockResolvedValue({ workspace: { id: 'ws-test', ...board } })
    fakeApi.creators.run.mockResolvedValue({ id: 'child', kind: 'create', status: 'done' })
    wrap(<><CreationCanvas lib="lib1" workspaceId="ws-test" standalone /><QuickLookHost /></>)
  }

  it('edits the exact unpicked filmstrip candidate and leaves it staged', async () => {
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
      expect.objectContaining({ inputs: [{ role: 'base', candidateRef: { jobId: 'parent', cid: 'two' } }] })))
    expect(fakeApi.jobs.pick).not.toHaveBeenCalled()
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
      expect.objectContaining({ inputs: [{ role: 'reference', candidateRef: { jobId: 'parent', cid: 'two' } }] })))
    expect(fakeApi.jobs.pick).not.toHaveBeenCalled()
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
      expect.objectContaining({ inputs: [{ role: 'reference', candidateRef: { jobId: 'parent', cid: 'one' } }] })))
  })

  it('uploads a dropped file in the active library folder and persists its world position on navigation', async () => {
    fakeApi.assets.register.mockResolvedValue({ asset: { id: 'upload', name: 'concept.png' } })
    const view = wrap(<CreationCanvas lib="lib1" workspaceId="ws-test" folder="props" standalone />)
    await screen.findByTestId('creation-canvas')
    const stage = document.querySelector('.bb-cv-stage')!
    const event = new Event('drop', { bubbles: true })
    const file = new File(['image'], 'concept.png', { type: 'image/png' })
    Object.defineProperties(event, { dataTransfer: { value: { files: [file] } }, clientX: { value: 240 }, clientY: { value: 180 } })
    fireEvent(stage, event)
    await screen.findByRole('button', { name: 'concept.png 输出端口' })
    expect(fakeApi.assets.register).toHaveBeenCalledWith('lib1', { folder: 'props', name: 'concept.png', onConflict: 'keep-both' }, file)
    view.unmount()
    await waitFor(() => expect(fakeApi.canvases.put).toHaveBeenCalledWith('lib1', 'ws-test', expect.objectContaining({
      versions: [expect.objectContaining({ nodes: expect.arrayContaining([expect.objectContaining({ assetId: 'upload', x: 208, y: 152 })]) })]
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

    wrap(<CreationCanvas lib="lib1" workspaceId="ws-test" standalone />)
    await screen.findByTestId('creation-canvas')

    fireEvent.change(screen.getByLabelText('生成提示词'), { target: { value: '一只赛博朋克机械猫头鹰，概念设定图' } })
    fireEvent.click(screen.getByRole('button', { name: '生成' }))

    await waitFor(() => expect(fakeApi.creators.run).toHaveBeenCalledWith(
      'lib1',
      'bowerbird.gen-image:generate',
      expect.objectContaining({ delivery: 'pick', params: expect.objectContaining({ prompt: '一只赛博朋克机械猫头鹰，概念设定图' }) })
    ))

    await screen.findByText('候选 #1')
    const pickButtons = screen.getAllByRole('button', { name: '选用入库' })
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

describe('fallbackSchemaFor · local edit mode per model', () => {
  it('gives Nano Banana 3 the mask editor and leaves the other models as they were', () => {
    const mode = (model: string) => fallbackSchemaFor('bowerbird.gen-image:generate', model, 1).editMaskMode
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

    fireEvent.click(screen.getByRole('button', { name: '选用' }))
    expect(onPick).toHaveBeenCalledOnce()
  })
})
